import { errorMessage } from "@/lib/error-message";
import { canApply, isInDevelopment } from "../domain/mission-machine";
import type { CheckState, Decision, DecisionOption, Mission, Project } from "../domain/types";
import { type DevelopmentObservation, observeDevelopment } from "../github/observe";
import { GitHubError, type GitHubPort, type GitHubPullRequestSummary, missionMarker, toPullRequestRef, withoutAgentMentions } from "../github/port";
import { RevisionConflictError } from "../store/store";
import { STALLED_AFTER_MS, superviseHandOver, SUPERVISION_INTERVAL_MS, type SupervisionAction } from "../supervision";
import { Development } from "./development";
import { baseBranchOf, CI_FEEDBACK, CommandError, type CommandResult, dispatchReport, type StepOutcome } from "./shared";

/** What a hand-over's observation says about its run, as far as deciding on a round that ended without a commit needs. */
type RoundObservation = Pick<DevelopmentObservation, "health" | "run" | "jobs" | "commits">;

/**
 * Whether the developer's run on the current correction round ended without a commit, with
 * Claude Code's own job done: it changed nothing on the pull request on purpose. False while
 * the run goes on, when it pushed something, when Claude Code's job failed (a run cut off
 * decided nothing), on a first round, or once the pull request's head moved.
 */
function endedWithoutCommit(mission: Mission, observation: RoundObservation): boolean {
  const dispatch = mission.dispatch;
  const pr = mission.pullRequest;
  if (!dispatch || dispatch.mode !== "external" || dispatch.round === 0 || mission.corrections !== dispatch.round) return false;
  if (!pr || pr.simulated || pr.state !== "open" || (dispatch.baseSha && pr.headSha !== dispatch.baseSha)) return false;
  if ((observation.health !== "finished" && observation.health !== "failed") || observation.run?.status !== "completed" || observation.commits.length > 0) return false;
  const claude = observation.jobs?.find((job) => job.name === "Claude Code");
  return !claude || claude.conclusion === "success";
}

/** A CI round: its hand-over opens with the checks that failed (`ciFeedback`). */
function isCiRound(mission: Mission): boolean {
  return Boolean(mission.dispatch?.feedback?.[0]?.startsWith(CI_FEEDBACK));
}

/**
 * What the developer answered when its run on a QA or review correction round ended without
 * a commit: the summary it reported for this hand-over. Undefined while the run goes on, when
 * it pushed something, on a CI or conflict round (CI and the merge answer those themselves:
 * `ciRoundWithoutCommit`), when Claude Code's own job failed (a run cut off answers nothing),
 * or when it said nothing.
 */
export function contestedCorrection(mission: Mission, observation: RoundObservation): string | undefined {
  if (mission.conflict || isCiRound(mission) || !endedWithoutCommit(mission, observation)) return undefined;
  return dispatchReport(mission);
}

/**
 * The developer's run on a CI round ended without a commit: it found nothing in the pull
 * request to fix for the failing checks — a failure that is not the pull request's (a
 * deployment that failed before it built, a check that flaked), or one the base branch fixed
 * since. Handing the round over again would only have it look at the same failure again, so
 * the checks on the same head decide instead (`settleCiRound`), with what the developer
 * reported (`answer`) when it said something. Undefined on any other round, while the run
 * goes on, when it pushed something, or when Claude Code's own job failed.
 */
export function ciRoundWithoutCommit(mission: Mission, observation: RoundObservation): { answer?: string } | undefined {
  if (mission.conflict || !isCiRound(mission) || !endedWithoutCommit(mission, observation)) return undefined;
  const answer = dispatchReport(mission);
  return answer ? { answer } : {};
}

/** Watches the developer at work: stalls, rounds and hand-overs. */
export abstract class DeveloperSupervision extends Development {
  // Defined further down the chain.
  abstract cancelMission(project: Project, missionId: string, reason?: string): Promise<void>;

  private developerLabel(project: Project): string {
    const developer = this.agents.resolve(project, "developer");
    return developer.ok ? developer.agent.label : "The developer";
  }

  /**
   * The Coordinator's watch over an agent Kairen handed the task to on GitHub
   * (`supervision.ts`): every few minutes it reads what the agent shows, and
   * when the agent is stuck it opens the pull request the agent left
   * unopened, hands the task over again once, or asks you — and says what it
   * did in the activity. Never while you are deciding or chose to wait.
   */
  protected async superviseDeveloper(project: Project, missionId: string): Promise<StepOutcome> {
    const github = this.github(project);
    let mission = await this.store.getMission(missionId);
    const dispatch = mission?.dispatch;
    if (!github || !mission || mission.status !== "in_progress" || dispatch?.mode !== "external" || dispatch.again) return "waiting";
    const nowMs = this.clock().getTime();
    const previous = dispatch.supervision;
    if (previous?.decisionId || (previous?.waitUntil && Date.parse(previous.waitUntil) > nowMs)) return "waiting";
    if (nowMs - Date.parse(previous?.checkedAt ?? dispatch.at) < SUPERVISION_INTERVAL_MS) return "waiting";
    if (this.agentAtWork(mission)) return "waiting";
    // Claim the check with the mission's revision: a concurrent invocation loses and leaves it.
    try {
      mission = await this.store.updateMission({ ...mission, dispatch: { ...dispatch, supervision: { ...previous, message: previous?.message ?? "", checkedAt: this.now() } } });
    } catch (error) {
      if (error instanceof RevisionConflictError) return "waiting";
      throw error;
    }

    const who = this.developerLabel(project);
    let observation: DevelopmentObservation | undefined;
    try {
      observation = await observeDevelopment(github, mission, { agentLabel: who, now: this.clock(), runner: this.runnerGitHub(mission) });
    } catch (error) {
      this.log("warn", "supervision_failed", { missionId, message: errorMessage(error) });
    }
    if (!observation) return "waiting";
    const answer = contestedCorrection(mission, observation);
    if (answer) return this.revalidateWithAnswer(project, mission, answer);
    const ciRound = ciRoundWithoutCommit(mission, observation);
    const hasPullRequest = Boolean(mission.pullRequest && !mission.pullRequest.simulated);
    // A CI round the developer changed nothing for is CI's to settle, not a stall to hand over again.
    let action: SupervisionAction | { kind: "ci_round" } = ciRound
      ? { kind: "ci_round" }
      : superviseHandOver(observation, { now: this.clock(), agentLabel: who, attempt: dispatch.attempt ?? 1, hasPullRequest, infrastructureRetries: dispatch.infrastructureRetries });
    // Kairen's runner opens the pull request at the end of its run, also for work an earlier run pushed (then there are no
    // new commits to go by): when it is open, the next sync attaches it, and another hand-over would run Claude again for nothing.
    if (observation.runner && observation.health === "finished" && !hasPullRequest && observation.branch && (action.kind === "hand_over_again" || action.kind === "ask")) {
      try {
        if ((await github.listPullRequests("open", 100)).some((pr) => pr.branch === observation!.branch)) action = { kind: "wait" };
      } catch (error) {
        this.log("warn", "supervision_failed", { missionId, message: errorMessage(error) });
        action = { kind: "wait" };
      }
    }
    const branch = !hasPullRequest && observation.commits.length > 0 ? observation.branch : undefined;
    const noted = await this.mutateMission(missionId, (current) =>
      current.dispatch?.at === dispatch.at && current.dispatch.mode === "external"
        ? { ...current, dispatch: { ...current.dispatch, supervision: { ...current.dispatch.supervision, checkedAt: this.now(), message: observation.headline, branch } } }
        : undefined,
    );
    if (!noted || noted.dispatch?.at !== dispatch.at) return "waiting";

    switch (action.kind) {
      case "wait":
        return "waiting";
      case "ci_round":
        return this.settleCiRound(project, github, noted, ciRound?.answer);
      case "hand_over_again": {
        const result = await this.requestHandOver(project, missionId, action.reason, "coordinator", undefined, action.infrastructure);
        return result.ok ? "progressed" : "waiting";
      }
      case "open_pull_request": {
        const result = await this.openAgentPullRequest(project, missionId, action.branch, "coordinator", action.reason);
        if (!result.ok) await this.askAboutStall(project, missionId, { reason: `${action.reason}, and Kairen could not open it: ${result.message}`, branch: action.branch }, observation.headline);
        return "waiting";
      }
      case "ask":
        await this.askAboutStall(project, missionId, action, observation.headline);
        return "waiting";
    }
  }

  /**
   * The developer's run ended without a commit but answered the corrections (`contestedCorrection`):
   * the pull request goes back to QA and review on the same head, with that answer. Handing the round
   * over again would only have it give the same answer; findings that still stand after it start the
   * next round as usual, and past the last one the decision shows both sides.
   */
  private async revalidateWithAnswer(project: Project, mission: Mission, answer: string | undefined, ci?: { checks: CheckState }): Promise<StepOutcome> {
    const dispatchAt = mission.dispatch!.at;
    const pr = mission.pullRequest!;
    const who = this.developerLabel(project);
    const what = ci ? `changed nothing on PR #${pr.number} and ${ci.checks === "passing" ? "its checks pass" : "no check fails on it"} now` : `changed nothing on PR #${pr.number} and answered the corrections`;
    const saved = await this.mutateMission(mission.id, (current) =>
      current.status === "in_progress" && current.dispatch?.mode === "external" && current.dispatch.at === dispatchAt && !current.dispatch.again && canApply(current, "pull_request_opened")
        ? this.event(
            {
              ...current,
              dispatch: { ...current.dispatch, ...(answer ? { answer } : {}), supervision: undefined },
              // The checks as read just now: the next sync would say the same, and validation must not send the round back on the stale state.
              ...(ci && current.pullRequest ? { pullRequest: { ...current.pullRequest, checks: ci.checks } } : {}),
            },
            { type: "pull_request_opened", reason: `${who} ${what}` },
          )
        : undefined,
    );
    if (!saved) return "waiting";
    await this.finishDispatchedRuns(mission);
    await this.settleStallDecision(mission, ci ? `The checks on PR #${pr.number} no longer fail: it is validated again` : `${who} answered the corrections: PR #${pr.number} is validated again`);
    await this.record(project, saved, "coordinator", ci ? `${who} ${what} — PR #${pr.number} goes on to QA and review as it is` : `${who} ${what} — QA and review check PR #${pr.number} again with its answer`, ci ? "info" : "warning");
    return "progressed";
  }

  /**
   * The developer's run on a CI round ended without a commit (`ciRoundWithoutCommit`): the checks
   * on the pull request's head, read now, decide. None failing any more (the base fixed it, a
   * re-run went through): the pull request goes on to QA and review as it is, with the developer's
   * answer. Still running: wait for them. Still failing: you decide, with the developer's answer
   * beside the checks — another hand-over would only have it look at the same failure again, and
   * the mission keeps waiting meanwhile, so checks that pass later still move it on.
   */
  private async settleCiRound(project: Project, github: GitHubPort, mission: Mission, answer: string | undefined): Promise<StepOutcome> {
    const pr = mission.pullRequest!;
    const who = this.developerLabel(project);
    let checks = pr.checks;
    if (pr.headSha) {
      try {
        checks = await github.getChecks(pr.headSha);
      } catch (error) {
        this.log("warn", "supervision_failed", { missionId: mission.id, message: errorMessage(error) });
        return "waiting";
      }
    }
    if (checks === "pending") return "waiting";
    if (checks !== "failing") return this.revalidateWithAnswer(project, mission, answer, { checks });
    const failed = await this.failedChecks(project, pr);
    const named = failed.length ? ` (${failed.map((check) => `“${check.name}”${check.title ? `: ${check.title.slice(0, 120)}` : ""}`).join("; ")})` : "";
    const reason = `${who} found nothing to fix in PR #${pr.number} for its failing checks, and they still fail${named}`;
    const diagnosis = answer ? `${who} reported:\n\n${answer}` : `${who} reported nothing about it.`;
    await this.askAboutStall(project, mission.id, { reason }, diagnosis);
    return "waiting";
  }

  /**
   * Marks the round to be handed over again; the Developer's next step writes the new hand-over.
   * `seen` is the hand-over the person was looking at (its `at`): when Kairen has made a new one
   * since, a second would only run beside it on the same branch, so none is made.
   */
  private async requestHandOver(project: Project, missionId: string, reason: string, by: "coordinator" | "human", seen?: string, infrastructure = false): Promise<CommandResult> {
    const saved = await this.mutateMission(missionId, (current) =>
      current.status === "in_progress" && current.dispatch?.mode === "external" && !current.dispatch.again && (!seen || current.dispatch.at === seen)
        ? { ...current, dispatch: { ...current.dispatch, again: { reason, by, ...(infrastructure ? { infrastructure } : {}) }, supervision: undefined } }
        : undefined,
    );
    const who = this.developerLabel(project);
    if (seen && saved?.status === "in_progress" && saved.dispatch?.mode === "external" && saved.dispatch.at !== seen) {
      return { ok: false, message: `Kairen made a new hand-over of Mission #${saved.number} to ${who} meanwhile: it is under way, and another would only run beside it` };
    }
    if (!saved?.dispatch?.again) return { ok: false, message: "The mission is no longer waiting for its developer" };
    if (by === "coordinator") await this.record(project, saved, "coordinator", `${reason} — handing the task over to ${who} again`, "warning");
    else await this.record(project, saved, "human", `Asked to hand Mission #${saved.number} over to ${who} again`, "info");
    return { ok: true, message: `Mission #${saved.number} is handed over to ${who} again` };
  }

  /** Opens the pull request an agent pushed its work for without opening it; the next sync attaches it to the mission. */
  private async openAgentPullRequest(project: Project, missionId: string, branch: string, by: "coordinator" | "human", reason?: string): Promise<CommandResult> {
    const mission = await this.store.getMission(missionId);
    const github = this.github(project);
    if (!mission || mission.status !== "in_progress" || !github) return { ok: false, message: "The mission is no longer waiting for its developer" };
    if (mission.pullRequest && !mission.pullRequest.simulated) return { ok: false, message: `Mission #${mission.number} already has PR #${mission.pullRequest.number}` };
    const who = this.developerLabel(project);
    // Kairen's runner opens its pull request itself at the end of its run, which may beat the sync: not a second one.
    let existing: GitHubPullRequestSummary | undefined;
    try {
      existing = (await github.listPullRequests("open", 100)).find((pr) => pr.branch === branch);
    } catch (error) {
      // GitHub still refuses a second one below.
      this.log("warn", "open_agent_pull_request_lookup_failed", { missionId, branch, message: errorMessage(error) });
    }
    if (existing) return { ok: true, message: `PR #${existing.number} is already open from ${branch}; Kairen attaches it on the next sync` };
    const body = [
      `${who} pushed its work for Kairen Mission #${mission.number} to \`${branch}\` without opening a pull request; Kairen opened it${by === "human" ? " at your request" : ""}.`,
      mission.issue ? `Closes #${mission.issue.number}` : undefined,
      missionMarker(mission.id),
    ]
      .filter(Boolean)
      .join("\n\n");
    let opened: { number: number; url: string };
    try {
      opened = await github.createPullRequest({ title: withoutAgentMentions(mission.title), body: withoutAgentMentions(body), head: branch, base: baseBranchOf(project, mission) });
    } catch (error) {
      this.log("warn", "open_agent_pull_request_failed", { missionId, branch, message: errorMessage(error) });
      return { ok: false, message: `GitHub refused to open the pull request from ${branch}: ${errorMessage(error)}` };
    }
    if (by === "coordinator") await this.record(project, mission, "coordinator", `${reason ?? `${who} left its work on ${branch}`} — opened PR #${opened.number} for it`, "warning");
    else await this.record(project, mission, "human", `Opened PR #${opened.number} from ${who}'s branch ${branch}`, "info");
    return { ok: true, message: `PR #${opened.number} opened from ${branch}; Kairen attaches it on the next sync` };
  }

  /** Nothing left the Coordinator may do on its own: a decision for you, while the mission keeps waiting for its agent. */
  private async askAboutStall(project: Project, missionId: string, action: { reason: string; branch?: string }, diagnosis: string): Promise<void> {
    const mission = await this.store.getMission(missionId);
    const dispatch = mission?.dispatch;
    if (!mission || !dispatch || dispatch.supervision?.decisionId) return;
    const who = this.developerLabel(project);
    const attempts = dispatch.attempt ?? 1;
    const options: DecisionOption[] = [{ id: "hand_over", label: `Hand the task over to ${who} again` }];
    if (action.branch) options.push({ id: "open_pull_request", label: `Open a pull request from ${action.branch}` });
    options.push({ id: "wait", label: "Keep waiting" }, { id: "cancel", label: "Cancel the mission" });
    const context = [
      `${action.reason}.`,
      diagnosis,
      `Handed over ${attempts === 1 ? "once" : `${attempts} times`} for this ${dispatch.round > 0 ? `correction round (${dispatch.round})` : "task"}. Meanwhile the mission keeps waiting: a pull request that arrives still moves it on.`,
    ].join("\n\n");
    const decision = this.newDecision(project, mission, "stalled_development", `${who} is stuck on Mission #${mission.number}`, options, { context });
    const saved = await this.mutateMission(missionId, (current) =>
      current.dispatch?.at === dispatch.at && !current.dispatch.supervision?.decisionId
        ? { ...current, dispatch: { ...current.dispatch, supervision: { ...(current.dispatch.supervision ?? { checkedAt: this.now(), message: diagnosis }), decisionId: decision.id } } }
        : undefined,
    );
    if (saved?.dispatch?.supervision?.decisionId !== decision.id) return;
    await this.store.saveDecision(decision);
    await this.record(project, saved, "coordinator", `${action.reason} — Mission #${saved.number} needs your decision`, "attention");
  }

  /**
   * Closes the open "stuck" decisions whose mission has moved on some other way
   * (its pull request merged by hand, a cancel, a newer hand-over): they ask
   * about a developer the mission no longer waits for.
   */
  protected async settleMovedOnStalls(project: Project): Promise<void> {
    for (const decision of await this.store.listDecisions([project.id], { status: "open" })) {
      if (decision.kind !== "stalled_development" || !decision.missionId) continue;
      const mission = await this.store.getMission(decision.missionId);
      if (mission?.status === "in_progress" && mission.dispatch?.supervision?.decisionId === decision.id) continue;
      const text = mission ? `Mission #${mission.number} moved on (${mission.status.replace(/_/g, " ")}): no developer to wait for` : "The mission is gone";
      await this.store.saveDecision({ ...decision, status: "resolved", answer: { text }, resolvedAt: this.now() });
    }
  }

  /** The stall decision is moot (the PR arrived, you acted from the mission screen): close it, and let the Coordinator look again. */
  protected async settleStallDecision(mission: Mission, text: string): Promise<void> {
    const decisionId = mission.dispatch?.supervision?.decisionId;
    if (!decisionId) return;
    const decision = await this.store.getDecision(decisionId);
    if (decision?.status === "open") await this.store.saveDecision({ ...decision, status: "resolved", answer: { text }, resolvedAt: this.now() });
    await this.mutateMission(mission.id, (current) =>
      current.dispatch?.supervision?.decisionId === decisionId ? { ...current, dispatch: { ...current.dispatch, supervision: { ...current.dispatch.supervision, decisionId: undefined } } } : undefined,
    );
  }

  protected async answerStall(project: Project, decision: Decision, optionId: string | undefined): Promise<CommandResult> {
    const mission = decision.missionId ? await this.store.getMission(decision.missionId) : undefined;
    if (!mission || mission.status !== "in_progress" || mission.dispatch?.supervision?.decisionId !== decision.id) return { ok: true, message: "Noted — the mission has moved on meanwhile" };
    const label = decision.options.find((option) => option.id === optionId)?.label ?? optionId;
    await this.record(project, mission, "human", `Decided on Mission #${mission.number}: ${label}`, "info");
    switch (optionId) {
      case "cancel":
        await this.cancelMission(project, mission.id, "Cancelled after your decision");
        return { ok: true, message: `Mission #${mission.number} cancelled` };
      case "wait": {
        const until = new Date(this.clock().getTime() + STALLED_AFTER_MS).toISOString();
        await this.mutateMission(mission.id, (current) =>
          current.dispatch?.supervision?.decisionId === decision.id ? { ...current, dispatch: { ...current.dispatch, supervision: { ...current.dispatch.supervision, decisionId: undefined, waitUntil: until } } } : undefined,
        );
        return { ok: true, message: `The Coordinator leaves ${this.developerLabel(project)} alone for an hour` };
      }
      case "open_pull_request": {
        const branch = mission.dispatch.supervision.branch;
        const result = branch ? await this.openAgentPullRequest(project, mission.id, branch, "human") : { ok: false, message: "No branch with the agent's work was found" };
        // Whatever GitHub answered, the Coordinator may look again (and ask again) at its next check.
        await this.mutateMission(mission.id, (current) =>
          current.dispatch?.supervision?.decisionId === decision.id ? { ...current, dispatch: { ...current.dispatch, supervision: { ...current.dispatch.supervision, decisionId: undefined } } } : undefined,
        );
        return result;
      }
      default:
        return this.requestHandOver(project, mission.id, "Asked by you", "human");
    }
  }

  /**
   * "Unblock" from the mission screen, whatever the Coordinator made of the
   * agent: hand the task over again, or open the pull request from the
   * branch the agent pushed its work to. `seen` is the hand-over the screen
   * showed: a click that arrives after the Coordinator handed the task over
   * again on its own does not make a second one.
   */
  async unblockDevelopment(project: Project, missionId: string, action: "hand_over" | "open_pull_request", seen?: string): Promise<CommandResult> {
    const mission = await this.store.getMission(missionId);
    if (!mission || mission.projectId !== project.id) throw new CommandError("Unknown mission");
    if (mission.status !== "in_progress" || mission.dispatch?.mode !== "external") return { ok: false, message: `Mission #${mission.number} is not waiting for a developer on GitHub` };
    let result: CommandResult;
    const github = this.github(project);
    if (action === "hand_over") {
      // A run still going on the current hand-over would only have a second one beside it, on the same branch,
      // for twice the tokens: the screen may show the last run's failure while Kairen's own new hand-over starts.
      // A click from a screen that showed an earlier hand-over is refused below for that reason.
      const busy = github && (!seen || mission.dispatch.at === seen) ? await this.developerBusy(project, github, mission) : undefined;
      result = busy
        ? { ok: false, message: `${busy} A second hand-over would only run beside it: cancel that run on GitHub first to start over.` }
        : await this.requestHandOver(project, missionId, "Asked by you", "human", seen);
    } else {
      const observation = github ? await observeDevelopment(github, mission, { agentLabel: this.developerLabel(project), now: this.clock(), runner: this.runnerGitHub(mission) }) : undefined;
      const branch = observation && observation.commits.length > 0 && !(mission.pullRequest && !mission.pullRequest.simulated) ? observation.branch : undefined;
      result = branch ? await this.openAgentPullRequest(project, missionId, branch, "human") : { ok: false, message: "No branch with the agent's work since the hand-over was found" };
    }
    if (result.ok) await this.settleStallDecision(mission, "Handled from the mission screen");
    return result;
  }

  /**
   * "Already merged in PR #n" from the mission screen: the work reached the
   * base branch through a pull request the sync never attached (opened by
   * hand, under another branch, or merged before Kairen saw it). GitHub must
   * show it merged into the mission's base branch; the mission then follows
   * it and is merged, as if the sync had seen the merge.
   */
  async recordMergedPullRequest(project: Project, missionId: string, number: number): Promise<CommandResult> {
    const mission = await this.store.getMission(missionId);
    if (!mission || mission.projectId !== project.id) throw new CommandError("Unknown mission");
    const blocked = mission.status === "blocked" && !!mission.blocker && isInDevelopment(mission.blocker.resumeStatus);
    if (!isInDevelopment(mission.status) && !blocked) return { ok: false, message: `Mission #${mission.number} is not in development` };
    if (mission.pullRequest && !mission.pullRequest.simulated) return { ok: false, message: `Mission #${mission.number} already follows PR #${mission.pullRequest.number}: Kairen moves it on when that one is merged` };
    const github = this.github(project);
    if (!github) return { ok: false, message: `${project.name} has no GitHub repository connected` };
    const other = (await this.store.listMissions(project.id)).find((candidate) => candidate.id !== mission.id && candidate.pullRequest?.number === number && !candidate.pullRequest.simulated);
    if (other) return { ok: false, message: `PR #${number} belongs to Mission #${other.number}` };
    let detail: Awaited<ReturnType<GitHubPort["getPullRequest"]>>;
    try {
      detail = await github.getPullRequest(number);
    } catch (error) {
      return { ok: false, message: error instanceof GitHubError && error.status === 404 ? `PR #${number} was not found on GitHub` : `GitHub could not read PR #${number}: ${errorMessage(error)}` };
    }
    if (detail.state !== "merged") return { ok: false, message: `PR #${number} is ${detail.state}, not merged: record it once it is merged` };
    const base = baseBranchOf(project, mission);
    if (detail.baseBranch !== base) return { ok: false, message: `PR #${number} was merged into ${detail.baseBranch}, not into ${base}` };
    const files = (await github.listPullRequestFiles(number)).map((file) => file.filename);
    const ref = toPullRequestRef(detail, files, mission.pullRequest?.checks ?? "none", mission.pullRequest);
    const reason = `PR #${number} merged on GitHub, recorded by you`;
    const saved = await this.mutateMission(missionId, (current) => {
      if (current.pullRequest && !current.pullRequest.simulated) return undefined;
      let next: Mission = { ...current, pullRequest: ref };
      if (current.status === "blocked" && canApply(next, "resume")) next = this.event(next, { type: "resume", reason });
      return canApply(next, "merged") ? this.event(next, { type: "merged", reason }) : undefined;
    });
    if (saved?.status !== "merged") return { ok: false, message: "The mission changed meanwhile; try again" };
    for (const decision of await this.store.listDecisions([project.id], { missionId, status: "open" })) {
      await this.store.saveDecision({ ...decision, status: "resolved", answer: { text: `Merged in PR #${number}` }, resolvedAt: this.now() });
    }
    await this.missionCompleted(saved);
    await this.refreshDependentFeatureBranches(project, saved);
    // The PR may not close the issue itself (it did not say "Closes #n"): Kairen does, with where the work went.
    if (saved.issue) {
      try {
        await github.comment(saved.issue.number, withoutAgentMentions(`Merged in #${number}, as recorded in Kairen.`));
        await github.updateIssue(saved.issue.number, { state: "closed" });
      } catch (error) {
        this.log("warn", "issue_close_failed", { missionId, message: errorMessage(error) });
      }
    }
    await this.record(project, saved, "human", `Recorded Mission #${saved.number} as merged in PR #${number}: “${detail.title}”`, "success");
    return { ok: true, message: `Mission #${saved.number} is merged in PR #${number}` };
  }

  /** What GitHub shows of a developer still starting or working on the mission's current hand-over; undefined when it is not, or GitHub cannot tell. */
  private async developerBusy(project: Project, github: GitHubPort, mission: Mission): Promise<string | undefined> {
    try {
      const observation = await observeDevelopment(github, mission, { agentLabel: this.developerLabel(project), now: this.clock(), runner: this.runnerGitHub(mission) });
      return observation && (observation.health === "working" || observation.health === "starting") ? observation.headline : undefined;
    } catch (error) {
      this.log("warn", "supervision_failed", { missionId: mission.id, message: errorMessage(error) });
      return undefined;
    }
  }
}

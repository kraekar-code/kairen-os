import { errorMessage } from "@/lib/error-message";
import type { DevelopmentInput, LaunchQuestionOutput } from "../agents/contracts";
import { isAutopilot, isPair } from "../autopilot";
import { designSystemOf } from "../design-system";
import { MARATHON_RECONCILE_TURNS, marathonPaths, type MissionMarathon, overTimeBudget, progressDone, reconciliationContext } from "../domain/marathon";
import { canApply, isIntegrated } from "../domain/mission-machine";
import { planDevelopmentStarts } from "../domain/scheduling";
import type { AgentRun, Mission, Project } from "../domain/types";
import { missionFlagGate } from "../feature-flag-check";
import { GitHubError, type GitHubPort, missionMarker, withoutAgentMentions } from "../github/port";
import { PlanPendingError } from "../plan-tasks";
import { RUNNER_BOUND_MS } from "../supervision";
import { Refinement } from "./refinement";
import { baseBranchOf, CI_FEEDBACK, conflictFeedback, lastEnteredAt, slugify, type StepOutcome, withoutPlanWait } from "./shared";

/** Order in which a project's missions are advanced: integration first, it frees capacity for the rest. */
/** A Pair mission's pull request with no check at all after this long: the repository runs no CI on it. */
const PAIR_NO_CHECKS_MS = 10 * 60_000;

/** The feedback that makes a round a marathon's continuation rather than a correction. */
const MARATHON_CONTINUE = "Continue the marathon";

/** The feedback that opens a marathon's final reconciliation round; the context follows it. */
const MARATHON_RECONCILE = "Reconcile the marathon";

/**
 * Developer runs a project may have going at once. Each one holds GitHub
 * Actions jobs for its whole length; a burst of them (corrections after a
 * sync, hand-overs again) beside the CI left jobs waiting for a machine until
 * their timeout cancelled them.
 */
export const MAX_CONCURRENT_HAND_OVERS = 3;

/** Other missions of the project whose hand-over to an external developer is still under way (bounded by the runner's longest run). */
export function activeHandOvers(missions: readonly Mission[], except: string, nowMs: number): number {
  return missions.filter(
    (other) =>
      other.id !== except &&
      other.status === "in_progress" &&
      other.dispatch?.mode === "external" &&
      !other.dispatch.again &&
      !other.dispatch.supervision?.decisionId &&
      nowMs - Date.parse(other.dispatch.at) < RUNNER_BOUND_MS,
  ).length;
}

/** Starts missions and hands them to the developer, marathons included. */
export abstract class Development extends Refinement {
  // Defined further down the chain.
  protected abstract settleStallDecision(mission: Mission, text: string): Promise<void>;
  protected abstract superviseDeveloper(project: Project, missionId: string): Promise<StepOutcome>;
  abstract syncProject(project: Project, force?: boolean): Promise<void>;

  protected async schedule(project: Project, mission: Mission): Promise<StepOutcome> {
    const missions = await this.store.listMissions(project.id);
    const plan = planDevelopmentStarts(missions, project.settings);
    if (!plan.start.some((candidate) => candidate.id === mission.id)) {
      const waiting = plan.waiting.find((entry) => entry.mission.id === mission.id)?.waiting;
      if (waiting && waiting.message !== mission.waiting?.message) {
        await this.setWaiting(mission, waiting);
        if (waiting.reason !== "capacity") await this.record(project, mission, "kairen", `Mission #${mission.number} waits: ${waiting.message}`, "warning");
      }
      return "waiting";
    }
    if (mission.feature) {
      const saved = await this.store.updateMission(this.event(mission, { type: "start_development", reason: `Every part is merged on ${mission.feature.branch}` }));
      await this.record(project, saved, "kairen", `Every part of Mission #${saved.number} is merged on ${mission.feature.branch}`, "progress");
      return "progressed";
    }
    if (isPair(mission)) {
      const saved = await this.store.updateMission(this.event(mission, { type: "start_development", reason: "Yours to build, in your own session" }));
      await this.record(project, saved, "kairen", `Mission #${saved.number} is yours to build${saved.issue ? ` from issue #${saved.issue.number}` : ""} (Pair)`, "progress");
      return "progressed";
    }
    const developer = this.agents.resolve(project, "developer");
    if (!developer.ok) {
      await this.blockOnAgentFailure(project, mission, "developer", developer.reason);
      return "waiting";
    }
    if (mission.marathon) return this.startMarathon(project, mission, developer.agent.label);
    const branch = mission.branch ?? `kairen/mission-${mission.number}-${slugify(mission.title)}`;
    const saved = await this.store.updateMission(this.event({ ...mission, branch }, { type: "start_development", reason: `Assigned to ${developer.agent.label}` }));
    await this.record(project, saved, "kairen", `Mission #${saved.number} assigned to ${developer.agent.label}`, "progress");
    return "progressed";
  }

  /**
   * A marathon starts on its own branch, with its brief committed there
   * before the first run: the agent reads it from the checkout, and reads
   * it again after its context is compacted. A refused commit blocks the
   * marathon on a decision rather than handing over a run with no brief.
   */
  private async startMarathon(project: Project, mission: Mission, developerLabel: string): Promise<StepOutcome> {
    const marathon = mission.marathon!;
    const branch = mission.branch ?? `kairen/marathon-${mission.number}-${slugify(mission.title)}`;
    const github = this.github(project);
    if (github && !marathon.briefCommitted) {
      const base = baseBranchOf(project, mission);
      const path = marathonPaths(mission.number).brief;
      try {
        await github.createBranch(branch, base).catch((error: unknown) => {
          // Already there: a start cut off after the branch was made.
          if (!(error instanceof GitHubError && error.status === 422)) throw error;
        });
        const existing = await github.getFile(path, branch);
        await github.putFile({ path, content: marathon.brief, message: `Marathon brief for Mission #${mission.number}`, branch, ...(existing ? { sha: existing.sha } : {}) });
      } catch (error) {
        await this.blockOnAgentFailure(project, mission, "developer", `the marathon brief could not be committed on ${branch}: ${errorMessage(error)}`);
        return "waiting";
      }
    }
    // Where the base branch stood: the final reconciliation is told what reached it after this.
    const start = marathon.start ?? { at: this.now(), ...(github ? await this.baseHead(github, baseBranchOf(project, mission)) : {}) };
    const draft = marathon.draft ?? (github ? await this.openMarathonDraft(project, github, mission, branch) : undefined);
    const saved = await this.store.updateMission(
      this.event({ ...mission, branch, marathon: { ...marathon, briefCommitted: true, start, ...(draft ? { draft } : {}) } }, { type: "start_development", reason: `Marathon handed to ${developerLabel}` }),
    );
    if (draft) await this.record(project, saved, "kairen", `Draft PR #${draft.number} opened for Marathon #${saved.number}: GitHub keeps telling whether it conflicts with ${baseBranchOf(project, saved)}, and nothing merges it while it is a draft`, "info");
    await this.record(project, saved, "kairen", `Marathon #${saved.number} starts on ${branch}${github ? ` with its brief at ${marathonPaths(saved.number).brief}` : ""} — ${developerLabel}, up to ${marathon.settings.maxTurns} turns a run`, "progress");
    return "progressed";
  }

  /**
   * The marathon's pull request, opened early as a draft: GitHub keeps
   * telling whether it conflicts with the base branch while the runs go on,
   * and the merge plan never merges a draft. The runner then updates it
   * rather than opening another. Failing to open it is a warning only: the
   * runner opens the pull request at the end of its first run instead.
   */
  private async openMarathonDraft(project: Project, github: GitHubPort, mission: Mission, branch: string): Promise<MissionMarathon["draft"]> {
    const base = baseBranchOf(project, mission);
    const body = [
      `Marathon in progress: Claude Code builds it from its brief, \`${marathonPaths(mission.number).brief}\`, over several runs. It stays a draft until Kairen validated it.`,
      mission.issue ? `Closes #${mission.issue.number}` : "",
      missionMarker(mission.id),
    ]
      .filter(Boolean)
      .join("\n\n");
    try {
      const { number } = await github.createPullRequest({ title: withoutAgentMentions(`Kairen Marathon #${mission.number}: ${mission.title}`), body, head: branch, base, draft: true });
      const headSha = await github
        .getPullRequest(number)
        .then((pr) => pr.headSha)
        .catch(() => undefined);
      return { number, ...(headSha ? { headSha } : {}) };
    } catch (error) {
      await this.record(project, mission, "kairen", `Could not open the draft PR of Marathon #${mission.number}: ${errorMessage(error)} — the runner opens it after its first run instead`, "warning");
      return undefined;
    }
  }

  /** The base branch's head commit, when GitHub lists it; nothing otherwise (the reconciliation then goes by time). */
  private async baseHead(github: GitHubPort, base: string): Promise<{ sha?: string }> {
    try {
      const [head] = await github.listCommits(base, undefined, 1);
      return head ? { sha: head.sha } : {};
    } catch (error) {
      this.log("warn", "marathon_base_unread", { message: errorMessage(error) });
      return {};
    }
  }

  /** What a marathon's run is told, for the developer's hand-over (`feedback`: the round's); undefined for any other mission. */
  private marathonInput(mission: Mission, feedback: readonly string[]): DevelopmentInput["marathon"] {
    const marathon = mission.marathon;
    if (!marathon) return undefined;
    const continuing = feedback.some((item) => item.startsWith(MARATHON_CONTINUE));
    const reconciling = feedback[0]?.startsWith(MARATHON_RECONCILE);
    return {
      paths: marathonPaths(mission.number),
      maxTurns: reconciling ? Math.min(marathon.settings.maxTurns, MARATHON_RECONCILE_TURNS) : marathon.settings.maxTurns,
      ...(marathon.settings.maxMinutes ? { maxMinutes: marathon.settings.maxMinutes } : {}),
      ...(marathon.settings.model ? { model: marathon.settings.model } : {}),
      ...(continuing ? { continuation: { number: marathon.continuationsUsed, of: marathon.settings.continuations } } : {}),
      // The context was written into the round's feedback when it started, so a hand-over again carries it too.
      ...(reconciling ? { reconciliation: { context: feedback.slice(1).join("\n\n") } } : {}),
    };
  }

  protected async develop(project: Project, mission: Mission): Promise<StepOutcome> {
    if (isPair(mission)) return this.developInPair(project, mission);
    // A feature whose parts are in: its first round is Kairen opening the feature branch's pull request. A correction round (a conflict, red CI) goes to the developer as for any mission.
    if (mission.feature && mission.corrections === 0) return this.openFeaturePullRequest(project, mission);
    const round = mission.corrections;
    const previous = mission.dispatch;
    const pr = mission.pullRequest;
    const arrived = Boolean(previous && previous.round === round && pr && pr.state === "open" && pr.headSha && pr.headSha !== previous.baseSha);
    // The same round handed over again, after its agent stalled: with the corrections it carried. Moot once its work arrived.
    // A run that never got a machine is handed over again without counting as an attempt of the agent.
    const again =
      !arrived && previous?.mode === "external" && previous.round === round && previous.again
        ? {
            ...previous.again,
            attempt: previous.again.infrastructure ? (previous.attempt ?? 1) : (previous.attempt ?? 1) + 1,
            infrastructureRetries: (previous.infrastructureRetries ?? 0) + (previous.again.infrastructure ? 1 : 0),
          }
        : undefined;
    // An Autopilot mission's first hand-over: one critical question for the owner may come first, checked once.
    if (!previous && round === 0 && isAutopilot(mission) && !mission.launchQuestion) {
      const checked = await this.checkLaunchQuestion(project, mission);
      return checked ? this.develop(project, checked) : "waiting";
    }
    if (!previous || previous.round < round || again) {
      // Hand-overs start together after a sync (corrections, hand-overs again): past the cap, the next ones wait their turn.
      const running = activeHandOvers(await this.store.listMissions(project.id), mission.id, this.clock().getTime());
      if (running >= MAX_CONCURRENT_HAND_OVERS) {
        await this.setWaiting(mission, { reason: "capacity", message: `Waiting for a free developer run: ${running} already running`, relatedMissionIds: [] });
        return "waiting";
      }
      // The runner's machines are shared by every project: past its limit, the hand-over waits here rather than in GitHub's queue.
      const developer = this.agents.resolve(project, "developer");
      const full = developer.ok ? await developer.provider.capacity?.() : undefined;
      if (full) {
        await this.setWaiting(mission, { reason: "capacity", message: full, relatedMissionIds: [] });
        return "waiting";
      }
      const spec = mission.spec!;
      const feedback = again ? await this.handOverFeedback(project, mission, previous!.feedback ?? this.legacyFeedback(mission)) : mission.feedback;
      const activity = again ? `Handing the task over again (attempt ${again.attempt})` : round > 0 ? `Applying corrections (round ${round})` : `Implementing “${mission.title}”`;
      // A part of a split that ships together starts from a feature branch that has the default branch's latest.
      if (!previous && mission.splitFrom && mission.baseBranch) await this.refreshFeatureBranch(project, mission, mission.baseBranch);
      const gate = missionFlagGate(mission, await this.store.listDeliverables(project.id));
      const result = await this.runAgent(project, mission, "developer", activity, (resolved, context) =>
        resolved.provider.develop!(context, {
          mission,
          spec,
          ...(gate ? { flagName: gate.flagName } : {}),
          designSystem: designSystemOf(project),
          branch: mission.branch!,
          feedback,
          issueNumber: mission.issue?.number,
          pullRequest: mission.pullRequest,
          conflict: mission.conflict,
          handOver: again && { attempt: again.attempt, reason: again.reason },
          previousRun: round > 0 ? [...(mission.developerUsage?.reports ?? [])].reverse().find((report) => report.summary)?.summary : undefined,
          ...(mission.launchQuestion?.question && mission.launchQuestion.answer ? { launchAnswer: { question: mission.launchQuestion.question.text, answer: mission.launchQuestion.answer } } : {}),
          ...(mission.marathon ? { marathon: this.marathonInput(mission, feedback) } : {}),
        }),
      );
      if (typeof result === "string") return "waiting";
      const { output, run } = result;
      if (again) await this.abandonDispatchedRuns(mission, again.reason, run.id);
      if (output.mode === "completed") {
        const saved = await this.completeRun(result.mission, run, { summary: output.message }, (current) =>
          this.event(
            {
              ...current,
              dispatch: { round, at: this.now(), mode: "completed", feedback },
              pullRequest: { ...output.pullRequest, validatedSha: current.pullRequest?.validatedSha },
              feedback: [],
              conflict: undefined,
            },
            { type: "pull_request_opened", reason: round > 0 ? `PR #${output.pullRequest.number} updated` : `PR #${output.pullRequest.number} opened` },
          ),
        );
        if (saved) await this.record(project, saved, "developer", `${output.message} — PR #${output.pullRequest.number}`, "success");
      } else {
        const saved = await this.completeRun(result.mission, run, { status: "dispatched", summary: output.message, externalUrl: output.externalUrl, finishedAt: undefined }, (current) => ({
          ...current,
          dispatch: {
            round,
            at: this.now(),
            mode: "external",
            externalUrl: output.externalUrl,
            // A marathon's draft pull request is open from the start: its first run's work arrives when the head moves past the brief's commit.
            baseSha: round > 0 ? current.pullRequest?.headSha : current.marathon?.draft?.headSha,
            attempt: again?.attempt ?? 1,
            ...(again?.infrastructureRetries ? { infrastructureRetries: again.infrastructureRetries } : {}),
            feedback,
            ...(output.runner ? { runner: output.runner } : {}),
          },
          feedback: [],
        }));
        if (saved) await this.record(project, saved, "developer", again ? `${output.message} (hand-over ${again.attempt})` : output.message, "progress");
      }
      return "progressed";
    }

    // Handed to an external agent: its pull request arrives through the GitHub sync.
    if (pr && arrived) {
      const resolving = Boolean(mission.conflict);
      const saved = await this.store.updateMission(
        this.event({ ...mission, conflict: undefined }, { type: "pull_request_opened", reason: resolving ? `Conflict resolution pushed to PR #${pr.number}` : round > 0 ? `Corrections pushed to PR #${pr.number}` : `PR #${pr.number} opened` }),
      );
      await this.finishDispatchedRuns(mission);
      await this.settleStallDecision(mission, `PR #${pr.number} arrived`);
      await this.record(
        project,
        saved,
        "developer",
        resolving ? `Conflict resolution pushed to PR #${pr.number} — revalidating` : round > 0 ? `Corrections pushed to PR #${pr.number}` : `Development completed — PR #${pr.number} opened`,
        "success",
      );
      return "progressed";
    }
    const developer = this.agents.resolve(project, "developer");
    const who = developer.ok ? developer.agent.label : "the developer";
    await this.setWaiting(mission, {
      reason: "developer",
      message: mission.conflict ? `Waiting for ${who} to resolve the conflict with ${mission.conflict.baseBranch}` : round > 0 ? `Waiting for ${who} to push corrections` : `Waiting for ${who} to open a pull request`,
      relatedMissionIds: [],
    });
    return this.superviseDeveloper(project, mission.id);
  }

  /**
   * Before an Autopilot mission's first Developer run, the Product Owner says
   * whether one critical question (budget, priority, deadline or scope) must
   * be settled first. With one, the mission blocks on an autopilot_question
   * decision for the owner to answer or cancel, and undefined is returned;
   * with none (or a Product Owner that cannot tell), the check is recorded
   * and the mission, as saved, is returned to be handed over at once.
   */
  private async checkLaunchQuestion(project: Project, mission: Mission): Promise<Mission | undefined> {
    let output: LaunchQuestionOutput | undefined;
    try {
      const step = await this.plan.step({ scope: `mission:${mission.id}:launch`, ownerId: project.ownerId, projectId: project.id, role: "product_owner", resume: { operation: "mission", args: [mission.id] } });
      output = await step.run(() => this.askLaunchQuestion(project, mission));
    } catch (error) {
      if (!(error instanceof PlanPendingError)) throw error;
      await this.setWaiting(mission, { reason: "plan", message: error.message, relatedMissionIds: [] });
      return undefined;
    }
    const question = output?.question;
    if (!question) {
      return this.mutateMission(mission.id, (current) => (current.launchQuestion ? undefined : { ...withoutPlanWait(current), launchQuestion: { checkedAt: this.now() } }));
    }
    const decision = this.newDecision(project, mission, "autopilot_question", question.text, [
      { id: "answer", label: "Answer and start" },
      { id: "cancel", label: "Cancel mission" },
    ], { allowFreeText: true, context: `Autopilot is about to start Mission #${mission.number}. Answer this ${question.topic} question to start it with your answer, or cancel the mission.` });
    const saved = await this.mutateMission(mission.id, (current) =>
      current.launchQuestion ? undefined : { ...withoutPlanWait(current), launchQuestion: { checkedAt: this.now(), question: { ...question, decisionId: decision.id } } },
    );
    if (saved) await this.blockOnDecision(project, mission.id, decision, "Waiting for your answer before Autopilot starts");
    return undefined;
  }

  /** The Product Owner's pre-launch question, or undefined when it has none to ask or could not tell: a failed check never holds Autopilot back. */
  private async askLaunchQuestion(project: Project, mission: Mission): Promise<LaunchQuestionOutput | undefined> {
    const productOwner = this.agents.resolve(project, "product_owner");
    if (!productOwner.ok || !productOwner.provider.launchQuestion || !mission.spec) return undefined;
    const answers = (await this.store.listDecisions([project.id], { missionId: mission.id }))
      .filter((decision) => decision.status === "resolved" && decision.answer?.text)
      .map((decision) => ({ question: decision.question, answer: decision.answer!.text! }));
    const run: AgentRun = {
      id: this.newId(),
      projectId: project.id,
      missionId: mission.id,
      role: "product_owner",
      agentId: productOwner.agent.id,
      model: productOwner.model,
      status: "running",
      activity: "Checking for a critical question before Autopilot starts",
      startedAt: this.startedAt(),
    };
    await this.store.saveRun(run);
    const meter = this.usageMeter();
    try {
      const output = await productOwner.provider.launchQuestion(
        { project, assignment: productOwner.assignment, model: productOwner.model, github: this.github(project), onUsage: meter.onUsage },
        { mission, spec: mission.spec, answers },
      );
      await this.store.saveRun({ ...run, status: "succeeded", summary: output.question ? `Asks about ${output.question.topic}: ${output.question.text}` : "No critical question", usage: meter.usage(), finishedAt: this.now() });
      return output;
    } catch (error) {
      const message = errorMessage(error);
      this.log("warn", "launch_question_failed", { missionId: mission.id, message });
      await this.store.saveRun({ ...run, status: "failed", error: message, usage: meter.usage(), finishedAt: this.now() });
      return undefined;
    }
  }

  /**
   * A Pair mission in development: nothing is dispatched. The human works
   * from the issue; the sync attaches their pull request (`Closes #n` or the
   * marker, on any branch), and it goes to validation.
   */
  private async developInPair(project: Project, mission: Mission): Promise<StepOutcome> {
    const pr = mission.pullRequest;
    if (!mission.dispatch || mission.dispatch.mode !== "human") {
      await this.mutateMission(mission.id, (current) => (current.status === "in_progress" && isPair(current) ? { ...current, dispatch: { round: current.corrections, at: this.now(), mode: "human" } } : undefined));
      return "progressed";
    }
    if (pr && pr.state === "open" && pr.headSha) {
      const saved = await this.store.updateMission(this.event({ ...mission, conflict: undefined }, { type: "pull_request_opened", reason: `PR #${pr.number} opened` }));
      await this.record(project, saved, "human", `PR #${pr.number} attached to Mission #${saved.number} — Kairen waits for its CI`, "success");
      return "progressed";
    }
    const issue = mission.issue ? `issue #${mission.issue.number}` : "the mission";
    await this.setWaiting(mission, { reason: "developer", message: `Waiting for your pull request: build ${issue} in your Claude Code session`, relatedMissionIds: [] });
    return "waiting";
  }

  /**
   * A feature whose parts are all merged on its feature branch: Kairen opens
   * the pull request that brings the branch to the base branch (`Closes` its
   * issue, its marker), and the sync attaches it like any other. CI validates
   * it: every part was validated already.
   */
  private async openFeaturePullRequest(project: Project, mission: Mission): Promise<StepOutcome> {
    const feature = mission.feature!;
    const pr = mission.pullRequest;
    if (pr && pr.state === "open" && pr.headSha) {
      const saved = await this.store.updateMission(this.event(mission, { type: "pull_request_opened", reason: `PR #${pr.number} brings ${feature.branch} to the base branch` }));
      await this.record(project, saved, "merge", `Feature complete: PR #${pr.number} brings ${feature.branch} to ${baseBranchOf(project, saved)} — Kairen waits for its CI`, "success");
      return "progressed";
    }
    if (mission.dispatch?.mode === "feature") {
      await this.setWaiting(mission, { reason: "developer", message: `Waiting for GitHub to show the pull request of ${feature.branch}`, relatedMissionIds: [] });
      return "waiting";
    }
    const github = this.github(project);
    const base = project.repository?.defaultBranch ?? "main";
    const parts = (await this.store.listMissions(project.id)).filter((other) => feature.parts.includes(other.id) && other.status !== "cancelled");
    if (!github) {
      // Simulation: the feature branch's pull request, as the simulated developer's are.
      const files = [...new Set(parts.flatMap((part) => part.pullRequest?.files ?? []))];
      const saved = await this.store.updateMission(
        this.event(
          {
            ...mission,
            dispatch: { round: 0, at: this.now(), mode: "feature" },
            pullRequest: { number: 1000 + mission.number, url: "", branch: feature.branch, title: mission.title, headSha: `sim-feature-${mission.number}`, state: "open", draft: false, mergeable: true, behind: false, checks: "passing", files, simulated: true },
          },
          { type: "pull_request_opened", reason: `PR opened from ${feature.branch} (simulated)` },
        ),
      );
      await this.record(project, saved, "merge", `Feature complete: ${feature.branch} opened against ${base} (simulated)`, "success");
      return "progressed";
    }
    const body = [
      `Brings the feature branch \`${feature.branch}\` to \`${base}\`: every part of Mission #${mission.number} is merged on it.`,
      parts.map((part) => `- Mission #${part.number}: ${part.title}${part.pullRequest ? ` (#${part.pullRequest.number})` : ""}`).join("\n"),
      mission.issue ? `Closes #${mission.issue.number}` : "",
      missionMarker(mission.id),
    ]
      .filter(Boolean)
      .join("\n\n");
    try {
      await github.createPullRequest({ title: withoutAgentMentions(mission.title), body: withoutAgentMentions(body), head: feature.branch, base });
    } catch (error) {
      // Opened by an earlier pass that did not get to record it: the sync finds it by its marker.
      if (!(error instanceof GitHubError && error.status === 422 && /already exists/i.test(error.message))) {
        await this.blockOnAgentFailure(project, mission, "merge", `GitHub refused to open the pull request of ${feature.branch}: ${errorMessage(error)}`);
        return "waiting";
      }
    }
    await this.mutateMission(mission.id, (current) => (current.status === "in_progress" ? { ...current, dispatch: { round: 0, at: this.now(), mode: "feature" } } : undefined));
    await this.record(project, mission, "merge", `Every part of Mission #${mission.number} is in: pull request opened from ${feature.branch} to ${base}`, "progress");
    // Attached on the next sync, found by its marker.
    await this.syncProject(project, true);
    return "progressed";
  }

  /**
   * A Pair mission with its pull request: CI is its validation, and what
   * fails is the human's to fix in their session — Kairen says so and never
   * sends a correction round. Green CI (or none at all after a while)
   * validates it; the human merges it on GitHub.
   */
  protected async validateInPair(project: Project, mission: Mission): Promise<StepOutcome> {
    const pr = mission.pullRequest!;
    const base = baseBranchOf(project, mission);
    const since = lastEnteredAt(mission, "testing") ?? mission.updatedAt;
    const noChecksYet = pr.checks === "none" && this.clock().getTime() - Date.parse(since) < PAIR_NO_CHECKS_MS;
    if (pr.mergeable === false || pr.checks === "failing" || pr.checks === "pending" || noChecksYet) {
      const message =
        pr.mergeable === false
          ? `PR #${pr.number} conflicts with ${base}: resolve it in your session`
          : pr.checks === "failing"
            ? `CI is failing on PR #${pr.number}: fix it in your session`
            : `Waiting for CI on PR #${pr.number}`;
      await this.setWaiting(mission, { reason: "ci", message, relatedMissionIds: [] });
      return "waiting";
    }
    const saved = await this.mutateMission(mission.id, (current) =>
      canApply(current, "ci_validated") && current.pullRequest?.headSha === pr.headSha
        ? this.event({ ...current, pullRequest: { ...current.pullRequest!, validatedSha: pr.headSha } }, { type: "ci_validated", reason: pr.checks === "passing" ? `CI passed on PR #${pr.number}` : `No CI on PR #${pr.number}` })
        : undefined,
    );
    if (!saved || saved.status !== "ready_to_merge") return "waiting";
    await this.record(project, saved, "kairen", `PR #${pr.number} is ready: ${pr.checks === "passing" ? "CI passed" : "the repository runs no CI on it"} — merge it on GitHub when you are happy with it`, "success");
    return "progressed";
  }

  /**
   * A marathon's run is over and its pull request is there: PROGRESS.md on
   * its branch says whether it is finished. Not yet, with continuations
   * left: another run continues it (the developer merges the base branch in
   * first). A continuation is not a correction round: it widens the
   * correction allowance by one, so it never counts towards the limit.
   * Undefined when the marathon goes on to its validation.
   */
  protected async continueMarathon(project: Project, mission: Mission): Promise<StepOutcome | undefined> {
    const marathon = mission.marathon!;
    const pr = mission.pullRequest!;
    const github = this.github(project);
    const path = marathonPaths(mission.number).progress;
    let progress: string | undefined;
    if (github && !pr.simulated) {
      try {
        progress = (await github.getFile(path, pr.branch))?.content;
      } catch (error) {
        this.log("warn", "marathon_progress_unread", { missionId: mission.id, message: errorMessage(error) });
        await this.setWaiting(mission, { reason: "ci", message: `Could not read ${path} on PR #${pr.number}: ${errorMessage(error)}`, relatedMissionIds: [] });
        return "waiting";
      }
    } else {
      // Without GitHub (simulation) there is no file to read: the run is taken as finished.
      progress = "Status: done";
    }
    if (progressDone(progress)) return undefined;
    const outOfTime = overTimeBudget(marathon, this.now());
    if (marathon.continuationsUsed >= marathon.settings.continuations || outOfTime) {
      if (!marathon.unfinishedNoted) {
        await this.mutateMission(mission.id, (current) => (current.marathon ? { ...current, marathon: { ...current.marathon, unfinishedNoted: true } } : undefined));
        const spent = outOfTime ? `reached its time budget of ${marathon.settings.maxHours} hours` : `used its ${marathon.settings.continuations} continuations`;
        await this.record(project, mission, "kairen", `Marathon #${mission.number} ${spent} and ${path} is not done: it goes to validation as it stands — read what is left in ${path} before merging`, "warning");
      }
      return undefined;
    }
    const number = marathon.continuationsUsed + 1;
    const saved = await this.mutateMission(mission.id, (current) =>
      canApply(current, "marathon_continue") && current.marathon
        ? this.event(
            {
              ...current,
              corrections: current.corrections + 1,
              correctionAllowance: (current.correctionAllowance ?? 0) + 1,
              feedback: [`${MARATHON_CONTINUE} from ${path} (continuation ${number} of ${marathon.settings.continuations}).`],
              marathon: { ...current.marathon, continuationsUsed: number },
            },
            { type: "marathon_continue", reason: `${path} is not done: continuation ${number}` },
          )
        : undefined,
    );
    if (!saved) return "waiting";
    await this.record(project, saved, "kairen", `Marathon #${saved.number} is not done yet: continuation ${number} of ${marathon.settings.continuations} starts on PR #${pr.number}`, "progress");
    return "progressed";
  }

  /**
   * The marathon is done (or out of continuations): its final round, once.
   * The developer is told everything that reached the base branch since the
   * marathon started — the commits and every mission merged meanwhile, with
   * its criteria and files — and fits the marathon to it: base merged in,
   * their behaviour kept, all checks run, PLAN.md and PROGRESS.md removed.
   * Like a continuation, it is not a correction round.
   */
  protected async reconcileMarathon(project: Project, mission: Mission): Promise<StepOutcome> {
    const marathon = mission.marathon!;
    const pr = mission.pullRequest!;
    const base = baseBranchOf(project, mission);
    const start = marathon.start ?? { at: mission.createdAt };
    const github = this.github(project);
    let commits: Array<{ sha: string; message: string }> = [];
    if (github) {
      try {
        commits = (await github.listCommits(base, start.at, 100)).filter((commit) => commit.sha !== start.sha);
      } catch (error) {
        this.log("warn", "marathon_commits_unread", { missionId: mission.id, message: errorMessage(error) });
      }
    }
    const merged = (await this.store.listMissions(project.id))
      .filter((other) => other.id !== mission.id && isIntegrated(other.status))
      .map((other) => ({ other, at: [...other.history].reverse().find((entry) => entry.to === "merged")?.at }))
      .filter((entry): entry is { other: Mission; at: string } => Boolean(entry.at && entry.at >= start.at))
      .sort((a, b) => a.at.localeCompare(b.at))
      .map(({ other }) => ({ number: other.number, title: other.title, summary: other.spec?.summary, acceptanceCriteria: other.spec?.acceptanceCriteria ?? [], files: other.pullRequest?.files ?? [] }));
    const context = reconciliationContext({ baseBranch: base, start, commits, merged });
    const saved = await this.mutateMission(mission.id, (current) =>
      canApply(current, "marathon_reconcile") && current.marathon && !current.marathon.reconciliation
        ? this.event(
            {
              ...current,
              corrections: current.corrections + 1,
              correctionAllowance: (current.correctionAllowance ?? 0) + 1,
              feedback: [`${MARATHON_RECONCILE} with ${base} before it merges.`, context],
              marathon: { ...current.marathon, reconciliation: { at: this.now() } },
            },
            { type: "marathon_reconcile", reason: `Final reconciliation with ${base}` },
          )
        : undefined,
    );
    if (!saved) return "waiting";
    const what = merged.length ? `${merged.length} mission${merged.length === 1 ? "" : "s"} merged meanwhile (${merged.map((entry) => `#${entry.number}`).join(", ")})` : `${commits.length} commit${commits.length === 1 ? "" : "s"} on ${base} since it started`;
    await this.record(project, saved, "kairen", `Marathon #${saved.number} is done: its final round reconciles it with ${base} — ${what} — on PR #${pr.number}`, "progress");
    return "progressed";
  }

  /** Validation by CI alone, for the feature branch's pull request: green (or no CI after a while) moves it to the merge queue. */
  protected async validateOnCi(project: Project, mission: Mission): Promise<StepOutcome> {
    const pr = mission.pullRequest!;
    const since = lastEnteredAt(mission, "testing") ?? mission.updatedAt;
    if (pr.checks === "pending" || (pr.checks === "none" && this.clock().getTime() - Date.parse(since) < PAIR_NO_CHECKS_MS)) {
      await this.setWaiting(mission, { reason: "ci", message: `Waiting for CI on PR #${pr.number}`, relatedMissionIds: [] });
      return "waiting";
    }
    // A marathon's draft becomes a pull request ready for review, so the merge plan takes it.
    const ready = mission.marathon && pr.draft && !pr.simulated ? await this.markMarathonReady(project, mission) : true;
    if (!ready) return "waiting";
    const saved = await this.mutateMission(mission.id, (current) =>
      canApply(current, "ci_validated") && current.pullRequest?.headSha === pr.headSha
        ? this.event(
            { ...current, pullRequest: { ...current.pullRequest!, validatedSha: pr.headSha, ...(current.marathon ? { draft: false } : {}) } },
            { type: "ci_validated", reason: pr.checks === "passing" ? `CI passed on PR #${pr.number}` : `No CI on PR #${pr.number}` },
          )
        : undefined,
    );
    if (!saved || saved.status !== "ready_to_merge") return "waiting";
    const what = saved.marathon ? `Marathon #${saved.number}` : "The whole feature";
    await this.record(project, saved, "merge", `${what} passed CI on PR #${pr.number} — it joins the merge queue`, "success");
    return "progressed";
  }

  /** Marks a marathon's draft pull request ready for review; a refusal waits and says why. */
  private async markMarathonReady(project: Project, mission: Mission): Promise<boolean> {
    const pr = mission.pullRequest!;
    const github = this.github(project);
    if (!github) return true;
    try {
      await github.markReadyForReview(pr.number);
      return true;
    } catch (error) {
      await this.setWaiting(mission, { reason: "ci", message: `Could not mark PR #${pr.number} ready for review: ${errorMessage(error)} — mark it ready on GitHub`, relatedMissionIds: [] });
      return false;
    }
  }

  protected async finishDispatchedRuns(mission: Mission): Promise<void> {
    for (const run of await this.store.listRuns(mission.projectId, { missionId: mission.id })) {
      if (run.status === "dispatched") await this.store.saveRun({ ...run, status: "succeeded", finishedAt: this.now() });
    }
  }

  /** The hand-overs a new one replaces: they ended without a result. */
  private async abandonDispatchedRuns(mission: Mission, reason: string, exceptRunId: string): Promise<void> {
    for (const run of await this.store.listRuns(mission.projectId, { missionId: mission.id })) {
      if (run.status === "dispatched" && run.id !== exceptRunId) await this.store.saveRun({ ...run, status: "failed", error: `${reason} — handed over again`, finishedAt: this.now() });
    }
  }

  /** A round handed over before its corrections were kept with the hand-over: say what the pull request is waiting for. */
  /**
   * What a hand-over of the same round asks for: what that round asked. A CI round
   * describes the checks failing on the head now instead, which says more than when
   * it was written (the end of a job's log, a check that failed since) and nothing
   * of one that passes now; GitHub naming none leaves it as it was.
   */
  private async handOverFeedback(project: Project, mission: Mission, asked: string[]): Promise<string[]> {
    const pr = mission.pullRequest;
    if (!pr || !asked[0]?.startsWith(CI_FEEDBACK)) return asked;
    const failed = await this.failedChecks(project, pr);
    return failed.length ? this.ciFindings(project, mission, pr, failed) : asked;
  }

  private legacyFeedback(mission: Mission): string[] {
    const pr = mission.pullRequest;
    if (!pr || pr.simulated || mission.corrections === 0) return [];
    return [mission.conflict ? conflictFeedback(pr, mission.conflict) : `Finish the corrections requested earlier on PR #${pr.number}.`];
  }
}

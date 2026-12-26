import { createHash } from "node:crypto";
import { errorMessage } from "@/lib/error-message";
import { featureFlagHierarchyEnabled, unblockPlanEnabled } from "@/lib/feature-flags";
import { diagnosisProposal } from "../analyses";
import { autopilotAnswer, autoUnblockActivity, autoUnblockPlanRefusal, autoUnblockRefusal, baseRepairTitle, isAutopilot, isBaseRepair, mergesAutomatically, repairsBaseAutomatically, REVERT_DELAY_MINUTES_DEFAULT, SELF_HEALING_CAP } from "../autopilot";
import { failureLabel } from "../base-red";
import { blockerDossier, type FailedCheck } from "../blocker-dossier";
import { orderedFlagGroups, parseFlagGroupProposal, sameFlagGrouping } from "../domain/flag-groups";
import { developerRunInFlight, isTerminal } from "../domain/mission-machine";
import { byPriorityThenNumber } from "../domain/scheduling";
import { type AutopilotState, type Decision, type Exploration, type ExplorationDiagnosis, type Mission, type MissionStatus, PAUSABLE_STATUSES, type Project } from "../domain/types";
import { blockerDossierQuestion, explorationDiagnosis } from "../explorations";
import { readBranchFlags } from "../feature-flags-admin";
import type { GitHubBranchCiRun, GitHubFailedCheck, GitHubPort, GitHubPullRequestDetail } from "../github/port";
import { PlanPendingError } from "../plan-tasks";
import { RevisionConflictError } from "../store/store";
import { latestUnblockPlan, unblockPlanApplicability } from "../unblock-plan";
import { HumanCommands } from "./commands";
import type { StepOutcome } from "./shared";

const MISSION_STEP_LIMIT = 16;

/** After an automatic merge: how long the base branch may show no check at all before Kairen takes it for a branch without CI. */
const BASE_CI_NONE_MS = 10 * 60_000;

/** The project's delay before reverting a suspension's merge (`revertDelayMinutes`, else 2 hours), in milliseconds. */
export function revertDelayMs(project: Pick<Project, "settings">): number {
  const minutes = project.settings.revertDelayMinutes;
  return (minutes !== undefined && Number.isFinite(minutes) && minutes >= 0 ? minutes : REVERT_DELAY_MINUTES_DEFAULT) * 60_000;
}

/** After an automatic merge: how long Kairen waits for the base branch's CI to finish before it stops watching. */
const BASE_CI_WATCH_MS = 60 * 60_000;

const ADVANCE_ORDER: Record<string, number> = { merged: 0, ready_to_merge: 1, review: 2, testing: 3, in_progress: 4, ready: 5, refining: 6, inbox: 7 };

/** The statuses the advance works on: read from the store alone, so a pass never loads the released history. */
const ADVANCE_STATUSES = Object.keys(ADVANCE_ORDER) as MissionStatus[];

/** What a failed check says of itself, for the blocker dossier: its title, annotations and the tail of its log. */
function summaryOfCheck(check: GitHubFailedCheck): string | undefined {
  const text = [check.title, ...check.annotations, check.log].filter(Boolean).join("\n").trim();
  return text || undefined;
}

/** Moves a project forward by a step, and repairs a base branch that turned red. */
export abstract class Advance extends HumanCommands {
  async advanceMission(missionId: string, maxSteps = MISSION_STEP_LIMIT): Promise<void> {
    for (let step = 0; step < maxSteps; step += 1) {
      const mission = await this.store.getMission(missionId);
      if (!mission) return;
      const project = await this.store.getProject(mission.projectId);
      if (!project || project.status !== "active") return;
      let outcome: StepOutcome;
      try {
        outcome = await this.step(project, mission);
      } catch (error) {
        if (error instanceof RevisionConflictError) continue;
        this.log("error", "step_failed", { missionId, status: mission.status, message: errorMessage(error) });
        throw error;
      }
      if (outcome !== "progressed") return;
    }
  }

  /**
   * The circuit breaker: after an automatic merge, the base branch's CI on
   * that merge decides. Green (or no check within 10 minutes, or still
   * running after an hour): the watch ends and
   * the next automatic merge may go. Red: automatic merges are suspended and
   * the human is asked, once. While suspended, a green completed CI run on
   * the base branch (a fix merged since) resumes them on its own.
   */
  private async checkBaseAfterAutomaticMerge(project: Project): Promise<void> {
    if (project.autopilot?.suspended) return this.whileSuspended(project);
    const watch = project.autopilot?.watch;
    if (!watch) return;
    const github = this.github(project);
    const checks = github ? await github.getChecks(watch.sha) : "passing";
    const elapsed = this.clock().getTime() - Date.parse(watch.at);
    if ((checks === "pending" && elapsed <= BASE_CI_WATCH_MS) || (checks === "none" && elapsed <= BASE_CI_NONE_MS)) return;
    const base = project.repository?.defaultBranch ?? "main";
    if (checks !== "failing") {
      await this.mutateProject(project.id, (current) => (current.autopilot?.watch?.sha === watch.sha ? { ...current, autopilot: { ...current.autopilot, watch: undefined } } : undefined));
      return;
    }
    const reason = `CI failed on ${base} after Kairen merged PR #${watch.prNumber} (Mission #${watch.missionNumber})`;
    const decision = this.newDecision(project, undefined, "autopilot_suspended", `Automatic merges are paused: ${reason}`, [
      { id: "resume", label: "Resume automatic merges" },
      { id: "keep", label: "Keep them paused" },
    ], { context: `Commit ${watch.sha.slice(0, 7)} on ${base}. Fix ${base} (a mission, a revert or a fix of your own), then resume. Until then Kairen merges nothing on its own; you can still merge from the queue.` });
    const failingChecks = await this.failingChecksOnBase(github, base, watch.sha);
    const saved = await this.mutateProject(project.id, (current) =>
      current.autopilot?.watch?.sha === watch.sha && !current.autopilot.suspended
        ? {
            ...current,
            autopilot: { watch: undefined, suspended: { reason, since: this.now(), decisionId: decision.id, missionId: watch.missionId, missionNumber: watch.missionNumber, baseRepairTitle: baseRepairTitle(base), failingChecks, prNumber: watch.prNumber, sha: watch.sha } },
          }
        : undefined,
    );
    if (saved?.autopilot?.suspended?.decisionId !== decision.id) return;
    await this.store.saveDecision(decision);
    await this.record(project, undefined, "kairen", `Automatic merges paused: ${reason}`, "attention");
    if (project.settings.defaultTrack !== "autopilot" || !repairsBaseAutomatically(project)) return;
    // The checks failing on the merge: the base branch's latest completed run when it is that merge, else the merge's own failed checks.
    let failed: GitHubFailedCheck[] = [];
    let url: string | undefined;
    try {
      const run = await github?.getLatestCompletedBranchRun?.(base);
      if (run?.sha === watch.sha) ({ failed, url } = run);
      else failed = (await github?.listFailedChecks?.(watch.sha)) ?? [];
    } catch (error) {
      this.log("warn", "failed_checks_unavailable", { sha: watch.sha, message: errorMessage(error) });
    }
    await this.proposeBaseRepair(saved, { baseBranch: base, sha: watch.sha, url, shared: failed.map(failureLabel) }, `Kairen merged PR #${watch.prNumber} (Mission #${watch.missionNumber}) into ${base} just before CI failed there.`);
  }

  /** The names of the checks failing on the base branch's merge commit (else its latest completed run): what the repair mission has to pass. */
  private async failingChecksOnBase(github: GitHubPort | undefined, base: string, sha: string): Promise<string[]> {
    try {
      const failed = (await github?.listFailedChecks?.(sha)) ?? [];
      const names = failed.length ? failed : ((await github?.getLatestCompletedBranchRun?.(base))?.failed ?? []);
      return [...new Set(names.map((check) => check.name))];
    } catch (error) {
      this.log("warn", "base_failing_checks_unavailable", { message: errorMessage(error) });
      return [];
    }
  }

  /**
   * One pass while automatic merges are suspended: the revert under way is
   * merged once its CI covers the failing checks (and its change handed to a
   * follow-up mission), the suspension lifts once the base branch is green,
   * and while it stays red Kairen reverts the merge that caused it when the
   * repair failed or took too long.
   */
  private async whileSuspended(project: Project): Promise<void> {
    const github = this.github(project);
    if (!project.autopilot?.suspended || !github?.getLatestCompletedBranchRun) return;
    await this.landRevert(project, github);
    const base = project.repository?.defaultBranch ?? "main";
    const run = await github.getLatestCompletedBranchRun(base);
    const current = (await this.store.getProject(project.id)) ?? project;
    if (run && run.failed.length === 0) return this.resumeWhenBaseIsGreen(current, run);
    await this.revertWhenRepairFails(current, github, run);
  }

  /**
   * Opens the pull request reverting the suspension's merge, once: when every
   * base repair opened since the suspension ended without merging, or when
   * the base branch is still red `revertDelayMs` after it. Kairen reverts only
   * a merge its own records show it made; otherwise it asks the human, once.
   */
  private async revertWhenRepairFails(project: Project, github: GitHubPort, run: GitHubBranchCiRun | undefined): Promise<void> {
    const suspended = project.autopilot?.suspended;
    if (!suspended || suspended.revert || suspended.revertRefused) return;
    const base = project.repository?.defaultBranch ?? "main";
    const missions = await this.store.listMissions(project.id);
    const repairs = missions.filter((mission) => isBaseRepair(suspended, mission) && mission.createdAt >= suspended.since);
    const failedRepair = repairs.length > 0 && repairs.every((mission) => isTerminal(mission.status) && mission.pullRequest?.state !== "merged") ? repairs[repairs.length - 1] : undefined;
    const overdue = Boolean(run?.failed.length) && this.clock().getTime() - Date.parse(suspended.since) >= revertDelayMs(project);
    if (!failedRepair && !overdue) return;
    const why = failedRepair ? `the base repair (Mission #${failedRepair.number}) ended without merging` : `${base} is still red ${Math.round(revertDelayMs(project) / 60_000)} minutes after automatic merges were paused`;
    const merged = suspended.missionId ? missions.find((mission) => mission.id === suspended.missionId) : undefined;
    const pr = merged?.pullRequest;
    const kairenMerged = Boolean(suspended.prNumber && suspended.sha && pr && !pr.simulated && pr.number === suspended.prNumber && pr.state === "merged" && pr.mergeSha === suspended.sha);
    if (!kairenMerged) return this.refuseRevert(project, github, suspended, base, why, run);
    if (!github.revertPullRequest || !(await this.selfHealingAllowed(project, "revert"))) return;
    const isThisSuspension = (current: Project) => current.autopilot?.suspended?.decisionId === suspended.decisionId;
    const claimed = await this.mutateProject(project.id, (current) =>
      isThisSuspension(current) && !current.autopilot!.suspended!.revert && !current.autopilot!.suspended!.costLimitReached && (current.autopilot!.suspended!.revertPrCount ?? 0) < SELF_HEALING_CAP
        ? { ...current, autopilot: { ...current.autopilot, suspended: { ...current.autopilot!.suspended!, revert: { requestedAt: this.now() } } } }
        : undefined,
    );
    if (!claimed) return;
    const number = suspended.prNumber!;
    let opened: { number: number; url: string };
    try {
      opened = await github.revertPullRequest(number, {
        title: `Revert PR #${number} (Mission #${merged!.number}): ${base} is red`,
        body: `Kairen merged PR #${number} (Mission #${merged!.number}, commit ${suspended.sha!.slice(0, 7)}) just before CI failed on ${base}, and ${why}.\n\nThis reverts that merge so ${base} goes green again; Kairen merges it once CI passes ${suspended.failingChecks?.length ? suspended.failingChecks.join(", ") : "the checks that failed"}, then opens a mission to land the change again on top of the fixed ${base}.`,
      });
    } catch (error) {
      // Released: the next pass tries again.
      await this.mutateProject(project.id, (current) => (isThisSuspension(current) && !current.autopilot!.suspended!.revert?.prNumber ? { ...current, autopilot: { ...current.autopilot, suspended: { ...current.autopilot!.suspended!, revert: undefined } } } : undefined));
      this.log("warn", "revert_failed", { projectId: project.id, pr: number, message: errorMessage(error) });
      return;
    }
    await this.mutateProject(project.id, (current) =>
      isThisSuspension(current)
        ? {
            ...current,
            autopilot: {
              ...current.autopilot,
              suspended: { ...current.autopilot!.suspended!, revert: { requestedAt: claimed.autopilot!.suspended!.revert!.requestedAt, prNumber: opened.number, url: opened.url }, revertPrCount: (current.autopilot!.suspended!.revertPrCount ?? 0) + 1 },
            },
          }
        : undefined,
    );
    await this.record(project, merged, "kairen", `Opened PR #${opened.number} to revert PR #${number}: ${why}`, "attention", { label: `PR #${opened.number}`, url: opened.url });
  }

  /**
   * The commit to revert is not a merge Kairen made: an attention item for
   * the human instead of a revert, once per suspension, naming the commit and
   * its author as GitHub records them. Kairen still repairs the base branch
   * (within the same guardrails), and never reverts that commit.
   */
  private async refuseRevert(project: Project, github: GitHubPort, suspended: NonNullable<AutopilotState["suspended"]>, base: string, why: string, run: GitHubBranchCiRun | undefined): Promise<void> {
    const sha = suspended.sha ?? run?.sha;
    let author: string | undefined;
    try {
      author = sha ? await github.getCommitAuthor?.(sha) : undefined;
    } catch (error) {
      this.log("warn", "commit_author_unavailable", { sha, message: errorMessage(error) });
    }
    const commit = sha ? `commit ${sha.slice(0, 7)}${author ? ` by ${author}` : ""}` : `the commit that broke ${base}`;
    const decision = this.newDecision(project, undefined, "revert_refused", `${base} is still red, and Kairen will not revert ${commit}: it did not merge it`, [{ id: "ack", label: "I will fix it" }], {
      context: `Automatic merges are paused and ${why}. Kairen only reverts the merges it made itself, and its records do not show it merged ${commit}${sha ? ` (${sha})` : ""}. It may still open a mission to repair ${base}, never a revert. Revert or fix it yourself, then resume automatic merges.`,
    });
    const saved = await this.mutateProject(project.id, (current) =>
      current.autopilot?.suspended?.decisionId === suspended.decisionId && !current.autopilot.suspended.revertRefused
        ? { ...current, autopilot: { ...current.autopilot, suspended: { ...current.autopilot.suspended, revertRefused: { decisionId: decision.id }, ...(sha ? { breakingCommit: { sha, ...(author ? { author } : {}) } } : {}) } } }
        : undefined,
    );
    if (!saved) return;
    await this.store.saveDecision(decision);
    await this.record(project, undefined, "kairen", `${base} is still red: Kairen did not merge ${commit}, so it asks you to revert or fix it`, "attention");
    // Only a repair for a commit Kairen did not merge: opened when none was yet for this suspension.
    if (sha && saved.settings.defaultTrack === "autopilot" && repairsBaseAutomatically(saved) && !saved.autopilot?.suspended?.repairMissionCount) {
      await this.proposeBaseRepair(saved, { baseBranch: base, sha, url: run?.url, shared: (run?.failed ?? []).map(failureLabel) }, `Kairen did not merge ${commit}, which broke ${base}: repair it, Kairen will not revert it.`);
    }
  }

  /** Self-healing stops for the suspension: the cost limit is exceeded. Its decision's reason says so, once. */
  protected async stopSelfHealingOnCostLimit(project: Project, suspended: NonNullable<AutopilotState["suspended"]>, spentUsd: number, limitUsd: number): Promise<void> {
    const why = `the cost limit of $${limitUsd.toFixed(2)} was exceeded ($${spentUsd.toFixed(2)} spent${suspended.missionNumber ? ` on Mission #${suspended.missionNumber} and its repair` : ""})`;
    const reason = `${suspended.reason}; self-healing stopped: ${why}`;
    const saved = await this.mutateProject(project.id, (current) =>
      current.autopilot?.suspended?.decisionId === suspended.decisionId && !current.autopilot.suspended.costLimitReached
        ? { ...current, autopilot: { ...current.autopilot, suspended: { ...current.autopilot.suspended, reason, costLimitReached: { at: this.now(), spentUsd, limitUsd } } } }
        : undefined,
    );
    if (!saved) return;
    const decision = await this.store.getDecision(suspended.decisionId);
    if (decision?.status === "open") {
      await this.store.saveDecision({ ...decision, question: `Automatic merges are paused: ${reason}`, context: `${decision.context ?? ""}\n\nSelf-healing stopped: ${why}. Kairen opens no repair mission or revert PR for this suspension; raise the cost ceiling in the project's settings, or fix ${project.repository?.defaultBranch ?? "main"} yourself.`.trim() });
    }
    await this.record(project, undefined, "kairen", `Self-healing stopped: ${why}. No repair mission or revert PR is opened for this suspension`, "attention");
  }

  /**
   * The revert pull request under way: merged on its own under the base
   * repair's rule (validated by CI on every check that failed on the base
   * branch), then its change goes to a follow-up mission that lands it again
   * on top of the fixed base branch.
   */
  private async landRevert(project: Project, github: GitHubPort): Promise<void> {
    const suspended = project.autopilot?.suspended;
    const revert = suspended?.revert;
    if (!suspended || !revert?.prNumber || revert.followUp) return;
    const link = revert.url ? { label: `PR #${revert.prNumber}`, url: revert.url } : undefined;
    if (!revert.mergedAt) {
      const detail = await github.getPullRequest(revert.prNumber);
      if (detail.state === "closed") return;
      if (detail.state === "open") {
        if (!(await this.revertIsCovered(github, suspended, detail))) return;
        const merged = await github.mergePullRequest(revert.prNumber, { method: "squash", sha: detail.headSha });
        if (!merged.merged) {
          this.log("warn", "revert_merge_refused", { projectId: project.id, pr: revert.prNumber, message: merged.message });
          return;
        }
        await this.record(project, undefined, "merge", `Merged the revert PR #${revert.prNumber}: CI passes the checks that failed on ${project.repository?.defaultBranch ?? "main"}`, "success", link);
      }
      const mergedAt = this.now();
      const saved = await this.mutateProject(project.id, (current) =>
        current.autopilot?.suspended?.decisionId === suspended.decisionId && current.autopilot.suspended.revert?.prNumber === revert.prNumber
          ? { ...current, autopilot: { ...current.autopilot, suspended: { ...current.autopilot.suspended, revert: { ...current.autopilot.suspended.revert!, mergedAt } } } }
          : undefined,
      );
      if (!saved) return;
    }
    await this.reLandReverted(project, suspended, revert);
  }

  /** The base repair's rule, for the revert: mergeable, CI green, and every check that failed on the base branch among those it passed. */
  private async revertIsCovered(github: GitHubPort, suspended: NonNullable<AutopilotState["suspended"]>, detail: GitHubPullRequestDetail): Promise<boolean> {
    const failing = suspended.failingChecks;
    if (!failing?.length || detail.mergeable !== true || !github.listPassingChecks) return false;
    if ((await github.getChecks(detail.headSha)) !== "passing") return false;
    const passed = new Set(await github.listPassingChecks(detail.headSha));
    return failing.every((name) => passed.has(name));
  }

  /** After the revert merged: a follow-up mission lands the reverted change again on top of the fixed base branch, once per suspension. */
  private async reLandReverted(project: Project, suspended: NonNullable<AutopilotState["suspended"]>, revert: NonNullable<NonNullable<AutopilotState["suspended"]>["revert"]>): Promise<void> {
    const original = suspended.missionId ? await this.store.getMission(suspended.missionId) : undefined;
    if (!original) return;
    const base = project.repository?.defaultBranch ?? "main";
    const title = `Re-land Mission #${original.number}: ${original.title}`;
    // A pass cut off between the mission and the record of it: the mission opened then is the follow-up.
    const opened = (await this.store.listMissions(project.id)).find((mission) => mission.title === title && mission.createdAt >= (revert.mergedAt ?? suspended.since));
    const request = `${title}\n\nKairen merged PR #${suspended.prNumber} (Mission #${original.number}), CI failed on ${base}, and PR #${revert.prNumber} reverted it. Land the change of Mission #${original.number} again on top of the fixed ${base}, and keep ${suspended.failingChecks?.length ? suspended.failingChecks.join(", ") : "its CI"} green.\n\nThe original request:\n\n${original.request}`;
    const intake = opened ? undefined : await this.submitRequest(project, request, "autopilot", [], { title, type: original.type }, original.track ?? null);
    const mission = opened ?? (intake?.kind === "mission" ? intake.mission : undefined);
    if (!mission) return;
    const followUp = { missionId: mission.id, missionNumber: mission.number };
    await this.mutateProject(project.id, (current) =>
      current.autopilot?.suspended?.decisionId === suspended.decisionId && current.autopilot.suspended.revert
        ? { ...current, autopilot: { ...current.autopilot, suspended: { ...current.autopilot.suspended, revert: { ...current.autopilot.suspended.revert, followUp } } } }
        : undefined,
    );
    await this.record(project, mission, "kairen", `PR #${revert.prNumber} reverted PR #${suspended.prNumber}: opened Mission #${mission.number} to land Mission #${original.number} again on top of the fixed ${base}`, "info", revert.url ? { label: `PR #${revert.prNumber}`, url: revert.url } : undefined);
  }

  /**
   * Lifts a suspension once the latest completed CI run on the base branch is
   * green: the failure that paused automatic merges is fixed. The open
   * decision is answered "resume" as Autopilot. Unknown or red: still paused.
   */
  private async resumeWhenBaseIsGreen(project: Project, run: GitHubBranchCiRun): Promise<void> {
    const suspended = project.autopilot?.suspended;
    if (!suspended) return;
    const base = project.repository?.defaultBranch ?? "main";
    const saved = await this.mutateProject(project.id, (current) => (current.autopilot?.suspended?.decisionId === suspended.decisionId ? { ...current, autopilot: undefined } : undefined));
    if (!saved) return;
    const decision = await this.store.getDecision(suspended.decisionId);
    if (decision?.status === "open") await this.store.saveDecision({ ...decision, status: "resolved", answer: { optionId: "resume" }, resolvedAt: this.now(), answeredBy: "autopilot" });
    await this.record(project, undefined, "kairen", `Automatic merges resumed: CI is green again on ${base} (${run.sha.slice(0, 7)})`, "info");
  }

  /**
   * Answers the open decisions of Autopilot missions that Autopilot may
   * answer (`autopilotAnswer`), as the human would, and returns the missions
   * that can move on. The rest stay for the human.
   */
  private async answerForAutopilot(project: Project): Promise<string[]> {
    const open = await this.store.listDecisions([project.id], { status: "open" });
    const moved: string[] = [];
    for (const decision of open) {
      if (!decision.missionId) continue;
      const mission = await this.store.getMission(decision.missionId);
      if (!mission || !isAutopilot(mission) || mission.status !== "blocked" || mission.blocker?.decisionId !== decision.id) continue;
      const earlier = (await this.store.listDecisions([project.id], { missionId: mission.id })).filter((other) => other.status === "resolved");
      const answer = autopilotAnswer(decision, earlier, mission);
      if (!answer) {
        // With the unblock-plan flag on, a correction_limit or agent_failure decision gets one diagnosis, applied only when it is safe.
        if (unblockPlanEnabled() && !autoUnblockRefusal(mission, decision) && (await this.autoUnblock(project, mission, decision))) moved.push(mission.id);
        continue;
      }
      try {
        const result = await this.answerDecision(project, decision.id, answer, "autopilot", "autopilot");
        if (result.ok) moved.push(mission.id);
      } catch (error) {
        this.log("warn", "autopilot_answer_failed", { decisionId: decision.id, message: errorMessage(error) });
      }
    }
    return moved;
  }

  /**
   * Kairen's one automatic unblock attempt on an Autopilot mission's decision
   * (`autoUnblockRefusal` let it through): marks the decision first, runs the
   * quick diagnosis (the blocker dossier and the Explorer's plan, never a deep
   * analysis), and applies the plan through `answerDecision`, as the owner's
   * Apply button would, only when `autoUnblockPlanRefusal` allows it and the
   * plan still applies. Otherwise the decision stays open for the owner, the
   * diagnosis and its plan waiting in the exploration. True when answered.
   */
  private async autoUnblock(project: Project, mission: Mission, decision: Decision): Promise<boolean> {
    // The marker comes first: whatever happens next, this decision gets no second automatic attempt.
    await this.store.saveDecision({ ...decision, autoUnblock: { at: this.now() } });
    try {
      const diagnosis = await this.blockerDiagnosis(project, mission, decision);
      const started = await this.explorations.start(project, blockerDossierQuestion(mission, decision), "autopilot", [], diagnosis);
      const marked = await this.store.getDecision(decision.id);
      if (marked?.autoUnblock) await this.store.saveDecision({ ...marked, autoUnblock: { ...marked.autoUnblock, explorationNumber: started.number } });
      const exploration = await this.explorations.answer(project, started.number);
      // On the owner's Claude plan the answer comes later, and `resumeExploration` goes on from there.
      if (exploration.pending) return false;
      return await this.applyDiagnosis(project, mission, decision, exploration);
    } catch (error) {
      this.log("warn", "auto_unblock_failed", { decisionId: decision.id, message: errorMessage(error) });
      return false;
    }
  }

  /** The Explorer's answer is there: it is written, and the automatic unblock that waited for it goes on. */
  protected async resumeExploration(projectId: string, number: number): Promise<void> {
    const project = await this.store.getProject(projectId);
    if (!project) return;
    const exploration = await this.explorations.answer(project, number);
    if (exploration.pending || !exploration.diagnosis || exploration.createdBy !== "autopilot") return;
    const decision = await this.store.getDecision(exploration.diagnosis.decisionId);
    const mission = decision?.missionId ? await this.store.getMission(decision.missionId) : undefined;
    if (decision?.status === "open" && mission && (await this.applyDiagnosis(project, mission, decision, exploration))) await this.advanceMission(mission.id);
  }

  /** Applies the plan of an automatic diagnosis when Kairen may (`autoUnblock`); true when it answered the decision. */
  private async applyDiagnosis(project: Project, mission: Mission, decision: Decision, exploration: Exploration): Promise<boolean> {
    try {
      const plan = latestUnblockPlan(exploration.messages)?.plan;
      const refusal = plan ? autoUnblockPlanRefusal(plan) : "the diagnosis proposed no plan";
      if (!plan || refusal) {
        this.log("info", "auto_unblock_declined", { decisionId: decision.id, reason: refusal });
        return false;
      }
      const current = await this.store.getDecision(decision.id);
      const blocked = current?.missionId ? await this.store.getMission(current.missionId) : undefined;
      const applicability = unblockPlanApplicability(plan, { ...(current ? { decision: current } : {}), ...(blocked ? { mission: blocked } : {}) });
      if (!applicability.ok || applicability.application.kind !== "answer") {
        this.log("info", "auto_unblock_declined", { decisionId: decision.id, reason: applicability.ok ? "nothing to answer" : applicability.reason });
        return false;
      }
      const { optionId, text } = applicability.application;
      const result = await this.answerDecision(project, decision.id, { optionId, ...(text ? { text } : {}) }, "autopilot", "autopilot");
      if (result.ok) await this.record(project, mission, "kairen", autoUnblockActivity(plan, exploration.number), "info");
      return result.ok;
    } catch (error) {
      this.log("warn", "auto_unblock_failed", { decisionId: decision.id, message: errorMessage(error) });
      return false;
    }
  }

  /**
   * The diagnosis a blocked mission's exploration carries: the blocker dossier,
   * with what GitHub has of its pull request (description, files, failed
   * checks) read side by side; each part that cannot be read is left out.
   */
  async blockerDiagnosis(project: Project, mission: Mission, decision: Decision): Promise<ExplorationDiagnosis> {
    const [runs, decisions] = await Promise.all([this.store.listRuns(project.id, { missionId: mission.id }), this.store.listDecisions([project.id], { missionId: mission.id })]);
    const github = this.github(project);
    const pr = mission.pullRequest && !mission.pullRequest.simulated ? mission.pullRequest : undefined;
    const [failedChecks, detail, files] = await Promise.all([
      github?.listFailedChecks && pr?.headSha
        ? github.listFailedChecks(pr.headSha).then(
            (checks): FailedCheck[] =>
              checks.map((check) => ({ name: check.name, conclusion: check.conclusion, ...(check.url ? { url: check.url } : {}), ...(summaryOfCheck(check) ? { summary: summaryOfCheck(check) } : {}) })),
            () => undefined,
          )
        : undefined,
      github && pr ? github.getPullRequest(pr.number).catch(() => undefined) : undefined,
      github && pr ? github.listPullRequestFiles(pr.number).catch(() => undefined) : undefined,
    ]);
    // A part that could not be read is left out; the pull request itself (and its head below) is kept.
    const pullRequest = pr ? { number: pr.number, ...(detail ? { body: detail.body } : {}), ...(files ? { files } : {}) } : undefined;
    const dossier = blockerDossier({ mission, decision, decisions, runs, failedChecks, pullRequest });
    const headSha = detail?.headSha || pr?.headSha;
    const rendered = explorationDiagnosis(
      mission,
      decision,
      dossier,
      pr && headSha ? { number: pr.number, headSha, baseBranch: detail?.baseBranch || mission.baseBranch || project.repository?.defaultBranch || "main" } : undefined,
    );
    // With the flag on, the deep analysis on the pull request's head, offered with the Explorer's first answer.
    const proposal = unblockPlanEnabled() && pr && headSha ? diagnosisProposal({ ...mission, pullRequest: { ...pr, headSha } }, dossier) : undefined;
    return proposal ? { ...rendered, proposal } : rendered;
  }

  /** Sync with GitHub, then advance every active mission and check the release. */
  async advanceProject(projectId: string, options: { forceSync?: boolean } = {}): Promise<void> {
    const project = await this.store.getProject(projectId);
    if (!project || project.status !== "active") return;
    await this.syncProject(project, options.forceSync ?? false);
    try {
      await this.checkBaseAfterAutomaticMerge((await this.store.getProject(projectId)) ?? project);
    } catch (error) {
      this.log("warn", "autopilot_watch_failed", { projectId, message: errorMessage(error) });
    }
    const missions = (await this.store.listMissionsInStatuses(projectId, ADVANCE_STATUSES))
      .sort((a, b) => ADVANCE_ORDER[a.status] - ADVANCE_ORDER[b.status] || byPriorityThenNumber(a, b));
    for (const mission of missions) {
      try {
        await this.advanceMission(mission.id);
      } catch (error) {
        this.log("error", "advance_failed", { missionId: mission.id, message: errorMessage(error) });
      }
    }
    try {
      await this.settleMovedOnStalls(project);
    } catch (error) {
      this.log("warn", "stall_settle_failed", { projectId, message: errorMessage(error) });
    }
    // Autopilot answers what its missions would have asked, and they move on in the same pass.
    for (const missionId of await this.answerForAutopilot(project)) {
      try {
        await this.advanceMission(missionId);
      } catch (error) {
        this.log("error", "advance_failed", { missionId, message: errorMessage(error) });
      }
    }
    // The Coordinator looks at the whole project once its missions have moved.
    const current = (await this.store.getProject(projectId)) ?? project;
    try {
      const coordinated = await this.coordinate(current);
      if (coordinated) {
        // Its new order may put another PR at the head of the queue, which Kairen may merge on its own.
        const latest = (await this.store.getProject(projectId)) ?? current;
        for (const mission of await this.store.listMissions(projectId)) if (mission.status === "ready_to_merge" && mergesAutomatically(latest, mission)) await this.advanceMission(mission.id);
      }
    } catch (error) {
      this.log("error", "coordination_failed", { projectId, message: errorMessage(error) });
    }
    const release = (await this.store.listReleases(projectId)).find((candidate) => candidate.status !== "released");
    try {
      if (release) await this.checkReleaseReady((await this.store.getProject(projectId)) ?? current, release);
    } catch (error) {
      // The release is ready once its notes are written, on the owner's Claude plan.
      if (!(error instanceof PlanPendingError)) throw error;
    }
    // Last, once the missions have moved: the cost analyses a merge left unfinished.
    try {
      await this.reconcileRecommendations(projectId);
    } catch (error) {
      this.log("warn", "recommendations_reconcile_failed", { projectId, message: errorMessage(error) });
    }
    // And the documentation reviews an approved release left unfinished.
    try {
      await this.reconcileDocumentation(projectId);
    } catch (error) {
      this.log("warn", "documentation_reconcile_failed", { projectId, message: errorMessage(error) });
    }
    // Finally the deliverables, from the missions as this pass left them.
    try {
      await this.refreshDeliverables(projectId);
    } catch (error) {
      this.log("warn", "deliverables_refresh_failed", { projectId, message: errorMessage(error) });
    }
    try {
      await this.proposeFlagGroupings(projectId);
    } catch (error) {
      if (!(error instanceof PlanPendingError)) this.log("warn", "flag_grouping_proposal_failed", { projectId, message: errorMessage(error) });
    }
  }

  /**
   * Asks a language-model Release Manager for a grouping of the flags the
   * default branch declares, once per set of flags (`flagGroupsReviewedFor`)
   * and only while no proposal waits for the owner. A proposal the strict
   * parser rejects, or one that is the current grouping, is not kept; a kept
   * one is stored as `flagGroupProposal` for the Flags page's Accept or
   * Dismiss, never applied. On Kairen's rules, in the simulation, or without
   * a repository, nothing is read and no model is called; nor while the
   * `feature-flag-hierarchy` flag is off.
   */
  async proposeFlagGroupings(projectId: string): Promise<void> {
    if (!featureFlagHierarchyEnabled()) return;
    const project = await this.store.getProject(projectId);
    if (!project?.repository || project.flagGroupProposal) return;
    const resolution = this.agents.resolve(project, "release_manager");
    if (!resolution.ok || resolution.agent.provider === "kairen" || !resolution.provider.proposeFlagGroupings) return;
    const github = this.github(project);
    if (!github) return;
    const flags = await readBranchFlags(github, project.repository.defaultBranch);
    const names = flags.map((flag) => flag.name).sort();
    if (names.length < 2 || names.join("\n") === (project.flagGroupsReviewedFor ?? []).join("\n")) return;
    const groups = orderedFlagGroups(project.flagGroups);
    const deliverables = await this.store.listDeliverables(projectId);
    const known = createHash("sha256").update(names.join("\n")).digest("hex").slice(0, 16);
    const step = await this.projectStep(project, `flag-groups:${projectId}:${known}`, "release_manager");
    const output = await step.run(() => resolution.provider.proposeFlagGroupings!(
      { project, assignment: resolution.assignment, model: resolution.model, github },
      {
        flags: flags.map((flag) => {
          const deliverable = deliverables.find((candidate) => candidate.releaseFlag === flag.name)?.name;
          return { name: flag.name, ...(flag.description ? { description: flag.description } : {}), ...(deliverable ? { deliverable } : {}) };
        }),
        groups: groups.map((group) => ({ name: group.name, flags: group.flags })),
      },
    ));
    const parsed = parseFlagGroupProposal(output, new Set(names));
    if (!parsed.ok) this.log("warn", "flag_grouping_proposal_rejected", { projectId, reason: parsed.reason });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await this.store.getProject(projectId);
      if (!current || current.flagGroupProposal) return;
      const keep = parsed.ok && !sameFlagGrouping(orderedFlagGroups(current.flagGroups), parsed.groups);
      try {
        await this.store.updateProject({
          ...current,
          flagGroupsReviewedFor: names,
          ...(keep ? { flagGroupProposal: { groups: parsed.groups, rationale: parsed.rationale, proposedAt: this.now() } } : {}),
          updatedAt: this.now(),
        });
        return;
      } catch (error) {
        if (!(error instanceof RevisionConflictError)) throw error;
      }
    }
  }

  private async step(project: Project, mission: Mission): Promise<StepOutcome> {
    // Paused by the owner: nothing starts or is handed over until the Product Owner approves the edited description.
    // A developer round already handed over is still followed, so its work is picked up when it arrives.
    // Merged on GitHub meanwhile: the pause no longer holds it back.
    if (mission.pause && PAUSABLE_STATUSES.includes(mission.status) && !developerRunInFlight(mission)) return "done";
    switch (mission.status) {
      case "inbox":
        await this.store.updateMission(this.event(mission, { type: "start_refinement", reason: "Handed to the Product Owner" }));
        return "progressed";
      case "refining":
        return this.refine(project, mission);
      case "ready":
        return this.schedule(project, mission);
      case "in_progress":
        return this.develop(project, mission);
      case "testing":
        return this.validate(project, mission);
      case "review":
        return this.review(project, mission);
      case "ready_to_merge":
        return this.awaitMerge(project, mission);
      case "merged":
        return this.includeInRelease(project, mission);
      default:
        return "done";
    }
  }
}

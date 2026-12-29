import { errorMessage } from "@/lib/error-message";
import { DEFAULT_DEVELOPER_MODEL, MODEL_ID_PATTERN, roleDisplayName } from "../agents/catalog";
import type { QaOutput, ReviewOutput, ValidationInput } from "../agents/contracts";
import type { ResolvedAgent } from "../agents/runtime";
import { runArticles } from "../agents/seat-instructions";
import type { AnalysisReport } from "../analyses";
import { baseRepairTitle, isPair, repairsBaseAutomatically, SELF_HEALING_CAP } from "../autopilot";
import { classifyCiFailures, failureLabel, onlyBaseFailures, withoutBaseRedFindings, withoutStaleCiFindings } from "../base-red";
import { type DiffFile, findHardcodedColors, type HardcodedColor, hardcodedColorRemarks } from "../design-colors";
import { designSystemPathOf } from "../design-system";
import { canApply, isIntegrated, isTerminal } from "../domain/mission-machine";
import { overlappingAreas } from "../domain/scheduling";
import type { AgentRun, BaseRedRecord, CorrectionHistoryEntry, Decision, MergeConflictRecord, Mission, PendingVerdict, Project, PullRequestRef } from "../domain/types";
import { diffTouchesFlagRegistry, FEATURE_FLAGS_FILE, featureFlagPath, type FeatureFlagProblem, featureFlagRemark, findFeatureFlagProblem, findHeadFeatureFlagProblem, type HeadFlagFile, missionFlagGate, UNREADABLE_AT_HEAD, unverifiedFeatureFlag } from "../feature-flag-check";
import { type GitHubBranchCiRun, GitHubError, type GitHubFailedCheck, type GitHubPort, renderDiff, withoutAgentMentions } from "../github/port";
import { type AnalysisRunnerInputs, runnerBilling, runnerDispatchRefusal, runnerReadiness } from "../github/runner";
import { LIVE_QA_MAX_BUDGET_USD, LIVE_QA_MAX_TURNS, parseVerdictReport, VERDICT_MAX_BUDGET_USD, VERDICT_MAX_TURNS, VERDICT_WINDOW_MS, verdictBrief, verdictDispatchId, type VerdictRole, verdictRunning, verdictUrl } from "../remote-verdict";
import { progressToken, progressTokenMatches } from "../runner-progress";
import { RevisionConflictError } from "../store/store";
import { manualMergeNote } from "../unblock-plan";
import { MAX_MISSION_SCREENSHOTS, MAX_SCREENSHOT_BYTES, MAX_SCREENSHOTS, screenshotType, validScreenshotName } from "../verdict-screenshots";
import { runnerTokenUsage } from "../usage";
import { baseBranchOf, type CommandResult, conflictFeedback, dispatchReport, type IntakeResult, lastEnteredAt, numbers, type StepOutcome } from "./shared";
import { DeveloperSupervision } from "./supervision";

/**
 * The `## Correction round N` section of a pull request description: the text after its
 * heading, up to the next `## ` heading or the end of the body, trimmed. Undefined when
 * the body has no such section or it is empty.
 */
export function correctionRoundSection(body: string, round: number): string | undefined {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((line) => line.trim() === `## Correction round ${round}`);
  if (start < 0) return undefined;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  const section = (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
  return section || undefined;
}

/** How many correction rounds a mission's correctionHistory keeps. */
export const CORRECTION_HISTORY_CAP = 5;

const CORRECTION_EVENT ={ qa: "qa_failed", ci: "ci_failed", review: "changes_requested", conflict: "merge_conflict" } as const;

/**
 * What the developer was last sent back to fix, for QA and review to check
 * rather than start over: undefined before the first correction round.
 */
function correctionAsked(mission: Mission, report?: string): NonNullable<ValidationInput["correction"]> | undefined {
  if (mission.corrections === 0) return undefined;
  const answer = mission.dispatch?.answer;
  return { round: mission.corrections, asked: mission.dispatch?.feedback ?? [], ...(answer ? { answer } : {}), ...(report ? { report } : {}) };
}

/**
 * The developer's answer to a correction it changed nothing for, as the person deciding
 * after the last round reads it beside the findings that still stand: either may be wrong.
 */
function contestedContext(mission: Mission): string {
  const answer = mission.dispatch?.answer;
  if (!answer) return "";
  return `The developer changed nothing in round ${mission.corrections} and answered:\n${answer
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")}\n\nQA and review saw that answer and kept their findings.`;
}

/** Findings compared round to round: trimmed, lowercased, whitespace collapsed, sorted, duplicates dropped. */
function normaliseFindings(findings: readonly string[]): string[] {
  return [...new Set(findings.map((finding) => finding.trim().replace(/\s+/g, " ").toLowerCase()).filter(Boolean))].sort();
}

/** The longest developer answer a correctionHistory entry keeps, in characters: a longer one is cut there and ends with DEVELOPER_ANSWER_TRUNCATED. */
export const DEVELOPER_ANSWER_MAX_CHARS = 2000;

export const DEVELOPER_ANSWER_TRUNCATED = "\n[… truncated by Kairen]";

/** A developer answer as a correctionHistory entry keeps it: at most DEVELOPER_ANSWER_MAX_CHARS characters, then the truncation marker. */
export function boundedDeveloperAnswer(text: string): string {
  return text.length > DEVELOPER_ANSWER_MAX_CHARS ? `${text.slice(0, DEVELOPER_ANSWER_MAX_CHARS)}${DEVELOPER_ANSWER_TRUNCATED}` : text;
}

/** The developer's answer and report for the round under way, as one bounded text; undefined when it gave neither. */
function developerAnswer(correction: ValidationInput["correction"]): string | undefined {
  const text = [correction?.answer, correction?.report]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join("\n\n");
  return text ? boundedDeveloperAnswer(text) : undefined;
}

/** The history with the developer's answer for the round under way set on the entry it answers: the last one, whose findings the round was sent back with. */
function withDeveloperAnswer(history: readonly CorrectionHistoryEntry[], correction: ValidationInput["correction"]): CorrectionHistoryEntry[] {
  const answer = developerAnswer(correction);
  if (!answer || history.length === 0) return [...history];
  return [...history.slice(0, -1), { ...history[history.length - 1], answer }];
}

/** The request of the mission that repairs a red base branch: its title, then the context the red run gave. */
function baseRepairRequest(baseBranch: string, context: string): string {
  return `${baseRepairTitle(baseBranch)}\n\n${baseBranch} is red, and it must go green again.\n\n${context}\n\nFix the cause on ${baseBranch}, in the application or in the tests, without touching unrelated code.`.trim();
}

/** What a base repair is opened from: the red base branch, its red commit (and run page when known) and the checks failing on it. */
type BaseRepairInput = Pick<BaseRedRecord, "baseBranch" | "sha" | "shared"> & { url?: string };

/** The findings of earlier rounds the developer answered, with its answer, for QA and review to weigh. */
function disputedFindings(history: readonly CorrectionHistoryEntry[]): NonNullable<ValidationInput["disputed"]> {
  return history.flatMap((entry) => (entry.answer && entry.findings.length ? [{ findings: entry.findings, answer: entry.answer }] : []));
}

/**
 * The current findings that, normalised as normaliseFindings does, equal a
 * finding of an earlier round whose entry carries the developer's answer,
 * each with the latest such answer: review raising them again without
 * weighing the answer is the loop Kairen stops instead of running.
 */
export function reappearedDisputedFindings(earlier: readonly CorrectionHistoryEntry[], findings: readonly string[]): { finding: string; answer: string }[] {
  const seen = new Set<string>();
  const reappeared: { finding: string; answer: string }[] = [];
  for (const finding of findings) {
    const [normalised] = normaliseFindings([finding]);
    if (!normalised || seen.has(normalised)) continue;
    seen.add(normalised);
    const entry = [...earlier].reverse().find((round) => round.answer && normaliseFindings(round.findings).includes(normalised));
    if (entry?.answer) reappeared.push({ finding, answer: entry.answer });
  }
  return reappeared;
}

/**
 * A sterile round: the developer changed nothing on the pull request (it answered the corrections, or the
 * head SHA is the one the previous round was sent back on) and QA or review returned the same findings.
 */
function isSterileRound(current: Mission, normalised: readonly string[]): boolean {
  const previous = current.lastCorrection;
  if (!previous || previous.findings.length === 0 || previous.findings.length !== normalised.length) return false;
  if (previous.findings.some((finding, index) => finding !== normalised[index])) return false;
  const sha = current.pullRequest?.headSha;
  if (sha && previous.headSha && sha !== previous.headSha) return false;
  if (sha && previous.headSha) return true;
  // No SHA to compare: the last time the developer handed the pull request back decides.
  const handedBack = [...current.history].reverse().find((change) => /changed nothing .* and answered the corrections|updated$|Corrections pushed|Conflict resolution pushed/.test(change.reason));
  return Boolean(handedBack && /answered the corrections/.test(handedBack.reason));
}

/** Consecutive correction rounds, the current one included, that share no finding with the one before: when the review drifts this far, Kairen stops and asks. */
export const REVIEW_DRIFT_ROUNDS = 3;

/**
 * Whether a finding cites one of the mission's acceptance criteria by its
 * number, as QA and review are asked to (`[AC2] …`): `AC2`, `AC 2` or
 * `criterion 2`, for a criterion that exists.
 */
export function citesAcceptanceCriterion(finding: string, criteria: number): boolean {
  for (const match of finding.matchAll(/\b(?:AC|criterion|crit[eè]re)\s*#?\s*(\d+)\b/gi)) {
    const index = Number(match[1]);
    if (index >= 1 && index <= criteria) return true;
  }
  return false;
}

/**
 * A correction round QA or review asks for on a pull request whose CI is
 * green, without any finding citing an acceptance criterion: once the first
 * round is spent, such a round is the loop that keeps a mergeable pull
 * request away from the merge queue, so the human decides instead.
 */
function isUncitedRound(current: Mission, findings: readonly string[]): boolean {
  if (current.corrections < 1 || current.pullRequest?.checks !== "passing") return false;
  const criteria = current.spec?.acceptanceCriteria.length ?? 0;
  return !findings.some((finding) => citesAcceptanceCriterion(finding, criteria));
}

/**
 * A drifting review: over the last `REVIEW_DRIFT_ROUNDS` rounds the developer
 * changed the pull request every time (a new head SHA each round) and QA or
 * review came back each time with findings none of which it had raised the
 * round before. Each round then fixes the last one's findings only to meet
 * new ones, often about the code those fixes introduced: left alone, the
 * loop runs to the correction limit for nothing.
 */
function isDriftingReview(history: readonly { findings: readonly string[]; headSha?: string }[]): boolean {
  const rounds = history.slice(-REVIEW_DRIFT_ROUNDS);
  if (rounds.length < REVIEW_DRIFT_ROUNDS) return false;
  return rounds.every((round, index) => {
    if (round.findings.length === 0) return false;
    if (index === 0) return true;
    const previous = rounds[index - 1];
    if (!round.headSha || !previous.headSha || round.headSha === previous.headSha) return false;
    return round.findings.every((finding) => !previous.findings.includes(finding));
  });
}

/** QA and code review of a pull request, and the corrections they ask for. */
export abstract class Validation extends DeveloperSupervision {
  /**
   * QA or Code Review when the seat is Claude Code: undefined when it is not
   * (the API seat runs as usual); "waiting" while the verdict runs on
   * Kairen's runner, or once the mission is blocked on why it cannot; the
   * verdict, as `runAgent` returns one, once the runner has reported it.
   * A verdict about an older head of the pull request is dropped and asked
   * again.
   */
  private async remoteVerdict<T extends QaOutput | ReviewOutput>(
    project: Project,
    mission: Mission,
    role: VerdictRole,
    pr: PullRequestRef,
    input: ValidationInput,
  ): Promise<{ mission: Mission; run: AgentRun; output: T; resolved: ResolvedAgent; live?: { dispatchId: string } } | "waiting" | undefined> {
    const resolution = this.agents.resolve(project, role);
    const pending = mission.pendingVerdict?.role === role ? mission.pendingVerdict : undefined;
    if (!resolution.ok || resolution.agent.provider !== "claude_code") {
      if (pending) await this.dropPendingVerdict(project, mission, pending, "The seat no longer runs on Claude Code");
      return undefined;
    }
    const label = roleDisplayName(role);
    const run = (current: PendingVerdict): AgentRun => ({
      id: current.runId,
      projectId: project.id,
      missionId: mission.id,
      role,
      agentId: resolution.agent.id,
      model: resolution.model,
      status: "dispatched",
      activity: `${role === "qa" ? "Validating" : "Reviewing"} PR #${pr.number} on Claude Code`,
      startedAt: current.startedAt,
      ...(current.usage ? { usage: current.usage } : {}),
      ...(current.articles ? { articles: current.articles } : {}),
    });
    if (pending && pending.headSha !== pr.headSha) {
      const dropped = await this.dropPendingVerdict(project, mission, pending, `PR #${pr.number} has a new head`);
      return dropped ? this.dispatchVerdict(project, dropped, role, pr, input, resolution) : "waiting";
    }
    if (pending?.output) {
      let claimed: Mission;
      try {
        claimed = await this.store.updateMission({ ...mission, pendingVerdict: undefined, waiting: undefined, activeRun: { runId: pending.runId, role, startedAt: pending.startedAt } });
      } catch (error) {
        if (error instanceof RevisionConflictError) return "waiting";
        throw error;
      }
      return { mission: claimed, run: run(pending), output: pending.output as T, resolved: resolution, ...(pending.live ? { live: { dispatchId: pending.dispatchId } } : {}) };
    }
    if (pending && (pending.failure || !verdictRunning(pending, this.now()))) {
      const reason = pending.failure ?? `Kairen's runner did not report the verdict within ${VERDICT_WINDOW_MS / 3_600_000} hours: the run did not start, or stopped before its report (its page on the runner repository's Actions tab says why).`;
      const dropped = await this.dropPendingVerdict(project, mission, pending, reason, pending.runUrl);
      if (dropped) await this.blockOnAgentFailure(project, dropped, role, `Claude Code: ${reason}`);
      return "waiting";
    }
    if (pending) {
      await this.setWaiting(mission, { reason: "verdict", message: `${label} on Claude Code is reading PR #${pr.number}`, relatedMissionIds: [] });
      return "waiting";
    }
    return this.dispatchVerdict(project, mission, role, pr, input, resolution);
  }

  /** Starts QA or Code Review on Claude Code: the run's task stored on the mission, then the runner's dispatch. */
  private async dispatchVerdict(project: Project, mission: Mission, role: VerdictRole, pr: PullRequestRef, input: ValidationInput, resolution: ResolvedAgent): Promise<"waiting"> {
    const label = roleDisplayName(role);
    const runner = this.analysisRunner;
    const repository = project.repository;
    const refuse = async (reason: string) => {
      await this.blockOnAgentFailure(project, mission, role, `Claude Code: ${reason}`);
      return "waiting" as const;
    };
    if (!runner) return refuse(`${label} on Claude Code runs on Kairen's runner, which this deployment does not have (set it up as for the deep analyses, or seat ${label} on Claude or OpenAI)`);
    if (!repository || !pr.headSha) return refuse(`${label} on Claude Code reads the pull request's head on GitHub: PR #${pr.number} has none Kairen knows`);
    if (await this.blockOnCostLimit(project, mission)) return "waiting";
    const live = role === "qa" && project.settings.qaOpensApp === true;
    const setup = await runnerReadiness(runner, "analyses");
    if (setup.status === "blocked") return refuse(setup.message);
    const model = resolution.model && MODEL_ID_PATTERN.test(resolution.model) ? resolution.model : DEFAULT_DEVELOPER_MODEL;
    const base = baseBranchOf(project, mission);
    const token = progressToken();
    const pending: PendingVerdict = {
      role,
      runId: this.newId(),
      dispatchId: verdictDispatchId(role, mission.number),
      tokenHash: token.hash,
      headSha: pr.headSha,
      startedAt: this.now(),
      brief: verdictBrief(role, input, base, resolution.assignment, live),
      ...(live ? { live } : {}),
      ...runArticles(resolution.assignment),
    };
    let claimed: Mission;
    try {
      claimed = await this.store.updateMission({ ...mission, pendingVerdict: pending, waiting: { reason: "verdict", message: `${label} on Claude Code is reading PR #${pr.number}`, relatedMissionIds: [] } });
    } catch (error) {
      if (error instanceof RevisionConflictError) return "waiting";
      throw error;
    }
    const run: AgentRun = {
      id: pending.runId,
      projectId: project.id,
      missionId: mission.id,
      role,
      agentId: resolution.agent.id,
      model,
      status: "dispatched",
      activity: `${role === "qa" ? "Validating" : "Reviewing"} PR #${pr.number} on Claude Code`,
      startedAt: pending.startedAt,
      ...(pending.articles ? { articles: pending.articles } : {}),
    };
    await this.store.saveRun(run);
    const inputs: AnalysisRunnerInputs = {
      dispatch_id: pending.dispatchId,
      repository: `${repository.owner}/${repository.name}`,
      base,
      exploration_id: mission.id,
      pull_request: String(pr.number),
      head_sha: pr.headSha,
      analysis_url: verdictUrl(runner.analysisUrl),
      model,
      progress_url: "",
      progress_token: token.token,
      billing: runnerBilling(runner, project),
      max_turns: String(live ? LIVE_QA_MAX_TURNS : VERDICT_MAX_TURNS),
      max_budget: String(live ? LIVE_QA_MAX_BUDGET_USD : VERDICT_MAX_BUDGET_USD),
      ...(live ? { live: "true" as const } : {}),
    };
    try {
      await runner.github.dispatchWorkflow(runner.config.workflow, runner.config.ref, inputs);
    } catch (error) {
      const reason = (error instanceof GitHubError ? runnerDispatchRefusal(runner.config, error) : undefined) ?? errorMessage(error);
      await this.store.saveRun({ ...run, status: "failed", error: reason, finishedAt: this.now() });
      const cleared = await this.mutateMission(mission.id, (current) => (current.pendingVerdict?.dispatchId === pending.dispatchId ? { ...current, pendingVerdict: undefined, waiting: undefined } : undefined));
      await this.blockOnAgentFailure(project, cleared ?? claimed, role, `Claude Code: Kairen could not start the run: ${reason}`);
      return "waiting";
    }
    await this.record(project, claimed, role, `${label} started on Claude Code (Kairen's runner, ${runnerBilling(runner, project)} billing) for PR #${pr.number}`, "info");
    return "waiting";
  }

  /** Forgets a pending verdict, its run failed with `reason`; the mission as saved, or undefined when it changed meanwhile. */
  private async dropPendingVerdict(project: Project, mission: Mission, pending: PendingVerdict, reason: string, runUrl?: string): Promise<Mission | undefined> {
    const saved = await this.mutateMission(mission.id, (current) => (current.pendingVerdict?.dispatchId === pending.dispatchId ? { ...current, pendingVerdict: undefined, waiting: undefined } : undefined));
    if (!saved || saved.pendingVerdict) return undefined;
    await this.store.saveRun({
      id: pending.runId,
      projectId: project.id,
      missionId: mission.id,
      role: pending.role,
      agentId: "claude-code",
      status: "failed",
      activity: `${roleDisplayName(pending.role)} on Claude Code`,
      startedAt: pending.startedAt,
      finishedAt: this.now(),
      error: runUrl ? `${reason} (${runUrl})` : reason,
      ...(pending.usage ? { usage: pending.usage } : {}),
      ...(pending.articles ? { articles: pending.articles } : {}),
    });
    return saved;
  }

  /** The task the runner fetches for a verdict (`GET /api/runner/verdict`). */
  async verdictTask(token: string | undefined, missionId: string, dispatchId: string): Promise<{ outcome: "unauthorized" | "gone" } | { outcome: "ok"; brief: string }> {
    const pending = (await this.store.getMission(missionId))?.pendingVerdict;
    if (!pending || pending.dispatchId !== dispatchId) return { outcome: "gone" };
    if (!token || !progressTokenMatches(token, pending.tokenHash)) return { outcome: "unauthorized" };
    if (!verdictRunning(pending, this.now())) return { outcome: "gone" };
    return { outcome: "ok", brief: pending.brief };
  }

  /**
   * The verdict the runner posts (`POST /api/runner/verdict`), or why there
   * is none: kept on the mission, with what the run cost, for its next pass
   * to apply. Once only.
   */
  async recordVerdictReport(token: string | undefined, report: AnalysisReport): Promise<"accepted" | "unauthorized" | "gone"> {
    const mission = await this.store.getMission(report.explorationId);
    const pending = mission?.pendingVerdict;
    if (!mission || !pending || pending.dispatchId !== report.dispatchId) return "gone";
    if (!token || !progressTokenMatches(token, pending.tokenHash)) return "unauthorized";
    if (!verdictRunning(pending, this.now())) return "gone";
    const usage = runnerTokenUsage(report.usage, this.prices);
    let result: Pick<PendingVerdict, "output" | "failure">;
    if (report.outcome === "succeeded" && report.report) {
      try {
        result = { output: parseVerdictReport(pending.role, report.report) as unknown as Record<string, unknown> };
      } catch (error) {
        result = { failure: `its report holds no usable verdict (${errorMessage(error)})` };
      }
    } else {
      result = { failure: report.reason ?? "the runner gave no reason" };
    }
    const saved = await this.mutateMission(mission.id, (current) =>
      current.pendingVerdict?.dispatchId === pending.dispatchId && verdictRunning(current.pendingVerdict, this.now())
        ? { ...current, pendingVerdict: { ...current.pendingVerdict, ...result, ...(usage ? { usage } : {}), ...(report.runUrl ? { runUrl: report.runUrl } : {}) } }
        : undefined,
    );
    if (!saved?.pendingVerdict || saved.pendingVerdict.dispatchId !== pending.dispatchId || (!saved.pendingVerdict.output && !saved.pendingVerdict.failure)) return "gone";
    return "accepted";
  }

  /**
   * A screenshot QA took of the application, posted by the runner before the
   * verdict (`POST /api/runner/verdict/screenshots`). `store` puts the image
   * away, once the dispatch and the image are checked.
   */
  async recordVerdictScreenshot(
    token: string | undefined,
    shot: { missionId: string; dispatchId: string; name: string; bytes: Uint8Array },
    store: (name: string, bytes: Uint8Array, contentType: string) => Promise<string>,
  ): Promise<"accepted" | "invalid" | "unauthorized" | "gone"> {
    const mission = await this.store.getMission(shot.missionId);
    const pending = mission?.pendingVerdict;
    if (!mission || !pending || pending.dispatchId !== shot.dispatchId) return "gone";
    if (!token || !progressTokenMatches(token, pending.tokenHash)) return "unauthorized";
    if (!pending.live || !verdictRunning(pending, this.now())) return "gone";
    const contentType = screenshotType(shot.bytes);
    if (!contentType || !validScreenshotName(shot.name) || shot.bytes.length > MAX_SCREENSHOT_BYTES) return "invalid";
    const room = (current: Mission) => {
      const kept = current.qaScreenshots ?? [];
      const own = kept.filter((entry) => entry.dispatchId === shot.dispatchId);
      return kept.length < MAX_MISSION_SCREENSHOTS && own.length < MAX_SCREENSHOTS && !own.some((entry) => entry.name === shot.name);
    };
    if (!room(mission)) return "invalid";
    const url = await store(shot.name, shot.bytes, contentType);
    const saved = await this.mutateMission(mission.id, (current) =>
      current.pendingVerdict?.dispatchId === shot.dispatchId && room(current)
        ? { ...current, qaScreenshots: [...(current.qaScreenshots ?? []), { dispatchId: shot.dispatchId, url, name: shot.name, contentType, size: shot.bytes.length }] }
        : undefined,
    );
    return saved?.qaScreenshots?.some((entry) => entry.url === url) ? "accepted" : "gone";
  }

  private async diffFor(project: Project, pr: PullRequestRef): Promise<string> {
    return (await this.diffAndColors(project, pr)).diff;
  }

  /** The PR diff for a model, and the hardcoded colors its added lines carry (found on the whole diff, not on what the model is shown). */
  private async diffAndColors(project: Project, pr: PullRequestRef, mission?: Mission): Promise<{ diff: string; hardcodedColors: HardcodedColor[]; flagProblem?: FeatureFlagProblem }> {
    if (pr.simulated) return { diff: "", hardcodedColors: [] };
    const github = this.github(project);
    if (!github) return { diff: "", hardcodedColors: [] };
    // A breaking mission, or one of a deliverable with a release flag, must register its flag disabled.
    const gate = mission ? missionFlagGate(mission, await this.store.listDeliverables(project.id)) : undefined;
    try {
      const files = await github.listPullRequestFiles(pr.number);
      const flagProblem = gate ? await this.featureFlagProblem(github, pr, files, gate) : undefined;
      return { diff: renderDiff(files), hardcodedColors: findHardcodedColors(files, designSystemPathOf(project)), ...(flagProblem ? { flagProblem } : {}) };
    } catch (error) {
      this.log("warn", "diff_failed", { pr: pr.number, message: errorMessage(error) });
      const flagProblem = gate ? unverifiedFeatureFlag(gate) : undefined;
      return { diff: "", hardcodedColors: [], ...(flagProblem ? { flagProblem } : {}) };
    }
  }

  /**
   * The gated flag's problem on a pull request: decided by its diff when the
   * diff touches a flag registry, else by the registry at its head (the flag
   * an earlier mission of the branch registered is not in this diff). A read
   * that fails leaves the flag unverified at the head.
   */
  private async featureFlagProblem(github: GitHubPort, pr: PullRequestRef, files: readonly DiffFile[], gate: { breaking: true; flagName: string }): Promise<FeatureFlagProblem | undefined> {
    if (diffTouchesFlagRegistry(files, gate.flagName)) return findFeatureFlagProblem(files, gate);
    const ref = pr.headSha ?? pr.branch;
    const read = async (path: string): Promise<HeadFlagFile> => {
      try {
        return (await github.getFile(path, ref))?.content;
      } catch (error) {
        this.log("warn", "feature_flags_read_failed", { pr: pr.number, path, message: errorMessage(error) });
        return UNREADABLE_AT_HEAD;
      }
    };
    const own = await read(featureFlagPath(gate.flagName));
    return findHeadFeatureFlagProblem(gate, typeof own === "string" ? undefined : await read(FEATURE_FLAGS_FILE), own);
  }

  /**
   * Sends the mission back to the Developer with the findings — or, past the
   * correction limit, stops and asks the human.
   */
  private correctionOutcome(
    project: Project,
    current: Mission,
    source: keyof typeof CORRECTION_EVENT,
    findings: string[],
    reason: string,
    options: { enforced?: boolean; correction?: ValidationInput["correction"] } = {},
  ): { next: Mission; decision?: Decision } {
    const limit = project.settings.maxCorrectionRounds + (current.correctionAllowance ?? 0);
    const normalised = normaliseFindings(findings);
    const lastCorrection = { findings: normalised, headSha: current.pullRequest?.headSha };
    // The developer's answer for the round under way joins the entry it answered before this round's entry is added.
    const answered = withDeveloperAnswer(current.correctionHistory ?? [], options.correction ?? correctionAsked(current, dispatchReport(current)));
    const correctionHistory = [...answered, { ...lastCorrection, source }].slice(-CORRECTION_HISTORY_CAP);
    const sterile = source !== "conflict" && isSterileRound(current, normalised);
    // Only a verdict QA or review gave can be accepted as it stands: red CI and a conflict cannot be merged past.
    const acceptable = source === "qa" || source === "review";
    // QA passed and review raises again a finding the developer answered: another round would only repeat the dispute.
    const reappeared = source === "review" && !options.enforced && !sterile && current.corrections < limit ? reappearedDisputedFindings(answered, findings) : [];
    const disputed = reappeared.length > 0;
    const drifting = acceptable && !sterile && !disputed && current.corrections < limit && isDriftingReview(correctionHistory);
    // A rule Kairen enforces itself (a missing feature flag) is blocking whatever the findings cite.
    const uncited = acceptable && !options.enforced && !sterile && !disputed && !drifting && current.corrections < limit && isUncitedRound(current, normalised);
    if (current.corrections >= limit || sterile || disputed || drifting || uncited) {
      const who = source === "qa" || source === "ci" ? "QA" : "review";
      const question =
        source === "conflict"
          ? `Mission #${current.number} still conflicts with ${project.repository?.defaultBranch ?? "main"} after ${current.corrections} correction rounds`
          : sterile && current.corrections < limit
            ? `Mission #${current.number}: round ${current.corrections} changed nothing and ${who} found the same problems again`
            : disputed
              ? `Mission #${current.number}: review raised again ${reappeared.length === 1 ? "a finding" : `${reappeared.length} findings`} the developer disputed`
            : drifting
              ? `Mission #${current.number}: ${who} found different problems on each of the last ${REVIEW_DRIFT_ROUNDS} rounds`
              : uncited
                ? `Mission #${current.number}: CI is green and ${who} asks for round ${current.corrections + 1} without citing an acceptance criterion`
              : `Mission #${current.number} still fails ${who} after ${current.corrections} correction rounds`;
      const driftContext = disputed
        ? `QA passed, and review raised again what the developer answered in an earlier round. Another round would most likely repeat the same dispute: judge which side is right.\n\n${reappeared
            .map(({ finding, answer }) => `Finding raised again: ${finding}\nThe developer answered:\n${answer
              .split("\n")
              .map((line) => `> ${line}`)
              .join("\n")}`)
            .join("\n\n")}`
        : drifting
        ? `The developer fixed what it was sent back for on each of these rounds, and ${who} came back each time with findings it had not raised before. The review is drifting: another round would most likely meet new findings again. Judge the findings below yourself.`
        : uncited
          ? `CI passes on the pull request and none of these findings names an acceptance criterion it breaks. Another round would most likely chase remarks rather than the mission. Judge the findings below yourself.`
          : "";
      const decision = this.newDecision(project, current, "correction_limit", question, [
        { id: "retry", label: "Give the developer another round" },
        ...(acceptable ? [{ id: "accept", label: "Accept it as it is and send it to the merge queue" }] : []),
        { id: "cancel", label: "Cancel the mission" },
        ...(sterile ? [{ id: "refresh_base", label: "Update the base branch and retry" }] : []),
      ], { context: [findings.map((finding) => `- ${finding}`).join("\n"), driftContext, disputed ? "" : contestedContext(current), manualMergeNote(current)].filter(Boolean).join("\n\n") });
      const message = sterile && current.corrections < limit ? "Sterile correction round" : disputed ? "Disputed finding raised again" : drifting ? "Drifting review" : uncited ? "Uncited findings on green CI" : "Correction limit reached";
      return {
        next: this.event({ ...current, feedback: findings, lastCorrection, correctionHistory }, { type: "block", reason, blocker: { kind: "decision", message, decisionId: decision.id } }),
        decision,
      };
    }
    return {
      next: this.event({ ...current, corrections: current.corrections + 1, feedback: findings, lastCorrection, correctionHistory }, { type: CORRECTION_EVENT[source], reason }),
    };
  }

  /** Where a PR's conflict most likely comes from: PRs merged since it was built that touch the same files. */
  private conflictRecord(project: Project, mission: Mission, missions: readonly Mission[]): MergeConflictRecord {
    const baseBranch = baseBranchOf(project, mission);
    const files = mission.pullRequest?.files ?? [];
    const since = lastEnteredAt(mission, "in_progress") ?? mission.createdAt;
    const shared = new Set<string>();
    const causedBy: number[] = [];
    for (const other of missions) {
      if (other.id === mission.id || !isIntegrated(other.status) || !other.pullRequest) continue;
      const mergedAt = lastEnteredAt(other, "merged");
      if (!mergedAt || mergedAt < since) continue;
      const overlap = overlappingAreas(files, other.pullRequest.files);
      if (overlap.length === 0) continue;
      causedBy.push(other.pullRequest.number);
      for (const file of overlap) shared.add(file);
    }
    return { baseBranch, files: [...shared].sort(), causedBy: causedBy.sort((a, b) => a - b), detectedAt: this.now() };
  }

  /**
   * The PR no longer merges into the base branch: back to its developer with
   * what conflicts and why, through the same correction rounds as QA and
   * review. The resolved PR is revalidated from QA before it can merge again.
   */
  protected async sendBackForConflict(project: Project, mission: Mission): Promise<StepOutcome> {
    const pr = mission.pullRequest;
    if (!pr) return "done";
    const conflict = this.conflictRecord(project, mission, await this.store.listMissions(project.id));
    const findings = [conflictFeedback(pr, conflict)];
    let decision: Decision | undefined;
    const saved = await this.mutateMission(mission.id, (current) => {
      if (!canApply(current, "merge_conflict") || current.activeRun) return undefined;
      const outcome = this.correctionOutcome(
        project,
        { ...current, conflict, pullRequest: current.pullRequest && { ...current.pullRequest, mergeable: false } },
        "conflict",
        findings,
        `PR #${pr.number} conflicts with ${conflict.baseBranch}`,
      );
      decision = outcome.decision;
      return outcome.next;
    });
    // Only this write's outcome counts: the mission may have moved on meanwhile.
    if (!saved || saved.conflict?.detectedAt !== conflict.detectedAt || saved.status === mission.status) return "waiting";
    if (decision && saved.blocker?.decisionId === decision.id) {
      await this.store.saveDecision(decision);
      await this.record(project, saved, "merge", `PR #${pr.number} still conflicts with ${conflict.baseBranch} after ${saved.corrections} correction rounds`, "attention");
      return "waiting";
    }
    const developer = this.agents.resolve(project, "developer");
    const cause = conflict.causedBy.length ? ` after ${numbers(conflict.causedBy)} merged` : "";
    await this.record(project, saved, "merge", `PR #${pr.number} conflicts with ${conflict.baseBranch}${cause} — sent back to ${developer.ok ? developer.agent.label : "the developer"} to resolve, then revalidated`, "warning");
    return "progressed";
  }

  /** The checks failing on the base branch's latest completed run; none when it cannot be read. */
  protected async baseFailures(project: Project, mission: Mission, pr: PullRequestRef): Promise<GitHubFailedCheck[]> {
    const github = this.github(project);
    if (pr.simulated || !github?.getLatestCompletedBranchRun) return [];
    try {
      return (await github.getLatestCompletedBranchRun(baseBranchOf(project, mission)))?.failed ?? [];
    } catch (error) {
      this.log("warn", "base_run_unavailable", { pr: pr.number, message: errorMessage(error) });
      return [];
    }
  }

  /**
   * Red CI that is not the pull request's: when every check failing on it also fails on the base
   * branch's latest completed run, the mission waits for the base to go green instead of opening a
   * correction round — no agent runs, no round is counted, no cost is added. Rechecked on each pass:
   * once a newer completed base run no longer fails those checks, it returns false and the red CI
   * goes back to the developer as usual. False when the base run cannot be read, unless the
   * mission already waits for it: a failed read then keeps it waiting until the next pass.
   */
  private async waitForRedBase(project: Project, mission: Mission, pr: PullRequestRef, failed: readonly GitHubFailedCheck[]): Promise<boolean> {
    const github = this.github(project);
    const wasWaiting = mission.waiting?.reason === "base_red" ? mission.waiting.baseRed : undefined;
    if (!failed.length || !github?.getLatestCompletedBranchRun || pr.simulated) return false;
    let run: GitHubBranchCiRun | undefined;
    try {
      run = await github.getLatestCompletedBranchRun(baseBranchOf(project, mission));
    } catch (error) {
      this.log("warn", "base_run_unavailable", { pr: pr.number, message: errorMessage(error) });
      return Boolean(wasWaiting);
    }
    const classification = run ? classifyCiFailures(failed, run.failed) : undefined;
    if (!run || !classification || !onlyBaseFailures(classification)) {
      if (wasWaiting) {
        const own = classification?.specific.map(failureLabel) ?? [];
        const why =
          run && run.sha !== wasWaiting.sha && !classification?.shared.length
            ? `${wasWaiting.baseBranch} no longer fails ${wasWaiting.shared.join(", ")} (run on ${run.sha.slice(0, 7)})`
            : `PR #${pr.number} now fails ${own.length ? own.join(", ") : "checks"} that ${wasWaiting.baseBranch} does not`;
        await this.record(project, mission, "kairen", `${why}: its red CI goes back to the developer`, "info");
      }
      return false;
    }
    const shared = classification.shared.map(failureLabel);
    const baseRed: BaseRedRecord = {
      baseBranch: run.branch,
      sha: run.sha,
      url: run.url,
      shared,
      since: wasWaiting && wasWaiting.sha === run.sha ? wasWaiting.since : this.now(),
    };
    const message = `CI on PR #${pr.number} fails only on checks already red on ${run.branch} (run on ${run.sha.slice(0, 7)}: ${run.url}): ${shared.join(", ")}. Waiting for ${run.branch} to go green`;
    const suspended = project.autopilot?.suspended;
    await this.proposeBaseRepair(project, baseRed, suspended ? `Automatic merges are paused: ${suspended.reason}.` : undefined);
    if (mission.waiting?.message === message) return true;
    await this.setWaiting(mission, { reason: "base_red", message, relatedMissionIds: [], baseRed });
    await this.record(project, mission, "kairen", message, "warning");
    return true;
  }

  /**
   * Red CI on a pull request that lacks the base branch's latest completed run, when that run does
   * not fail the pull request's failing checks: the failure may be one the base has fixed since
   * (a test repaired on main after the branch was cut). Kairen merges the base into the branch and
   * lets CI run again instead of opening a correction round. No loop: the updated head contains
   * that run, so a red CI on it goes to the developer. False when it cannot tell or cannot update
   * (a conflict goes to the developer as before).
   */
  private async refreshFromGreenBase(project: Project, mission: Mission, pr: PullRequestRef, failed: readonly GitHubFailedCheck[]): Promise<boolean> {
    const github = this.github(project);
    if (!failed.length || pr.simulated || !pr.headSha || !github?.getLatestCompletedBranchRun || !github.lacksCommit) return false;
    const baseBranch = baseBranchOf(project, mission);
    try {
      const run = await github.getLatestCompletedBranchRun(baseBranch);
      if (!run || classifyCiFailures(failed, run.failed).shared.length) return false;
      if (!(await github.lacksCommit(pr.headSha, run.sha))) return false;
      await github.updatePullRequestBranch(pr.number, pr.headSha);
      const message = `PR #${pr.number} is red and lacks ${baseBranch} ${run.sha.slice(0, 7)}, whose CI passes those checks: merged ${baseBranch} into it, waiting for CI again`;
      await this.mutateMission(mission.id, (current) =>
        current.status === mission.status && current.pullRequest
          ? { ...current, pullRequest: { ...current.pullRequest, behind: false, checks: "pending" }, waiting: { reason: "ci", message, relatedMissionIds: [] } }
          : undefined,
      );
      await this.record(project, mission, "kairen", message, "info");
      return true;
    } catch (error) {
      this.log("warn", "base_refresh_failed", { pr: pr.number, message: errorMessage(error) });
      return false;
    }
  }

  /**
   * Proposes to the owner a mission that repairs the red base branch, or, on an Autopilot project
   * that repairs its base automatically, opens that mission at once. Nothing is proposed or opened
   * while a proposal still waits for the owner or an open mission already carries the repair's
   * title, so repeated passes over the same red base create one proposal or one mission.
   * `brokenBy` names what Kairen merged that turned the base red, when it did.
   */
  protected async proposeBaseRepair(project: Project, baseRed: BaseRepairInput, brokenBy?: string): Promise<Decision | undefined> {
    const title = baseRepairTitle(baseRed.baseBranch);
    const [missions, open] = await Promise.all([this.store.listMissions(project.id), this.store.listDecisions([project.id], { status: "open" })]);
    // The Product Owner may retitle the mission: its request, which starts with the title, still names it.
    const repairs = (other: Mission) => [other.title, other.request].some((text) => text.trim().toLowerCase().startsWith(title.toLowerCase()));
    if (missions.some((other) => !isTerminal(other.status) && repairs(other))) return undefined;
    if (open.some((other) => other.kind === "base_repair")) return undefined;
    const run = baseRed.url ? `commit ${baseRed.sha}, run: ${baseRed.url}` : `commit ${baseRed.sha}`;
    const failing = baseRed.shared.length ? baseRed.shared.join(", ") : "checks Kairen could not list";
    const context = [
      `Failing on ${baseRed.baseBranch} (${run}): ${failing}. Missions whose pull request fails only on these checks wait until ${baseRed.baseBranch} is green.`,
      ...(brokenBy ? [brokenBy] : []),
    ].join("\n\n");
    if (project.settings.defaultTrack === "autopilot" && repairsBaseAutomatically(project)) {
      // While merges are suspended: one repair per suspension, within the cost limit; past either, the human decides.
      const suspended = project.autopilot?.suspended;
      if (suspended && !(await this.selfHealingAllowed(project, "repair"))) return undefined;
      const isThisSuspension = (current: Project) => Boolean(suspended && current.autopilot?.suspended?.decisionId === suspended.decisionId);
      const counted = (current: Project, delta: number): Project => ({
        ...current,
        autopilot: { ...current.autopilot, suspended: { ...current.autopilot!.suspended!, repairMissionCount: Math.max(0, (current.autopilot!.suspended!.repairMissionCount ?? 0) + delta) } },
      });
      if (suspended) {
        const claimed = await this.mutateProject(project.id, (current) =>
          isThisSuspension(current) && !current.autopilot!.suspended!.costLimitReached && (current.autopilot!.suspended!.repairMissionCount ?? 0) < SELF_HEALING_CAP ? counted(current, 1) : undefined,
        );
        if (!claimed) return undefined;
      }
      let opened: IntakeResult;
      try {
        opened = await this.submitRequest(project, baseRepairRequest(baseRed.baseBranch, context), "autopilot", [], { title, type: "bug", repair: true });
      } catch (error) {
        // Released: the next pass may open it.
        if (suspended) await this.mutateProject(project.id, (current) => (isThisSuspension(current) ? counted(current, -1) : undefined));
        throw error;
      }
      if (suspended && opened.kind === "mission") {
        const repairMission = { missionId: opened.mission.id, missionNumber: opened.mission.number };
        await this.mutateProject(project.id, (current) => (isThisSuspension(current) ? { ...current, autopilot: { ...current.autopilot, suspended: { ...current.autopilot!.suspended!, repairMission } } } : undefined));
      }
      await this.record(project, undefined, "kairen", `${baseRed.baseBranch} is red and no open mission repairs it: opened a repair mission`, "attention");
      return undefined;
    }
    const decision = this.newDecision(
      project,
      undefined,
      "base_repair",
      `${baseRed.baseBranch} is red: open a mission to repair it?`,
      [
        { id: "create", label: "Open the repair mission" },
        { id: "dismiss", label: "Not now" },
      ],
      { context },
    );
    await this.store.saveDecision(decision);
    await this.record(project, undefined, "kairen", `${baseRed.baseBranch} is red and no open mission repairs it: proposed a repair mission`, "attention");
    return decision;
  }

  /** The repair mission the owner accepted: fix the checks the decision lists, on the base branch. */
  protected async openBaseRepairMission(project: Project, decision: Decision, actorId: string): Promise<CommandResult> {
    const branch = decision.question.split(" is red")[0];
    await this.submitRequest(project, baseRepairRequest(branch, decision.context ?? ""), actorId, [], { title: baseRepairTitle(branch), type: "bug", repair: true });
    return { ok: true, message: `Mission opened to repair ${branch}` };
  }

  /**
   * What QA and review are told of a correction round: what was asked and the developer's report,
   * read from the `## Correction round N` section of the PR description, else from the summary
   * the runner posted after the dispatch.
   */
  private async correctionFor(project: Project, mission: Mission): Promise<ValidationInput["correction"]> {
    const pr = mission.pullRequest;
    let section: string | undefined;
    const github = this.github(project);
    if (pr && !pr.simulated && github && mission.corrections > 0) {
      try {
        section = correctionRoundSection((await github.getPullRequest(pr.number)).body ?? "", mission.corrections);
      } catch (error) {
        this.log("warn", "pull_request_body_unavailable", { pr: pr.number, message: errorMessage(error) });
      }
    }
    return correctionAsked(mission, section ?? dispatchReport(mission));
  }

  protected async validate(project: Project, mission: Mission): Promise<StepOutcome> {
    const pr = mission.pullRequest;
    if (!pr) return "done";
    if (isPair(mission)) return this.validateInPair(project, mission);
    if (mission.marathon) {
      if (!mission.marathon.reconciliation) {
        const continued = await this.continueMarathon(project, mission);
        if (continued) return continued;
        // Finished, or out of continuations: the final round fits it to what merged meanwhile, then CI decides.
        if (pr.mergeable !== false && pr.checks !== "failing") return this.reconcileMarathon(project, mission);
      } else if (pr.mergeable !== false && pr.checks !== "failing") {
        // Reconciled: CI validates the whole, as for a feature branch; a conflict or red CI goes back to the developer below.
        return this.validateOnCi(project, mission);
      }
    }
    // The feature branch's pull request: its parts were validated one by one, its CI validates the whole.
    if (mission.feature && pr.mergeable !== false && pr.checks !== "failing") return this.validateOnCi(project, mission);
    // A conflicted PR gets no CI run on GitHub and cannot merge: resolve it before spending a QA pass.
    if (pr.mergeable === false) return this.sendBackForConflict(project, mission);
    if (pr.checks === "pending") {
      await this.setWaiting(mission, { reason: "ci", message: `Waiting for CI on PR #${pr.number}`, relatedMissionIds: [] });
      return "waiting";
    }
    if (pr.checks === "failing") {
      const failed = await this.failedChecks(project, pr);
      if (await this.waitForRedBase(project, mission, pr, failed)) return "waiting";
      if (await this.refreshFromGreenBase(project, mission, pr, failed)) return "waiting";
      const findings = await this.ciFindings(project, mission, pr, failed);
      const outcome = this.correctionOutcome(project, mission, "ci", findings, `CI failing on PR #${pr.number}`);
      const saved = await this.store.updateMission({ ...outcome.next, qa: { verdict: "fail", summary: "CI is failing", findings, agentId: "kairen", at: this.now() } });
      if (outcome.decision) await this.store.saveDecision(outcome.decision);
      await this.record(project, saved, "qa", `CI is failing on PR #${pr.number} — sent back to the developer`, outcome.decision ? "attention" : "warning");
      return outcome.decision ? "waiting" : "progressed";
    }
    const diff = await this.diffFor(project, pr);
    const correction = await this.correctionFor(project, mission);
    const disputed = disputedFindings(withDeveloperAnswer(mission.correctionHistory ?? [], correction));
    const baseFailed = await this.baseFailures(project, mission, pr);
    const baseRed = baseFailed.map(failureLabel);
    const input: ValidationInput = { mission, spec: mission.spec!, pullRequest: pr, diff, correction, ...(disputed.length ? { disputed } : {}), ...(baseRed.length ? { baseRed } : {}) };
    // QA on Claude Code runs on Kairen's runner: the mission waits for its verdict, then it is applied as the API seat's is.
    const remote = await this.remoteVerdict<QaOutput>(project, mission, "qa", pr, input);
    if (remote === "waiting") return "waiting";
    const result = remote ?? (await this.runAgent(project, mission, "qa", `Validating PR #${pr.number}`, (resolved, context) => resolved.provider.validate!(context, input)));
    if (typeof result === "string") return "waiting";
    const { run, resolved } = result;
    // A failure already red on the base branch, or a red CI that passes now, is not a finding, whatever the agent says.
    const kept = withoutStaleCiFindings(withoutBaseRedFindings(result.output.findings, baseFailed), pr.checks);
    const dropped = kept.length < result.output.findings.length;
    const output: typeof result.output = dropped && !kept.length ? { ...result.output, verdict: "pass", findings: [] } : { ...result.output, findings: kept };
    const verdict = { ...output, agentId: resolved.agent.id, at: this.now(), ...(remote?.live ? { live: remote.live } : {}) };
    let decision: Decision | undefined;
    const saved = await this.completeRun(result.mission, run, { summary: output.summary }, (current) => {
      if (output.verdict === "pass") return this.event({ ...current, qa: verdict }, { type: "qa_passed", reason: `QA passed on PR #${pr.number}` });
      const outcome = this.correctionOutcome(project, { ...current, qa: verdict }, "qa", output.findings.length ? output.findings : [output.summary], `QA failed on PR #${pr.number}`, { correction });
      decision = outcome.decision;
      return outcome.next;
    });
    if (!saved) return "waiting";
    if (decision) await this.store.saveDecision(decision);
    await this.record(
      project,
      saved,
      "qa",
      output.verdict === "pass" ? `QA passed on PR #${pr.number}` : `QA found ${output.findings.length || 1} problem${output.findings.length === 1 ? "" : "s"} on PR #${pr.number}`,
      output.verdict === "pass" ? "success" : decision ? "attention" : "warning",
    );
    return decision ? "waiting" : "progressed";
  }

  protected async review(project: Project, mission: Mission): Promise<StepOutcome> {
    const pr = mission.pullRequest;
    if (!pr) return "done";
    const { diff, hardcodedColors, flagProblem } = await this.diffAndColors(project, pr, mission);
    const correction = await this.correctionFor(project, mission);
    const disputed = disputedFindings(withDeveloperAnswer(mission.correctionHistory ?? [], correction));
    const baseFailed = await this.baseFailures(project, mission, pr);
    const baseRed = baseFailed.map(failureLabel);
    const input: ValidationInput = { mission, spec: mission.spec!, pullRequest: pr, diff, correction, ...(disputed.length ? { disputed } : {}), ...(baseRed.length ? { baseRed } : {}), ...(hardcodedColors.length ? { hardcodedColors } : {}) };
    const remote = await this.remoteVerdict<ReviewOutput>(project, mission, "code_review", pr, input);
    if (remote === "waiting") return "waiting";
    const result = remote ?? (await this.runAgent(project, mission, "code_review", `Reviewing PR #${pr.number}`, (resolved, context) => resolved.provider.review!(context, input)));
    if (typeof result === "string") return "waiting";
    const { run, resolved } = result;
    // A finding about a failure already red on the base branch is not the pull request's: the developer's dispute of it stands, and a review left with nothing else approves.
    const keptFindings = withoutStaleCiFindings(withoutBaseRedFindings(result.output.findings, baseFailed), pr.checks);
    const baseOnly = keptFindings.length < result.output.findings.length && !keptFindings.length && !result.output.majorConcern;
    const accepted: typeof result.output = baseOnly ? { ...result.output, verdict: "approve", findings: [] } : { ...result.output, findings: keptFindings };
    // Remarks only: they join the notes kept on the verdict and never the findings sent back, whatever the verdict.
    const colorRemarks = hardcodedColorRemarks(hardcodedColors);
    const noted = colorRemarks.length ? { ...accepted, notes: [...(accepted.notes ?? []), ...colorRemarks] } : accepted;
    // A breaking change without its flag registered disabled is blocking: the remark is a finding, and an approval becomes a change request.
    const flagRemark = flagProblem ? featureFlagRemark(flagProblem) : undefined;
    const output = flagRemark ? { ...noted, verdict: "changes_requested" as const, findings: [...noted.findings, flagRemark] } : noted;
    const verdict = { ...output, agentId: resolved.agent.id, at: this.now() };
    let decision: Decision | undefined;
    const saved = await this.completeRun(result.mission, run, { summary: output.summary }, (current) => {
      if (output.majorConcern) {
        decision = this.newDecision(project, current, "architecture", `Code review raised a major concern on Mission #${current.number} (PR #${pr.number})`, [
          { id: "accept", label: "Accept and continue to merge" },
          { id: "changes", label: "Send back to the developer" },
          { id: "cancel", label: "Cancel the mission" },
        ], { context: output.majorConcern });
        return this.event({ ...current, review: verdict }, { type: "block", reason: "Major concern in review", blocker: { kind: "decision", message: output.majorConcern, decisionId: decision.id } });
      }
      if (output.verdict === "approve") {
        return this.event(
          { ...current, review: verdict, pullRequest: current.pullRequest && { ...current.pullRequest, validatedSha: current.pullRequest.headSha } },
          { type: "review_approved", reason: `Review approved PR #${pr.number}` },
        );
      }
      const outcome = this.correctionOutcome(project, { ...current, review: verdict }, "review", output.findings.length ? output.findings : [output.summary], `Changes requested on PR #${pr.number}`, { enforced: Boolean(flagRemark), correction });
      decision = outcome.decision;
      return outcome.next;
    });
    if (!saved) return "waiting";
    if (decision) await this.store.saveDecision(decision);

    if (saved.status === "ready_to_merge") {
      await this.record(project, saved, "code_review", `Approved PR #${pr.number} — Mission #${saved.number} is ready to merge`, "success");
      await this.commentValidation(project, saved);
    } else if (output.majorConcern) {
      await this.record(project, saved, "code_review", `Major concern on PR #${pr.number}: ${output.majorConcern}`, "attention");
    } else {
      await this.record(project, saved, "code_review", `Requested ${output.findings.length || 1} change${output.findings.length === 1 ? "" : "s"} on PR #${pr.number}`, decision ? "attention" : "warning");
    }
    return decision || output.majorConcern ? "waiting" : "progressed";
  }

  /** The validation record on the PR itself, so it is recoverable from GitHub. */
  private async commentValidation(project: Project, mission: Mission): Promise<void> {
    const pr = mission.pullRequest;
    const github = this.github(project);
    if (!pr || pr.simulated || !github) return;
    const lines = [`**Kairen validation — Mission #${mission.number}**`];
    if (mission.qa) lines.push(`- QA (${mission.qa.agentId}): ${mission.qa.verdict === "pass" ? "passed" : "failed"} — ${mission.qa.summary}`);
    if (mission.review) lines.push(`- Code review (${mission.review.agentId}): ${mission.review.verdict === "approve" ? "approved" : "changes requested"} — ${mission.review.summary}`);
    const notes = [...(mission.qa?.notes ?? []), ...(mission.review?.notes ?? [])];
    if (notes.length) lines.push("", "Notes for a person to weigh (the developer was not sent back for them):", ...notes.map((note) => `- ${note}`));
    lines.push("", "Ready for the merge queue.");
    try {
      await github.comment(pr.number, withoutAgentMentions(lines.join("\n")));
    } catch (error) {
      this.log("warn", "validation_comment_failed", { pr: pr.number, message: errorMessage(error) });
    }
  }
}

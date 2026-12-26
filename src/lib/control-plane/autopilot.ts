import type { VersionBump } from "./domain/release";
import type { UnblockAction, UnblockPlan } from "./unblock-plan";
import { MISSION_MODES, type AutopilotState, type Decision, type Mission, type MissionMode, type MissionTrack, type Project, type ProjectSettings } from "./domain/types";

/**
 * The Autopilot track's rules,
 * pure so the orchestrator and the screens read them the same way. An
 * Autopilot mission is one the human trusts the agents with: Kairen answers
 * the questions it would otherwise ask, merges it when the merge plan allows,
 * and releases it, within rails — the merge plan's safety rules, a circuit
 * breaker on the base branch's CI, a cost ceiling, and a bounded number of
 * answers it gives on the mission's behalf before it asks after all.
 */

/** The track a new request starts on: the one asked for (null: none), else the project's default. */
export function trackFor(project: Pick<Project, "settings">, asked: MissionTrack | null | undefined): MissionTrack | undefined {
  if (asked === null) return undefined;
  return asked ?? project.settings.defaultTrack;
}

/** A mission mode from untrusted input (a model's output, a form): one of `MISSION_MODES`, else undefined. */
export function parseMissionMode(value: unknown): MissionMode | undefined {
  return MISSION_MODES.find((mode) => mode === value);
}

/**
 * The Explorer's mode advice from untrusted input: a valid mode and its
 * rationale (a sentence, trimmed), or nothing at all — a rationale without a
 * valid mode is dropped too, so the default mode applies unexplained.
 */
export function missionModeAdvice(source: { recommendedMode?: unknown; modeRationale?: unknown }): { recommendedMode?: MissionMode; modeRationale?: string } {
  const recommendedMode = parseMissionMode(source.recommendedMode);
  if (!recommendedMode) return {};
  const rationale = typeof source.modeRationale === "string" ? source.modeRationale.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  return rationale ? { recommendedMode, modeRationale: rationale } : { recommendedMode };
}

/** The track a mission mode asks for, as `trackFor` reads it: `guided` is none (null). */
export function modeTrack(mode: MissionMode): MissionTrack | null {
  return mode === "guided" ? null : mode;
}

/** The mode a project's new requests start in when nobody picks one. */
export function defaultMode(project: Pick<Project, "settings">): MissionMode {
  return project.settings.defaultTrack ?? "guided";
}

/** "Repair the base branch automatically" when the project has not set it: on. It acts only on an Autopilot project. */
export const REPAIR_BASE_AUTOMATICALLY_DEFAULT = true;

/** Whether Kairen repairs a red base branch by itself (on an Autopilot project): the project's setting, else `REPAIR_BASE_AUTOMATICALLY_DEFAULT`. */
export function repairsBaseAutomatically(project: Pick<Project, "settings">): boolean {
  return project.settings.repairBaseAutomatically ?? REPAIR_BASE_AUTOMATICALLY_DEFAULT;
}

/** Minutes a suspension may leave the base branch red before Kairen reverts the merge that caused it, when the project has not set its own. */
export const REVERT_DELAY_MINUTES_DEFAULT = 120;

/** Repair missions, and revert pull requests, Kairen opens on its own per suspension at most. */
export const SELF_HEALING_CAP = 1;

/**
 * What self-healing does about a suspension, for the attention card: the
 * revert PR under way, else the repair mission, else nothing more on its own
 * ("waiting"): the human decides. `stopped` says why Kairen holds back.
 */
export interface SelfHealingState {
  state: "revert" | "repair" | "waiting";
  repairMissionNumber?: number;
  revertPrNumber?: number;
  revertUrl?: string;
  repairMissionCount: number;
  revertPrCount: number;
  breakingCommit?: { sha: string; author?: string };
  stopped?: string;
}

export function selfHealingState(suspended: NonNullable<AutopilotState["suspended"]>): SelfHealingState {
  const counts = { repairMissionCount: suspended.repairMissionCount ?? 0, revertPrCount: suspended.revertPrCount ?? 0 };
  const stopped = suspended.costLimitReached
    ? `the cost limit of $${suspended.costLimitReached.limitUsd.toFixed(2)} was exceeded ($${suspended.costLimitReached.spentUsd.toFixed(2)} spent)`
    : suspended.breakingCommit
      ? `Kairen did not merge commit ${suspended.breakingCommit.sha.slice(0, 7)}${suspended.breakingCommit.author ? ` by ${suspended.breakingCommit.author}` : ""}: it repairs, never reverts it`
      : undefined;
  const extra = { ...(suspended.breakingCommit ? { breakingCommit: suspended.breakingCommit } : {}), ...(stopped ? { stopped } : {}) };
  if (suspended.revert?.prNumber && !suspended.revert.mergedAt) return { state: "revert", revertPrNumber: suspended.revert.prNumber, ...(suspended.revert.url ? { revertUrl: suspended.revert.url } : {}), ...counts, ...extra };
  if (suspended.repairMission && !suspended.revert?.prNumber) return { state: "repair", repairMissionNumber: suspended.repairMission.missionNumber, ...counts, ...extra };
  return { state: "waiting", ...counts, ...extra };
}

/** The mode a mission runs in: its track, or `guided` without one. */
export function missionMode(mission: Pick<Mission, "track">): MissionMode {
  return mission.track ?? "guided";
}

/**
 * Why a mission cannot switch to `mode` now, or undefined when it can. Between
 * Guided and Autopilot a mission switches at any time until it is released or
 * cancelled; the switch takes effect from the next step (an open question,
 * the merge, the release). Pair, in or out, only before development starts
 * and while no agent works on it: once development started, the work is
 * either the human's or an agent's.
 */
export function modeChangeRefusal(mission: Pick<Mission, "number" | "track" | "status" | "blocker" | "activeRun" | "marathon">, mode: MissionMode): string | undefined {
  const current = missionMode(mission);
  if (mission.status === "released" || mission.status === "cancelled") return `Mission #${mission.number} is ${mission.status}: its mode no longer changes`;
  if (mission.marathon) return `Mission #${mission.number} is a marathon: it keeps its mode`;
  if (current === mode) return undefined;
  if (current !== "pair" && mode !== "pair") return undefined;
  const status = mission.status === "blocked" ? mission.blocker?.resumeStatus : mission.status;
  if (!status || !BEFORE_DEVELOPMENT.has(status) || mission.activeRun) {
    return mode === "pair" ? "Pair can only be chosen before development starts" : "A Pair mission keeps its mode once its development started: you build it, or cancel it and ask again";
  }
  return undefined;
}

const BEFORE_DEVELOPMENT = new Set<string>(["inbox", "refining", "ready"]);

export function isAutopilot(mission: Pick<Mission, "track">): boolean {
  return mission.track === "autopilot";
}

export function isPair(mission: Pick<Mission, "track">): boolean {
  return mission.track === "pair";
}

/**
 * Whether Kairen merges this mission itself when it is at the head of the
 * merge plan: an Autopilot mission always, any other under the project's
 * `auto` merge policy — and neither while the circuit breaker holds
 * automatic merges.
 */
export function mergesAutomatically(
  project: { settings: Pick<ProjectSettings, "mergePolicy">; autopilot?: AutopilotState },
  mission: Pick<Mission, "track"> & Partial<Pick<Mission, "title" | "request" | "pullRequest">>,
  passedChecks?: readonly string[],
): boolean {
  // The human merges a Pair mission themselves.
  if (mission.track === "pair") return false;
  if (project.autopilot?.suspended) return isCoveredBaseRepair(project.autopilot.suspended, mission, passedChecks);
  return isAutopilot(mission) || project.settings.mergePolicy === "auto";
}

/** The title of the mission that repairs a red base branch; an open mission with it is the repair under way. */
export function baseRepairTitle(baseBranch: string): string {
  return `Repair ${baseBranch}: failing CI`;
}

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether the mission's title, or its request (whose first line is the title), is the suspension's base repair. */
export function isBaseRepair(suspended: NonNullable<AutopilotState["suspended"]>, mission: Partial<Pick<Mission, "title" | "request">>): boolean {
  const title = suspended.baseRepairTitle;
  if (!title) return false;
  return [mission.title, mission.request?.split("\n", 1)[0]].some((text) => text !== undefined && sameText(text, title));
}

/**
 * The exception to a suspension: the base repair, validated, mergeable and green, whose CI
 * passed every check that failed on the base branch. Without that list, or any of its
 * checks, it waits for approval like any other mission.
 */
function isCoveredBaseRepair(suspended: NonNullable<AutopilotState["suspended"]>, mission: Partial<Pick<Mission, "title" | "request" | "pullRequest">>, passedChecks?: readonly string[]): boolean {
  const pr = mission.pullRequest;
  if (!isBaseRepair(suspended, mission) || !pr || pr.state !== "open" || pr.checks !== "passing" || pr.mergeable !== true) return false;
  if (!pr.validatedSha || pr.validatedSha !== pr.headSha) return false;
  const failing = suspended.failingChecks;
  if (!failing?.length || !passedChecks) return false;
  const passed = new Set(passedChecks);
  return failing.every((name) => passed.has(name));
}

/**
 * Whether a release is published without asking: the project's `auto` release
 * policy, or a release that ships Autopilot missions only. Never for a project
 * with a production branch: there, approving a release is what deploys to
 * production, and that is the human's call.
 */
export function releasesAutomatically(project: Pick<Project, "settings">, missions: readonly Pick<Mission, "track">[]): boolean {
  if (project.settings.productionBranch) return false;
  if (project.settings.releasePolicy === "auto") return true;
  return missions.length > 0 && missions.every(isAutopilot);
}

/**
 * The version an automatic release takes: a minor when it ships a feature
 * that is complete — a feature mission of its own, or the last part of a
 * split to merge — and a patch otherwise. A major is only ever the human's.
 */
export function automaticBump(shipped: readonly Pick<Mission, "type" | "splitFrom" | "id">[], all: readonly Pick<Mission, "id" | "status" | "splitFrom">[]): VersionBump {
  const completesFeature = shipped.some((mission) => {
    if (mission.type !== "feature") return false;
    if (!mission.splitFrom) return true;
    // A part of a split completes the feature when no other part of it is left to merge.
    const parent = mission.splitFrom.id;
    return all.every((other) => other.id === mission.id || other.splitFrom?.id !== parent || other.status === "cancelled" || INTEGRATED.has(other.status));
  });
  return completesFeature ? "minor" : "patch";
}

const INTEGRATED = new Set<string>(["merged", "ready_for_release", "released"]);

/** How many times Autopilot may answer each kind of decision for one mission before it leaves the next one to the human. */
export const AUTOPILOT_ANSWER_LIMITS: Partial<Record<Decision["kind"], number>> = {
  clarification: 2,
  duplicate: 1,
  split: 1,
  correction_limit: 1,
  architecture: 1,
};

export const AUTOPILOT_CLARIFICATION =
  "Nobody is available to answer: this mission runs on Autopilot. Pick the most reasonable option for each question, consistent with the project's brief and knowledge, write each choice into the specification as an explicit assumption, and carry on without asking again.";

/**
 * The correction-limit blocks where the findings no longer point at the
 * mission (`orchestrator.ts`): a review asking for more on green CI without
 * citing an acceptance criterion, or one finding new problems each round.
 */
export const ACCEPTABLE_CORRECTION_BLOCKS: readonly string[] = ["Uncited findings on green CI", "Drifting review"];

/**
 * Kairen's answer to an open decision on an Autopilot mission, or undefined
 * when the human must decide: a kind Autopilot never answers (a failing
 * agent, a stalled run, a pull request someone closed, the circuit breaker,
 * the cost ceiling), or one it already answered as often as it may.
 */
export function autopilotAnswer(decision: Pick<Decision, "kind" | "options">, earlier: readonly Pick<Decision, "kind" | "answeredBy">[], mission?: Pick<Mission, "blocker" | "pullRequest">): { optionId?: string; text?: string } | undefined {
  const limit = AUTOPILOT_ANSWER_LIMITS[decision.kind];
  if (!limit) return undefined;
  if (earlier.filter((other) => other.kind === decision.kind && other.answeredBy === "autopilot").length >= limit) return undefined;
  const has = (id: string) => decision.options.some((option) => option.id === id);
  switch (decision.kind) {
    case "clarification":
      return { text: AUTOPILOT_CLARIFICATION };
    case "duplicate":
      return has("continue") ? { optionId: "continue" } : undefined;
    case "split":
      return has("split") ? { optionId: "split" } : undefined;
    case "correction_limit":
      // Another round would chase remarks rather than the mission: with CI green, take the pull request as it is.
      if (has("accept") && mission?.pullRequest?.checks === "passing" && ACCEPTABLE_CORRECTION_BLOCKS.includes(mission.blocker?.message ?? "")) return { optionId: "accept" };
      return has("retry") ? { optionId: "retry" } : undefined;
    case "architecture":
      return has("changes") ? { optionId: "changes" } : undefined;
    default:
      return undefined;
  }
}

/** The decisions Kairen diagnoses on an Autopilot mission's behalf when `autopilotAnswer` leaves them to the human (flag `unblock-plan`). */
export const AUTO_UNBLOCK_KINDS: readonly Decision["kind"][] = ["correction_limit", "agent_failure"];

/** The plan actions Kairen applies on its own: each sends the work back to an agent and nothing more. Merging, cancelling, a follow-up mission and the owner's questions stay the owner's. */
export const AUTO_UNBLOCK_ACTIONS: readonly UnblockAction[] = ["another_round", "refresh_base", "retry_agent"];

/**
 * Why Kairen may not diagnose this decision on its own, or undefined when it
 * may: only an Autopilot mission (Guided and Pair always need the owner's
 * click), only a correction_limit or agent_failure decision, and only once
 * per decision — `autoUnblock` is the marker of the first attempt.
 */
export function autoUnblockRefusal(mission: Pick<Mission, "track">, decision: Pick<Decision, "kind" | "status" | "autoUnblock">): string | undefined {
  if (!isAutopilot(mission)) return "not an Autopilot mission";
  if (decision.status !== "open") return "the decision is resolved";
  if (!AUTO_UNBLOCK_KINDS.includes(decision.kind)) return `a ${decision.kind} decision is the owner's`;
  if (decision.autoUnblock) return "Kairen already tried to unblock this decision";
  return undefined;
}

/** Why Kairen may not apply this plan on its own, or undefined when it may: one of `AUTO_UNBLOCK_ACTIONS`, with high confidence. */
export function autoUnblockPlanRefusal(plan: Pick<UnblockPlan, "action" | "confidence">): string | undefined {
  if (!AUTO_UNBLOCK_ACTIONS.includes(plan.action)) return `the ${plan.action} action is the owner's`;
  if (plan.confidence !== "high") return `the plan's confidence is ${plan.confidence}`;
  return undefined;
}

const AUTO_UNBLOCK_LABELS: Record<string, string> = {
  another_round: "another developer round with the diagnosis instructions",
  refresh_base: "branch refreshed on its base",
  retry_agent: "agent retried",
};

/** The activity recorded when Kairen applied a plan on its own. */
export function autoUnblockActivity(plan: Pick<UnblockPlan, "action">, explorationNumber: number): string {
  return `Automatically unblocked: ${AUTO_UNBLOCK_LABELS[plan.action] ?? plan.action} (diagnosis from exploration #${explorationNumber}, high confidence)`;
}

/** Estimated dollars the mission has spent at or past the project's ceiling, when there is one. */
export function overCostLimit(project: Pick<Project, "settings">, spentUsd: number, allowanceUsd = 0): boolean {
  const limit = project.settings.missionCostLimitUsd;
  return limit !== undefined && limit > 0 && spentUsd >= limit + allowanceUsd;
}

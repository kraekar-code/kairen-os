import { PAUSABLE_STATUSES, type ISODateTime, type Mission, type MissionBlocker, type MissionStatus } from "./types";

/**
 * The mission state machine (docs/control-center/architecture.md §E).
 *
 * The transition table is data: an event is legal in a status only when the
 * table says so, and every applied transition is appended to the mission's
 * history with its reason. Guards that need the rest of the world (are the
 * dependencies merged? is the area free?) live in the scheduler and the
 * orchestrator; this module only decides what is structurally possible.
 */

export type MissionEventType =
  | "start_refinement"
  | "refined"
  | "block"
  | "resume"
  | "start_development"
  | "pull_request_opened"
  | "qa_passed"
  | "qa_failed"
  | "ci_failed"
  | "review_approved"
  | "ci_validated"
  | "marathon_continue"
  | "marathon_reconcile"
  | "changes_requested"
  | "pull_request_updated"
  | "merge_conflict"
  | "restart_development"
  | "merged"
  | "added_to_release"
  | "released"
  | "cancel";

export type MissionEvent =
  | { type: Exclude<MissionEventType, "block">; reason: string }
  | { type: "block"; reason: string; blocker: Omit<MissionBlocker, "since" | "resumeStatus"> };

const ACTIVE: readonly MissionStatus[] = ["inbox", "refining", "ready", "in_progress", "testing", "review", "ready_to_merge"];

/** Statuses a mission can be blocked from; `resume` returns it to the one it left. */
export const BLOCKABLE_STATUSES: readonly MissionStatus[] = ACTIVE;

export const TERMINAL_STATUSES: readonly MissionStatus[] = ["released", "cancelled"];

type TransitionTable = Partial<Record<MissionEventType, Partial<Record<MissionStatus, MissionStatus>>>>;

const TRANSITIONS: TransitionTable = {
  start_refinement: { inbox: "refining" },
  refined: { refining: "ready" },
  start_development: { ready: "in_progress" },
  pull_request_opened: { in_progress: "testing" },
  qa_passed: { testing: "review" },
  qa_failed: { testing: "in_progress" },
  // Red CI sends the PR back before QA ran: not a QA send-back.
  ci_failed: { testing: "in_progress" },
  review_approved: { review: "ready_to_merge" },
  // A Pair mission: its CI is its validation.
  ci_validated: { testing: "ready_to_merge" },
  // A marathon whose PROGRESS.md is not done yet: another run continues it on the same pull request.
  marathon_continue: { testing: "in_progress" },
  // The marathon is done: its final round fits it to what merged on the base branch meanwhile.
  marathon_reconcile: { testing: "in_progress" },
  changes_requested: { review: "in_progress" },
  // New commits after validation send the PR back through QA.
  pull_request_updated: { review: "testing", ready_to_merge: "testing" },
  // The PR no longer merges into the base branch: its developer resolves the conflict.
  merge_conflict: { testing: "in_progress", review: "in_progress", ready_to_merge: "in_progress" },
  // The PR is gone (closed unmerged): development starts over.
  restart_development: { testing: "in_progress", review: "in_progress", ready_to_merge: "in_progress" },
  // A PR can be merged on GitHub directly, before Kairen finished validating it.
  merged: { in_progress: "merged", testing: "merged", review: "merged", ready_to_merge: "merged" },
  added_to_release: { merged: "ready_for_release" },
  released: { ready_for_release: "released" },
};

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: MissionStatus,
    readonly event: MissionEventType,
  ) {
    super(`A mission cannot '${event}' while ${from}`);
    this.name = "InvalidTransitionError";
  }
}

/** Where `event` takes a mission in `status`, or undefined when it is not allowed. */
export function nextStatus(mission: Pick<Mission, "status" | "blocker">, event: MissionEventType): MissionStatus | undefined {
  const { status } = mission;
  if (event === "block") return BLOCKABLE_STATUSES.includes(status) ? "blocked" : undefined;
  if (event === "resume") return status === "blocked" ? mission.blocker?.resumeStatus : undefined;
  if (event === "cancel") return TERMINAL_STATUSES.includes(status) ? undefined : "cancelled";
  return TRANSITIONS[event]?.[status];
}

export function canApply(mission: Pick<Mission, "status" | "blocker">, event: MissionEventType): boolean {
  return nextStatus(mission, event) !== undefined;
}

/**
 * Applies one event and returns the updated mission (the input is not
 * mutated). Throws `InvalidTransitionError` when the table forbids it.
 */
export function applyEvent(mission: Mission, event: MissionEvent, at: ISODateTime): Mission {
  const to = nextStatus(mission, event.type);
  if (!to) throw new InvalidTransitionError(mission.status, event.type);

  const next: Mission = {
    ...mission,
    status: to,
    updatedAt: at,
    history: [...mission.history, { from: mission.status, to, at, reason: event.reason, event: event.type }],
  };

  // What the mission waited for belonged to the status it just left.
  next.waiting = undefined;
  if (event.type === "block") next.blocker = { ...event.blocker, since: at, resumeStatus: mission.status };
  else if (event.type === "resume") next.blocker = undefined;
  if (to === "cancelled") next.activeRun = undefined;
  return next;
}

/** The owner may pause it: specified, in development or validation, not blocked, merged or released; not a marathon or a feature's pull request. */
export function canPause(mission: Pick<Mission, "status" | "spec" | "marathon" | "feature">): boolean {
  return PAUSABLE_STATUSES.includes(mission.status) && Boolean(mission.spec) && !mission.marathon && !mission.feature;
}

/**
 * A developer round handed over (to a runner, an agent or the human in Pair)
 * whose work has not arrived yet, and is not to be handed over again. A paused
 * mission still follows it until it ends, as the owner chose: pausing never
 * interrupts a run.
 */
export function developerRunInFlight(mission: Pick<Mission, "status" | "corrections" | "dispatch">): boolean {
  const dispatch = mission.dispatch;
  return mission.status === "in_progress" && dispatch?.round === mission.corrections && (dispatch.mode === "external" || dispatch.mode === "human") && !dispatch.again;
}

export function isActive(status: MissionStatus): boolean {
  return ACTIVE.includes(status);
}

export function isTerminal(status: MissionStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/** Merged or further along: what a dependency must reach before dependants start. */
export function isIntegrated(status: MissionStatus): boolean {
  return status === "merged" || status === "ready_for_release" || status === "released";
}

/** A developer is working on it (or will as soon as a PR appears). */
export function isInDevelopment(status: MissionStatus): boolean {
  return status === "in_progress" || status === "testing" || status === "review" || status === "ready_to_merge";
}

/** Development has not begun: being refined or waiting for a development slot, or blocked from one of those. */
export function isBeforeDevelopment(mission: Pick<Mission, "status" | "blocker">): boolean {
  const status = mission.status === "blocked" ? mission.blocker?.resumeStatus : mission.status;
  return status === "inbox" || status === "refining" || status === "ready";
}

// ----- presentation --------------------------------------------------------

export const STATUS_LABELS: Record<MissionStatus, string> = {
  inbox: "Inbox",
  refining: "Refining",
  ready: "Ready",
  in_progress: "In progress",
  testing: "Testing",
  review: "Review",
  ready_to_merge: "Ready to merge",
  merged: "Merged",
  ready_for_release: "Ready for release",
  released: "Released",
  blocked: "Blocked",
  cancelled: "Cancelled",
};

export type TimelineStepState = "done" | "current" | "pending" | "blocked" | "skipped";

export interface TimelineStep {
  id: string;
  label: string;
  state: TimelineStepState;
  at?: ISODateTime;
}

/** How far along the path from request to release a status is. */
const RANK: Record<Exclude<MissionStatus, "blocked" | "cancelled">, number> = {
  inbox: 0,
  refining: 1,
  ready: 2,
  in_progress: 3,
  testing: 5,
  review: 6,
  ready_to_merge: 7,
  merged: 8,
  ready_for_release: 9,
  released: 10,
};

/**
 * The Mission Detail timeline, derived from the status and its history:
 * each step is done once the mission's rank reaches `doneAt` and current
 * while the rank is in `currentAt`. A blocked mission shows the step it is
 * blocked on as blocked; a cancelled one shows everything after it skipped.
 */
export function missionTimeline(mission: Mission, developerLabel?: string): TimelineStep[] {
  let effective: MissionStatus = mission.status;
  if (effective === "blocked") effective = mission.blocker?.resumeStatus ?? "inbox";
  if (effective === "cancelled") {
    const before = [...mission.history].reverse().find((change) => change.to !== "cancelled" && change.to !== "blocked");
    effective = before?.to ?? "inbox";
  }
  const rank = RANK[effective as keyof typeof RANK] ?? 0;
  const firstAt = (status: MissionStatus) => mission.history.find((change) => change.to === status)?.at;
  const lastAt = (status: MissionStatus) => [...mission.history].reverse().find((change) => change.to === status)?.at;
  const pr = mission.pullRequest;

  const definitions: Array<{ id: string; label: string; doneAt: number; currentAt: number[]; at?: ISODateTime; currentLabel?: string }> = [
    { id: "received", label: "Request received", doneAt: 0, currentAt: [], at: mission.createdAt },
    { id: "refinement", label: "Product refinement", doneAt: 2, currentAt: [0, 1], at: firstAt("refining") },
    { id: "specified", label: "Specification ready", doneAt: 2, currentAt: [], at: firstAt("ready") },
    { id: "assigned", label: developerLabel ? `Assigned to ${developerLabel}` : "Assigned to developer", doneAt: 3, currentAt: [2], at: firstAt("in_progress") },
    { id: "developed", label: "Development completed", currentLabel: "Development in progress", doneAt: 5, currentAt: [3], at: firstAt("testing") },
    { id: "pull_request", label: pr ? `PR #${pr.number} created` : "Pull request created", doneAt: 5, currentAt: [], at: firstAt("testing") },
    { id: "qa", label: "QA validation", doneAt: 6, currentAt: [5], at: lastAt("review") },
    { id: "review", label: "Code review", doneAt: 7, currentAt: [6], at: lastAt("ready_to_merge") },
    { id: "ready_to_merge", label: "Ready to merge", doneAt: 7, currentAt: [], at: lastAt("ready_to_merge") },
    { id: "merged", label: "Merged", doneAt: 8, currentAt: [7], at: firstAt("merged") },
    { id: "release", label: "Released", doneAt: 10, currentAt: [8, 9], at: firstAt("released") },
  ];

  return definitions.map(({ id, label, doneAt, currentAt, at, currentLabel }) => {
    let state: TimelineStepState = rank >= doneAt ? "done" : currentAt.includes(rank) ? "current" : "pending";
    if (state === "current" && mission.status === "blocked") state = "blocked";
    if (state !== "done" && mission.status === "cancelled") state = "skipped";
    return { id, label: (state === "current" || state === "blocked") && currentLabel ? currentLabel : label, state, at: state === "done" ? at : undefined };
  });
}

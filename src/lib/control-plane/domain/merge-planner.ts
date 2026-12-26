import { isIntegrated } from "./mission-machine";
import { byPriorityThenNumber, overlappingAreas } from "./scheduling";
import type { ISODateTime, Mission, MissionStatus } from "./types";

/**
 * The Merge Agent's plan (brief §16): which validated pull requests to merge,
 * in what order, and why. It is computed from current state every time and
 * never stored, so it can never disagree with GitHub.
 *
 * Rules, in order:
 * 1. Only validated missions (`ready_to_merge`) with an open, non-draft PR
 *    enter the sequence; failing CI, merge conflicts, pending CI and unmet
 *    dependencies are *held* with the reason.
 * 2. Dependencies come first (topological order).
 * 3. Among what is free to go: PRs that overlap no other queued PR first
 *    (they cannot invalidate anything), then priority, then oldest PR.
 * 4. A PR that shares files with one merged before it — earlier in this
 *    sequence, or on the base branch since it was validated — is updated from
 *    the base branch and revalidated before it is merged.
 *
 * 5. A marathon in its merge window (from its final reconciliation to its
 *    merge) goes first, and the pull requests that share its files wait for it.
 *
 * The Coordinator may pass a preferred order (`MergePreference`). It replaces
 * rule 3's tie-breaking only: eligibility, dependencies and update-then-merge
 * still apply, so a preference can reorder the queue but never make an
 * unsafe merge possible.
 */

export type MergeStepKind = "merge" | "update_then_merge";

export interface MergeStep {
  position: number;
  kind: MergeStepKind;
  missionId: string;
  missionNumber: number;
  title: string;
  prNumber: number;
  prUrl: string;
  simulated: boolean;
  reasons: string[];
  /** PR numbers this one must follow because they share files. */
  after: number[];
  /** The Coordinator's reason for this position, when it ordered the queue. */
  rationale?: string;
}

export interface MergePreference {
  /** Mission ids, first to merge first. Unknown or ineligible ids are ignored. */
  order: readonly string[];
  rationale?: Readonly<Record<string, string>>;
}

export type HoldReason = "draft" | "checks_failing" | "conflict" | "checks_pending" | "dependency" | "cycle" | "marathon";

export interface HeldEntry {
  missionId: string;
  missionNumber: number;
  title: string;
  prNumber: number;
  prUrl: string;
  reason: HoldReason;
  message: string;
  /** The mission a `dependency` hold waits for: where the owner goes to clear it. */
  blockedBy?: { missionNumber: number; status: MissionStatus };
}

/** PRs still in QA or review, shown so overlaps are visible before they reach the queue. */
export interface UpcomingEntry {
  missionId: string;
  missionNumber: number;
  title: string;
  prNumber: number;
  status: MissionStatus;
  overlapsWith: number[];
}

/** Who sequenced the queue, when the Coordinator is an agent rather than the rules alone. */
export interface MergePlanCoordination {
  agentLabel: string;
  model?: string;
  summary?: string;
  warnings: string[];
  at?: string;
  running: boolean;
  error?: string;
}

export interface MergePlan {
  steps: MergeStep[];
  held: HeldEntry[];
  upcoming: UpcomingEntry[];
  coordinator?: MergePlanCoordination;
}

function lastEntered(mission: Mission, status: MissionStatus): ISODateTime | undefined {
  for (let index = mission.history.length - 1; index >= 0; index -= 1) {
    if (mission.history[index].to === status) return mission.history[index].at;
  }
  return undefined;
}

function files(mission: Mission): string[] {
  return mission.pullRequest?.files ?? [];
}

function shortList(values: string[]): string {
  const shown = values.slice(0, 2).join(", ");
  return values.length > 2 ? `${shown} +${values.length - 2}` : shown;
}

export function planMerges(missions: readonly Mission[], baseBranch = "main", preference?: MergePreference): MergePlan {
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  // A Pair mission is merged by the human, on GitHub: it is not Kairen's to sequence.
  const queued = missions.filter((mission) => mission.status === "ready_to_merge" && mission.pullRequest?.state === "open" && mission.track !== "pair");
  const held: HeldEntry[] = [];
  const hold = (mission: Mission, reason: HoldReason, message: string, blockedBy?: Mission) =>
    held.push({
      missionId: mission.id,
      missionNumber: mission.number,
      title: mission.title,
      prNumber: mission.pullRequest!.number,
      prUrl: mission.pullRequest!.url,
      reason,
      message,
      ...(blockedBy ? { blockedBy: { missionNumber: blockedBy.number, status: blockedBy.status } } : {}),
    });

  // 1. Technical eligibility.
  const eligible: Mission[] = [];
  for (const mission of queued) {
    const pr = mission.pullRequest!;
    if (pr.draft) hold(mission, "draft", `PR #${pr.number} is still a draft`);
    else if (pr.checks === "failing") hold(mission, "checks_failing", `CI is failing on PR #${pr.number}`);
    else if (pr.mergeable === false) hold(mission, "conflict", `PR #${pr.number} conflicts with ${baseBranch}; Kairen sends it back to its developer to resolve`);
    else if (pr.checks === "pending") hold(mission, "checks_pending", `Waiting for CI on PR #${pr.number}`);
    else eligible.push(mission);
  }

  // 1b. The merge window: from its final reconciliation until it merges, a marathon goes first. Pull requests
  // that change its files wait for it, so the reconciliation fits it to a base branch that holds still.
  const windows = missions.filter((mission) => mission.marathon?.reconciliation && !isIntegrated(mission.status) && mission.status !== "cancelled" && mission.pullRequest?.state === "open");
  for (const marathon of windows) {
    if (eligible.some((mission) => mission.id === marathon.id)) continue;
    for (let index = eligible.length - 1; index >= 0; index -= 1) {
      const mission = eligible[index];
      if (mission.marathon) continue;
      const shared = overlappingAreas(files(mission), files(marathon));
      if (shared.length === 0) continue;
      hold(mission, "marathon", `Waiting for Marathon #${marathon.number} to merge first: it changes ${shortList(shared)} too`);
      eligible.splice(index, 1);
    }
  }

  // 2. Dependencies: on something outside the queue that is not merged yet → held.
  let changed = true;
  while (changed) {
    changed = false;
    const ids = new Set(eligible.map((mission) => mission.id));
    for (let index = eligible.length - 1; index >= 0; index -= 1) {
      const mission = eligible[index];
      const missing = mission.dependsOn
        .map((id) => byId.get(id))
        .filter((dependency): dependency is Mission => Boolean(dependency) && dependency!.status !== "cancelled" && !isIntegrated(dependency!.status) && !ids.has(dependency!.id));
      if (missing.length > 0) {
        const first = missing[0];
        hold(mission, "dependency", `Waiting for Mission #${first.number} (${first.status.replace(/_/g, " ")}) — it must be merged first`, first);
        eligible.splice(index, 1);
        changed = true;
      }
    }
  }

  // 3. Order: topological over dependencies, free PRs by (overlap count, priority, PR number).
  const overlapCount = new Map<string, number>();
  for (const mission of eligible) {
    const count = eligible.filter((other) => other.id !== mission.id && overlappingAreas(files(mission), files(other)).length > 0).length;
    overlapCount.set(mission.id, count);
  }
  const rulesCompare = (a: Mission, b: Mission) =>
    overlapCount.get(a.id)! - overlapCount.get(b.id)! || byPriorityThenNumber(a, b) || a.pullRequest!.number - b.pullRequest!.number;
  const preferred = new Map((preference?.order ?? []).map((id, index) => [id, index]));
  const rank = (mission: Mission) => preferred.get(mission.id) ?? Number.MAX_SAFE_INTEGER;
  // A marathon in its merge window goes before everything free to go, whatever the preference.
  const marathonFirst = (a: Mission, b: Mission) => Number(Boolean(b.marathon?.reconciliation)) - Number(Boolean(a.marathon?.reconciliation));
  const compare = (a: Mission, b: Mission) => marathonFirst(a, b) || rank(a) - rank(b) || rulesCompare(a, b);

  const remaining = new Map(eligible.map((mission) => [mission.id, mission]));
  const ordered: Mission[] = [];
  while (remaining.size > 0) {
    const free = [...remaining.values()].filter((mission) => mission.dependsOn.every((id) => !remaining.has(id)));
    if (free.length === 0) {
      for (const mission of remaining.values()) hold(mission, "cycle", `Mission #${mission.number} is part of a dependency cycle`);
      break;
    }
    free.sort(compare);
    ordered.push(free[0]);
    remaining.delete(free[0].id);
  }

  // 4. Update-then-merge where an earlier merge touches the same files.
  const integrated = missions.filter((mission) => isIntegrated(mission.status) && mission.pullRequest);
  const steps: MergeStep[] = ordered.map((mission, index) => {
    const pr = mission.pullRequest!;
    const reasons: string[] = [];
    const after: number[] = [];

    const validatedAt = lastEntered(mission, "ready_to_merge") ?? mission.updatedAt;
    const target = mission.baseBranch ?? baseBranch;
    for (const merged of integrated) {
      // A merge into another branch (a feature's part, merged on the feature branch) changed nothing this PR merges into.
      if ((merged.baseBranch ?? baseBranch) !== target) continue;
      const mergedAt = lastEntered(merged, "merged");
      if (!mergedAt || mergedAt < validatedAt) continue;
      const shared = overlappingAreas(files(mission), files(merged));
      if (shared.length === 0) continue;
      after.push(merged.pullRequest!.number);
      reasons.push(
        `PR #${pr.number} modifies files changed by #${merged.pullRequest!.number} (${shortList(shared)}), merged after it was validated. Update it from ${baseBranch} and revalidate before merging.`,
      );
    }
    for (const earlier of ordered.slice(0, index)) {
      const shared = overlappingAreas(files(mission), files(earlier));
      if (shared.length === 0) continue;
      after.push(earlier.pullRequest!.number);
      reasons.push(
        `PR #${pr.number} modifies files changed by #${earlier.pullRequest!.number} (${shortList(shared)}). Merge #${earlier.pullRequest!.number} first and revalidate #${pr.number}.`,
      );
    }
    for (const dependencyId of mission.dependsOn) {
      const dependency = byId.get(dependencyId);
      if (dependency && ordered.slice(0, index).includes(dependency)) {
        reasons.push(`Depends on Mission #${dependency.number} (PR #${dependency.pullRequest!.number}), merged earlier in this sequence.`);
      }
    }
    if (reasons.length === 0) {
      reasons.push(overlapCount.get(mission.id) === 0 ? "Independent: shares no files with other queued pull requests." : "No earlier merge touches its files.");
    }
    if (pr.behind && after.length === 0) reasons.push(`Branch is behind ${baseBranch}, with no overlapping changes.`);
    if (pr.mergeable === null) reasons.push("GitHub is still computing mergeability; it is checked again before merging.");

    return {
      position: index + 1,
      kind: after.length > 0 ? "update_then_merge" : "merge",
      missionId: mission.id,
      missionNumber: mission.number,
      title: mission.title,
      prNumber: pr.number,
      prUrl: pr.url,
      simulated: Boolean(pr.simulated),
      reasons,
      after,
      rationale: preference?.rationale?.[mission.id],
    };
  });

  const inQueue = [...queued];
  const upcoming: UpcomingEntry[] = missions
    .filter((mission) => (mission.status === "testing" || mission.status === "review") && mission.pullRequest?.state === "open")
    .sort((a, b) => a.number - b.number)
    .map((mission) => ({
      missionId: mission.id,
      missionNumber: mission.number,
      title: mission.title,
      prNumber: mission.pullRequest!.number,
      status: mission.status,
      overlapsWith: inQueue
        .filter((other) => overlappingAreas(files(mission), files(other)).length > 0)
        .map((other) => other.pullRequest!.number),
    }));

  held.sort((a, b) => a.missionNumber - b.missionNumber);
  return { steps, held, upcoming };
}

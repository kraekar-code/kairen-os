import { isInDevelopment, isIntegrated } from "./mission-machine";
import type { Mission, MissionPriority, MissionWaiting, ProjectSettings } from "./types";

/**
 * Deciding what may start development now (architecture §E, ready → in_progress):
 * dependencies first, then conflict prevention, then capacity. A mission
 * that cannot start is *waiting*, with a reason the UI shows; it is not
 * blocked, because the wait resolves by itself.
 */

/**
 * Cuts a path or glob down to the literal prefix it certainly covers:
 * `src/app/**` → `src/app/`, and a wildcard inside a segment (`src/auth*`)
 * falls back to its directory (`src/`), which errs toward seeing a conflict.
 */
export function normalizeArea(area: string): string | undefined {
  let value = area.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
  const wildcard = value.search(/[*?[{]/);
  if (wildcard >= 0) value = value.slice(0, value.lastIndexOf("/", wildcard) + 1);
  if (!value || value === ".") return undefined;
  return value;
}

/** `src/auth/` and `src/auth` cover `src/auth/login.ts`; `src/auth` does not cover `src/authz.ts`. */
function covers(prefix: string, path: string): boolean {
  if (prefix === path) return true;
  if (!path.startsWith(prefix)) return false;
  return prefix.endsWith("/") || path.charAt(prefix.length) === "/";
}

/**
 * The areas two changes share. Either side may be a directory prefix, a file
 * or a glob; overlap is conservative (a glob covers everything under its
 * literal prefix). Unknown areas (empty lists) overlap nothing: Kairen cannot
 * prevent a conflict it has no information about.
 */
export function overlappingAreas(a: readonly string[], b: readonly string[]): string[] {
  const left = a.map(normalizeArea).filter((value): value is string => Boolean(value));
  const right = b.map(normalizeArea).filter((value): value is string => Boolean(value));
  const shared = new Set<string>();
  for (const x of left) {
    for (const y of right) {
      if (covers(x, y)) shared.add(y);
      else if (covers(y, x)) shared.add(x);
    }
  }
  return [...shared].sort();
}

/** What a mission touches: its PR's real files once they exist, the refined prediction before. */
export function missionAreas(mission: Pick<Mission, "pullRequest" | "spec">): string[] {
  if (mission.pullRequest && mission.pullRequest.files.length > 0) return mission.pullRequest.files;
  return mission.spec?.impactedAreas ?? [];
}

const PRIORITY_ORDER: Record<MissionPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

export function byPriorityThenNumber(a: Pick<Mission, "priority" | "number">, b: Pick<Mission, "priority" | "number">): number {
  return PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || a.number - b.number;
}

/**
 * The default order of a mission list for the human (Mission #43): the most
 * recent first, the oldest last, by the given timestamp, then by number so
 * missions stamped alike keep the same order from one render to the next.
 */
export function newestFirst<K extends "createdAt" | "updatedAt">(key: K) {
  return (a: Pick<Mission, K | "number">, b: Pick<Mission, K | "number">): number => b[key].localeCompare(a[key]) || b.number - a.number;
}

/** Occupies a developer: dispatched and not yet validated. A Pair mission's developer is the human, not one of Kairen's. */
function occupiesDeveloper(mission: Mission): boolean {
  // A marathon runs apart, on its own branch: it takes no slot of the project's development capacity.
  if (mission.track === "pair" || mission.marathon) return false;
  return mission.status === "in_progress" || mission.status === "testing" || mission.status === "review";
}

function label(mission: Pick<Mission, "number">): string {
  return `#${mission.number}`;
}

function list(values: string[]): string {
  const shown = values.slice(0, 3).join(", ");
  return values.length > 3 ? `${shown} and ${values.length - 3} more` : shown;
}

export type SchedulingDecision = { ok: true } | { ok: false; waiting: MissionWaiting };

/**
 * Whether `mission` (status ready) may start development given every other
 * mission of the project. Cancelled dependencies no longer hold anything up.
 */
export function schedulingCheck(mission: Mission, others: readonly Mission[], settings: Pick<ProjectSettings, "maxParallelDevelopment">): SchedulingDecision {
  const byId = new Map(others.map((other) => [other.id, other]));

  const pendingDependencies = mission.dependsOn
    .map((id) => byId.get(id))
    .filter((dependency): dependency is Mission => Boolean(dependency) && dependency!.status !== "cancelled" && !isIntegrated(dependency!.status));
  if (pendingDependencies.length > 0) {
    return {
      ok: false,
      waiting: {
        reason: "dependency",
        message: `Waiting for ${pendingDependencies.map(label).join(", ")} to be merged first`,
        relatedMissionIds: pendingDependencies.map((dependency) => dependency.id),
      },
    };
  }

  // The human starts a Pair mission when they choose to: no conflict wait, no capacity. Its areas still hold back Kairen's own work.
  // A feature whose parts are merged only brings its branch to the base branch: no developer starts on it.
  if (mission.track === "pair" || mission.feature) return { ok: true };

  // A marathon works on its own branch and never locks the repository: one at a time per project, nothing else holds it.
  if (mission.marathon) {
    const running = others.filter((other) => other.id !== mission.id && other.marathon && isInDevelopment(other.status));
    if (running.length === 0) return { ok: true };
    return { ok: false, waiting: { reason: "capacity", message: `Waiting for marathon ${running.map(label).join(", ")} to finish: one marathon at a time`, relatedMissionIds: running.map((other) => other.id) } };
  }

  const areas = missionAreas(mission);
  const conflicts = others
    // Nor does a running marathon hold the others back: it absorbs the base branch at every continuation.
    .filter((other) => other.id !== mission.id && !other.marathon && isInDevelopment(other.status))
    .map((other) => ({ other, shared: overlappingAreas(areas, missionAreas(other)) }))
    .filter(({ shared }) => shared.length > 0);
  if (conflicts.length > 0) {
    const first = conflicts[0];
    return {
      ok: false,
      waiting: {
        reason: "conflict",
        message: `Waiting for ${conflicts.map(({ other }) => label(other)).join(", ")}: ${label(first.other)} is already changing ${list(first.shared)}`,
        relatedMissionIds: conflicts.map(({ other }) => other.id),
      },
    };
  }

  const busy = others.filter((other) => other.id !== mission.id && occupiesDeveloper(other));
  if (busy.length >= Math.max(1, settings.maxParallelDevelopment)) {
    return {
      ok: false,
      waiting: {
        reason: "capacity",
        message: `${busy.length} missions already in development (limit ${settings.maxParallelDevelopment})`,
        relatedMissionIds: busy.map((other) => other.id),
      },
    };
  }

  return { ok: true };
}

/**
 * Which Ready missions to start now, in order: by priority then age, each
 * checked against the others *including the ones started before it in this
 * pass*, so two Ready missions on the same area never start together.
 */
export function planDevelopmentStarts(
  missions: readonly Mission[],
  settings: Pick<ProjectSettings, "maxParallelDevelopment">,
): { start: Mission[]; waiting: Array<{ mission: Mission; waiting: MissionWaiting }> } {
  const current = new Map(missions.map((mission) => [mission.id, mission]));
  const start: Mission[] = [];
  const waiting: Array<{ mission: Mission; waiting: MissionWaiting }> = [];
  const ready = missions.filter((mission) => mission.status === "ready").sort(byPriorityThenNumber);
  for (const mission of ready) {
    const decision = schedulingCheck(mission, [...current.values()], settings);
    if (decision.ok) {
      start.push(mission);
      current.set(mission.id, { ...mission, status: "in_progress" });
    } else {
      waiting.push({ mission, waiting: decision.waiting });
    }
  }
  return { start, waiting };
}

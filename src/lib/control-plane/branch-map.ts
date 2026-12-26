import type { BranchEvent, BranchEventKind, ISODateTime, Mission, Project, Release } from "./domain/types";

/**
 * The branch map of the Dashboard and of a project's overview: every branch
 * of the projects' repositories over time, as GitHub's webhook reported it
 * (github/webhook.ts), with what Kairen's missions add — the mission a branch
 * builds, and that it waits on the owner. Missions also stand in for the
 * events of branches that existed before the webhook was set up.
 *
 * Everything here is pure and serialisable: the server builds the data, the
 * browser derives each branch's state at the moment the owner travels to.
 */

export type BranchMapEventKind = Exclude<BranchEventKind, "lines"> | "waiting";

export interface BranchMapEvent {
  id: string;
  projectId: string;
  branch: string;
  kind: BranchMapEventKind;
  at: ISODateTime;
  message?: string;
  pullRequest?: { number: number; url: string };
  /** Lines added and deleted, on a merge GitHub reported. */
  lines?: { additions: number; deletions: number };
}

export interface BranchMapBranch {
  projectId: string;
  name: string;
  /** The mission building this branch, when Kairen opened it. */
  mission?: { number: number; title: string };
}

export interface BranchMapProject {
  id: string;
  name: string;
  slug: string;
}

/** A release shipped in the map's window, with the missions it carried. */
export interface BranchMapRelease {
  id: string;
  projectId: string;
  version: string;
  at: ISODateTime;
  notes?: string;
  missions: { number: number; title: string }[];
  url?: string;
}

export interface BranchMapData {
  projects: BranchMapProject[];
  branches: BranchMapBranch[];
  events: BranchMapEvent[];
  releases?: BranchMapRelease[];
  now: ISODateTime;
}

/** How far back the map reads, and how many events at most. */
export const BRANCH_MAP_DAYS = 14;
export const BRANCH_MAP_MAX_EVENTS = 2000;
/** How many merges without their lines one load reads from GitHub. */
export const BRANCH_MAP_LINES_PER_LOAD = 25;

/** The window, in hours, whose changed lines rank the projects on the map. */
export const BRANCH_MAP_ACTIVITY_HOURS = 6;

/**
 * Projects by lines changed (added + deleted) across their branches in the
 * recent window, most first; ties and projects without activity keep their order.
 */
function sortByRecentActivity(projects: BranchMapProject[], events: BranchMapEvent[], now: ISODateTime): BranchMapProject[] {
  const from = new Date(new Date(now).getTime() - BRANCH_MAP_ACTIVITY_HOURS * 3_600_000).toISOString();
  const score = new Map<string, number>();
  for (const { projectId, at, lines } of events) {
    if (lines && at >= from && at <= now) score.set(projectId, (score.get(projectId) ?? 0) + lines.additions + lines.deletions);
  }
  return projects.map((project, index) => ({ project, index, lines: score.get(project.id) ?? 0 })).sort((a, b) => b.lines - a.lines || a.index - b.index).map(({ project }) => project);
}

const branchKey =(projectId: string, branch: string) => `${projectId}\u0000${branch}`;

function firstAt(mission: Mission, statuses: readonly string[]): ISODateTime | undefined {
  return mission.history.find((change) => statuses.includes(change.to))?.at;
}

/**
 * The map's data: the stored events, plus for each mission with a branch the
 * events the webhook did not report (its start, its merge or cancellation,
 * a conflict Kairen found) and that it waits on the owner now.
 */
export function branchMapData(input: { projects: Project[]; missions: Mission[]; events: BranchEvent[]; releases?: Release[]; now: ISODateTime; since?: ISODateTime }): BranchMapData {
  const { projects, missions, now, since } = input;
  // A `lines` event only carries the figures of a merge stored without them.
  const linesOf = new Map<string, { additions: number; deletions: number }>();
  for (const event of input.events) if (event.kind === "lines" && event.lines) linesOf.set(branchKey(event.projectId, event.branch), event.lines);
  const events: BranchMapEvent[] = input.events.flatMap(({ id, projectId, branch, kind, at, message, pullRequest, lines }) => {
    if (kind === "lines") return [];
    const merged = lines ?? (kind === "merged" ? linesOf.get(branchKey(projectId, branch)) : undefined);
    return [{ id, projectId, branch, kind, at, ...(message ? { message } : {}), ...(pullRequest ? { pullRequest } : {}), ...(merged ? { lines: merged } : {}) }];
  });
  const reported = new Map<string, Set<BranchMapEventKind>>();
  for (const event of events) {
    const key = branchKey(event.projectId, event.branch);
    reported.set(key, (reported.get(key) ?? new Set()).add(event.kind));
  }
  const branches = new Map<string, BranchMapBranch>();
  for (const event of events) branches.set(branchKey(event.projectId, event.branch), { projectId: event.projectId, name: event.branch });

  for (const mission of missions) {
    const branch = mission.branch ?? mission.pullRequest?.branch;
    if (!branch) continue;
    const key = branchKey(mission.projectId, branch);
    const kinds = reported.get(key) ?? new Set<BranchMapEventKind>();
    const pullRequest = mission.pullRequest ? { number: mission.pullRequest.number, url: mission.pullRequest.url } : undefined;
    const add = (kind: BranchMapEventKind, at: ISODateTime | undefined, message?: string) => {
      if (!at || (since && at < since)) return;
      const lines = kind === "merged" ? linesOf.get(key) : undefined;
      events.push({ id: `mission:${mission.id}:${kind}`, projectId: mission.projectId, branch, kind, at, ...(message ? { message } : {}), ...(pullRequest ? { pullRequest } : {}), ...(lines ? { lines } : {}) });
    };
    if (!kinds.has("created") && !kinds.has("commit") && !kinds.has("pr_opened")) add("created", firstAt(mission, ["in_progress"]) ?? mission.createdAt);
    if (!kinds.has("merged") && !kinds.has("closed")) {
      if (mission.pullRequest?.state === "merged" || ["merged", "ready_for_release", "released"].includes(mission.status)) add("merged", firstAt(mission, ["merged"]) ?? mission.updatedAt);
      else if (mission.status === "cancelled") add("closed", firstAt(mission, ["cancelled"]) ?? mission.updatedAt);
    }
    if (mission.conflict && !kinds.has("conflict")) add("conflict", mission.conflict.detectedAt, `Conflict with ${mission.conflict.baseBranch}`);
    if (mission.status === "blocked") add("waiting", mission.blocker?.since ?? mission.history.at(-1)?.at ?? mission.updatedAt, mission.blocker?.message ?? "Waiting on you");
    branches.set(key, { projectId: mission.projectId, name: branch, mission: { number: mission.number, title: mission.title } });
  }

  events.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  return {
    projects: sortByRecentActivity(
      projects.map(({ id, name, slug }) => ({ id, name, slug })),
      events,
      now,
    ),
    branches: [...branches.values()].filter((branch) => events.some((event) => event.projectId === branch.projectId && event.branch === branch.name)),
    events,
    releases: (input.releases ?? [])
      .filter((release): release is Release & { releasedAt: ISODateTime } => release.status === "released" && release.releasedAt !== undefined && (!since || release.releasedAt >= since))
      .map((release) => ({
        id: release.id,
        projectId: release.projectId,
        version: release.version,
        at: release.releasedAt,
        ...(release.notes ? { notes: release.notes } : {}),
        missions: missions.filter((mission) => release.missionIds.includes(mission.id)).map((mission) => ({ number: mission.number, title: mission.title })),
        ...(release.githubUrl ? { url: release.githubUrl } : {}),
      }))
      .sort((a, b) => a.at.localeCompare(b.at)),
    now,
  };
}

// ----- states at a moment ----------------------------------------------------

export type BranchState = "running" | "waiting" | "conflict" | "merged" | "closed";

export interface BranchAt {
  branch: BranchMapBranch;
  state: BranchState;
  /** Still open at that moment. */
  open: boolean;
  openedAt: ISODateTime;
  endedAt?: ISODateTime;
  commits: BranchMapEvent[];
  last: BranchMapEvent;
  pullRequest?: { number: number; url: string };
}

/** Each branch as it stood at `at` (events after it are ignored); branches not opened yet are left out. */
export function branchesAt(data: BranchMapData, at: ISODateTime): BranchAt[] {
  const result: BranchAt[] = [];
  for (const branch of data.branches) {
    let current: BranchAt | undefined;
    for (const event of data.events) {
      if (event.at > at) break;
      if (event.projectId !== branch.projectId || event.branch !== branch.name) continue;
      // A branch opened again after it ended starts over.
      if (!current || (!current.open && (event.kind === "created" || event.kind === "commit" || event.kind === "pr_opened") && current.state !== "merged")) {
        current = { branch, state: "running", open: true, openedAt: event.at, commits: [], last: event };
      }
      current.last = event;
      if (event.pullRequest) current.pullRequest = event.pullRequest;
      if (!current.open) continue;
      switch (event.kind) {
        case "commit":
          current.commits.push(event);
          // A push after a conflict or a question is the work going on.
          current.state = "running";
          break;
        case "conflict":
        case "waiting":
          current.state = event.kind;
          break;
        case "merged":
        case "closed":
        case "deleted":
          current.state = event.kind === "merged" ? "merged" : "closed";
          current.open = false;
          current.endedAt = event.at;
          break;
      }
    }
    if (current) result.push(current);
  }
  return result;
}

// ----- compressed time -------------------------------------------------------

export interface TimeSegment {
  from: number;
  to: number;
  x0: number;
  x1: number;
  /** An idle stretch drawn at a fixed width. */
  idle: boolean;
}

export interface TimeScale {
  segments: TimeSegment[];
  width: number;
  x(time: number): number;
  time(x: number): number;
}

/**
 * A horizontal scale where every stretch without an event longer than
 * `idleMs` takes `idlePx`, so quiet nights and weekends do not push the
 * activity off screen. `times` are epoch milliseconds.
 */
export function compressedScale(times: number[], options: { start: number; end: number; left: number; pxPerHour: number; idleMs: number; idlePx: number }): TimeScale {
  const { start, end, left, pxPerHour, idleMs, idlePx } = options;
  const stops = [...new Set([start, end, ...times.filter((time) => time >= start && time <= end)])].sort((a, b) => a - b);
  const segments: TimeSegment[] = [];
  let x = left;
  for (let index = 1; index < stops.length; index += 1) {
    const from = stops[index - 1];
    const to = stops[index];
    const idle = to - from > idleMs;
    const width = idle ? idlePx : ((to - from) / 3_600_000) * pxPerHour;
    segments.push({ from, to, x0: x, x1: x + width, idle });
    x += width;
  }
  return {
    segments,
    width: x,
    x(time) {
      if (time <= start) return left;
      for (const segment of segments) if (time <= segment.to) return segment.x0 + (segment.x1 - segment.x0) * ((time - segment.from) / (segment.to - segment.from || 1));
      return x;
    },
    time(px) {
      if (px <= left) return start;
      for (const segment of segments) if (px <= segment.x1) return segment.from + (segment.to - segment.from) * ((px - segment.x0) / (segment.x1 - segment.x0 || 1));
      return end;
    },
  };
}

/** One line of the event feed. */
export function branchEventText(event: BranchMapEvent): string {
  const pr = event.pullRequest ? `PR #${event.pullRequest.number}` : "Pull request";
  switch (event.kind) {
    case "created":
      return `Branch ${event.branch} created`;
    case "commit":
      return event.message ? `Commit: ${event.message}` : "Commit pushed";
    case "pr_opened":
      return `${pr} opened`;
    case "conflict":
      return `${pr} has a merge conflict`;
    case "merged":
      return `${pr} merged`;
    case "closed":
      return `${pr} closed without merging`;
    case "deleted":
      return `Branch ${event.branch} deleted`;
    case "waiting":
      return event.message ?? "Waiting on you";
  }
}

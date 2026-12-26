import { roleDisplayName, type AvailableAgent } from "./agents/catalog";
import { isInDevelopment, isTerminal } from "./domain/mission-machine";
import type { MergePlan } from "./domain/merge-planner";
import { releaseReadiness, type ReleaseReadiness } from "./domain/release";
import type { Activity, ActivityActor, AgentRole, AgentRun, Decision, ISODateTime, Mission, MissionStatus, Project, Release } from "./domain/types";
import type { OpenExplorationRow } from "./overview";
import type { RunnerProgress } from "./runner-progress";
import type { ProjectUsage, RunUsage } from "./usage";

/**
 * Read models for the screens: pure functions of the stored entities, so
 * "what is happening on this project right now?" is computed the same way
 * on the dashboard and the overview, and is testable.
 */

export type ProjectHealth = "attention" | "blocked" | "working" | "idle";

export interface ProjectSummary {
  active: number;
  inDevelopment: number;
  /** With QA or code review. */
  inReview: number;
  /** Open pull requests with QA or code review. */
  pullRequestsInReview: number;
  waitingForYou: number;
  blocked: number;
  openPullRequests: number;
  readyToMerge: number;
  nextRelease?: { version: string; status: Release["status"]; total: number; ready: number };
  health: ProjectHealth;
  /** One line for the dashboard card. */
  headline: string;
}

function projectHealth(waitingForYou: number, blocked: number, active: number): ProjectHealth {
  return waitingForYou > 0 ? "attention" : blocked > 0 ? "blocked" : active > 0 ? "working" : "idle";
}

/** Whether a mission counts as active work on its project: neither finished nor only waiting for its release. */
function isActive(status: MissionStatus): boolean {
  return !isTerminal(status) && status !== "ready_for_release";
}

/**
 * A project's health from its missions' status counts alone — the same rule
 * as `summarizeProject`, for the sidebar, which is rendered on every screen
 * and should not read every mission of every project to draw a dot.
 */
export function healthFromCounts(counts: readonly { status: MissionStatus; count: number }[], waitingForYou: number): ProjectHealth {
  let blocked = 0;
  let active = 0;
  for (const { status, count } of counts) {
    if (status === "blocked") blocked += count;
    if (isActive(status)) active += count;
  }
  return projectHealth(waitingForYou, blocked, active);
}

/** How many missions are active from their status counts alone: `ProjectSummary.active` without reading every mission. */
export function activeFromCounts(counts: readonly { status: MissionStatus; count: number }[]): number {
  return counts.reduce((sum, { status, count }) => (isActive(status) ? sum + count : sum), 0);
}

/** The counters the project header shows beside its tabs, by tab segment. */
export type TabCounts = Partial<Record<string, number>>;

/** What the tab counters are made of: the header passes them from the workspace, the sidebar from a few small queries. */
export interface TabCountInputs {
  activeMissions: number;
  openExplorations: number;
  mergeQueue: number;
  /** Absent when the caller does not read the releases (the sidebar shows no Releases counter). */
  releaseReady?: boolean;
}

/** The project header's tab counters; the sidebar shows the same values for Missions, Explore and Merge queue. */
export function tabCounts(input: TabCountInputs): TabCounts {
  return {
    missions: input.activeMissions,
    explore: input.openExplorations,
    "merge-queue": input.mergeQueue,
    releases: input.releaseReady ? 1 : undefined,
  };
}

export function summarizeProject(missions: readonly Mission[], openDecisions: readonly Decision[], releases: readonly Release[]): ProjectSummary {
  const active = missions.filter((mission) => isActive(mission.status));
  const inDevelopment = missions.filter((mission) => mission.status === "in_progress" || mission.status === "testing" || mission.status === "review").length;
  const reviewing = missions.filter((mission) => mission.status === "testing" || mission.status === "review");
  const blocked = missions.filter((mission) => mission.status === "blocked").length;
  const openPullRequests = missions.filter((mission) => mission.pullRequest?.state === "open" && isInDevelopment(mission.status)).length;
  const readyToMerge = missions.filter((mission) => mission.status === "ready_to_merge").length;
  const next = releases.find((release) => release.status !== "released");
  const readiness = next ? releaseReadiness(next, missions) : undefined;

  const health = projectHealth(openDecisions.length, blocked, active.length);
  const parts: string[] = [];
  if (active.length) parts.push(`${active.length} active mission${active.length === 1 ? "" : "s"}`);
  if (openDecisions.length) parts.push(`${openDecisions.length} waiting for you`);
  if (readyToMerge) parts.push(`${readyToMerge} ready to merge`);
  if (blocked && !openDecisions.length) parts.push(`${blocked} blocked`);
  if (next?.status === "ready") parts.push(`v${next.version} ready for approval`);
  else if (readiness?.total) parts.push(`next release: ${readiness.total} change${readiness.total === 1 ? "" : "s"}`);

  return {
    active: active.length,
    inDevelopment,
    inReview: reviewing.length,
    pullRequestsInReview: reviewing.filter((mission) => mission.pullRequest?.state === "open").length,
    waitingForYou: openDecisions.length,
    blocked,
    openPullRequests,
    readyToMerge,
    nextRelease: next && readiness ? { version: next.version, status: next.status, total: readiness.total, ready: readiness.ready } : undefined,
    health,
    headline: parts.length ? parts.join(" · ") : "No active development",
  };
}

export interface ActiveWork {
  role: AgentRole;
  roleLabel: string;
  agentLabel: string;
  activity: string;
  missionId?: string;
  missionNumber?: number;
  since: ISODateTime;
  /** Handed to an agent outside Kairen (GitHub); Kairen is watching for its result. */
  external: boolean;
  externalUrl?: string;
}

/** What agents are doing right now: running runs, plus development handed to GitHub agents. `projectRunIds`: project-level runs in progress (the Coordinator's pass). */
export function activeWork(missions: readonly Mission[], runs: readonly AgentRun[], agents: readonly AvailableAgent[], projectRunIds: readonly string[] = []): ActiveWork[] {
  const byMission = new Map(missions.map((mission) => [mission.id, mission]));
  const label = (agentId: string) => agents.find((agent) => agent.id === agentId)?.label ?? agentId;
  const work: ActiveWork[] = [];
  for (const run of runs) {
    const mission = run.missionId ? byMission.get(run.missionId) : undefined;
    const running = run.status === "running" && (mission ? mission.activeRun?.runId === run.id : projectRunIds.includes(run.id));
    const dispatched = run.status === "dispatched" && mission?.status === "in_progress" && mission.dispatch?.mode === "external";
    if (!running && !dispatched) continue;
    work.push({
      role: run.role,
      roleLabel: roleDisplayName(run.role),
      agentLabel: label(run.agentId),
      activity: run.activity,
      missionId: mission?.id,
      missionNumber: mission?.number,
      since: run.startedAt,
      external: dispatched,
      externalUrl: run.externalUrl,
    });
  }
  // One entry per mission and role: the latest.
  const seen = new Set<string>();
  return work.filter((entry) => {
    const key = `${entry.missionId}:${entry.role}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export interface WorkspaceView {
  project: Project;
  missions: Mission[];
  openDecisions: Decision[];
  /** Decisions the owner already answered, for Recent decisions on the Overview. */
  resolvedDecisions: Decision[];
  releases: Release[];
  nextRelease?: Release;
  readiness?: ReleaseReadiness;
  mergePlan: MergePlan;
  runs: AgentRun[];
  summary: ProjectSummary;
  agents: AvailableAgent[];
  work: ActiveWork[];
  github: { connected: boolean; reason?: string };
  /** Tokens and cost since the project began, by role and by mission. */
  usage: ProjectUsage;
  /** Every run's usage with when it started: places each cost in its development round. */
  runUsage: RunUsage[];
  /** Explorations neither archived nor turned into a mission, most recently active first. */
  openExplorations: OpenExplorationRow[];
  /** The live runs' progress reports (their plan, model and latest action), for In motion and the AI team. */
  progress: RunnerProgress[];
}

/** Board columns of the Missions screen, in workflow order. */
export const BOARD_COLUMNS: Array<{ id: string; label: string; statuses: Mission["status"][] }> = [
  { id: "attention", label: "Blocked", statuses: ["blocked"] },
  { id: "intake", label: "Inbox & refining", statuses: ["inbox", "refining"] },
  { id: "ready", label: "Ready", statuses: ["ready"] },
  { id: "development", label: "In progress", statuses: ["in_progress"] },
  { id: "validation", label: "Testing & review", statuses: ["testing", "review"] },
  { id: "merge", label: "Ready to merge", statuses: ["ready_to_merge"] },
  { id: "done", label: "Merged & releasing", statuses: ["merged", "ready_for_release"] },
  { id: "released", label: "Released", statuses: ["released"] },
  { id: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
];

// ----- the mission timeline's steps, opened ----------------------------------------------

/** What happened within one timeline step: the activity recorded and the agent runs made there. */
export interface StepDetail {
  activity: Activity[];
  runs: AgentRun[];
}

/** The step a status belongs to, in `missionTimeline`'s ids. */
const STEP_OF_STATUS: Partial<Record<MissionStatus, string>> = {
  inbox: "refinement",
  refining: "refinement",
  ready: "assigned",
  in_progress: "developed",
  testing: "qa",
  review: "review",
  ready_to_merge: "merged",
  merged: "merged",
  ready_for_release: "release",
  released: "release",
};

/** The step each agent works in, whatever the mission's status when it wrote. */
const STEP_OF_ROLE: Partial<Record<ActivityActor, string>> = {
  product_owner: "refinement",
  product_design: "specified",
  developer: "developed",
  qa: "qa",
  code_review: "review",
  merge: "merged",
  release_manager: "release",
};

/** The status the mission was in at `at`, looking past blocks and cancellation to the step it stopped on. */
function statusAt(mission: Mission, at: ISODateTime): MissionStatus {
  let status: MissionStatus = "inbox";
  for (const change of mission.history) {
    if (change.at > at) break;
    if (change.to !== "blocked" && change.to !== "cancelled") status = change.to;
  }
  return status;
}

/**
 * Sorts a mission's activity and runs into its timeline steps, so a step
 * can be opened to see what happened there. The agents' own entries go to
 * their step; Kairen's, GitHub's and the human's to the step the mission
 * was in at the time — except the request itself, which is the first step's.
 * Newest first within a step.
 */
export function timelineDetails(mission: Mission, activity: readonly Activity[], runs: readonly AgentRun[]): Record<string, StepDetail> {
  const details: Record<string, StepDetail> = {};
  const into = (step: string) => (details[step] ??= { activity: [], runs: [] });
  for (const entry of activity) {
    let step = STEP_OF_ROLE[entry.actor] ?? STEP_OF_STATUS[statusAt(mission, entry.at)] ?? "received";
    if (entry.actor === "github" && /^PR #\d+ opened/.test(entry.message)) step = "pull_request";
    else if (entry.actor === "human" && /^New request:/.test(entry.message)) step = "received";
    into(step).activity.push(entry);
  }
  for (const run of runs) into(STEP_OF_ROLE[run.role] ?? STEP_OF_STATUS[statusAt(mission, run.startedAt)] ?? "received").runs.push(run);
  for (const detail of Object.values(details)) {
    detail.activity.sort((a, b) => b.at.localeCompare(a.at));
    detail.runs.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }
  return details;
}

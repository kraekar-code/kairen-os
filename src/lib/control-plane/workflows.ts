import { ROLE_INFO } from "./agents/catalog";
import { mergesAutomatically } from "./autopilot";
import { RESPONSIBLE, seatedAgent, STALE_AFTER_HOURS, type ProjectState } from "./control-center";
import type { Decision, ExplorationListing, Mission, MissionPriority, MissionStatus } from "./domain/types";
import { explorationNextAction, type ExplorationActivity } from "./explorations";

/**
 * The Workflows screen's read model: every active mission and exploration of
 * every project as one work item, what needs the owner and why, and the
 * figures around the list (counts, health, funnel, workload, recent activity).
 * Pure functions of what the stores hold; nothing here is stored.
 */

export const WORKFLOW_STAGES = ["exploration", "ready_for_mission", "in_progress", "in_review", "ready_to_merge"] as const;

export type WorkflowStage = (typeof WORKFLOW_STAGES)[number];

export const WORKFLOW_STAGE_LABEL: Record<WorkflowStage, string> = {
  exploration: "Exploration",
  ready_for_mission: "Ready for Mission",
  in_progress: "In Progress",
  in_review: "In Review",
  ready_to_merge: "Ready to Merge",
};

export const WORKFLOW_TYPES = ["mission", "exploration"] as const;

export type WorkflowType = (typeof WORKFLOW_TYPES)[number];

export const WORKFLOW_STATUSES = ["exploring", "waiting_input", "needs_decision", "ready_to_convert", "queued", "in_progress", "in_review", "ready_to_merge", "blocked"] as const;

export type WorkflowStatus = (typeof WORKFLOW_STATUSES)[number];

export const ATTENTION_REASONS = ["blocked", "ci_failed", "decision", "ready_to_convert", "needs_decision", "waiting_input", "exploration_failed", "pr_review", "merge_approval", "inactive"] as const;

export type WorkflowAttentionReason = (typeof ATTENTION_REASONS)[number];

export interface WorkflowAttention {
  reason: WorkflowAttentionReason;
  /** A sentence a human reads: why this item waits for them. */
  message: string;
  cta: { label: string; href: string };
}

export interface WorkflowItem {
  /** `mission:<id>` or `exploration:<id>`. */
  key: string;
  type: WorkflowType;
  id: string;
  number: number;
  title: string;
  projectSlug: string;
  projectName: string;
  status: WorkflowStatus;
  stage: WorkflowStage;
  /** A blocked mission keeps the stage it will resume in. */
  blocked: boolean;
  /** The agent or owner who makes the next move. */
  agent: string;
  nextStep: string;
  updatedAt: string;
  /** Explorations carry no priority of their own: they count as normal. */
  priority: MissionPriority;
  href: string;
  attention?: WorkflowAttention;
}

/** An exploration as the model reads it: a listing of any status, of the project `projectId`, with its activity derived by the caller. */
export interface WorkflowExploration extends ExplorationListing {
  projectId: string;
  activity?: ExplorationActivity;
}

export interface WorkflowInput {
  projects: readonly ProjectState[];
  explorations: readonly WorkflowExploration[];
  /** Open decisions of the projects; a mission one is asked on needs its owner. */
  openDecisions?: readonly Decision[];
  /** The clock, in ms. */
  now: number;
}

/** An active item untouched for longer than this many hours is flagged as inactive. */
export const INACTIVE_AFTER_HOURS = STALE_AFTER_HOURS * 3;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

const MISSION_STAGE: Partial<Record<MissionStatus, WorkflowStage>> = {
  inbox: "in_progress",
  refining: "in_progress",
  ready: "in_progress",
  in_progress: "in_progress",
  testing: "in_review",
  review: "in_review",
  ready_to_merge: "ready_to_merge",
};

const MISSION_STATUS: Partial<Record<MissionStatus, WorkflowStatus>> = {
  inbox: "queued",
  refining: "queued",
  ready: "queued",
  in_progress: "in_progress",
  testing: "in_review",
  review: "in_review",
  ready_to_merge: "ready_to_merge",
};

const MISSION_NEXT_STEP: Partial<Record<MissionStatus, string>> = {
  inbox: "Product Owner refines the request",
  refining: "Product Owner refines the request",
  ready: "Developer picks it up",
  in_progress: "Developer implements the mission",
  testing: "QA validates the pull request",
  review: "Code review of the pull request",
  ready_to_merge: "Merge the pull request",
};

function missionItem(state: ProjectState, mission: Mission, now: number, decided: ReadonlySet<string>): WorkflowItem | undefined {
  const { project, agents } = state;
  const blocked = mission.status === "blocked";
  const effective = blocked ? mission.blocker?.resumeStatus : mission.status;
  const stage = effective ? MISSION_STAGE[effective] : undefined;
  if (!effective || !stage) return undefined;
  const role = mission.activeRun?.role ?? RESPONSIBLE[effective] ?? "developer";
  const base = `/projects/${project.slug}`;
  const href = `${base}/missions/${mission.number}`;
  const pullRequest = mission.pullRequest && !mission.pullRequest.simulated && mission.pullRequest.state === "open" ? mission.pullRequest : undefined;

  let attention: WorkflowAttention | undefined;
  if (blocked) {
    attention = { reason: "blocked", message: mission.blocker?.message ?? "This mission is blocked.", cta: { label: "Unblock", href } };
  } else if (pullRequest?.checks === "failing") {
    attention = { reason: "ci_failed", message: `CI failed on PR #${pullRequest.number}.`, cta: { label: "Fix CI", href } };
  } else if (decided.has(mission.id)) {
    attention = { reason: "decision", message: "Kairen waits for your decision on this mission.", cta: { label: "Answer decision", href } };
  } else if (effective === "ready_to_merge" && !mergesAutomatically(project, mission)) {
    attention = { reason: "merge_approval", message: "Validated and waiting for your approval to merge.", cta: { label: "Approve merge", href: `${base}/merge-queue` } };
  } else if ((effective === "testing" || effective === "review") && pullRequest && mission.track !== "autopilot") {
    attention = { reason: "pr_review", message: `PR #${pullRequest.number} is in review and waits for you.`, cta: { label: "Review PR", href } };
  } else if (!mission.activeRun && now - Date.parse(mission.updatedAt) > INACTIVE_AFTER_HOURS * HOUR_MS) {
    attention = { reason: "inactive", message: `No activity for more than ${INACTIVE_AFTER_HOURS} hours.`, cta: { label: "Open mission", href } };
  }

  return {
    key: `mission:${mission.id}`,
    type: "mission",
    id: mission.id,
    number: mission.number,
    title: mission.title,
    projectSlug: project.slug,
    projectName: project.name,
    status: blocked ? "blocked" : (MISSION_STATUS[effective] ?? "in_progress"),
    stage,
    blocked,
    agent: seatedAgent(project, agents, role) ?? ROLE_INFO[role].label,
    nextStep: (blocked ? mission.blocker?.message : mission.waiting?.message) ?? MISSION_NEXT_STEP[effective] ?? "",
    updatedAt: mission.updatedAt,
    priority: mission.priority,
    href,
    ...(attention ? { attention } : {}),
  };
}

function explorationItem(state: ProjectState, exploration: WorkflowExploration, now: number): WorkflowItem | undefined {
  if (exploration.status !== "open") return undefined;
  const { project } = state;
  const href = `/projects/${project.slug}/explore/${exploration.number}`;
  const next = explorationNextAction(exploration);
  const failed = exploration.activity === "failed";

  let status: WorkflowStatus = "exploring";
  let stage: WorkflowStage = "exploration";
  let nextStep = exploration.activity === "analysing" ? "Deep analysis is running" : "Explorer works on the conversation";
  let attention: WorkflowAttention | undefined;
  if (next === "Brouillon prêt") {
    status = "ready_to_convert";
    stage = "ready_for_mission";
    nextStep = "Review the mission draft and create the mission";
    attention = { reason: "ready_to_convert", message: "The Explorer's mission draft is ready to become a mission.", cta: { label: "Turn into mission", href } };
  } else if (failed) {
    nextStep = "The last answer failed; send the question again";
    attention = { reason: "exploration_failed", message: "The Explorer could not answer the last question.", cta: { label: "Open exploration", href } };
  } else if (next === "Analyse proposée") {
    status = "needs_decision";
    nextStep = "Decide on the proposed analysis";
    attention = { reason: "needs_decision", message: "The Explorer proposed a deep analysis and waits for your decision.", cta: { label: "Review proposal", href } };
  } else if (next === "À vous" && !exploration.activity) {
    status = "waiting_input";
    nextStep = "Answer the Explorer";
    attention = { reason: "waiting_input", message: "The Explorer answered and waits for your feedback.", cta: { label: "Reply", href } };
  }
  if (!attention && !exploration.activity && now - Date.parse(exploration.updatedAt) > INACTIVE_AFTER_HOURS * HOUR_MS) {
    attention = { reason: "inactive", message: `No activity for more than ${INACTIVE_AFTER_HOURS} hours.`, cta: { label: "Open exploration", href } };
  }

  return {
    key: `exploration:${exploration.id}`,
    type: "exploration",
    id: exploration.id,
    number: exploration.number,
    title: exploration.title,
    projectSlug: project.slug,
    projectName: project.name,
    status,
    stage,
    blocked: false,
    agent: "Explorer",
    nextStep,
    updatedAt: exploration.updatedAt,
    priority: "normal",
    href,
    ...(attention ? { attention } : {}),
  };
}

/** The default order: what needs the owner first, then blocked items, then the most recently updated. */
export function sortWorkflowItems(items: readonly WorkflowItem[]): WorkflowItem[] {
  return [...items].sort(
    (a, b) =>
      Number(Boolean(b.attention)) - Number(Boolean(a.attention)) ||
      Number(b.blocked) - Number(a.blocked) ||
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.key.localeCompare(b.key),
  );
}

/** Every active mission and exploration of the projects, one item each, in the default order. */
export function workflowItems({ projects, explorations, openDecisions = [], now }: WorkflowInput): WorkflowItem[] {
  const decided = new Set(openDecisions.filter((decision) => decision.status === "open" && decision.missionId).map((decision) => decision.missionId!));
  const items: WorkflowItem[] = [];
  for (const state of projects) {
    for (const mission of state.missions) {
      const item = missionItem(state, mission, now, decided);
      if (item) items.push(item);
    }
    for (const exploration of explorations) {
      if (exploration.projectId !== state.project.id) continue;
      const item = explorationItem(state, exploration, now);
      if (item) items.push(item);
    }
  }
  return sortWorkflowItems(items);
}

// ----- filters ----------------------------------------------------------------------------------

export interface WorkflowFilters {
  type?: WorkflowType;
  /** A project slug. */
  project?: string;
  status?: WorkflowStatus;
  agent?: string;
  priority?: MissionPriority;
  /** Matches the title, project, agent, next step and `#number`, case-insensitively. */
  search?: string;
  onlyAttention?: boolean;
}

/** The items that satisfy every filter set; the order is kept. */
export function filterWorkflowItems(items: readonly WorkflowItem[], filters: WorkflowFilters): WorkflowItem[] {
  const search = filters.search?.trim().toLowerCase();
  return items.filter((item) => {
    if (filters.type && item.type !== filters.type) return false;
    if (filters.project && item.projectSlug !== filters.project) return false;
    if (filters.status && item.status !== filters.status) return false;
    if (filters.agent && item.agent !== filters.agent) return false;
    if (filters.priority && item.priority !== filters.priority) return false;
    if (filters.onlyAttention && !item.attention) return false;
    if (search && ![item.title, item.projectName, item.projectSlug, item.agent, item.nextStep, `#${item.number}`].some((field) => field.toLowerCase().includes(search))) return false;
    return true;
  });
}

// ----- the figures ------------------------------------------------------------------------------

export interface WorkflowMetrics {
  total: number;
  projects: number;
  attention: number;
  missions: number;
  explorations: number;
  readyToConvert: number;
  blocked: number;
}

export function workflowMetrics(items: readonly WorkflowItem[]): WorkflowMetrics {
  const count = (test: (item: WorkflowItem) => boolean) => items.filter(test).length;
  return {
    total: items.length,
    projects: new Set(items.map((item) => item.projectSlug)).size,
    attention: count((item) => Boolean(item.attention)),
    missions: count((item) => item.type === "mission"),
    explorations: count((item) => item.type === "exploration"),
    readyToConvert: count((item) => item.status === "ready_to_convert"),
    blocked: count((item) => item.blocked),
  };
}

export const HEALTH_BUCKETS = ["exploring", "ready_for_mission", "in_progress", "in_review", "ready_to_merge", "blocked"] as const;

export type HealthBucket = (typeof HEALTH_BUCKETS)[number];

export interface WorkflowHealth {
  /** Every item counted once: a blocked one in "blocked", the others in their stage. */
  distribution: Array<{ bucket: HealthBucket; count: number; percent: number }>;
  /** healthy: at most 15% blocked; at_risk: at most 30%; else critical; an empty workflow is healthy. */
  status: "healthy" | "at_risk" | "critical";
}

export function workflowHealth(items: readonly WorkflowItem[]): WorkflowHealth {
  const bucketOf = (item: WorkflowItem): HealthBucket => (item.blocked ? "blocked" : item.stage === "exploration" ? "exploring" : item.stage);
  const distribution = HEALTH_BUCKETS.map((bucket) => {
    const count = items.filter((item) => bucketOf(item) === bucket).length;
    return { bucket, count, percent: items.length ? Math.round((count / items.length) * 100) : 0 };
  });
  const blocked = distribution.find((entry) => entry.bucket === "blocked")!.count;
  const share = items.length ? blocked / items.length : 0;
  return { distribution, status: share <= 0.15 ? "healthy" : share <= 0.3 ? "at_risk" : "critical" };
}

export interface ExplorationFunnel {
  /** Open explorations still being explored. */
  exploring: number;
  /** Open explorations whose proposed analysis waits for a decision. */
  readyForDecision: number;
  /** Open explorations with a mission draft. */
  readyToConvert: number;
  /** Explorations turned into a mission within the window. */
  convertedRecently: number;
  windowDays: number;
}

export function explorationFunnel(explorations: readonly WorkflowExploration[], now: number, windowDays = 30): ExplorationFunnel {
  const funnel: ExplorationFunnel = { exploring: 0, readyForDecision: 0, readyToConvert: 0, convertedRecently: 0, windowDays };
  const since = now - windowDays * DAY_MS;
  for (const exploration of explorations) {
    if (exploration.status === "converted") {
      const at = Date.parse(exploration.updatedAt);
      if (at >= since && at <= now) funnel.convertedRecently += 1;
      continue;
    }
    if (exploration.status !== "open") continue;
    const next = explorationNextAction(exploration);
    if (next === "Brouillon prêt") funnel.readyToConvert += 1;
    else if (next === "Analyse proposée") funnel.readyForDecision += 1;
    else funnel.exploring += 1;
  }
  return funnel;
}

export interface AgentWorkload {
  agent: string;
  items: number;
  /** Of those, the items that need the owner. */
  attention: number;
  /** Share of all active items, in percent. */
  percent: number;
}

/** What each agent has on its plate, the busiest first. */
export function agentWorkload(items: readonly WorkflowItem[]): AgentWorkload[] {
  const byAgent = new Map<string, { items: number; attention: number }>();
  for (const item of items) {
    const entry = byAgent.get(item.agent) ?? { items: 0, attention: 0 };
    entry.items += 1;
    if (item.attention) entry.attention += 1;
    byAgent.set(item.agent, entry);
  }
  return [...byAgent.entries()]
    .map(([agent, { items: count, attention }]) => ({ agent, items: count, attention, percent: items.length ? Math.round((count / items.length) * 100) : 0 }))
    .sort((a, b) => b.items - a.items || a.agent.localeCompare(b.agent));
}

export interface RecentActivity {
  key: string;
  text: string;
  at: string;
  href: string;
}

/** The latest updates across the items, newest first. */
export function recentActivity(items: readonly WorkflowItem[], limit = 10): RecentActivity[] {
  return [...items]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.key.localeCompare(b.key))
    .slice(0, limit)
    .map((item) => ({
      key: item.key,
      text: `${item.type === "mission" ? "Mission" : "Exploration"} #${item.number} ${item.attention ? item.attention.message.replace(/\.$/, "") : item.nextStep}: ${item.title}`,
      at: item.updatedAt,
      href: item.href,
    }));
}

export interface WorkflowsView {
  /** Every active item, in the default order; filter with `filterWorkflowItems`. */
  items: WorkflowItem[];
  metrics: WorkflowMetrics;
  health: WorkflowHealth;
  funnel: ExplorationFunnel;
  workload: AgentWorkload[];
  activity: RecentActivity[];
}

export function workflowsView(input: WorkflowInput): WorkflowsView {
  const items = workflowItems(input);
  return {
    items,
    metrics: workflowMetrics(items),
    health: workflowHealth(items),
    funnel: explorationFunnel(input.explorations, input.now),
    workload: agentWorkload(items),
    activity: recentActivity(items),
  };
}

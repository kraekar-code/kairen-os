import { ROLE_INFO, roleDisplayName, teamWithDefaults, type AvailableAgent } from "./agents/catalog";
import { AGENT_ROLES, type AgentRole, type Mission, type MissionMode, type MissionPriority, type MissionStatus, type Project } from "./domain/types";
import type { ActiveWork, ProjectSummary } from "./views";

/**
 * The control center's cross-project read models (the dashboard and the
 * Missions, Agents and Pull requests screens): what moves through the
 * pipeline, who works on what, and the few counts the header leads with.
 * Pure functions of each project's missions and the work in progress, like
 * views.ts is for one project.
 */

/** What the control center reads of one project. */
export interface ProjectState {
  project: Project;
  missions: Mission[];
  agents: AvailableAgent[];
  /** Agents working right now (views.ts `activeWork`). */
  work: ActiveWork[];
}

// ----- the active/archived project filter -----------------------------------------------------

export const PROJECT_VIEWS = ["active", "archived"] as const;

export type ProjectListView = (typeof PROJECT_VIEWS)[number];

export const DEFAULT_PROJECT_VIEW: ProjectListView = "active";

/** The Dashboard and Projects screens' filter, from its URL query string; anything else falls back to "active". */
export function parseProjectView(value: unknown): ProjectListView {
  return PROJECT_VIEWS.find((view) => view === value) ?? DEFAULT_PROJECT_VIEW;
}

/** The agent seated in a role on the project's team, by name: "Claude Code". */
export function seatedAgent(project: Pick<Project, "team">, agents: AvailableAgent[], role: AgentRole): string | undefined {
  const seat = teamWithDefaults(project.team, agents).find((assignment) => assignment.role === role);
  return seat ? (agents.find((agent) => agent.id === seat.agentId)?.label ?? seat.agentId) : undefined;
}

// ----- the headline counts ------------------------------------------------------------------

export interface ControlCenterKpis {
  activeMissions: number;
  inReview: number;
  agentsWorking: number;
  readyToMerge: number;
  waitingForYou: number;
}

export function controlCenterKpis(projects: ReadonlyArray<{ summary: ProjectSummary; work: readonly ActiveWork[] }>): ControlCenterKpis {
  const sum = (count: (entry: (typeof projects)[number]) => number) => projects.reduce((total, entry) => total + count(entry), 0);
  return {
    activeMissions: sum((entry) => entry.summary.active),
    inReview: sum((entry) => entry.summary.inReview),
    agentsWorking: sum((entry) => entry.work.length),
    readyToMerge: sum((entry) => entry.summary.readyToMerge),
    waitingForYou: sum((entry) => entry.summary.waitingForYou),
  };
}

// ----- split relationships --------------------------------------------------------------------

/** A mission a split relationship points at; `title` and `status` are missing when it cannot be found. */
export interface MissionReference {
  id: string;
  number: number;
  title?: string;
  status?: MissionStatus;
}

/**
 * Which missions belong together through a split: the one a mission was split
 * from, and the ones it was split into. Navigational context only — no
 * hierarchy or progress is derived from it.
 */
export interface SplitRelation {
  /** The mission a split created this one from, when it did. */
  parentMissionId?: string;
  parent?: MissionReference;
  /** The missions a split created from this one, by number. */
  childMissionIds: string[];
  children: MissionReference[];
}

function reference(mission: Mission): MissionReference {
  return { id: mission.id, number: mission.number, title: mission.title, status: mission.status };
}

/** Every mission's split relationship, keyed by mission id; a mission no split touched has no entry. */
export function splitRelations(missions: readonly Mission[]): Map<string, SplitRelation> {
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  const children = new Map<string, Mission[]>();
  for (const mission of missions) {
    if (!mission.splitFrom) continue;
    const siblings = children.get(mission.splitFrom.id) ?? [];
    siblings.push(mission);
    children.set(mission.splitFrom.id, siblings);
  }
  const relations = new Map<string, SplitRelation>();
  for (const mission of missions) {
    const parts = (children.get(mission.id) ?? []).sort((a, b) => a.number - b.number);
    if (!mission.splitFrom && parts.length === 0) continue;
    const parent = mission.splitFrom ? byId.get(mission.splitFrom.id) : undefined;
    relations.set(mission.id, {
      parentMissionId: mission.splitFrom?.id,
      parent: mission.splitFrom ? (parent ? reference(parent) : { id: mission.splitFrom.id, number: mission.splitFrom.number }) : undefined,
      childMissionIds: parts.map((part) => part.id),
      children: parts.map(reference),
    });
  }
  return relations;
}

/** One mission's split relationship among its project's missions; empty when no split touched it. */
export function splitRelation(mission: Mission, missions: readonly Mission[]): SplitRelation {
  return splitRelations(missions).get(mission.id) ?? { childMissionIds: [], children: [] };
}

// ----- the engineering workflow ---------------------------------------------------------------

export const WORKFLOW_COLUMNS: ReadonlyArray<{ id: string; label: string; statuses: readonly MissionStatus[] }> = [
  { id: "inbox", label: "Inbox", statuses: ["inbox"] },
  { id: "refining", label: "Refining", statuses: ["refining"] },
  { id: "ready", label: "Ready for dev", statuses: ["ready"] },
  { id: "in_progress", label: "In progress", statuses: ["in_progress"] },
  { id: "review", label: "Review", statuses: ["testing", "review"] },
  { id: "ready_to_merge", label: "Ready to merge", statuses: ["ready_to_merge"] },
];

/** Who makes a mission's next move in each status. */
export const RESPONSIBLE: Partial<Record<MissionStatus, AgentRole>> = {
  inbox: "product_owner",
  refining: "product_owner",
  ready: "developer",
  in_progress: "developer",
  testing: "qa",
  review: "code_review",
  ready_to_merge: "merge",
};

export interface WorkflowItem {
  missionId: string;
  number: number;
  title: string;
  /** Where the mission stands; a blocked mission sits in the column it will resume in. */
  status: MissionStatus;
  priority: MissionPriority;
  /** How it is driven: its track, or `guided` when it has none. */
  mode?: MissionMode;
  projectName: string;
  projectSlug: string;
  /** The agent responsible for the next move, and who fills that seat. */
  role: AgentRole;
  roleLabel: string;
  agentLabel?: string;
  /** An agent is on it right now. */
  working: boolean;
  /** What it waits for, when it waits. */
  note?: string;
  pullRequest?: { number: number; url: string };
  updatedAt: string;
  /** The split it came from or was split into, when a split touched it. */
  split?: SplitRelation;
}

export interface WorkflowColumn {
  id: string;
  label: string;
  items: WorkflowItem[];
}

const PRIORITY_ORDER: Record<MissionPriority, number> = { urgent: 0, high: 1, normal: 2, low: 3 };

/** A board mission untouched for longer than this many hours counts as "sans mouvement". */
export const STALE_AFTER_HOURS = 24;

/** Missions merged or released within this many days count as shipped this week. */
export const SHIPPED_WINDOW_DAYS = 7;

const HOUR_MS = 3_600_000;

/** Every project's missions in the pipeline, column by column: work in progress first, then by priority and recency. `projectSlug` restricts the board to one project. */
export function workflowBoard(projects: readonly ProjectState[], options: { projectSlug?: string } = {}): WorkflowColumn[] {
  const columns = WORKFLOW_COLUMNS.map((column) => ({ id: column.id, label: column.label, items: [] as WorkflowItem[] }));
  for (const { project, missions, agents, work } of projects) {
    if (options.projectSlug && project.slug !== options.projectSlug) continue;
    const workingOn = new Map(work.filter((entry) => entry.missionId).map((entry) => [entry.missionId!, entry.role]));
    const relations = splitRelations(missions);
    for (const mission of missions) {
      const status = mission.status === "blocked" ? mission.blocker?.resumeStatus : mission.status;
      const index = status ? WORKFLOW_COLUMNS.findIndex((column) => column.statuses.includes(status)) : -1;
      if (!status || index < 0) continue;
      const role = workingOn.get(mission.id) ?? mission.activeRun?.role ?? RESPONSIBLE[status]!;
      columns[index].items.push({
        missionId: mission.id,
        number: mission.number,
        title: mission.title,
        status: mission.status,
        priority: mission.priority,
        mode: mission.track ?? "guided",
        projectName: project.name,
        projectSlug: project.slug,
        role,
        roleLabel: roleDisplayName(role),
        agentLabel: seatedAgent(project, agents, role),
        working: workingOn.has(mission.id),
        note: mission.blocker?.message ?? mission.waiting?.message,
        pullRequest: mission.pullRequest && !mission.pullRequest.simulated ? { number: mission.pullRequest.number, url: mission.pullRequest.url } : undefined,
        updatedAt: mission.updatedAt,
        ...(relations.has(mission.id) ? { split: relations.get(mission.id) } : {}),
      });
    }
  }
  for (const column of columns) {
    column.items.sort(
      (a, b) =>
        Number(b.working) - Number(a.working) ||
        Number(b.status === "blocked") - Number(a.status === "blocked") ||
        PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  }
  return columns;
}

export interface MissionTiles {
  /** Open decisions waiting for the owner. */
  decisions: number;
  blocked: number;
  /** Board missions whose last update is older than STALE_AFTER_HOURS. */
  stale: number;
  /** Missions merged or released in the last SHIPPED_WINDOW_DAYS days. */
  shipped: number;
}

/**
 * The missions screen's four figures, from the board and the projects it was
 * built from (`projectSlug` must match the one the board was filtered with).
 */
export function missionTiles(columns: readonly WorkflowColumn[], projects: readonly ProjectState[], openDecisions: number, now: number, projectSlug?: string): MissionTiles {
  const items = columns.flatMap((column) => column.items);
  const shippedStatuses: readonly MissionStatus[] = ["merged", "released"];
  const since = now - SHIPPED_WINDOW_DAYS * 24 * HOUR_MS;
  const shipped = projects
    .filter(({ project }) => !projectSlug || project.slug === projectSlug)
    .flatMap(({ missions }) => missions)
    .filter((mission) => shippedStatuses.includes(mission.status) && Date.parse(mission.updatedAt) >= since && Date.parse(mission.updatedAt) <= now).length;
  return {
    decisions: openDecisions,
    blocked: items.filter((item) => item.status === "blocked").length,
    stale: items.filter((item) => now - Date.parse(item.updatedAt) > STALE_AFTER_HOURS * HOUR_MS).length,
    shipped,
  };
}

// ----- the pull requests screen ------------------------------------------------------------------

/** Which Kairen page currently lets you act on a pull request. */
export type PullRequestStage = "mission" | "merge" | "release";

export interface PullRequestRoute {
  stage: PullRequestStage;
  href: string;
}

/**
 * Where a pull request's next action happens: its mission while the mission
 * is still being implemented, tested or looped back to the developer; the
 * merge queue once the Merge agent is the one to sequence or merge it; the
 * releases page once it is merged and only needs your release approval.
 */
export function pullRequestRoute(project: Pick<Project, "slug">, mission: Pick<Mission, "number" | "status">): PullRequestRoute {
  const { slug } = project;
  switch (mission.status) {
    case "ready_to_merge":
      return { stage: "merge", href: `/projects/${slug}/merge-queue` };
    case "merged":
    case "ready_for_release":
      return { stage: "release", href: `/projects/${slug}/releases` };
    default:
      return { stage: "mission", href: `/projects/${slug}/missions/${mission.number}` };
  }
}

// ----- the AI team ----------------------------------------------------------------------------

export interface RosterWork extends ActiveWork {
  projectName: string;
  projectSlug: string;
  missionTitle?: string;
}

export interface RosterEntry {
  role: AgentRole;
  label: string;
  /** Who fills the role across the projects, by name: "Claude", "Claude Code". */
  agents: string[];
  /** What it is doing right now, the longest-running first. */
  work: RosterWork[];
}

/** The AI team across every project, role by role in pipeline order: who is seated there and what they work on right now. */
export function agentRoster(projects: readonly ProjectState[]): RosterEntry[] {
  return AGENT_ROLES.flatMap((role) => {
    const agents = new Set<string>();
    const work: RosterWork[] = [];
    for (const { project, missions, agents: available, work: active } of projects) {
      const seated = seatedAgent(project, available, role);
      if (seated) agents.add(seated);
      for (const entry of active) {
        if (entry.role !== role) continue;
        work.push({ ...entry, projectName: project.name, projectSlug: project.slug, missionTitle: missions.find((mission) => mission.id === entry.missionId)?.title });
      }
    }
    if (agents.size === 0 && work.length === 0) return [];
    work.sort((a, b) => a.since.localeCompare(b.since));
    return [{ role, label: ROLE_INFO[role].label, agents: [...agents], work }];
  });
}

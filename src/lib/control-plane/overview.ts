import { resolveModel, ROLE_INFO, roleDisplayName, teamWithDefaults, type AvailableAgent } from "./agents/catalog";
import { RESPONSIBLE, seatedAgent, WORKFLOW_COLUMNS } from "./control-center";
import { isActive } from "./domain/mission-machine";
import { flagOverrideVariable, pendingBreakingFlags } from "./domain/release";
import { newestFirst } from "./domain/scheduling";
import type { AttentionItem } from "./attention";
import { explorationNextAction, type ExplorationActivity, type ExplorationNextAction } from "./explorations";
import type { AgentRole, Decision, ExplorationListing, Idea, ISODateTime, Mission, MissionStatus, Project, Release, StaleDesignSystemPullRequest, TokenUsage } from "./domain/types";
import { latestAction, planPercent, type RunnerProgress } from "./runner-progress";
import { EMPTY_USAGE, sumUsage, totalTokens, type RunUsage } from "./usage";

/**
 * The Overview's read models below Needs your attention (Mission #17): the
 * missions in flight as a compact table, and where the project's cost went
 * from kickoff to delivery, with the rework worth looking at. Pure functions
 * of the workspace view, like attention.ts.
 */

// ----- missions in flight ------------------------------------------------------------------------

/** Where a mission in flight stands for the human: blocked and waiting for you are the ones to look at. */
export type InFlightState = "blocked" | "waiting" | "working" | "queued";

export const IN_FLIGHT_STATE_LABEL: Record<InFlightState, string> = {
  blocked: "Blocked",
  waiting: "Waiting for you",
  working: "Working",
  queued: "Queued",
};

export interface InFlightRow {
  missionId: string;
  number: number;
  title: string;
  status: MissionStatus;
  /** The pipeline stage: a blocked mission shows the one it resumes in. */
  stage: string;
  state: InFlightState;
  /** Blocked and waiting-for-you rows stand out. */
  highlighted: boolean;
  /** The role on the mission's next move and who fills that seat; none while it waits for the human. */
  owner?: { role: AgentRole; roleLabel: string; agentLabel?: string };
  usage?: TokenUsage;
  /** What it waits for: the blocker, the open question or the queue. */
  note?: string;
  updatedAt: ISODateTime;
}

export interface InFlightInput {
  project: Pick<Project, "team">;
  agents: AvailableAgent[];
  missions: readonly Mission[];
  /** What waits for the human (attention.ts `attentionItems`): open decisions, and the merge to approve under a manual merge policy. */
  attention: readonly Pick<AttentionItem, "category" | "title" | "mission" | "decision">[];
  usageByMission: Record<string, TokenUsage>;
}

/**
 * The active missions (blocked ones included), most recently updated first
 * (Mission #43): blocked and waiting-for-you rows stand out by their highlight.
 */
export function missionsInFlight({ project, agents, missions, attention, usageByMission }: InFlightInput): InFlightRow[] {
  // The first thing each mission waits on the human for: attention lists decisions before the merge.
  const asks = new Map<string, Pick<AttentionItem, "title" | "decision">>();
  for (const item of attention) if (item.mission && (item.decision || item.category !== "blocked_mission") && !asks.has(item.mission.id)) asks.set(item.mission.id, item);
  return missions
    .filter((mission) => mission.status === "blocked" || isActive(mission.status))
    .map((mission): InFlightRow => {
      const resumes = mission.status === "blocked" ? (mission.blocker?.resumeStatus ?? mission.status) : mission.status;
      const question = asks.get(mission.id)?.title;
      const state: InFlightState = mission.status === "blocked" ? "blocked" : question ? "waiting" : mission.activeRun ? "working" : "queued";
      const role = mission.activeRun?.role ?? RESPONSIBLE[resumes];
      const owner = state === "blocked" || state === "waiting" || !role ? undefined : { role, roleLabel: roleDisplayName(role), agentLabel: seatedAgent(project, agents, role) };
      return {
        missionId: mission.id,
        number: mission.number,
        title: mission.title,
        status: mission.status,
        stage: WORKFLOW_COLUMNS.find((column) => column.statuses.includes(resumes))?.label ?? resumes,
        state,
        highlighted: state === "blocked" || state === "waiting",
        owner,
        usage: usageByMission[mission.id],
        note: state === "blocked" ? (question ?? mission.blocker?.message) : state === "waiting" ? question : mission.waiting?.message,
        updatedAt: mission.updatedAt,
      };
    })
    .sort(newestFirst("updatedAt"));
}

// ----- stale design system -------------------------------------------------------------------------

export interface DesignSystemNotice {
  title: string;
  pullRequests: StaleDesignSystemPullRequest[];
}

/** The notice for a release that left the design system behind; none without stale PRs or without a design system. */
export function designSystemNotice(project: Pick<Project, "designSystem" | "designSystemStale">): DesignSystemNotice | undefined {
  const pullRequests = project.designSystemStale ?? [];
  const status = project.designSystem?.status;
  if (pullRequests.length === 0 || (status !== "found" && status !== "truncated")) return undefined;
  return { title: "Design system may be out of date", pullRequests };
}

// ----- pending breaking flags --------------------------------------------------------------------

export interface PendingFlagRow {
  flagName: string;
  /** The merged breaking mission that registered the flag. */
  missionNumber: number;
  missionTitle: string;
  href: string;
  /** The environment override that turns the flag on before its release: `FEATURE_FLAG_<NAME>=on`. */
  override: string;
}

/** The breaking flags merged but not yet activated by a release (`pendingBreakingFlags`), each with its mission and override hint. */
export function pendingFlagRows(slug: string, missions: readonly Mission[], releases: readonly Pick<Release, "activatedFlags">[]): PendingFlagRow[] {
  return pendingBreakingFlags(missions, releases).flatMap((flagName) => {
    const mission = missions.filter((candidate) => candidate.spec?.breaking && candidate.spec.flagName === flagName).sort((a, b) => a.number - b.number)[0];
    return mission ? [{ flagName, missionNumber: mission.number, missionTitle: mission.title, href: `/projects/${slug}/missions/${mission.number}`, override: `${flagOverrideVariable(flagName)}=on` }] : [];
  });
}

// ----- open explorations (Mission #39) ------------------------------------------------------------

export interface OpenExplorationRow {
  explorationId: string;
  number: number;
  title: string;
  /** How many questions the human asked. */
  questions: number;
  updatedAt: ISODateTime;
  /** What the Explorer is doing with it right now; absent when idle. */
  activity?: ExplorationActivity;
  /** What is expected next (`explorationNextAction`); absent when nothing is. */
  nextAction?: ExplorationNextAction;
}

/**
 * The explorations still in conversation: neither archived nor turned into a
 * mission. Most recently active first; the Explore tab's badge counts them.
 */
export function openExplorations(explorations: readonly ExplorationListing[], activityOf: (exploration: ExplorationListing) => ExplorationActivity | undefined = () => undefined): OpenExplorationRow[] {
  return explorations
    .filter((exploration) => exploration.status === "open" && !exploration.mission)
    .map((exploration) => ({
      explorationId: exploration.id,
      number: exploration.number,
      title: exploration.title || exploration.messages[0]?.content?.slice(0, 80) || "Question with images",
      questions: exploration.messages.filter((message) => message.author === "human").length,
      updatedAt: exploration.updatedAt,
      ...(activityOf(exploration) ? { activity: activityOf(exploration) } : {}),
      ...(explorationNextAction(exploration) ? { nextAction: explorationNextAction(exploration) } : {}),
    }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.number - a.number);
}

// ----- in motion: missions and explorations together (Mission #208) ------------------------------

/** The In motion card stays compact: the most recently active few, the rest in Workflows. */
export const IN_MOTION_LIMIT = 8;

export type InMotionKind = "mission" | "exploration";

/** Who holds a row's next move: an agent's seat, the owner, or nobody yet. */
export type InMotionWho = { kind: "agent"; role: AgentRole; roleLabel: string; agentLabel?: string; model?: string } | { kind: "owner" };

interface InMotionBase {
  id: string;
  number: number;
  /** "M #177", "E #45". */
  marker: string;
  title: string;
  /** What it is doing or waits for: the blocker, the open question, the agent's latest action, the questions asked. */
  note?: string;
  who?: InMotionWho;
  /** An agent is running on it right now. */
  live: boolean;
  /** The latest activity: the record's update, or the running agent's latest progress report. */
  updatedAt: ISODateTime;
  /** Waiting on the owner (warning) or blocked (danger); absent for work that moves on its own. */
  attention?: "waiting" | "blocked";
}

export interface InMotionMissionRow extends InMotionBase {
  kind: "mission";
  /** The pipeline stage ("In development"); a blocked mission shows the one it resumes in. */
  stage: string;
  state: InFlightState;
  /** "Waiting for you", "Blocked", or the stage. */
  statusLabel: string;
  /** Share of the running agent's plan completed, 0 to 100, only when the runner reports a plan. */
  planPercent?: number;
  /** The mission's usage from `usageByMission`; zero, priced at $0, before its first call. */
  spend: TokenUsage;
}

export interface InMotionExplorationRow extends InMotionBase {
  kind: "exploration";
  activity?: ExplorationActivity;
  nextAction?: ExplorationNextAction;
  /** The Explorer's draft is waiting for review: the row offers "Review draft". */
  draftReady: boolean;
  /** Explorations never carry spend. */
  spend?: never;
}

export type InMotionRow = InMotionMissionRow | InMotionExplorationRow;

export interface InMotion {
  /** The most recently active rows, at most `IN_MOTION_LIMIT`. */
  rows: InMotionRow[];
  /** Every active mission and open exploration, before the cap. */
  total: number;
  totals: Record<InMotionKind, number>;
}

export interface InMotionInput extends InFlightInput {
  explorations: readonly OpenExplorationRow[];
  /** The runners' progress reports; only those of a mission's live run count. */
  progress?: readonly RunnerProgress[];
}

/** A mission with no model call yet has spent nothing. */
const NO_SPEND: TokenUsage = { ...EMPTY_USAGE, costUsd: 0 };

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/**
 * Active missions (`missionsInFlight`) and open explorations
 * (`openExplorations`) as one list of typed rows, most recently active first
 * and capped at `IN_MOTION_LIMIT`. Missions carry their spend and, while a run
 * reports a plan, its percentage; explorations carry their badges and no spend.
 */
export function inMotion(input: InMotionInput): InMotion {
  const byId = new Map(input.missions.map((mission) => [mission.id, mission]));
  const live = new Map((input.progress ?? []).filter((item) => item.missionId && !item.end).map((item) => [item.missionId!, item]));
  const seats = teamWithDefaults(input.project.team, input.agents);
  const missions = missionsInFlight(input).map((row): InMotionMissionRow => {
    const mission = byId.get(row.missionId);
    const running = Boolean(mission?.activeRun);
    const progress = running ? live.get(row.missionId) : undefined;
    const seat = row.owner ? seats.find((assignment) => assignment.role === row.owner!.role) : undefined;
    const agent = seat ? input.agents.find((candidate) => candidate.id === seat.agentId) : undefined;
    const model = progress?.model ?? (agent && seat ? resolveModel(agent, seat) : undefined);
    const attention = row.state === "blocked" || row.state === "waiting" ? row.state : undefined;
    const percent = planPercent(progress);
    // A waiting or blocked row says what it waits for; a live one, what its agent is doing.
    const note = attention ? row.note : ((progress ? latestAction(progress)?.text : undefined) ?? row.note);
    const updatedAt = progress && progress.updatedAt > row.updatedAt ? progress.updatedAt : row.updatedAt;
    return {
      kind: "mission",
      id: row.missionId,
      number: row.number,
      marker: `M #${row.number}`,
      title: row.title,
      ...(note ? { note } : {}),
      ...(attention ? { who: { kind: "owner" as const }, attention } : row.owner ? { who: { kind: "agent" as const, ...row.owner, ...(model ? { model } : {}) } } : {}),
      live: running,
      updatedAt,
      stage: row.stage,
      state: row.state,
      statusLabel: attention ? IN_FLIGHT_STATE_LABEL[row.state] : row.stage,
      ...(percent === undefined ? {} : { planPercent: percent }),
      spend: input.usageByMission[row.missionId] ?? NO_SPEND,
    };
  });
  const explorations = input.explorations.map((row): InMotionExplorationRow => {
    const working = row.activity === "answering" || row.activity === "analysing";
    const ownersMove = row.nextAction === "À vous" || row.nextAction === "Brouillon prêt" || row.nextAction === "Analyse proposée";
    return {
      kind: "exploration",
      id: row.explorationId,
      number: row.number,
      marker: `E #${row.number}`,
      title: row.title,
      note: plural(row.questions, "question"),
      ...(working ? { who: { kind: "agent" as const, role: "explorer" as const, roleLabel: ROLE_INFO.explorer.label } } : ownersMove ? { who: { kind: "owner" as const } } : {}),
      live: working,
      updatedAt: row.updatedAt,
      ...(row.activity ? { activity: row.activity } : {}),
      ...(row.nextAction ? { nextAction: row.nextAction } : {}),
      draftReady: row.nextAction === "Brouillon prêt",
    };
  });
  const rows: InMotionRow[] = [...missions, ...explorations].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || (a.kind === b.kind ? b.number - a.number : a.kind === "mission" ? -1 : 1));
  return {
    rows: rows.slice(0, IN_MOTION_LIMIT),
    total: rows.length,
    totals: { mission: missions.length, exploration: explorations.length },
  };
}

// ----- changes since the owner's last visit (Mission #128) ---------------------------------------

export const CHANGE_KINDS = ["mission_merged", "mission_released", "qa_passed", "qa_failed", "pr_ready", "exploration_drafted", "exploration_kept", "urgent_decision", "release_progress", "usage_change"] as const;

export type ProjectChangeKind = (typeof CHANGE_KINDS)[number];

export interface ProjectChange {
  kind: ProjectChangeKind;
  label: string;
  /** Where to read it: the mission, the exploration, the releases or the Overview. */
  href: string;
  at: ISODateTime;
}

/** Without a stored visit, the changes of the last 7 days. */
export const FIRST_VISIT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** A usage change beyond this fraction of the previous period is a change worth showing. */
export const USAGE_CHANGE_THRESHOLD = 0.25;

/** Decisions that stop work whoever the mission is; any other decision is urgent only on an urgent mission. */
const URGENT_DECISION_KINDS: ReadonlySet<Decision["kind"]> = new Set(["agent_failure", "stalled_development", "pull_request_closed", "autopilot_suspended", "cost_limit"]);

export interface ProjectChangesInput {
  slug: string;
  /** The clock: the end of the window, and the stamp of a usage change. */
  now: ISODateTime;
  /** When the Overview was last viewed; absent on a first visit. */
  lastViewedAt?: ISODateTime;
  missions: readonly Mission[];
  /** The decisions to answer: only open ones count. */
  openDecisions: readonly Decision[];
  releases: readonly Release[];
  /** Explorations as listed: the open ones with a draft count as drafted. */
  explorations: readonly ExplorationListing[];
  ideas: readonly Idea[];
  runs: readonly Pick<RunUsage, "usage" | "startedAt">[];
}

function periodUsage(runs: ProjectChangesInput["runs"], from: number, to: number): TokenUsage {
  return sumUsage(runs.filter((run) => run.usage && Date.parse(run.startedAt) >= from && Date.parse(run.startedAt) < to).map((run) => run.usage));
}

/**
 * The meaningful changes after the owner's last visit, newest first: missions
 * merged or released, QA verdicts, pull requests ready, explorations drafted
 * or kept as an idea, new urgent decisions, release progress, and agent usage
 * that moved by more than 25% against the period of the same length before the
 * visit. A pure function of data the Overview already loaded.
 */
export function projectChanges({ slug, now, lastViewedAt, missions, openDecisions, releases, explorations, ideas, runs }: ProjectChangesInput): ProjectChange[] {
  const end = Date.parse(now);
  const sinceMs = lastViewedAt ? Date.parse(lastViewedAt) : end - FIRST_VISIT_WINDOW_MS;
  const base = `/projects/${slug}`;
  const changes: ProjectChange[] = [];
  const add = (kind: ProjectChangeKind, label: string, href: string, at: ISODateTime) => {
    if (Date.parse(at) > sinceMs) changes.push({ kind, label, href, at });
  };

  for (const mission of missions) {
    const href = `${base}/missions/${mission.number}`;
    const name = `Mission #${mission.number} ${mission.title}`;
    for (const change of mission.history) {
      if (change.to === "merged") add("mission_merged", `${name} merged`, href, change.at);
      else if (change.to === "released") add("mission_released", `${name} released`, href, change.at);
      else if (change.to === "ready_to_merge") add("pr_ready", `${name}: pull request ready to merge`, href, change.at);
    }
    if (mission.qa) add(mission.qa.verdict === "pass" ? "qa_passed" : "qa_failed", `${name}: QA ${mission.qa.verdict === "pass" ? "passed" : "failed"}`, href, mission.qa.at);
  }

  const missionById = new Map(missions.map((mission) => [mission.id, mission]));
  for (const decision of openDecisions) {
    const mission = decision.missionId ? missionById.get(decision.missionId) : undefined;
    if (decision.status !== "open" || !(URGENT_DECISION_KINDS.has(decision.kind) || mission?.priority === "urgent")) continue;
    add("urgent_decision", `Urgent decision: ${decision.question}`, mission ? `${base}/missions/${mission.number}` : base, decision.createdAt);
  }

  for (const release of releases) {
    const href = `${base}/releases`;
    add("release_progress", `Release ${release.version} planned`, href, release.createdAt);
    if (release.readyAt) add("release_progress", `Release ${release.version} ready`, href, release.readyAt);
    if (release.releasedAt) add("release_progress", `Release ${release.version} shipped`, href, release.releasedAt);
  }

  const kept = new Set(ideas.map((idea) => idea.exploration.id));
  for (const exploration of explorations) {
    if (exploration.status !== "open" || exploration.mission || !exploration.hasDraft || exploration.keptAsIdea || kept.has(exploration.id)) continue;
    add("exploration_drafted", `Exploration #${exploration.number} drafted a mission`, `${base}/explore/${exploration.number}`, exploration.updatedAt);
  }
  for (const idea of ideas) add("exploration_kept", `Exploration #${idea.exploration.number} kept as an idea: ${idea.title}`, `${base}/explore/${idea.exploration.number}`, idea.createdAt);

  // Usage: the window since the visit against the same length just before it.
  const span = end - sinceMs;
  if (span > 0) {
    const current = periodUsage(runs, sinceMs, end + 1);
    const previous = periodUsage(runs, sinceMs - span, sinceMs);
    const byCost = current.unpricedCalls + previous.unpricedCalls === 0 && (previous.costUsd ?? 0) > 0;
    const measure = (usage: TokenUsage) => (byCost ? (usage.costUsd ?? 0) : totalTokens(usage));
    const before = measure(previous);
    if (before > 0) {
      const delta = (measure(current) - before) / before;
      if (Math.abs(delta) > USAGE_CHANGE_THRESHOLD) {
        const percent = Math.round(Math.abs(delta) * 100);
        add("usage_change", `Agent usage ${delta > 0 ? "up" : "down"} ${percent}% versus the previous period`, base, now);
      }
    }
  }

  return changes.sort((a, b) => b.at.localeCompare(a.at) || a.label.localeCompare(b.label));
}

// ----- the delivery cost journey ----------------------------------------------------------------

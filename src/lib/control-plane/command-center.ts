import { type AttentionItem } from "./attention";
import { PERIOD_INFO, withinPeriod, type AIUsageRecord } from "./ai-usage";
import { roleDisplayName } from "./agents/catalog";
import { RESPONSIBLE } from "./control-center";
import { isIntegrated, isTerminal } from "./domain/mission-machine";
import type { DesignSystemNotice } from "./overview";
import type { AgentRole, Decision, ISODateTime, Mission, MissionPriority, Release } from "./domain/types";
import { currentPlanItem, latestAction, planPercent, type RunnerProgress } from "./runner-progress";
import { sumUsage, totalTokens } from "./usage";

/**
 * What the Overview's command center says about a project (Mission #129):
 * seven sections derived from data the page already loaded — missions,
 * attention items, runner progress, releases, decisions and usage. Every
 * function is pure: plain data and a clock (`now`, in ms) in, content out.
 * No model is called, so the same data always reads the same way.
 */

// ----- thresholds and estimates -------------------------------------------------------------

const DAY_MS = 24 * 3_600_000;

export const MAX_RECOMMENDATIONS = 3;

/** Impact of each recommendation rule, highest first; a priority adds `PRIORITY_IMPACT` on top. */
export const RECOMMENDATION_IMPACT = { mergeValidated: 90, resolveBlocker: 80, investigateTokens: 60, prioritiseHalted: 50 } as const;

/** Added to a recommendation's impact for its mission's priority. */
export const PRIORITY_IMPACT: Record<MissionPriority, number> = { urgent: 8, high: 5, normal: 2, low: 0 };

/** Each mission waiting on a blocked one adds this to the blocker's impact. */
export const DEPENDENT_IMPACT = 1;

/** Tokens per mission above the previous week by more than this ratio is a recommendation and a signal. */
export const TOKENS_PER_MISSION_THRESHOLD = 0.25;





// ----- input -----------------------------------------------------------------------------------

export interface CommandCenterInput {
  missions: readonly Mission[];
  attention: readonly AttentionItem[];
  /** Every decision of the project; the resolved ones feed Recent Decisions. */
  decisions?: readonly Decision[];
  progress?: readonly RunnerProgress[];
  releases: readonly Release[];
  usage: readonly AIUsageRecord[];
  /** The clock, in ms. */
  now: number;
}

type Reference = { id: string; number: number; title: string };

const reference = (mission: Mission): Reference => ({ id: mission.id, number: mission.number, title: mission.title });
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const usd = (value: number) => `$${value.toFixed(2)}`;
const percent = (ratio: number) => `${ratio > 0 ? "+" : ratio < 0 ? "−" : ""}${Math.round(Math.abs(ratio) * 100)}%`;

// ----- next release and progress -------------------------------------------------------------

export interface ReleaseProgress {
  releaseId: string;
  version: string;
  total: number;
  done: number;
  remaining: number;
  /** 0 to 100. */
  percent: number;
}

/** The release being built: the oldest one not shipped yet. */
export function nextRelease(releases: readonly Release[]): Release | undefined {
  return releases.filter((release) => release.status !== "released").sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
}

export function releaseProgress(release: Release | undefined, missions: readonly Mission[]): ReleaseProgress | undefined {
  if (!release) return undefined;
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  const included = release.missionIds.map((id) => byId.get(id)).filter((mission): mission is Mission => Boolean(mission) && mission!.status !== "cancelled");
  const done = included.filter((mission) => isIntegrated(mission.status)).length;
  return { releaseId: release.id, version: release.version, total: included.length, done, remaining: included.length - done, percent: included.length ? Math.round((done / included.length) * 100) : 0 };
}

// ----- tokens per mission ----------------------------------------------------------------------

/** Total tokens divided by the missions the records belong to; undefined without a mission record. */
function tokensPerMission(records: readonly AIUsageRecord[]): number | undefined {
  const onMissions = records.filter((record) => record.missionId);
  const missions = new Set(onMissions.map((record) => record.missionId));
  if (missions.size === 0) return undefined;
  return totalTokens(sumUsage(onMissions.map((record) => record.usage))) / missions.size;
}

export interface TokensChange {
  current: number;
  previous: number;
  /** (current − previous) / previous. */
  ratio: number;
}

/** Tokens per mission over the last 7 days against the 7 before; undefined when either week has none. */
export function tokensPerMissionChange(usage: readonly AIUsageRecord[], now: number): TokensChange | undefined {
  const week = PERIOD_INFO["7d"].ms;
  const current = tokensPerMission(withinPeriod(usage, "7d", now));
  const previous = tokensPerMission(
    usage.filter((record) => {
      const at = Date.parse(record.at);
      return at >= now - 2 * week && at < now - week;
    }),
  );
  if (current === undefined || !previous) return undefined;
  return { current, previous, ratio: (current - previous) / previous };
}

// ----- briefing --------------------------------------------------------------------------------

export interface Briefing {
  /** "Kairen is progressing well toward v0.16". */
  headline: string;
  /** The sentences under it. */
  text: string;
  allClear: boolean;
  progress?: ReleaseProgress;
  activeAgents: number;
  blockers: number;
  /** Spend over the last 7 days in USD, and its change on the week before. */
  weekCostUsd?: number;
  costChange?: number;
}

export function briefing(input: CommandCenterInput, projectName = "Kairen"): Briefing {
  const { missions, now } = input;
  const progress = releaseProgress(nextRelease(input.releases), missions);
  const activeAgents = missions.filter((mission) => mission.activeRun).length;
  const blockers = missions.filter((mission) => mission.status === "blocked").length;
  const risks = input.attention.filter((item) => item.category !== "blocked_mission").length;
  const week = sumUsage(withinPeriod(input.usage, "7d", now).map((record) => record.usage));
  const weekCostUsd = week.costUsd;
  const before = sumUsage(input.usage.filter((record) => Date.parse(record.at) >= now - 14 * DAY_MS && Date.parse(record.at) < now - 7 * DAY_MS).map((record) => record.usage));
  const costChange = before.costUsd && weekCostUsd !== undefined ? (weekCostUsd - before.costUsd) / before.costUsd : undefined;

  const allClear = blockers === 0 && risks === 0;
  const headline = allClear ? `${projectName} is on track${progress ? ` toward ${progress.version}` : ""}` : `${projectName} needs you${progress ? ` to reach ${progress.version}` : ""}`;
  const sentences = [
    progress ? `${progress.version} is ${progress.percent}% complete, with ${plural(progress.remaining, "mission")} remaining.` : "No release is being prepared.",
    activeAgents ? `${plural(activeAgents, "agent")} ${activeAgents === 1 ? "is" : "are"} working.` : "No agent is working right now.",
    allClear ? "No blockers or risks." : `${plural(blockers, "blocker")} and ${plural(risks, "risk")} to look at.`,
    weekCostUsd !== undefined ? `${usd(weekCostUsd)} spent this week${costChange !== undefined ? ` (${percent(costChange)})` : ""}.` : "No cost recorded this week.",
  ];
  return { headline, text: sentences.join(" "), allClear, progress, activeAgents, blockers, weekCostUsd, costChange };
}

// ----- waiting on you --------------------------------------------------------------------------

// ----- Kairen recommends -----------------------------------------------------------------------

export type RecommendationRule = "merge_validated" | "resolve_blocker" | "investigate_tokens" | "prioritise_halted";

export interface CommandRecommendation {
  key: string;
  rule: RecommendationRule;
  title: string;
  reason: string;
  impact: number;
  mission?: Reference;
}

export function recommendations(input: Pick<CommandCenterInput, "missions" | "usage" | "now">): CommandRecommendation[] {
  const { missions, usage, now } = input;
  const list: CommandRecommendation[] = [];
  const open = missions.filter((mission) => !isTerminal(mission.status) && !isIntegrated(mission.status));

  for (const mission of missions) {
    if (mission.status === "ready_to_merge" && mission.pullRequest?.state === "open" && mission.pullRequest.checks === "passing" && mission.qa?.verdict !== "fail") {
      list.push({
        key: `merge:${mission.id}`,
        rule: "merge_validated",
        title: `Merge PR #${mission.pullRequest.number}`,
        reason: `Mission #${mission.number} passed QA and review, and its checks pass.`,
        impact: RECOMMENDATION_IMPACT.mergeValidated + PRIORITY_IMPACT[mission.priority],
        mission: reference(mission),
      });
    }
  }

  const blockerOf = new Set<string>();
  for (const mission of missions.filter((item) => item.status === "blocked").sort((a, b) => a.number - b.number)) {
    const dependents = open.filter((other) => other.id !== mission.id && other.dependsOn.includes(mission.id));
    if (dependents.length > 0) {
      blockerOf.add(mission.id);
      list.push({
        key: `blocker:${mission.id}`,
        rule: "resolve_blocker",
        title: `Resolve #${mission.number} before starting new development`,
        reason: `${plural(dependents.length, "mission")} depend${dependents.length === 1 ? "s" : ""} on it: ${dependents.map((other) => `#${other.number}`).join(", ")}.`,
        impact: RECOMMENDATION_IMPACT.resolveBlocker + PRIORITY_IMPACT[mission.priority] + dependents.length * DEPENDENT_IMPACT,
        mission: reference(mission),
      });
    }
  }

  const change = tokensPerMissionChange(usage, now);
  if (change && change.ratio > TOKENS_PER_MISSION_THRESHOLD) {
    list.push({
      key: "tokens",
      rule: "investigate_tokens",
      title: "Investigate token usage",
      reason: `Tokens per mission are ${percent(change.ratio)} on the week before.`,
      impact: RECOMMENDATION_IMPACT.investigateTokens,
    });
  }

  for (const mission of missions.filter((item) => item.status === "blocked" && !blockerOf.has(item.id)).sort((a, b) => a.number - b.number)) {
    list.push({
      key: `halted:${mission.id}`,
      rule: "prioritise_halted",
      title: `Prioritise #${mission.number}`,
      reason: `It is halted: ${mission.blocker?.message ?? "blocked"}`,
      impact: RECOMMENDATION_IMPACT.prioritiseHalted + PRIORITY_IMPACT[mission.priority],
      mission: reference(mission),
    });
  }

  return list.sort((a, b) => b.impact - a.impact || a.key.localeCompare(b.key)).slice(0, MAX_RECOMMENDATIONS);
}

// ----- AI Team Now -----------------------------------------------------------------------------

export interface TeamAgent {
  role: AgentRole;
  roleLabel: string;
  model?: string;
  mission: Reference;
  /** "Editing src/app/page.tsx"; "Working" without a progress report. */
  action: string;
  status: "running";
  /** Share of Claude's plan completed, 0 to 100, when it keeps one. */
  percent?: number;
  startedAt: ISODateTime;
  /** Whole minutes the run has lasted at `now`. */
  runningMinutes: number;
}

export interface NextAutonomousAction {
  text: string;
  mission: Reference;
}

export interface AITeamNow {
  agents: TeamAgent[];
  next?: NextAutonomousAction;
}

/** Statuses that an agent picks up on its own, furthest along first, with who does it. */
const NEXT_STEP: Array<{ status: Mission["status"]; text: (mission: Mission) => string }> = [
  { status: "testing", text: (mission) => `QA will validate #${mission.number}.` },
  { status: "review", text: (mission) => `Code Review will review #${mission.number}.` },
  { status: "ready", text: (mission) => `The Developer will start #${mission.number}.` },
  { status: "refining", text: (mission) => `The Product Owner will refine #${mission.number}.` },
  { status: "inbox", text: (mission) => `The Product Owner will pick up #${mission.number}.` },
];

export function aiTeamNow(input: Pick<CommandCenterInput, "missions" | "progress" | "usage" | "now">): AITeamNow {
  const progressOf = new Map((input.progress ?? []).filter((item) => item.missionId && !item.end).map((item) => [item.missionId!, item]));
  const agents = input.missions
    .filter((mission) => mission.activeRun)
    .sort((a, b) => a.activeRun!.startedAt.localeCompare(b.activeRun!.startedAt) || a.number - b.number)
    .map((mission): TeamAgent => {
      const run = mission.activeRun!;
      const progress = progressOf.get(mission.id);
      const percent = planPercent(progress);
      const record = input.usage.filter((item) => item.missionId === mission.id && item.role === run.role).sort((a, b) => b.at.localeCompare(a.at))[0];
      const action = progress ? (latestAction(progress)?.text ?? currentPlanItem(progress)?.active ?? currentPlanItem(progress)?.text) : undefined;
      return {
        role: run.role,
        roleLabel: roleDisplayName(run.role),
        model: progress?.model ?? record?.modelLabel,
        mission: reference(mission),
        action: action ?? "Working",
        status: "running",
        ...(percent === undefined ? {} : { percent }),
        startedAt: run.startedAt,
        runningMinutes: Math.max(0, Math.floor((input.now - Date.parse(run.startedAt)) / 60_000)),
      };
    });

  const idle = input.missions.filter((mission) => !mission.activeRun && !mission.agentRetry);
  for (const step of NEXT_STEP) {
    const mission = idle.filter((item) => item.status === step.status).sort((a, b) => a.number - b.number)[0];
    if (mission) return { agents, next: { text: step.text(mission), mission: reference(mission) } };
  }
  return { agents };
}

// ----- Path to Next Outcome --------------------------------------------------------------------

const STATE_DETAIL: Partial<Record<Mission["status"], string>> = {
  inbox: "Not started",
  refining: "Being refined",
  ready: "Ready to start",
  in_progress: "In development",
  testing: "In QA",
  review: "In review",
  ready_to_merge: "Waiting to merge",
  blocked: "Blocked",
};

// ----- Project Signals -------------------------------------------------------------------------

// ----- Recent Decisions ------------------------------------------------------------------------

// ----- the recomposed Overview: status line, attention strip, Next outcome (Mission #207) -------

export interface StatusSegment {
  key: "attention" | "progress" | "agents" | "spend";
  text: string;
  /** How the segment is drawn: the attention count stands out, the agents carry a working dot while some run. */
  tone: "warning" | "success" | "working" | "default" | "muted";
}

/**
 * The one line under the project header: what needs the human (the number of
 * attentionItems()), then the briefing's progress, agents and spend.
 */
export function statusLine(brief: Pick<Briefing, "progress" | "activeAgents" | "weekCostUsd">, needsYou: number): StatusSegment[] {
  const segments: StatusSegment[] = [needsYou ? { key: "attention", text: `${plural(needsYou, "item")} need${needsYou === 1 ? "s" : ""} you`, tone: "warning" } : { key: "attention", text: "Nothing needs you", tone: "success" }];
  if (brief.progress) segments.push({ key: "progress", text: `${brief.progress.version} is ${brief.progress.percent}% complete`, tone: "default" });
  segments.push(brief.activeAgents ? { key: "agents", text: `${plural(brief.activeAgents, "agent")} working`, tone: "working" } : { key: "agents", text: "No agent working", tone: "muted" });
  if (brief.weekCostUsd !== undefined) segments.push({ key: "spend", text: `${usd(brief.weekCostUsd)} spent this week`, tone: "muted" });
  return segments;
}

export const RECOMMENDATION_CATEGORY = "Kairen recommends";
export const DESIGN_SYSTEM_CATEGORY = "Design system";

/**
 * The Product Owner recommendations the attention strip shows under the
 * attention items: those about a mission no item already covers (a mission
 * blocked or waiting to merge is already one) and those about no mission. It
 * only filters the recommendations: the attention items are rendered straight
 * from attentionItems(), never through this.
 */
export function uncoveredRecommendations(attention: readonly AttentionItem[], recommendations: readonly CommandRecommendation[]): CommandRecommendation[] {
  const covered = new Set(attention.flatMap((item) => (item.mission ? [item.mission.id] : [])));
  return recommendations.filter((recommendation) => !(recommendation.mission && covered.has(recommendation.mission.id)));
}

/** Where a recommendation opens: its mission, the costs for a token rise, the Business Coach otherwise. */
export function recommendationHref(slug: string, recommendation: CommandRecommendation): string {
  if (recommendation.mission) return `/projects/${slug}/missions/${recommendation.mission.number}`;
  return recommendation.rule === "investigate_tokens" ? `/costs?project=${encodeURIComponent(slug)}` : `/projects/${slug}/coach`;
}

/** The design-system notice's one-line explanation in the attention strip. */
export function designSystemExplanation(notice: DesignSystemNotice): string {
  const prs = notice.pullRequests;
  return `${plural(prs.length, "shipped pull request")} changed style files without touching the design system: ${prs.map((pr) => `#${pr.number}`).join(", ")}.`;
}

export interface OutcomeStep {
  mission: Reference;
  /** "In development", "Blocked". */
  stage: string;
  /** Who moves it next: the running agent's role, the stage's role, or "You". */
  role: string;
  state: "active" | "not_started" | "blocked";
}

export interface NextOutcome {
  version: string;
  total: number;
  done: number;
  remaining: number;
  percent: number;
  /** The bar's segments, in mission counts. */
  merged: number;
  active: number;
  notStarted: number;
  blocked: number;
  status: "on_track" | "needs_you" | "done" | "empty";
  statusLabel: string;
  /** Why the status reads that way, one sentence derived from the counts. */
  reason: string;
  steps: OutcomeStep[];
}

export const OUTCOME_STATUS_LABEL: Record<NextOutcome["status"], string> = { on_track: "On track", needs_you: "Needs you", done: "Ready to ship", empty: "Not planned" };

const STARTED: readonly Mission["status"][] = ["in_progress", "testing", "review", "ready_to_merge"];

const joinList = (items: string[]) => (items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

/**
 * The release being built as the Overview's Next outcome card: its counts, the
 * segmented bar, a status taken from the briefing's all-clear and a reason
 * written by rule from the release's missions, and the missions remaining.
 */
export function nextOutcome(input: Pick<CommandCenterInput, "missions" | "releases" | "attention">, allClear: boolean): NextOutcome | undefined {
  const release = nextRelease(input.releases);
  const progress = releaseProgress(release, input.missions);
  if (!release || !progress) return undefined;
  const byId = new Map(input.missions.map((mission) => [mission.id, mission]));
  const open = release.missionIds
    .map((id) => byId.get(id))
    .filter((mission): mission is Mission => Boolean(mission) && mission!.status !== "cancelled" && !isIntegrated(mission!.status))
    .sort((a, b) => a.number - b.number);
  const waiting = new Set(input.attention.flatMap((item) => (item.mission ? [item.mission.id] : [])));
  const steps = open.map((mission): OutcomeStep => {
    if (mission.status === "blocked") return { mission: reference(mission), stage: "Blocked", role: "You", state: "blocked" };
    const role = mission.activeRun?.role ?? RESPONSIBLE[mission.status];
    return { mission: reference(mission), stage: STATE_DETAIL[mission.status] ?? "Not started", role: waiting.has(mission.id) ? "You" : role ? roleDisplayName(role) : "Unassigned", state: STARTED.includes(mission.status) ? "active" : "not_started" };
  });
  const count = (state: OutcomeStep["state"]) => steps.filter((step) => step.state === state).length;
  const active = count("active");
  const notStarted = count("not_started");
  const blocked = count("blocked");

  let status: NextOutcome["status"];
  let reason: string;
  if (progress.total === 0) {
    status = "empty";
    reason = `No mission is planned for ${progress.version} yet.`;
  } else if (progress.remaining === 0) {
    status = "done";
    reason = `Every mission of ${progress.version} is merged.`;
  } else if (allClear) {
    status = "on_track";
    reason = notStarted === 0 ? (progress.remaining === 1 ? "The remaining mission is moving." : `All ${progress.remaining} remaining missions are moving.`) : `${active} of ${plural(progress.remaining, "remaining mission")} ${active === 1 ? "is" : "are"} moving; ${notStarted} not started yet.`;
  } else {
    status = "needs_you";
    const stuck = steps.filter((step) => step.state === "blocked").map((step) => `#${step.mission.number}`);
    const asks = steps.filter((step) => step.state !== "blocked" && waiting.has(step.mission.id)).map((step) => `#${step.mission.number}`);
    const parts = [...(stuck.length ? [`${joinList(stuck)} ${stuck.length === 1 ? "is" : "are"} blocked`] : []), ...(asks.length ? [`${joinList(asks)} ${asks.length === 1 ? "waits" : "wait"} for you`] : [])];
    reason = parts.length ? `${parts.join("; ")}.` : `Items outside ${progress.version} need you; its missions are moving.`;
  }
  return { version: progress.version, total: progress.total, done: progress.done, remaining: progress.remaining, percent: progress.percent, merged: progress.done, active, notStarted, blocked, status, statusLabel: OUTCOME_STATUS_LABEL[status], reason, steps };
}

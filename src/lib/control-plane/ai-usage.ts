import { AGENT_DEFINITIONS, BUILT_IN_MODELS, type ModelOption } from "./agents/catalog";
import { VEQI_AGENT, type AgentProviderId, type AgentRole, type ISODateTime, type Mission, type ModelCall, type RunOutcome, type TokenUsage } from "./domain/types";
import { addUsage, developmentRounds, EMPTY_USAGE, roundAt, sumUsage, totalTokens, usageOfReport, type RunUsage } from "./usage";

/**
 * Kairen's AI consumption as one list of records: every agent run that
 * called a model, and every run a developer agent reported from GitHub.
 * The dashboard, the Costs screen and every usage widget read these
 * records and nothing else, so a figure is computed one way everywhere.
 *
 * Costs are never computed here: each record carries the estimate frozen
 * when its calls were recorded (usage.ts holds the prices). This module
 * only places records — in time, by project, agent and model — and adds
 * them up.
 */

export interface AIUsageRecord {
  projectId: string;
  missionId?: string;
  /** The agent, as the team calls it: Product Owner, Developer… */
  role: AgentRole;
  /** What filled the role: `claude`, `openai`, `claude-code`… */
  agentId: string;
  provider?: AgentProviderId;
  /** The model as recorded: a registry id or a provider's model ID. */
  model?: string;
  /** The model as screens name it: "Claude Sonnet 5". */
  modelLabel: string;
  at: ISODateTime;
  /**
   * When a language-model run ended: with `at`, its duration. Absent for
   * developer reports from GitHub (they give no duration), runs still going
   * and records stored before it was kept.
   */
  finishedAt?: ISODateTime;
  /** How the run ended; absent when it is not known. */
  status?: RunOutcome;
  /** A Developer run's duration in ms, Claude Code's `duration_ms`, when its report carried it. */
  durationMs?: number;
  /** A Developer run's Claude Code turns, when its report carried it. */
  turns?: number;
  /** Tool calls the permission mode denied in a Developer run, when its report carried it. */
  permissionDenials?: number;
  /** For a mission's records, its development round (usage.ts): 0 until its pull request first goes back to development. */
  round?: number;
  /** Input, output and cache tokens, and the estimated cost in USD. */
  usage: TokenUsage;
}

function agentLabel(agentId: string): string {
  return AGENT_DEFINITIONS.find((agent) => agent.id === agentId)?.label ?? agentId;
}

/**
 * "Claude Sonnet 5" for a registry id or a model ID Kairen knows (a dated
 * snapshot included), the ID itself otherwise, and the agent's name when
 * no model was recorded.
 */
export function modelLabel(model: string | undefined, agentId: string, models: readonly ModelOption[] = []): string {
  if (!model) return `${agentLabel(agentId)} (default model)`;
  const registered = models.find((option) => option.id === model);
  if (registered) return registered.label;
  const builtIn = BUILT_IN_MODELS.find((preset) => preset.id === model || preset.model === model || model.startsWith(`${preset.model}-2`));
  return builtIn?.label ?? model;
}

/**
 * A project's records: its runs that called a model, then what its missions'
 * developer agents reported from GitHub (under the developer's seat: the
 * reports come from its workflow and do not name an agent).
 */
export function usageRecords(input: {
  projectId: string;
  missions: readonly Pick<Mission, "id" | "developerUsage" | "history">[];
  runs: readonly RunUsage[];
  developerAgentId: string;
  models?: readonly ModelOption[];
}): AIUsageRecord[] {
  const provider = (agentId: string) => AGENT_DEFINITIONS.find((agent) => agent.id === agentId)?.provider;
  const rounds = new Map(input.missions.map((mission) => [mission.id, developmentRounds(mission.history)]));
  const round = (missionId: string | undefined, at: ISODateTime) => {
    const returns = missionId ? rounds.get(missionId) : undefined;
    return returns ? { round: roundAt(returns, at) } : {};
  };
  const records: AIUsageRecord[] = [];
  for (const run of input.runs) {
    if (!run.usage) continue;
    records.push({
      projectId: input.projectId,
      missionId: run.missionId,
      role: run.role,
      agentId: run.agentId,
      provider: provider(run.agentId),
      model: run.model,
      modelLabel: modelLabel(run.model, run.agentId, input.models),
      at: run.startedAt,
      ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
      ...(run.status ? { status: run.status } : {}),
      ...round(run.missionId, run.startedAt),
      usage: run.usage,
    });
  }
  for (const mission of input.missions) {
    for (const report of mission.developerUsage?.reports ?? []) {
      records.push({
        projectId: input.projectId,
        missionId: mission.id,
        role: "developer",
        agentId: input.developerAgentId,
        provider: provider(input.developerAgentId),
        model: report.model,
        modelLabel: modelLabel(report.model, input.developerAgentId, input.models),
        at: report.at,
        ...(report.status ? { status: report.status } : {}),
        ...(report.durationMs !== undefined ? { durationMs: report.durationMs } : {}),
        ...(report.turns !== undefined ? { turns: report.turns } : {}),
        ...(report.permissionDenials !== undefined ? { permissionDenials: report.permissionDenials } : {}),
        ...round(mission.id, report.at),
        usage: usageOfReport(report),
      });
    }
  }
  return records;
}

/**
 * Veqi's answers as records: its model calls (tagged `VEQI_AGENT`) in the given
 * projects, under the Assistant's seat, which Veqi fills. They do not come
 * from a run, so they are read from the stored model calls.
 */
export function veqiUsageRecords(calls: readonly Pick<ModelCall, "agent" | "projectId" | "createdAt" | "model" | "usage">[], projectIds: ReadonlySet<string>, models: readonly ModelOption[] = []): AIUsageRecord[] {
  const records: AIUsageRecord[] = [];
  for (const call of calls) {
    if (call.agent !== VEQI_AGENT || !call.projectId || !projectIds.has(call.projectId)) continue;
    records.push({ projectId: call.projectId, role: "assistant", agentId: VEQI_AGENT, model: call.model, modelLabel: modelLabel(call.model, VEQI_AGENT, models), at: call.createdAt, usage: call.usage });
  }
  return records;
}

// ----- periods ---------------------------------------------------------------------------

export const USAGE_PERIODS = ["24h", "7d", "30d"] as const;

export type UsagePeriod = (typeof USAGE_PERIODS)[number];

/** The period every KPI view shows when the URL names none. */
export const DEFAULT_USAGE_PERIOD: UsagePeriod = "7d";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export const PERIOD_INFO: Record<UsagePeriod, { label: string; short: string; ms: number; bucketMs: number }> = {
  "24h": { label: "Last 24 hours", short: "24h", ms: DAY_MS, bucketMs: HOUR_MS },
  "7d": { label: "Last 7 days", short: "7 days", ms: 7 * DAY_MS, bucketMs: DAY_MS },
  "30d": { label: "Last 30 days", short: "30 days", ms: 30 * DAY_MS, bucketMs: DAY_MS },
};

/** A period from a query string; the default for anything else. */
export function parseUsagePeriod(value: unknown): UsagePeriod {
  return USAGE_PERIODS.find((period) => period === value) ?? DEFAULT_USAGE_PERIOD;
}

/** The records in `[from, to)`. */
function between(records: readonly AIUsageRecord[], from: number, to: number): AIUsageRecord[] {
  return records.filter((record) => {
    const at = Date.parse(record.at);
    return at >= from && at < to;
  });
}

/** The records of the period ending now. A record stamped a moment ahead of this clock still counts. */
export function withinPeriod(records: readonly AIUsageRecord[], period: UsagePeriod, now: number): AIUsageRecord[] {
  return between(records, now - PERIOD_INFO[period].ms, Number.POSITIVE_INFINITY);
}

// ----- reports ---------------------------------------------------------------------------

export interface UsageChange {
  /** (current − previous) / previous: −0.12 is 12% less. */
  ratio: number;
  /** Cost when both periods have one, else tokens; "value" for a KPI figure. */
  basis: "cost" | "tokens" | "value";
}

/** How the period compares with the one before it; undefined when there was nothing before. */
export function usageChange(current: TokenUsage, previous: TokenUsage): UsageChange | undefined {
  if (previous.costUsd && current.costUsd !== undefined) return { ratio: (current.costUsd - previous.costUsd) / previous.costUsd, basis: "cost" };
  const before = totalTokens(previous);
  if (before > 0) return { ratio: (totalTokens(current) - before) / before, basis: "tokens" };
  return undefined;
}

export interface UsagePoint {
  from: ISODateTime;
  usage: TokenUsage;
}

export interface UsageReport {
  period: UsagePeriod;
  total: TokenUsage;
  /** The same length of time just before. */
  previous: TokenUsage;
  change?: UsageChange;
  /** The period in equal buckets, oldest first: hours over a day, days otherwise. */
  series: UsagePoint[];
}

export function usageReport(records: readonly AIUsageRecord[], period: UsagePeriod, now: number): UsageReport {
  const { ms, bucketMs } = PERIOD_INFO[period];
  const from = now - ms;
  const current = withinPeriod(records, period, now);
  const total = sumUsage(current.map((record) => record.usage));
  const previous = sumUsage(between(records, from - ms, from).map((record) => record.usage));
  const count = Math.round(ms / bucketMs);
  const buckets: TokenUsage[] = Array.from({ length: count }, () => EMPTY_USAGE);
  for (const record of current) {
    const index = Math.min(count - 1, Math.max(0, Math.floor((Date.parse(record.at) - from) / bucketMs)));
    buckets[index] = addUsage(buckets[index], record.usage);
  }
  return {
    period,
    total,
    previous,
    change: usageChange(total, previous),
    series: buckets.map((usage, index) => ({ from: new Date(from + index * bucketMs).toISOString(), usage })),
  };
}

/** One role's records: what its Agents card charts. */
export function roleRecords(records: readonly AIUsageRecord[], role: AgentRole): AIUsageRecord[] {
  return records.filter((record) => record.role === role);
}

/** A report per role, each from that role's records only, so one role's calls never move another's chart or change. */
export function usageReportsByRole(records: readonly AIUsageRecord[], roles: readonly AgentRole[], period: UsagePeriod, now: number): Map<AgentRole, UsageReport> {
  return new Map(roles.map((role) => [role, usageReport(roleRecords(records, role), period, now)]));
}

// ----- a role's KPIs ---------------------------------------------------------------------

/** Statuses a mission reaches once its pull request is merged. */
const MERGED_STATUSES: readonly Mission["status"][] = ["merged", "ready_for_release", "released"];

/** Whether a mission's pull request was merged: its status now, or a merge in its history. */
export function isMerged(mission: Pick<Mission, "status" | "history">): boolean {
  return MERGED_STATUSES.includes(mission.status) || mission.history.some((change) => change.to === "merged");
}

export interface RoleKpis {
  /** Missions the role spent on in the period. */
  missions: number;
  /** What it spent on missions, divided by `missions`; undefined without missions or prices. */
  averageCostPerMission?: number;
  /** Its part of its mission spend (cost, else tokens) made after a return to development, 0 to 1; undefined without mission spend. */
  reworkShare?: number;
  /** Of its missions now merged, the part merged without going back to development, 0 to 1; with how many were merged. */
  mergedWithoutCorrection?: { share: number; merged: number };
  /** Mean time from a run's start to its end, in ms; undefined when no run recorded its end. */
  averageRunDurationMs?: number;
  /** Developer only: mean Claude Code turns over the runs that carry them; undefined when none does. */
  averageTurnsPerRun?: number;
  /** Developer only: total permission denials over the runs that carry the count (0 is a value); undefined when none does. */
  permissionDenials?: number;
  /** Failed runs among those whose outcome is known, 0 to 1; with how many are known. */
  runFailureRate?: { rate: number; runs: number };
}

/**
 * One role's quality and cost KPIs over the period, from its usage records
 * (listRunUsage, through `usageRecords`) and the missions they belong to.
 * A figure is left out when its records do not carry what it needs.
 */
export function roleKpis(records: readonly AIUsageRecord[], missions: readonly Pick<Mission, "id" | "status" | "history">[], role: AgentRole, period: UsagePeriod, now: number): RoleKpis {
  return kpisOf(withinPeriod(roleRecords(records, role), period, now), missions, role);
}

/** The KPIs of a role's records already narrowed to a window (a period, a bucket, the period before). */
function kpisOf(current: readonly AIUsageRecord[], missions: readonly Pick<Mission, "id" | "status" | "history">[], role: AgentRole): RoleKpis {
  const onMissions = current.filter((record) => record.missionId);
  const missionIds = new Set(onMissions.map((record) => record.missionId!));
  const spent = sumUsage(onMissions.map((record) => record.usage));
  const kpis: RoleKpis = { missions: missionIds.size };

  if (missionIds.size > 0 && spent.costUsd !== undefined) kpis.averageCostPerMission = spent.costUsd / missionIds.size;

  const rework = sumUsage(onMissions.filter((record) => (record.round ?? 0) > 0).map((record) => record.usage));
  if (spent.costUsd) kpis.reworkShare = (rework.costUsd ?? 0) / spent.costUsd;
  else if (totalTokens(spent) > 0) kpis.reworkShare = totalTokens(rework) / totalTokens(spent);

  const merged = missions.filter((mission) => missionIds.has(mission.id) && isMerged(mission));
  if (merged.length > 0) {
    const clean = merged.filter((mission) => developmentRounds(mission.history).length === 0).length;
    kpis.mergedWithoutCorrection = { share: clean / merged.length, merged: merged.length };
  }

  const durations = current.flatMap((record) => {
    if (record.durationMs !== undefined) return Number.isFinite(record.durationMs) && record.durationMs >= 0 ? [record.durationMs] : [];
    if (!record.finishedAt) return [];
    const ms = Date.parse(record.finishedAt) - Date.parse(record.at);
    return Number.isFinite(ms) && ms >= 0 ? [ms] : [];
  });
  if (durations.length > 0) kpis.averageRunDurationMs = durations.reduce((sum, ms) => sum + ms, 0) / durations.length;

  if (role === "developer") {
    const turns = current.flatMap((record) => (record.turns !== undefined && Number.isFinite(record.turns) ? [record.turns] : []));
    if (turns.length > 0) kpis.averageTurnsPerRun = turns.reduce((sum, n) => sum + n, 0) / turns.length;
    const denials = current.flatMap((record) => (record.permissionDenials !== undefined && Number.isFinite(record.permissionDenials) ? [record.permissionDenials] : []));
    if (denials.length > 0) kpis.permissionDenials = denials.reduce((sum, n) => sum + n, 0);
  }

  const outcomes = current.filter((record) => record.status);
  if (outcomes.length > 0) kpis.runFailureRate = { rate: outcomes.filter((record) => record.status === "failed").length / outcomes.length, runs: outcomes.length };

  return kpis;
}

/** The KPIs that get a trend on a role's page. */
export const ROLE_KPI_TREND_KEYS = ["averageCostPerMission", "reworkShare", "mergedWithoutCorrection", "averageRunDurationMs", "averageTurnsPerRun", "permissionDenials", "runFailureRate"] as const;

export type RoleKpiTrendKey = (typeof ROLE_KPI_TREND_KEYS)[number];

export interface RoleKpiTrend {
  /** One value per bucket of the period, oldest first; null where the bucket has nothing to average (a gap). */
  values: (number | null)[];
  /** The same figure over the period just before; undefined when it had none. */
  previous?: number;
  /** Current versus previous; undefined when either is missing or the previous is 0. */
  change?: UsageChange;
}

/** The number a KPI trends, from one window's KPIs; undefined when the window carries none. */
function kpiValue(kpis: RoleKpis, key: RoleKpiTrendKey): number | undefined {
  switch (key) {
    case "mergedWithoutCorrection":
      return kpis.mergedWithoutCorrection?.share;
    case "runFailureRate":
      return kpis.runFailureRate?.rate;
    default:
      return kpis[key];
  }
}

/**
 * A trend per role KPI: its value in each bucket of the period (the same
 * buckets as the cost sparkline, averaging only the runs or missions of that
 * bucket) and its change versus the period before. Empty buckets are null,
 * except permission denials, where nothing recorded is 0.
 */
export function roleKpiTrends(records: readonly AIUsageRecord[], missions: readonly Pick<Mission, "id" | "status" | "history">[], role: AgentRole, period: UsagePeriod, now: number): Record<RoleKpiTrendKey, RoleKpiTrend> {
  const { ms, bucketMs } = PERIOD_INFO[period];
  const from = now - ms;
  const own = roleRecords(records, role);
  const count = Math.round(ms / bucketMs);
  const inBuckets: AIUsageRecord[][] = Array.from({ length: count }, () => []);
  for (const record of withinPeriod(own, period, now)) {
    inBuckets[Math.min(count - 1, Math.max(0, Math.floor((Date.parse(record.at) - from) / bucketMs)))].push(record);
  }
  const bucketKpis = inBuckets.map((bucket) => kpisOf(bucket, missions, role));
  const current = kpisOf(inBuckets.flat(), missions, role);
  const before = kpisOf(between(own, from - ms, from), missions, role);
  const trends = {} as Record<RoleKpiTrendKey, RoleKpiTrend>;
  for (const key of ROLE_KPI_TREND_KEYS) {
    const zeroFill = key === "permissionDenials";
    const latest = kpiValue(current, key);
    const previous = kpiValue(before, key);
    trends[key] = {
      values: bucketKpis.map((kpis) => kpiValue(kpis, key) ?? (zeroFill ? 0 : null)),
      previous,
      change: latest !== undefined && previous ? { ratio: (latest - previous) / previous, basis: "value" } : undefined,
    };
  }
  return trends;
}

export interface UsageGroup<K extends string = string> {
  key: K;
  usage: TokenUsage;
  /** Its part of all the tokens grouped, 0 to 1. */
  share: number;
}

/** Records added up by a key, the costliest first (tokens break ties and order what has no price). */
export function groupUsage<K extends string>(records: readonly AIUsageRecord[], keyOf: (record: AIUsageRecord) => K): UsageGroup<K>[] {
  const groups = new Map<K, TokenUsage>();
  for (const record of records) {
    const key = keyOf(record);
    groups.set(key, addUsage(groups.get(key) ?? EMPTY_USAGE, record.usage));
  }
  const all = [...groups.values()].reduce((sum, usage) => sum + totalTokens(usage), 0);
  return [...groups.entries()]
    .map(([key, usage]) => ({ key, usage, share: all > 0 ? totalTokens(usage) / all : 0 }))
    .sort((a, b) => (b.usage.costUsd ?? 0) - (a.usage.costUsd ?? 0) || totalTokens(b.usage) - totalTokens(a.usage));
}

/** The first `limit` groups, the rest folded into one "others" group. */
export function foldGroups(groups: readonly UsageGroup[], limit: number): { top: UsageGroup[]; others?: UsageGroup & { count: number } } {
  if (groups.length <= limit) return { top: [...groups] };
  const rest = groups.slice(limit);
  return {
    top: groups.slice(0, limit),
    others: {
      key: "others",
      usage: sumUsage(rest.map((group) => group.usage)),
      share: rest.reduce((sum, group) => sum + group.share, 0),
      count: rest.length,
    },
  };
}

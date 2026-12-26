import { RENAMED_VARIABLES } from "@/lib/env";
import { CLAUDE_MODELS } from "./agents/catalog";
import { AGENT_ROLES, type AgentRole, type AgentRun, type DeveloperUsageReport, type ISODateTime, type Mission, type MissionSize, type MissionSpec, type MissionStatus, type RunOutcome, type StatusChange, type TokenUsage } from "./domain/types";
import { OPENAI_ALIASES, OPENAI_LONG_CONTEXT_ABOVE, OPENAI_PRICES, type OpenAIListPrice, type OpenAIRates } from "./openai-prices";

/**
 * What agents cost (docs/control-center/configuration.md, "Token usage and
 * cost"). Every model call Kairen makes leaves its tokens on its agent run;
 * the developer agents on GitHub report theirs in a comment their workflow
 * posts. A cost is an estimate from list prices, frozen when the call is
 * recorded; a call with no known price counts its tokens and says the cost
 * is incomplete rather than guessing.
 */

export interface ModelRates {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
  /** Absent: the provider's usual ratio to the input price (below). */
  cacheReadPerMillionUsd?: number;
  cacheWritePerMillionUsd?: number;
}

export interface ModelPrice extends ModelRates {
  /** The rates of the whole call once its prompt (input and cache tokens) exceeds `aboveInputTokens`. */
  longContext?: ModelRates & { aboveInputTokens: number };
}

/** Keyed by `provider:model` (the model the provider reports, or the model of its dated snapshot) or `provider:*`. */
export type PriceTable = Record<string, ModelPrice>;

function openAIRates(rates: OpenAIRates): ModelRates {
  return {
    inputPerMillionUsd: rates.input,
    outputPerMillionUsd: rates.output,
    ...(rates.cachedInput !== undefined ? { cacheReadPerMillionUsd: rates.cachedInput } : {}),
    ...(rates.cacheWrite !== undefined ? { cacheWritePerMillionUsd: rates.cacheWrite } : {}),
  };
}

function openAIPrice(price: OpenAIListPrice): ModelPrice {
  return { ...openAIRates(price), ...(price.longContext ? { longContext: { ...openAIRates(price.longContext), aboveInputTokens: OPENAI_LONG_CONTEXT_ABOVE } } : {}) };
}

/** List prices per million tokens: Anthropic's for the built-in Claude models, and OpenAI's (openai-prices.ts). */
export const BUILT_IN_PRICES: PriceTable = {
  ...Object.fromEntries(
    CLAUDE_MODELS.map(({ model, price }) => {
      const long = "longContext" in price ? price.longContext : undefined;
      return [`anthropic:${model}`, { inputPerMillionUsd: price.input, outputPerMillionUsd: price.output, ...(long ? { longContext: { inputPerMillionUsd: long.input, outputPerMillionUsd: long.output, aboveInputTokens: long.aboveInputTokens } } : {}) }];
    }),
  ),
  ...Object.fromEntries(Object.entries(OPENAI_PRICES).map(([model, price]) => [`openai:${model}`, openAIPrice(price)])),
  ...Object.fromEntries(Object.entries(OPENAI_ALIASES).flatMap(([alias, model]) => (OPENAI_PRICES[model] ? [[`openai:${alias}`, openAIPrice(OPENAI_PRICES[model])]] : []))),
};

/** Cache reads and writes relative to the input price when a price does not say. */
const CACHE_RATIOS: Record<string, { read: number; write: number }> = {
  anthropic: { read: 0.1, write: 1.25 },
  openai: { read: 0.5, write: 1 },
};

function parsePrices(raw: string | undefined): PriceTable {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const table: PriceTable = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const entry = value as Record<string, unknown>;
      const input = Number(entry.inputPerMillionUsd);
      const output = Number(entry.outputPerMillionUsd);
      if (!Number.isFinite(input) || !Number.isFinite(output)) continue;
      const price: ModelPrice = { inputPerMillionUsd: input, outputPerMillionUsd: output };
      const read = Number(entry.cacheReadPerMillionUsd);
      const write = Number(entry.cacheWritePerMillionUsd);
      if (entry.cacheReadPerMillionUsd !== undefined && Number.isFinite(read)) price.cacheReadPerMillionUsd = read;
      if (entry.cacheWritePerMillionUsd !== undefined && Number.isFinite(write)) price.cacheWritePerMillionUsd = write;
      table[key] = price;
    }
    return table;
  } catch {
    return {};
  }
}

/**
 * The built-in prices, then those set under the variable's old name, then
 * KAIREN_MODEL_PRICING_JSON: a later entry replaces an earlier one with the
 * same key.
 */
export function pricesFromEnv(env: Record<string, string | undefined> = process.env): PriceTable {
  return { ...BUILT_IN_PRICES, ...parsePrices(env[RENAMED_VARIABLES.KAIREN_MODEL_PRICING_JSON]), ...parsePrices(env.KAIREN_MODEL_PRICING_JSON) };
}

/** What a dated snapshot adds to its model's ID: `-2025-08-07` (OpenAI) or `-20251001` (Anthropic). */
export const SNAPSHOT_SUFFIX = /-(\d{4}-\d{2}-\d{2}|\d{8})$/;

/**
 * The exact model first, then the model a dated snapshot is of, then the
 * provider-wide price. Never another prefix: `o3-pro` is not `o3`, and a
 * model not listed yet stays unpriced rather than taking an older one's price.
 */
export function lookupPrice(table: PriceTable, provider: string, model: string): ModelPrice | undefined {
  const exact = table[`${provider}:${model}`];
  if (exact) return exact;
  const snapshotOf = model.replace(SNAPSHOT_SUFFIX, "");
  return (snapshotOf !== model ? table[`${provider}:${snapshotOf}`] : undefined) ?? table[`${provider}:*`];
}

/** One model call as the provider reported it. */
export interface ModelCallUsage {
  provider: string;
  model: string;
  /** As the provider counts it: OpenAI and compatible services include cached tokens here, Anthropic does not. */
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  /** Web searches the provider ran for the call, billed per search on top of the tokens. */
  webSearches?: number;
}

/** One web search: Anthropic's list price ($10 per 1,000), used for OpenAI's too, whose price depends on the model. */
export const WEB_SEARCH_USD = 0.01;

export const EMPTY_USAGE: TokenUsage = { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, unpricedCalls: 0 };

function round(usd: number): number {
  return Math.round(usd * 1_000_000) / 1_000_000;
}

/** A call's tokens, with input counted without the cache, and its estimated cost. */
export function usageOfCall(call: ModelCallUsage, prices: PriceTable): TokenUsage {
  const cacheRead = call.cachedInputTokens ?? 0;
  const cacheWrite = call.cacheWriteInputTokens ?? 0;
  // Anthropic reports the cached part on its own; OpenAI and the services that copy its API count it in the input.
  const input = Math.max(0, (call.inputTokens ?? 0) - (call.provider === "openai" || call.provider === "compatible" ? cacheRead : 0));
  const output = call.outputTokens ?? 0;
  const usage: TokenUsage = { calls: 1, inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, unpricedCalls: 0 };
  const price = lookupPrice(prices, call.provider, call.model);
  if (!price || call.inputTokens === undefined || call.outputTokens === undefined) return { ...usage, unpricedCalls: 1 };
  const ratios = CACHE_RATIOS[call.provider] ?? { read: 1, write: 1 };
  const rates = price.longContext && input + cacheRead + cacheWrite > price.longContext.aboveInputTokens ? price.longContext : price;
  const readPrice = rates.cacheReadPerMillionUsd ?? rates.inputPerMillionUsd * ratios.read;
  const writePrice = rates.cacheWritePerMillionUsd ?? rates.inputPerMillionUsd * ratios.write;
  const cost = (input * rates.inputPerMillionUsd + output * rates.outputPerMillionUsd + cacheRead * readPrice + cacheWrite * writePrice) / 1_000_000 + (call.webSearches ?? 0) * WEB_SEARCH_USD;
  return { ...usage, costUsd: round(cost) };
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  const cost = a.costUsd === undefined && b.costUsd === undefined ? undefined : round((a.costUsd ?? 0) + (b.costUsd ?? 0));
  return {
    calls: a.calls + b.calls,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    costUsd: cost,
    unpricedCalls: a.unpricedCalls + b.unpricedCalls,
  };
}

export function sumUsage(items: Iterable<TokenUsage | undefined>): TokenUsage {
  let total = EMPTY_USAGE;
  for (const item of items) if (item) total = addUsage(total, item);
  return total;
}

export function totalTokens(usage: TokenUsage): number {
  return usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
}

// ----- Veqi ----------------------------------------------------------------------------

/** One model call of a Veqi answer (a streamed step or a web search), as Veqi reports it. */
export interface ResponseCallUsage {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  webSearches?: number;
}

/** What one answer cost: each of its calls priced with the model that served it. */
export function usageOfResponse(calls: readonly ResponseCallUsage[], prices: PriceTable): TokenUsage {
  return sumUsage(
    calls.map((call) =>
      usageOfCall(
        { provider: call.provider, model: call.model, inputTokens: call.inputTokens, outputTokens: call.outputTokens, cachedInputTokens: call.cacheReadTokens, cacheWriteInputTokens: call.cacheWriteTokens, ...(call.webSearches ? { webSearches: call.webSearches } : {}) },
        prices,
      ),
    ),
  );
}

// ----- developer agents on GitHub ---------------------------------------------------

/** The line a developer agent's workflow writes, in a comment on the issue or pull request, after each run. */
export const USAGE_LINE = /Kairen-Usage:\s*(\{[^\n]*\})/;

/**
 * A usage report from a comment, or undefined. The workflow sends Claude
 * Code's own figures: its cost when it knows it, else Kairen prices the
 * tokens with the model's price.
 */
export function parseUsageComment(comment: { id: number; body: string; url: string; createdAt: string }, prices: PriceTable): DeveloperUsageReport | undefined {
  const match = USAGE_LINE.exec(comment.body);
  if (!match) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1]);
  } catch {
    return undefined;
  }
  const figures = runnerUsageFigures(parsed, prices);
  if (!figures) return undefined;
  const { billing, ...usage } = figures;
  const summary = runSummary(comment.body);
  const status = reportOutcome(comment.body);
  return { commentId: comment.id, url: comment.url, at: comment.createdAt, ...usage, ...(summary ? { summary } : {}), ...(billing ? { billing } : {}), ...(status ? { status } : {}) };
}

/** How a delivered run ended, from the opening of the runner's report (scripts/runner/lib.sh), or undefined for any other comment. */
export function reportOutcome(body: string): RunOutcome | undefined {
  if (RUN_REPORT.test(body)) return "succeeded";
  if (FAILED_RUN_REPORT.test(body)) return "failed";
  return undefined;
}

/** What one run on Kairen's runner spent, from its usage line (scripts/runner/lib.sh, USAGE_JQ). */
export interface RunnerUsageFigures {
  model?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd?: number;
  billing?: "plan" | "api";
  turns?: number;
  durationMs?: number;
  permissionDenials?: number;
}

/**
 * A usage line's figures, checked, or undefined for anything that is not
 * one: Claude Code's own cost when it knows it, else Kairen prices the
 * tokens with the model's price.
 */
export function runnerUsageFigures(value: unknown, prices: PriceTable): RunnerUsageFigures | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const count = (key: string) => {
    const figure = Number(raw[key]);
    return Number.isFinite(figure) && figure >= 0 ? Math.round(figure) : 0;
  };
  const model = typeof raw.model === "string" && /^[A-Za-z0-9._:-]{1,80}$/.test(raw.model) ? raw.model : undefined;
  const provider = typeof raw.provider === "string" && /^[a-z_]{1,20}$/.test(raw.provider) ? raw.provider : "anthropic";
  const reported = Number(raw.costUsd);
  const tokens = { inputTokens: count("inputTokens"), outputTokens: count("outputTokens"), cacheReadTokens: count("cacheReadTokens"), cacheWriteTokens: count("cacheWriteTokens") };
  let costUsd: number | undefined = raw.costUsd !== undefined && Number.isFinite(reported) && reported >= 0 ? round(reported) : undefined;
  if (costUsd === undefined && model) {
    costUsd = usageOfCall(
      { provider, model, inputTokens: tokens.inputTokens, outputTokens: tokens.outputTokens, cachedInputTokens: tokens.cacheReadTokens, cacheWriteInputTokens: tokens.cacheWriteTokens },
      prices,
    ).costUsd;
  }
  const billing = raw.billing === "plan" || raw.billing === "api" ? raw.billing : undefined;
  const measure = (key: string): { [k: string]: number } => {
    const figure = raw[key];
    return typeof figure === "number" && Number.isFinite(figure) && figure >= 0 ? { [key]: Math.round(figure) } : {};
  };
  return { model, ...tokens, costUsd, ...(billing ? { billing } : {}), ...measure("turns"), ...measure("durationMs"), ...measure("permissionDenials") };
}

/** A runner's usage line as one agent run's usage (a deep analysis's), or undefined when there is none. */
export function runnerTokenUsage(value: unknown, prices: PriceTable): TokenUsage | undefined {
  const figures = runnerUsageFigures(value, prices);
  if (!figures) return undefined;
  const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, costUsd } = figures;
  return { calls: 1, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, ...(costUsd !== undefined ? { costUsd } : {}), unpricedCalls: costUsd === undefined ? 1 : 0 };
}

/** The opening of the report Kairen's runner posts when it delivers a run (scripts/runner/deliver.sh). */
const RUN_REPORT = /^\*\*Kairen developer run\*\* — /;

/** The opening of the report it posts when a run fails. */
const FAILED_RUN_REPORT = /^\*\*Kairen developer run\*\* failed — /;

/**
 * Why a run failed, from the report the runner posts on the thread
 * (scripts/runner/failed.sh: "**Kairen developer run** failed — <reason>\n\nRun: <url>"),
 * or undefined when the body is not the failure report of run `runId`.
 * At most 1,000 characters.
 */
export function runFailureReason(body: string, runId: number): string | undefined {
  if (!FAILED_RUN_REPORT.test(body)) return undefined;
  const run = new RegExp(`\\n\\nRun: https://\\S+/actions/runs/${runId}$`, "m").exec(body);
  if (!run) return undefined;
  const reason = body.slice(body.indexOf(" — ") + 3, run.index).trim();
  if (!reason) return undefined;
  return reason.length > 1000 ? `${reason.slice(0, 999).trimEnd()}…` : reason;
}

/** The summary quoted in a delivery report, or undefined: the first block of `> ` lines, at most 3,000 characters. */
export function runSummary(body: string): string | undefined {
  if (!RUN_REPORT.test(body)) return undefined;
  const lines = body.split("\n");
  const start = lines.findIndex((line) => line.startsWith(">"));
  if (start < 0) return undefined;
  const quoted: string[] = [];
  for (const line of lines.slice(start)) {
    if (!line.startsWith(">")) break;
    quoted.push(line.replace(/^> ?/, ""));
  }
  const summary = quoted.join("\n").trim().slice(0, 3000);
  return summary || undefined;
}

export function usageOfReport(report: DeveloperUsageReport): TokenUsage {
  return {
    calls: 1,
    inputTokens: report.inputTokens,
    outputTokens: report.outputTokens,
    cacheReadTokens: report.cacheReadTokens,
    cacheWriteTokens: report.cacheWriteTokens,
    costUsd: report.costUsd,
    unpricedCalls: report.costUsd === undefined ? 1 : 0,
  };
}

// ----- views ---------------------------------------------------------------------------

/**
 * A run's usage, and what places it: when it ran, on which agent and model
 * (ai-usage.ts), and, once it has ended, when and how. Runs stored before
 * these were read, and runs still going, have neither.
 */
export type RunUsage = Pick<AgentRun, "missionId" | "role" | "usage" | "agentId" | "model" | "startedAt" | "finishedAt"> & { status?: RunOutcome };

/** A run's status as an outcome: undefined while it is running or handed over. */
export function runOutcome(status: string | null | undefined): RunOutcome | undefined {
  return status === "succeeded" || status === "failed" ? status : undefined;
}

/** What a cost total needs of a run. */
export type RunCost = Pick<RunUsage, "missionId" | "role" | "usage">;

export interface UsageBreakdown {
  total: TokenUsage;
  byRole: Array<{ role: AgentRole; usage: TokenUsage }>;
}

/** A mission's cost: its agent runs, and the developer's runs on GitHub under the Developer. */
export function missionUsage(mission: Pick<Mission, "developerUsage">, runs: readonly RunCost[]): UsageBreakdown {
  const byRole = new Map<AgentRole, TokenUsage>();
  const add = (role: AgentRole, usage: TokenUsage) => byRole.set(role, addUsage(byRole.get(role) ?? EMPTY_USAGE, usage));
  for (const run of runs) if (run.usage) add(run.role, run.usage);
  for (const report of mission.developerUsage?.reports ?? []) add("developer", usageOfReport(report));
  const entries = [...byRole.entries()].map(([role, usage]) => ({ role, usage })).sort((a, b) => (b.usage.costUsd ?? 0) - (a.usage.costUsd ?? 0) || totalTokens(b.usage) - totalTokens(a.usage));
  return { total: sumUsage(entries.map((entry) => entry.usage)), byRole: entries };
}

export interface ProjectUsage extends UsageBreakdown {
  /** By mission id; project-level runs (the Coordinator's passes) belong to no mission. */
  byMission: Record<string, TokenUsage>;
  /** What belongs to no mission. */
  project: TokenUsage;
}

/** The project's cumulative cost: every mission, and the runs that belong to no mission. */
export function projectUsage(missions: readonly Pick<Mission, "id" | "developerUsage">[], runs: readonly RunCost[]): ProjectUsage {
  const byMission: Record<string, TokenUsage> = {};
  const runsByMission = new Map<string, RunCost[]>();
  const loose: RunCost[] = [];
  for (const run of runs) {
    if (!run.usage) continue;
    if (run.missionId) runsByMission.set(run.missionId, [...(runsByMission.get(run.missionId) ?? []), run]);
    else loose.push(run);
  }
  for (const mission of missions) {
    const usage = missionUsage(mission, runsByMission.get(mission.id) ?? []).total;
    if (usage.calls > 0) byMission[mission.id] = usage;
  }
  const all = missionUsage({}, runs.filter((run) => run.usage));
  const developer = sumUsage(missions.flatMap((mission) => (mission.developerUsage?.reports ?? []).map(usageOfReport)));
  const byRole = new Map(all.byRole.map((entry) => [entry.role, entry.usage]));
  if (developer.calls > 0) byRole.set("developer", addUsage(byRole.get("developer") ?? EMPTY_USAGE, developer));
  const entries = [...byRole.entries()].map(([role, usage]) => ({ role, usage })).sort((a, b) => (b.usage.costUsd ?? 0) - (a.usage.costUsd ?? 0) || totalTokens(b.usage) - totalTokens(a.usage));
  return { total: sumUsage(entries.map((entry) => entry.usage)), byRole: entries, byMission, project: sumUsage(loose.map((run) => run.usage)) };
}

// ----- backlog estimates ---------------------------------------------------------------

/** What a mission of each size is assumed to cost, in dollars, while the project has no history for that size: "default estimate". */
export const DEFAULT_COST_BY_SIZE: Record<MissionSize, number> = { small: 2, medium: 6, large: 15 };

export interface SizeCostEstimate {
  costUsd: number;
  /** No mission of that size has a cost: the figure is the per-size default. */
  defaultEstimate: boolean;
}

/**
 * The cost of a mission of each size: the average real cost of the project's
 * missions of that size (their agent runs and the developer's reports, from
 * `missionUsage`), counting only those that have a cost. A size with no such
 * mission, and missions without a size, give the default.
 */
export function estimateCostBySize(missions: readonly (Pick<Mission, "id" | "developerUsage"> & { spec?: Pick<MissionSpec, "size"> })[], runs: readonly RunCost[]): Record<MissionSize, SizeCostEstimate> {
  const runsByMission = new Map<string, RunCost[]>();
  for (const run of runs) if (run.missionId) runsByMission.set(run.missionId, [...(runsByMission.get(run.missionId) ?? []), run]);
  const costs = new Map<MissionSize, number[]>();
  for (const mission of missions) {
    const size = mission.spec?.size;
    if (!size) continue;
    const total = missionUsage(mission, runsByMission.get(mission.id) ?? []).total;
    if (total.calls === 0 || total.costUsd === undefined) continue;
    costs.set(size, [...(costs.get(size) ?? []), total.costUsd]);
  }
  const estimate = (size: MissionSize): SizeCostEstimate => {
    const known = costs.get(size) ?? [];
    return known.length ? { costUsd: round(known.reduce((sum, cost) => sum + cost, 0) / known.length), defaultEstimate: false } : { costUsd: DEFAULT_COST_BY_SIZE[size], defaultEstimate: true };
  };
  return { small: estimate("small"), medium: estimate("medium"), large: estimate("large") };
}

/** Monthly value over estimated cost; undefined without a value or with a cost that is not positive. */
export function backlogRoi(monthlyValueUsd: number | undefined, estimatedCostUsd: number): number | undefined {
  if (monthlyValueUsd === undefined || !Number.isFinite(monthlyValueUsd) || !(estimatedCostUsd > 0)) return undefined;
  return Math.round((monthlyValueUsd / estimatedCostUsd) * 100) / 100;
}

// ----- rounds --------------------------------------------------------------------------

/** Where a mission's pull request is validated: going back to development from one of them starts a new round. */
const VALIDATION_STATUSES: readonly MissionStatus[] = ["testing", "review", "ready_to_merge"];

/**
 * A time the mission went back to development after its pull request was
 * opened: QA failed, review asked for changes, the pull request conflicted
 * with its base, or it was closed unmerged and the work started over.
 */
export interface DevelopmentRound {
  /** 1 for the first return, and so on. Round 0 is everything before it: refinement, design, the first implementation and its validation. */
  round: number;
  at: ISODateTime;
  reason: string;
  /** What opened the round, from the event recorded on its history entry. */
  kind: RoundKind;
}

/**
 * qa: QA failed. review: review asked for changes. conflict: the PR conflicted
 * with its base. restart: the PR was closed and development started over.
 * unknown: any other event (red CI included), or a history written before
 * events were recorded.
 */
export type RoundKind = "qa" | "review" | "conflict" | "restart" | "unknown";

const ROUND_KINDS: Record<string, RoundKind> = { qa_failed: "qa", changes_requested: "review", merge_conflict: "conflict", restart_development: "restart" };

/** Only QA and review send-backs count as rework: they are what the developer's first pass missed. */
export function isSendBackRound(round: Pick<DevelopmentRound, "kind">): boolean {
  return round.kind === "qa" || round.kind === "review";
}

/**
 * The returns to development in a mission's history. They are read from its
 * transitions, so missions that ran before costs were split by round have
 * them too.
 */
export function developmentRounds(history: readonly StatusChange[]): DevelopmentRound[] {
  return history
    .filter((change) => change.to === "in_progress" && change.from !== null && VALIDATION_STATUSES.includes(change.from))
    .map((change, index) => ({ round: index + 1, at: change.at, reason: change.reason, kind: (change.event && ROUND_KINDS[change.event]) || "unknown" }));
}

/** The round a moment falls in: the last return to development at or before it, 0 before the first. */
export function roundAt(rounds: readonly DevelopmentRound[], at: ISODateTime): number {
  const time = Date.parse(at);
  let round = 0;
  for (const entry of rounds) if (Date.parse(entry.at) <= time) round = entry.round;
  return round;
}

/** A cost placed in a round. */
export interface RoundEntry {
  role: AgentRole;
  round: number;
  usage: TokenUsage;
}

export interface RoundColumn {
  round: number;
  /** The column also holds every later round ("3+"). */
  andLater: boolean;
  usage: TokenUsage;
}

export interface RoundBreakdown {
  total: TokenUsage;
  /** Every round from 0 to the last one, an empty one included. */
  columns: RoundColumn[];
  /** In the team's order, each with one cell per column. */
  byRole: Array<{ role: AgentRole; cells: TokenUsage[]; total: TokenUsage }>;
  /** Every round after round 0: what going back to development cost. */
  rework: TokenUsage;
}

/** Costs by role and round. `foldFrom` puts that round and every later one in a single last column. */
export function usageByRound(entries: readonly RoundEntry[], options: { foldFrom?: number } = {}): RoundBreakdown {
  const last = entries.reduce((max, entry) => Math.max(max, entry.round), 0);
  const fold = options.foldFrom !== undefined && last > options.foldFrom ? options.foldFrom : undefined;
  const count = (fold ?? last) + 1;
  const column = (round: number) => Math.min(round, count - 1);
  const cells = new Map<AgentRole, TokenUsage[]>();
  for (const entry of entries) {
    const row = cells.get(entry.role) ?? Array.from({ length: count }, () => EMPTY_USAGE);
    row[column(entry.round)] = addUsage(row[column(entry.round)], entry.usage);
    cells.set(entry.role, row);
  }
  const byRole = AGENT_ROLES.flatMap((role) => {
    const row = cells.get(role);
    return row ? [{ role, cells: row, total: sumUsage(row) }] : [];
  });
  const columns = Array.from({ length: count }, (_, round) => ({ round, andLater: fold !== undefined && round === count - 1, usage: sumUsage(byRole.map((entry) => entry.cells[round])) }));
  return { total: sumUsage(columns.map((entry) => entry.usage)), columns, byRole, rework: sumUsage(columns.slice(1).map((entry) => entry.usage)) };
}

export interface MissionRoundUsage extends RoundBreakdown {
  rounds: DevelopmentRound[];
}

/**
 * A mission's cost by role and round: its agent runs by when they started,
 * the developer's runs on GitHub by when they reported.
 */
export function missionRoundUsage(mission: Pick<Mission, "history" | "developerUsage">, runs: readonly Pick<RunUsage, "role" | "usage" | "startedAt">[]): MissionRoundUsage {
  const rounds = developmentRounds(mission.history);
  const entries: RoundEntry[] = [
    ...runs.flatMap((run) => (run.usage ? [{ role: run.role, round: roundAt(rounds, run.startedAt), usage: run.usage }] : [])),
    ...(mission.developerUsage?.reports ?? []).map((report) => ({ role: "developer" as const, round: roundAt(rounds, report.at), usage: usageOfReport(report) })),
  ];
  return { ...usageByRound(entries), rounds };
}

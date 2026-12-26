import { BUILT_IN_MODELS, CLAUDE_MODELS, ROLE_INFO } from "./agents/catalog";
import type { AgentRole, AgentRun, ISODateTime, Mission, TeamAssignment, TokenUsage } from "./domain/types";
import type { ControlStore } from "./store/store";
import { addUsage, EMPTY_USAGE, isSendBackRound, missionRoundUsage, SNAPSHOT_SUFFIX, usageOfCall, type PriceTable } from "./usage";

/**
 * Cost recommendations: once a mission is merged, Kairen reads what it cost
 * (its agent runs and the developer's usage reports, usage.ts) and how long
 * it waited (its history), and stores what could have made it cheaper or
 * faster. The analysis runs in the background of the merge (orchestrator.ts)
 * and never changes the mission; running it again replaces the mission's
 * recommendations rather than adding to them — one per mission, category and
 * subject, under a stable id. Each analysis also re-evaluates the project's
 * earlier active recommendations against the mission just completed and the
 * project's current configuration, and marks superseded those it no longer
 * makes, so the set stays current.
 */

export const RECOMMENDATION_CATEGORIES = ["rework", "model_choice", "run_cost", "timeline", "seat_effort", "send_backs", "agent_rework"] as const;

/**
 * rework: returns to development. model_choice: a cheaper model for a role.
 * run_cost: expensive runs or calls. timeline: time spent blocked. The
 * agent-oriented ones, each tagged with its role: seat_effort: high effort on
 * a structured role's seat. send_backs: the developer's work sent back by QA
 * or review. agent_rework: a role spending much of its cost after returns to
 * development.
 */
export type RecommendationCategory = (typeof RECOMMENDATION_CATEGORIES)[number];

export interface Recommendation {
  /** `<mission id>:<category>:<subject>`: the same finding keeps its id however often the mission is analyzed. */
  id: string;
  projectId: string;
  /** The mission the finding comes from. */
  missionId: string;
  missionNumber: number;
  category: RecommendationCategory;
  /** The role the finding is about, listed on its agent page; absent for findings about the mission as a whole. */
  role?: AgentRole;
  title: string;
  rationale: string;
  /** What following it would have saved on this mission, in USD; absent when it cannot be computed. */
  estimatedSavingsUsd?: number;
  createdAt: ISODateTime;
  /**
   * `superseded` once a later mission's analysis no longer makes the finding
   * (`reevaluateRecommendations`): the Costs page stops listing it. Absent on
   * those stored before, which count as active.
   */
  status?: RecommendationStatus;
  /** When it was superseded, and after which mission. */
  superseded?: { at: ISODateTime; missionId: string; missionNumber: number };
  /** The exploration its "Explore" opened, in the Kairen platform project: opened again rather than duplicated. */
  exploration?: { id: string; projectId: string; number: number };
}

export type RecommendationStatus = "active" | "superseded";

/** Listed on the Costs page: not superseded. */
export function isActiveRecommendation(recommendation: Pick<Recommendation, "status">): boolean {
  return recommendation.status !== "superseded";
}

/** A role's agent page: the active recommendations tagged with that role. */
export function roleRecommendations<T extends Pick<Recommendation, "role" | "status">>(recommendations: readonly T[], role: AgentRole): T[] {
  return recommendations.filter((recommendation) => recommendation.role === role && isActiveRecommendation(recommendation));
}

/**
 * The analysis owed to a merged mission, stored when it merges so that it
 * outlives the process: the merge starts it in the background, and whatever
 * is still pending once due — interrupted, never started or failed — runs
 * again, from the scheduled processor (`Orchestrator.processDueRecommendationJobs`,
 * `/api/cron/recommendations`) or the project's next advance
 * (`Orchestrator.reconcileRecommendations`), until it succeeds or has been
 * tried `ANALYSIS_MAX_ATTEMPTS` times.
 */
export interface RecommendationJob {
  missionId: string;
  projectId: string;
  status: "pending" | "done" | "failed";
  /** Analyses tried so far. */
  attempts: number;
  /** While pending: when reconciliation may run it. */
  dueAt: ISODateTime;
  lastError?: string;
  updatedAt: ISODateTime;
}

/** Tries before a job is given up (`analyzeMission` still runs it on demand). */
export const ANALYSIS_MAX_ATTEMPTS = 5;
/** How long the background run started by the merge has before reconciliation takes over. */
export const ANALYSIS_GRACE_MS = 5 * 60_000;

/**
 * The slug of the Kairen platform project. A recommendation is about how
 * Kairen ran a mission, so the mission created from it always goes there,
 * never to the project of the mission it observed.
 */
export const KAIREN_PLATFORM_PROJECT_SLUG = "kairen";

/** Wait before trying again after the given number of failed attempts: 1, 2, 4… minutes, at most an hour. */
export function analysisRetryDelayMs(attempts: number): number {
  return Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 60 * 60_000);
}

/** A finding before it is stamped. */
export type RecommendationDraft = Omit<Recommendation, "createdAt" | "status" | "superseded" | "exploration">;

/** Returns to development that call for a recommendation on their own. */
export const REWORK_ROUNDS = 2;
/** Or the share of the mission's cost that went to rework. */
export const REWORK_SHARE = 0.3;
/** A developer run above this is worth splitting. */
export const HIGH_DEVELOPER_RUN_USD = 5;
/** An agent's model call above this, on average, is carrying too much context. */
export const HIGH_CALL_USD = 0.5;
/** Savings below this are not worth a recommendation. */
export const MIN_SAVINGS_USD = 0.1;
/** Time blocked on the human worth pointing out. */
export const LONG_BLOCK_MS = 24 * 60 * 60_000;
/** Roles whose work follows a fixed checklist or template: high effort buys them little. */
export const STRUCTURED_ROLES: readonly AgentRole[] = ["product_design", "qa", "release_manager"];
/** Sends back from QA or review that call for tuning the developer's seat. */
export const SEND_BACK_ROUNDS = 2;
/** The share of a role's cost on the mission spent after returns to development. */
export const AGENT_REWORK_SHARE = 0.4;

/** The classification of a mission's returns to development (qa, review, conflict, restart, unknown), for the other modules that read it. */
export { developmentRounds, type DevelopmentRound, type RoundKind } from "./usage";

type RunInput =Pick<AgentRun, "role" | "model" | "usage" | "startedAt">;
type MissionInput = Pick<Mission, "id" | "projectId" | "number" | "history" | "developerUsage">;

function usd(value: number): string {
  return `$${value.toFixed(2)}`;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function hours(ms: number): string {
  const value = ms / 3_600_000;
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} h`;
}

function roleLabel(role: AgentRole): string {
  return ROLE_INFO[role].label;
}

function draft(mission: MissionInput, category: RecommendationCategory, subject: string, fields: Pick<Recommendation, "role" | "title" | "rationale" | "estimatedSavingsUsd">): RecommendationDraft {
  return {
    id: `${mission.id}:${category}:${subject}`,
    projectId: mission.projectId,
    missionId: mission.id,
    missionNumber: mission.number,
    category,
    ...(fields.role ? { role: fields.role } : {}),
    title: fields.title,
    rationale: fields.rationale,
    ...(fields.estimatedSavingsUsd !== undefined ? { estimatedSavingsUsd: fields.estimatedSavingsUsd } : {}),
  };
}

/** Going back to development often, or at a large share of the cost: the specification or the checks before the PR missed something. */
export function reworkRecommendations(mission: MissionInput, runs: readonly RunInput[]): RecommendationDraft[] {
  const usage = missionRoundUsage(mission, runs);
  const sent = usage.rounds.filter(isSendBackRound);
  const count = sent.length;
  if (count === 0) return [];
  const total = usage.total.costUsd ?? 0;
  // A round past the last cost has no column: nothing was spent in it.
  const costs = sent.map((entry) => (usage.columns[entry.round] ? usage.columns[entry.round].usage.costUsd : 0));
  const rework = costs.some((cost) => cost === undefined) ? undefined : costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0);
  const share = rework !== undefined && total > 0 ? rework / total : 0;
  if (count < REWORK_ROUNDS && share < REWORK_SHARE) return [];
  const reasons = sent.slice(0, 3).map((entry) => entry.reason);
  const cost = rework !== undefined && rework > 0 ? ` and cost ${usd(rework)} (${Math.round(share * 100)}% of the mission)` : "";
  return [
    draft(mission, "rework", "rounds", {
      title: "Cut the rounds back to development",
      rationale:
        `QA or Code Review sent the mission back to development ${count} time${count === 1 ? "" : "s"}${cost}: ${reasons.join("; ")}${count > reasons.length ? "; …" : ""}. ` +
        "Sharper acceptance criteria, and asking the developer to run the project's checks before handing over, catch these before QA and review do.",
      estimatedSavingsUsd: rework !== undefined && rework > 0 ? round(rework) : undefined,
    }),
  ];
}

/**
 * The built-in Claude model one price tier below `model` (the first cheaper
 * one: Sonnet 5.5 after Opus, Haiku after either Sonnet), or undefined for
 * the cheapest one and every other model.
 */
export function cheaperClaudeModel(model: string): (typeof CLAUDE_MODELS)[number] | undefined {
  const current = CLAUDE_MODELS.find((candidate) => candidate.model === model.replace(SNAPSHOT_SUFFIX, ""));
  return current && CLAUDE_MODELS.find((candidate) => candidate.price.output < current.price.output);
}

function priceUsage(usage: TokenUsage, model: string, prices: PriceTable): number | undefined {
  return usageOfCall(
    { provider: "anthropic", model, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedInputTokens: usage.cacheReadTokens, cacheWriteInputTokens: usage.cacheWriteTokens },
    prices,
  ).costUsd;
}

/**
 * A role other than the developer's working on a Claude model with a cheaper
 * tier below it: what the same tokens would have cost there. The developer is
 * left out — its model decides the quality of the code, not only its price.
 */
export function modelChoiceRecommendations(mission: MissionInput, runs: readonly RunInput[], prices: PriceTable): RecommendationDraft[] {
  const groups = new Map<string, { role: AgentRole; model: string; usage: TokenUsage }>();
  for (const run of runs) {
    if (run.role === "developer" || !run.model || !run.usage || run.usage.unpricedCalls > 0 || !cheaperClaudeModel(run.model)) continue;
    const key = `${run.role}:${run.model}`;
    const group = groups.get(key) ?? { role: run.role, model: run.model, usage: EMPTY_USAGE };
    groups.set(key, { ...group, usage: addUsage(group.usage, run.usage) });
  }
  const found: RecommendationDraft[] = [];
  for (const [key, group] of groups) {
    const cheaper = cheaperClaudeModel(group.model)!;
    const actual = priceUsage(group.usage, group.model, prices);
    const alternative = priceUsage(group.usage, cheaper.model, prices);
    if (actual === undefined || alternative === undefined || actual - alternative < MIN_SAVINGS_USD) continue;
    found.push(
      draft(mission, "model_choice", key, {
        role: group.role,
        title: `Try ${cheaper.label} for the ${roleLabel(group.role)}`,
        rationale:
          `The ${roleLabel(group.role)} ran ${group.usage.calls} call${group.usage.calls === 1 ? "" : "s"} on ${group.model} for ${usd(actual)}; ` +
          `the same tokens on ${cheaper.model} would have cost ${usd(alternative)}. Its work is structured enough to try the cheaper model on the next missions.`,
        estimatedSavingsUsd: round(actual - alternative),
      }),
    );
  }
  return found;
}

/** Developer runs that cost a lot each, and agents whose calls do on average: the task or the context is too large. */
export function runCostRecommendations(mission: MissionInput, runs: readonly RunInput[]): RecommendationDraft[] {
  const found: RecommendationDraft[] = [];
  const heavy = (mission.developerUsage?.reports ?? []).filter((report) => (report.costUsd ?? 0) >= HIGH_DEVELOPER_RUN_USD);
  if (heavy.length) {
    const highest = Math.max(...heavy.map((report) => report.costUsd ?? 0));
    const tokens = heavy.reduce((sum, report) => sum + report.inputTokens + report.cacheReadTokens, 0);
    found.push(
      draft(mission, "run_cost", "developer", {
        role: "developer",
        title: "Split heavy developer runs",
        rationale:
          `${heavy.length} developer run${heavy.length === 1 ? "" : "s"} cost ${usd(HIGH_DEVELOPER_RUN_USD)} or more (the highest ${usd(highest)}, ${tokens.toLocaleString("en-US")} prompt tokens read). ` +
          "Smaller missions, or a specification that names the files to change, keep each run's context and turns down.",
      }),
    );
  }
  const byRole = new Map<AgentRole, TokenUsage>();
  for (const run of runs) if (run.role !== "developer" && run.usage) byRole.set(run.role, addUsage(byRole.get(run.role) ?? EMPTY_USAGE, run.usage));
  for (const [role, usage] of byRole) {
    const priced = usage.calls - usage.unpricedCalls;
    if (usage.costUsd === undefined || priced <= 0 || usage.costUsd / priced < HIGH_CALL_USD) continue;
    found.push(
      draft(mission, "run_cost", role, {
        role,
        title: `Trim what the ${roleLabel(role)} reads per call`,
        rationale:
          `The ${roleLabel(role)}'s calls cost ${usd(usage.costUsd / priced)} each on average (${usd(usage.costUsd)} over ${priced}). ` +
          "Large diffs or long histories in its prompt drive this; the prompt cache and a shorter context would cut it.",
      }),
    );
  }
  return found;
}

/** Time the mission spent blocked, waiting for the human: from each block to what followed it. */
export function blockedTime(mission: Pick<Mission, "history">): number {
  let total = 0;
  mission.history.forEach((change, index) => {
    const next = mission.history[index + 1];
    if (change.to === "blocked" && next) total += Math.max(0, Date.parse(next.at) - Date.parse(change.at));
  });
  return total;
}

export function timelineRecommendations(mission: MissionInput): RecommendationDraft[] {
  const blocked = blockedTime(mission);
  if (blocked < LONG_BLOCK_MS) return [];
  const blocks = mission.history.filter((change) => change.to === "blocked");
  return [
    draft(mission, "timeline", "blocked", {
      title: "Answer blocking decisions sooner",
      rationale:
        `The mission waited ${hours(blocked)} blocked over ${blocks.length} decision${blocks.length === 1 ? "" : "s"} (${blocks
          .slice(0, 3)
          .map((change) => change.reason)
          .join("; ")}). Settling scope and limits in the specification avoids the questions.`,
    }),
  ];
}

/**
 * A structured role (`STRUCTURED_ROLES`) that worked on the mission while its
 * seat, as configured now, asks for high effort: the extra thinking costs
 * tokens on work that follows a checklist. Read from the current seat, so
 * lowering the effort supersedes it on the next analysis (`stillApplies`).
 */
export function seatEffortRecommendations(mission: MissionInput, runs: readonly RunInput[], state: RecommendationState): RecommendationDraft[] {
  const found: RecommendationDraft[] = [];
  for (const role of STRUCTURED_ROLES) {
    const seat = state.team.find((assignment) => assignment.role === role);
    const worked = runs.filter((run) => run.role === role && run.usage);
    if (seat?.effort !== "high" || worked.length === 0) continue;
    const cost = worked.reduce<number | undefined>((sum, run) => (run.usage?.costUsd !== undefined ? (sum ?? 0) + run.usage.costUsd : sum), undefined);
    found.push(
      draft(mission, "seat_effort", role, {
        role,
        title: `Lower the ${roleLabel(role)}'s effort`,
        rationale:
          `The ${roleLabel(role)}'s seat runs at high effort, and it ran ${worked.length} time${worked.length === 1 ? "" : "s"} on this mission${cost !== undefined ? ` for ${usd(cost)}` : ""}. ` +
          "Its work follows a checklist: medium effort gives the same verdicts for fewer tokens.",
      }),
    );
  }
  return found;
}

/** QA or review sending the pull request back to development: conflicts, restarts, red CI and entries without an event left out. */
export function sendBacks(mission: Pick<Mission, "history">): Mission["history"] {
  return mission.history.filter((change) => change.to === "in_progress" && (change.event === "qa_failed" || change.event === "changes_requested"));
}

/** The developer's work sent back by QA or review several times: its seat (model, instructions) should catch more before handing over. */
export function sendBackRecommendations(mission: MissionInput): RecommendationDraft[] {
  const backs = sendBacks(mission);
  if (backs.length < SEND_BACK_ROUNDS) return [];
  const reasons = backs.slice(0, 3).map((change) => change.reason);
  return [
    draft(mission, "send_backs", "developer", {
      role: "developer",
      title: "Tune the Developer's seat to cut send-backs",
      rationale:
        `QA and review sent the Developer's work back ${backs.length} times: ${reasons.join("; ")}${backs.length > reasons.length ? "; …" : ""}. ` +
        "Instructions on the seat to check the acceptance criteria and run the project's checks, or a stronger model, catch these before handing over.",
    }),
  ];
}

/** Roles that spent a large share of their cost on the mission after returns to development: their work was largely redone. */
export function agentReworkRecommendations(mission: MissionInput, runs: readonly RunInput[]): RecommendationDraft[] {
  const usage = missionRoundUsage(mission, runs);
  const sent = new Set(usage.rounds.filter(isSendBackRound).map((entry) => entry.round));
  if (sent.size === 0) return [];
  const found: RecommendationDraft[] = [];
  for (const entry of usage.byRole) {
    // A role with nothing in round 0 (a PR Kairen opened itself) has no first pass to redo.
    if (entry.cells[0].calls === 0) continue;
    const total = entry.total.costUsd;
    const cells = entry.cells.filter((_, round) => sent.has(round));
    const rework = cells.reduce((sum, cell) => sum + (cell.costUsd ?? 0), 0);
    if (total === undefined || total <= 0 || rework < MIN_SAVINGS_USD || rework / total < AGENT_REWORK_SHARE) continue;
    const rounds = cells.filter((cell) => cell.calls > 0).length;
    found.push(
      draft(mission, "agent_rework", entry.role, {
        role: entry.role,
        title: `Cut the ${roleLabel(entry.role)}'s rework`,
        rationale:
          `The ${roleLabel(entry.role)} spent ${usd(rework)} of its ${usd(total)} (${Math.round((rework / total) * 100)}%) after QA or Code Review sent the mission back to development, over ${rounds} round${rounds === 1 ? "" : "s"}. ` +
          "Tuning its seat — instructions, model or effort — so its first pass holds up would save most of it.",
      }),
    );
  }
  return found;
}

/** Every finding on a mission's cost and timeline, most money saved first; the seat checks read `state`, the project's current team. */
export function recommendMission(mission: MissionInput, runs: readonly RunInput[], prices: PriceTable, state: RecommendationState = { team: [] }): RecommendationDraft[] {
  const missionRuns = runs.filter((run) => run.usage);
  return [
    ...reworkRecommendations(mission, missionRuns),
    ...modelChoiceRecommendations(mission, missionRuns, prices),
    ...runCostRecommendations(mission, missionRuns),
    ...timelineRecommendations(mission),
    ...seatEffortRecommendations(mission, missionRuns, state),
    ...sendBackRecommendations(mission),
    ...agentReworkRecommendations(mission, missionRuns),
  ].sort((a, b) => (b.estimatedSavingsUsd ?? 0) - (a.estimatedSavingsUsd ?? 0) || a.id.localeCompare(b.id));
}

/** `<category>:<subject>`: the same finding whatever mission it was made on. */
export function findingKey(recommendation: Pick<Recommendation, "id" | "missionId" | "category">): string {
  const prefix = `${recommendation.missionId}:${recommendation.category}:`;
  return `${recommendation.category}:${recommendation.id.startsWith(prefix) ? recommendation.id.slice(prefix.length) : recommendation.id}`;
}

/**
 * What the project is set up to do now, read when the analysis runs: the
 * team seated on its repository (`Project.team`, the owner's team), each
 * role's chosen model. A finding the configuration already addresses no
 * longer applies, whatever the usage says.
 */
export interface RecommendationState {
  team: readonly Pick<TeamAssignment, "role" | "model" | "effort">[];
}

/** A team seat's model as runs report it: a built-in registry id (`claude.sonnet-5`) becomes its model ID. */
function seatModel(model: string): string {
  const bare = model.replace(SNAPSHOT_SUFFIX, "");
  return BUILT_IN_MODELS.find((candidate) => candidate.id === model || candidate.model === bare)?.model ?? bare;
}

/**
 * Whether the finding still applies to the project as configured now: a
 * "try a cheaper model" one no longer does once the role's seat names a
 * model other than the one it was made on — the switch was made — and a
 * "lower the effort" one no longer does once the seat's effort is not high.
 * The other categories depend on usage alone.
 */
export function stillApplies(finding: Pick<Recommendation, "id" | "missionId" | "category">, state: RecommendationState): boolean {
  const subject = findingKey(finding).slice(finding.category.length + 1);
  if (finding.category === "seat_effort") return state.team.find((assignment) => assignment.role === subject)?.effort === "high";
  if (finding.category !== "model_choice") return true;
  const separator = subject.indexOf(":");
  const role = subject.slice(0, separator);
  const model = seatModel(subject.slice(separator + 1));
  const seat = state.team.find((assignment) => assignment.role === role);
  return !seat?.model || seatModel(seat.model) === model;
}

/**
 * The project's active recommendations from earlier missions, re-evaluated
 * against the set the completed mission's analysis regenerated (from its
 * usage and the current configuration): the regenerated set is
 * authoritative, so one it makes again stays active and every other is
 * superseded — the model was switched, the rework stopped, the runs got
 * lighter, the role did not run. A recommendation made after the mission
 * merged (a late re-run of an older analysis) is left alone.
 */
export function reevaluateRecommendations(
  prior: readonly Recommendation[],
  fresh: readonly RecommendationDraft[],
  context: { mission: Pick<Mission, "id" | "number" | "history">; now: ISODateTime },
): { kept: Recommendation[]; superseded: Recommendation[] } {
  const made = new Set(fresh.map(findingKey));
  const mergedAt = [...context.mission.history].reverse().find((change) => change.to === "merged")?.at ?? context.now;
  const kept: Recommendation[] = [];
  const superseded: Recommendation[] = [];
  for (const recommendation of prior) {
    if (recommendation.missionId === context.mission.id || !isActiveRecommendation(recommendation)) continue;
    const stale = recommendation.createdAt <= mergedAt && !made.has(findingKey(recommendation));
    if (!stale) kept.push(recommendation);
    else superseded.push({ ...recommendation, status: "superseded", superseded: { at: context.now, missionId: context.mission.id, missionNumber: context.mission.number } });
  }
  return { kept, superseded };
}

/**
 * Analyzes the mission from what the store holds and regenerates the
 * project's recommendation set from the mission's usage and the project's
 * current configuration (`RecommendationState`, findings it already
 * addresses left out): the mission's own are replaced — a finding seen
 * before keeps the date it was first made and its exploration — and the
 * active ones of earlier missions are re-evaluated against it
 * (`reevaluateRecommendations`), those no longer made marked superseded. A
 * finding of its own no longer made is dropped, unless an exploration was
 * opened from it: that one is kept, superseded, so the link survives.
 */
export async function generateRecommendations(store: ControlStore, missionId: string, options: { prices: PriceTable; now: () => string }): Promise<Recommendation[]> {
  const mission = await store.getMission(missionId);
  if (!mission) return [];
  const runs = await store.listRuns(mission.projectId, { missionId });
  const state: RecommendationState = { team: (await store.getProject(mission.projectId))?.team ?? [] };
  const all = await store.listRecommendations([mission.projectId]);
  const previous = new Map(all.filter((entry) => entry.missionId === mission.id).map((entry) => [entry.id, entry]));
  const now = options.now();
  const fresh = recommendMission(mission, runs, options.prices, state).filter((entry) => stillApplies(entry, state));
  const recommendations: Recommendation[] = fresh.map((entry) => {
    const before = previous.get(entry.id);
    return { ...entry, createdAt: before?.createdAt ?? now, ...(before?.exploration ? { exploration: before.exploration } : {}) };
  });
  const made = new Set(fresh.map((entry) => entry.id));
  const dropped = [...previous.values()]
    .filter((entry) => !made.has(entry.id) && entry.exploration)
    .map((entry): Recommendation => (isActiveRecommendation(entry) ? { ...entry, status: "superseded", superseded: { at: now, missionId: mission.id, missionNumber: mission.number } } : entry));
  await store.saveRecommendations(mission.id, [...recommendations, ...dropped]);

  const { superseded } = reevaluateRecommendations(all, fresh, { mission, now });
  const byMission = new Map<string, Recommendation[]>();
  for (const entry of superseded) byMission.set(entry.missionId, [...(byMission.get(entry.missionId) ?? []), entry]);
  for (const [otherId, changed] of byMission) {
    // The other mission's set is saved whole, with its superseded findings marked.
    const replaced = new Map(changed.map((entry) => [entry.id, entry]));
    await store.saveRecommendations(
      otherId,
      all.filter((entry) => entry.missionId === otherId).map((entry) => replaced.get(entry.id) ?? entry),
    );
  }
  return recommendations;
}

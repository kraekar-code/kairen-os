import type { PlanDesk } from "./plan-tasks";
import type { CouncilLogger } from "@/lib/council/logger";
import { roleDisplayName } from "./agents/catalog";
import type { AgentCallContext, BusinessCoachInput, BusinessCoachOutput } from "./agents/contracts";
import type { AgentRuntime } from "./agents/runtime";
import type { BacklogValue } from "./backlog";
import { COACH_ACTION_KINDS, type AgentRun, type BacklogItem, type CoachAction, type CoachRun, type Mission, type Project, type Release, type TokenUsage } from "./domain/types";
import { refinementLayout, type GitHubPort } from "./github/port";
import type { ControlStore } from "./store/store";
import { addUsage, EMPTY_USAGE, projectUsage, usageOfCall, type PriceTable, type RunCost } from "./usage";
import { errorMessage } from "@/lib/error-message";

/**
 * The Business Coach, run on demand from a project's Coach page: it reads
 * the project as a business (brief, knowledge, business context), what it
 * shipped (released missions, releases), what it cost (`projectUsage`) and
 * the repository's layout, and proposes 3 to 5 actions ranked by their
 * estimated revenue impact, mostly commercial. Output outside those bounds
 * is rejected and nothing is stored. The coach runs only on the agent of the
 * Coach seat: when that agent cannot run it, the run fails and says why.
 */

export const COACH_MIN_ACTIONS = 3;
export const COACH_MAX_ACTIONS = 5;

export class BusinessCoachError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BusinessCoachError";
  }
}

/** At most this many of `count` actions may be technical: at least half are commercial. */
export function maxTechnicalActions(count: number): number {
  return Math.floor(count / 2);
}

/**
 * No revenue yet: none stated, or a stated revenue that is zero ("0",
 * "$0 MRR", "none", "no revenue yet"). A figure with a non-zero digit is
 * revenue.
 */
export function hasNoRevenue(revenue: string | undefined): boolean {
  const stated = revenue?.trim() ?? "";
  if (!stated) return true;
  if (/[1-9]/.test(stated)) return false;
  return /\d/.test(stated) || /\b(none|no|nothing|zero|nil|n\/a)\b/i.test(stated);
}

/** What the coach reads, from the service's own reads: nothing here calls a model. */
export function coachInput(
  project: Pick<Project, "brief" | "knowledge" | "businessContext">,
  missions: readonly Mission[],
  releases: readonly Release[],
  runs: readonly RunCost[],
  repositoryPaths: string[] = [],
): BusinessCoachInput {
  const total = projectUsage(missions, runs).total;
  const released = releases.filter((release) => release.status === "released").sort((a, b) => (b.releasedAt ?? b.createdAt).localeCompare(a.releasedAt ?? a.createdAt));
  const releaseOrder = new Map(released.flatMap((release, index) => release.missionIds.map((id) => [id, index] as const)));
  return {
    brief: project.brief ?? "",
    knowledge: project.knowledge ?? "",
    ...(project.businessContext ? { businessContext: project.businessContext } : {}),
    spend: { totalUsd: Math.round((total.costUsd ?? 0) * 100) / 100, unpricedCalls: total.unpricedCalls },
    noRevenue: hasNoRevenue(project.businessContext?.currentRevenue),
    releasedMissions: missions
      .filter((mission) => mission.status === "released")
      .sort((a, b) => (releaseOrder.get(a.id) ?? released.length) - (releaseOrder.get(b.id) ?? released.length) || b.number - a.number)
      .map((mission) => ({ number: mission.number, title: mission.title, type: mission.type, ...(mission.spec?.summary ? { summary: mission.spec.summary } : {}) })),
    releases: released.map((release) => ({ version: release.version, ...(release.releasedAt ? { releasedAt: release.releasedAt } : {}), missions: release.missionIds.length })),
    repositoryPaths,
  };
}

/**
 * The coach's output as it is stored, or `BusinessCoachError` saying why it
 * is rejected: 3 to 5 actions, at least half commercial, a technical one
 * only with what selling it unblocks, ranks 1 to n each used once, and the
 * estimated revenue impact never rising with the rank.
 */
export function validateCoachOutput(output: BusinessCoachOutput): { summary: string; actions: CoachAction[] } {
  const summary = output.summary?.trim() ?? "";
  if (!summary) throw new BusinessCoachError("The coach gave no summary");
  const count = output.actions?.length ?? 0;
  if (count < COACH_MIN_ACTIONS || count > COACH_MAX_ACTIONS) {
    throw new BusinessCoachError(`The coach proposed ${count} actions; ${COACH_MIN_ACTIONS} to ${COACH_MAX_ACTIONS} are required`);
  }
  const actions: CoachAction[] = output.actions.map((action, index) => {
    const title = action.title?.trim() ?? "";
    const rationale = action.rationale?.trim() ?? "";
    if (!title || !rationale) throw new BusinessCoachError(`Action ${index + 1} has no ${title ? "rationale" : "title"}`);
    if (!(COACH_ACTION_KINDS as readonly string[]).includes(action.kind)) throw new BusinessCoachError(`Action “${title}” is neither commercial nor technical`);
    if (!Number.isFinite(action.estimatedMonthlyRevenueUsd) || action.estimatedMonthlyRevenueUsd < 0) {
      throw new BusinessCoachError(`Action “${title}” has no valid estimate of its revenue impact`);
    }
    const unblocksSelling = action.unblocksSelling?.trim() ?? "";
    if (action.kind === "technical" && !unblocksSelling) throw new BusinessCoachError(`Technical action “${title}” does not say what selling it unblocks`);
    return {
      rank: action.rank,
      kind: action.kind,
      title,
      rationale,
      estimatedMonthlyRevenueUsd: Math.round(action.estimatedMonthlyRevenueUsd * 100) / 100,
      ...(action.kind === "technical" ? { unblocksSelling } : {}),
    };
  });
  const technical = actions.filter((action) => action.kind === "technical").length;
  if (technical > maxTechnicalActions(count)) {
    throw new BusinessCoachError(`The coach proposed ${technical} technical actions out of ${count}; at most ${maxTechnicalActions(count)} may be technical`);
  }
  const ranks = actions.map((action) => action.rank).sort((a, b) => a - b);
  if (ranks.some((rank, index) => rank !== index + 1)) throw new BusinessCoachError(`The actions' ranks must run from 1 to ${count}, each used once`);
  const ranked = [...actions].sort((a, b) => a.rank - b.rank);
  if (ranked.some((action, index) => index > 0 && action.estimatedMonthlyRevenueUsd > ranked[index - 1].estimatedMonthlyRevenueUsd)) {
    throw new BusinessCoachError("The actions are not ranked by their estimated revenue impact");
  }
  return { summary, actions: ranked };
}

export interface BusinessCoachDeskOptions {
  /** The missions' model calls on the owner's Claude plan. */
  plan: PlanDesk;
  store: ControlStore;
  agents: AgentRuntime;
  github: (project: Project) => GitHubPort | undefined;
  now: () => string;
  newId: () => string;
  prices: PriceTable;
  logger?: CouncilLogger;
}

export class BusinessCoachDesk {
  constructor(private readonly options: BusinessCoachDeskOptions) {}

  /** The project's latest stored run, if the coach ever ran. */
  async latest(project: Pick<Project, "id">): Promise<CoachRun | undefined> {
    return (await this.options.store.listCoachRuns(project.id, { limit: 1 }))[0];
  }

  /** Runs the coach on the project and stores its actions; throws `BusinessCoachError` when it cannot run or its output is rejected. */
  async run(project: Project): Promise<CoachRun> {
    const { store } = this.options;
    const resolution = this.options.agents.resolve(project, "business_coach");
    if (!resolution.ok) throw new BusinessCoachError(`${roleDisplayName("business_coach")} cannot run: ${resolution.reason}`);

    const [missions, releases, runs] = await Promise.all([store.listMissions(project.id), store.listReleases(project.id), store.listRunUsage(project.id)]);
    const github = this.options.github(project);
    const input = coachInput(project, missions, releases, runs, await this.layout(project, github));

    const run: AgentRun = {
      id: this.options.newId(),
      projectId: project.id,
      role: "business_coach",
      agentId: resolution.agent.id,
      model: resolution.model,
      status: "running",
      activity: "Coaching the business",
      startedAt: this.options.plan.startedAt() ?? this.options.now(),
    };
    await store.saveRun(run);
    let usage: TokenUsage | undefined;
    const onUsage: NonNullable<AgentCallContext["onUsage"]> = (call) => {
      usage = addUsage(usage ?? EMPTY_USAGE, usageOfCall(call, this.options.prices));
    };
    try {
      const output = await resolution.provider.coach!({ project, assignment: resolution.assignment, model: resolution.model, github, onUsage }, input);
      const { summary, actions } = validateCoachOutput(output);
      const coached: CoachRun = {
        id: run.id,
        projectId: project.id,
        agentId: resolution.agent.id,
        ...(resolution.model ? { model: resolution.model } : {}),
        summary,
        spentUsd: input.spend.totalUsd,
        ...(project.businessContext?.currentRevenue ? { revenue: project.businessContext.currentRevenue } : {}),
        noRevenue: input.noRevenue,
        actions,
        createdAt: this.options.now(),
      };
      await store.saveCoachRun(coached);
      await store.saveRun({ ...run, status: "succeeded", summary: `${actions.length} actions proposed`, usage, finishedAt: this.options.now() });
      return coached;
    } catch (error) {
      const message = errorMessage(error);
      this.options.logger?.log("warn", "control.business_coach_failed", { projectId: project.id, message });
      await store.saveRun({ ...run, status: "failed", error: message, usage, finishedAt: this.options.now() });
      throw new BusinessCoachError(`${resolution.agent.label}: ${message}`);
    }
  }

  /**
   * The coach's monthly value for each of the items, recorded as a Business
   * Coach run with its usage. Fails soft: an empty or unavailable seat, a
   * coach without `assessBacklog` or a call that fails gives a `message` and no
   * values, and no other agent stands in. Values for ids that are not among
   * the items are ignored.
   */
  async assessBacklog(project: Project, items: readonly BacklogItem[]): Promise<{ values: Map<string, BacklogValue>; message?: undefined } | { values?: undefined; message: string }> {
    const { store } = this.options;
    if (items.length === 0) return { values: new Map() };
    const resolution = this.options.agents.resolve(project, "business_coach");
    if (!resolution.ok) return { message: `Items stored without value or ROI: the Business Coach is unavailable (${resolution.reason})` };
    const provider = resolution.provider;
    if (typeof provider.assessBacklog !== "function") return { message: `Items stored without value or ROI: the Business Coach (${resolution.agent.id}) cannot assess a backlog, its provider has no assessBacklog` };

    const run: AgentRun = {
      id: this.options.newId(),
      projectId: project.id,
      role: "business_coach",
      agentId: resolution.agent.id,
      model: resolution.model,
      status: "running",
      activity: "Valuing the backlog",
      startedAt: this.options.plan.startedAt() ?? this.options.now(),
    };
    await store.saveRun(run);
    let usage: TokenUsage | undefined;
    const onUsage: NonNullable<AgentCallContext["onUsage"]> = (call) => {
      usage = addUsage(usage ?? EMPTY_USAGE, usageOfCall(call, this.options.prices));
    };
    try {
      const output = await provider.assessBacklog(
        { project, assignment: resolution.assignment, model: resolution.model, github: this.options.github(project), onUsage },
        {
          brief: project.brief ?? "",
          knowledge: project.knowledge ?? "",
          ...(project.businessContext ? { businessContext: project.businessContext } : {}),
          items: items.map((item) => ({ id: item.id, title: item.title, summary: item.summary, size: item.size, files: item.files, estimatedCostUsd: item.estimatedCostUsd })),
        },
      );
      const known = new Set(items.map((item) => item.id));
      const values = new Map<string, BacklogValue>();
      for (const entry of output.values) {
        if (!known.has(entry.id) || !Number.isFinite(entry.monthlyValueUsd) || entry.monthlyValueUsd < 0) continue;
        values.set(entry.id, { monthlyValueUsd: Math.round(entry.monthlyValueUsd * 100) / 100, rationale: entry.rationale.trim() });
      }
      await store.saveRun({ ...run, status: "succeeded", summary: `${values.size} of ${items.length} items valued`, usage, finishedAt: this.options.now() });
      return { values };
    } catch (error) {
      const message = errorMessage(error);
      this.options.logger?.log("warn", "control.backlog_assessment_failed", { projectId: project.id, message });
      await store.saveRun({ ...run, status: "failed", error: message, usage, finishedAt: this.options.now() });
      return { message: `Items stored without value or ROI: the Business Coach (${resolution.agent.label}) failed: ${message}` };
    }
  }

  /** The repository's layout, when it is reachable; the coach still runs without it. */
  private async layout(project: Project, github: GitHubPort | undefined): Promise<string[]> {
    if (!github || !project.repository) return [];
    try {
      const paths = await github.listPaths(project.repository.defaultBranch);
      const layout = refinementLayout(paths.files);
      return layout.paths.length ? layout.paths : paths.paths;
    } catch (error) {
      this.options.logger?.log("warn", "control.business_coach_layout_failed", { projectId: project.id, message: errorMessage(error) });
      return [];
    }
  }
}

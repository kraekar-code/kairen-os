import { ModelCallError, type ModelGateway } from "@/lib/council/providers";
import type { CouncilLogger } from "@/lib/council/logger";
import { errorMessage } from "@/lib/error-message";

/**
 * Monthly ceilings on what Kairen's own model calls cost (Kairen's estimate
 * at list prices, as `kairen_model_calls` records it). Once a ceiling is
 * reached, the gateway refuses the calls it covers with `budget_exceeded`
 * until the next calendar month (UTC), or until the owner raises it.
 *
 * - `KAIREN_MONTHLY_BUDGET_USD`: every call Kairen makes, all projects and
 *   Veqi together.
 * - `KAIREN_PROJECT_MONTHLY_BUDGETS`: JSON, a ceiling per project, keyed by
 *   its slug or id; `"*"` applies to every project not named. A call outside
 *   any project (Veqi without one, the Idea Lab) only counts against the
 *   global ceiling.
 *
 * The provider's own spend limit (one Anthropic workspace and one OpenAI
 * project per application) stays the hard stop:
 * this one keeps Kairen from reaching it.
 */
export interface ModelBudgets {
  monthlyUsd?: number;
  projects: Readonly<Record<string, number>>;
}

/** Share of a ceiling past which each new month logs one warning. */
export const BUDGET_WARNING_RATIO = 0.8;
/** How long a month-to-date total is reused before it is read again: the ceiling may be overshot by one minute of calls. */
const SPEND_CACHE_MS = 60_000;

function positive(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

export function modelBudgetsFromEnv(env: Readonly<Record<string, string | undefined>>, logger?: CouncilLogger): ModelBudgets {
  const monthlyUsd = positive(env.KAIREN_MONTHLY_BUDGET_USD);
  const projects: Record<string, number> = {};
  const raw = env.KAIREN_PROJECT_MONTHLY_BUDGETS?.trim();
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("expected an object");
      for (const [key, value] of Object.entries(parsed)) {
        const usd = positive(value);
        if (usd !== undefined) projects[key] = usd;
      }
    } catch (error) {
      logger?.log("warn", "model_budget_config_invalid", { variable: "KAIREN_PROJECT_MONTHLY_BUDGETS", message: errorMessage(error) });
    }
  }
  return { ...(monthlyUsd !== undefined ? { monthlyUsd } : {}), projects };
}

/** The first instant of `now`'s calendar month, UTC. */
export function monthStart(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

export interface BudgetGuardOptions {
  budgets: ModelBudgets;
  /** Month-to-date cost, of one project when given. */
  spend: (since: string, projectId?: string) => Promise<number>;
  /** The project's slug, so a ceiling can name it rather than its id. */
  projectSlug?: (projectId: string) => Promise<string | undefined>;
  now?: () => Date;
  logger?: CouncilLogger;
}

/** The project ceiling that applies to `projectId`: by id, by slug, else `"*"`. */
export function projectBudget(budgets: ModelBudgets, projectId: string, slug: string | undefined): number | undefined {
  return budgets.projects[projectId] ?? (slug ? budgets.projects[slug] : undefined) ?? budgets.projects["*"];
}

/** A `beforeCall` hook for the gateway; undefined when no ceiling is set, so nothing is read on each call. */
export function createBudgetGuard(options: BudgetGuardOptions): ModelGateway["beforeCall"] {
  const { budgets, spend, logger } = options;
  const now = options.now ?? (() => new Date());
  if (budgets.monthlyUsd === undefined && Object.keys(budgets.projects).length === 0) return undefined;
  const cache = new Map<string, { at: number; usd: number }>();
  const warned = new Set<string>();
  const spent = async (since: string, projectId?: string): Promise<number> => {
    const key = `${since}|${projectId ?? ""}`;
    const cached = cache.get(key);
    const at = now().getTime();
    if (cached && at - cached.at < SPEND_CACHE_MS) return cached.usd;
    const usd = await spend(since, projectId);
    cache.set(key, { at, usd });
    return usd;
  };
  const check = async (scope: string, limit: number, since: string, projectId?: string) => {
    const usd = await spent(since, projectId);
    if (usd >= limit) {
      throw new ModelCallError(`The monthly model budget of ${scope} is spent: $${usd.toFixed(2)} of $${limit.toFixed(2)} since ${since.slice(0, 10)}. Raise it in Kairen's settings (KAIREN_MONTHLY_BUDGET_USD / KAIREN_PROJECT_MONTHLY_BUDGETS) or wait for next month.`, {
        code: "budget_exceeded",
      });
    }
    const warning = `${since}|${scope}`;
    if (usd >= limit * BUDGET_WARNING_RATIO && !warned.has(warning)) {
      warned.add(warning);
      logger?.log("warn", "model_budget_warning", { scope, spentUsd: Number(usd.toFixed(2)), limitUsd: limit });
    }
  };
  return async (call) => {
    const since = monthStart(now());
    if (budgets.monthlyUsd !== undefined) await check("Kairen", budgets.monthlyUsd, since);
    if (!call.projectId) return;
    const slug = options.projectSlug ? await options.projectSlug(call.projectId) : undefined;
    const limit = projectBudget(budgets, call.projectId, slug);
    if (limit !== undefined) await check(`project ${slug ?? call.projectId}`, limit, since, call.projectId);
  };
}

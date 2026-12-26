import type { ModelCall } from "@/lib/control-plane/domain/types";
import type { SourceReport, SpendLine } from "./providers";

/** One application's month: what each provider billed it, against its budget. */
export interface AppSpend {
  app: string;
  usd: number;
  byProvider: Record<string, number>;
  budgetUsd?: number;
  /** Month-end projection at this month's daily pace. */
  forecastUsd: number;
}

export interface DailySpend {
  day: string;
  usd: number;
  byProvider: Record<string, number>;
}

export interface JournalSummary {
  usd: number;
  calls: number;
  unpricedCalls: number;
  failedUsd: number;
  escalations: number;
  escalatedUsd: number;
  byPurpose: { purpose: string; usd: number; calls: number }[];
  byModel: { model: string; usd: number; calls: number }[];
}

export interface DeveloperRun {
  at: string;
  billing?: string;
  costUsd?: number;
}

export interface PlanRuns {
  billing: string;
  runs: number;
  /** What the runs would cost at API list prices: billed on the API key, or covered by the Claude plan. */
  usd: number;
}

export interface SpendReport {
  monthStart: string;
  /** Billed this month, every connected account together. */
  monthUsd: number;
  forecastUsd: number;
  totalBudgetUsd?: number;
  apps: AppSpend[];
  accounts: { label: string; provider: string; status: SourceReport["status"]; usd: number; error?: string; plan?: Extract<SourceReport, { status: "ok" }>["plan"] }[];
  daily: DailySpend[];
  journal: JournalSummary;
  developer: PlanRuns[];
}

const round = (usd: number) => Math.round(usd * 100) / 100;

function monthStartOf(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function daysInMonth(now: Date): number {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
}

/** This month's pace carried to its last day: the days elapsed include today, counted by the hour. */
export function forecast(usd: number, now: Date): number {
  const elapsedDays = Math.max(1 / 24, (now.getTime() - monthStartOf(now).getTime()) / 86_400_000);
  return round((usd / elapsedDays) * daysInMonth(now));
}

/** The first day the Spend page reads: the month's first, or 30 days back when that is earlier, for the daily chart. */
export function spendWindowStart(now: Date): Date {
  const thirty = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 29));
  const month = monthStartOf(now);
  return thirty < month ? thirty : month;
}

function summarizeJournal(calls: readonly Pick<ModelCall, "purpose" | "model" | "outcome" | "escalatedFrom" | "usage">[]): JournalSummary {
  const purposes = new Map<string, { usd: number; calls: number }>();
  const models = new Map<string, { usd: number; calls: number }>();
  let usd = 0;
  let unpricedCalls = 0;
  let failedUsd = 0;
  let escalations = 0;
  let escalatedUsd = 0;
  for (const call of calls) {
    const cost = call.usage.costUsd ?? 0;
    usd += cost;
    unpricedCalls += call.usage.unpricedCalls;
    if (call.outcome !== "succeeded") failedUsd += cost;
    if (call.escalatedFrom) {
      escalations += 1;
      escalatedUsd += cost;
    }
    for (const [map, key] of [[purposes, call.purpose], [models, call.model]] as const) {
      const entry = map.get(key) ?? { usd: 0, calls: 0 };
      entry.usd += cost;
      entry.calls += 1;
      map.set(key, entry);
    }
  }
  const sorted = <K extends string>(map: Map<string, { usd: number; calls: number }>, name: K) =>
    [...map.entries()].map(([key, entry]) => ({ [name]: key, usd: round(entry.usd), calls: entry.calls }) as Record<K, string> & { usd: number; calls: number }).sort((a, b) => b.usd - a.usd || b.calls - a.calls);
  return {
    usd: round(usd),
    calls: calls.length,
    unpricedCalls,
    failedUsd: round(failedUsd),
    escalations,
    escalatedUsd: round(escalatedUsd),
    byPurpose: sorted(purposes, "purpose").slice(0, 10),
    byModel: sorted(models, "model").slice(0, 8),
  };
}

/**
 * The Spend page's figures. Provider reports are the bill; Kairen's own
 * journal (`kairen_model_calls`) is its estimate at list prices, kept for
 * the detail the bill does not have (which agent, which purpose). Developer
 * runs on Claude Code are listed by billing: on the Claude plan they cost
 * the API nothing, and the figure is what they would have cost on it.
 */
export function spendReport(input: {
  now: Date;
  sources: readonly SourceReport[];
  budgets: Readonly<Record<string, number>>;
  journal: readonly Pick<ModelCall, "createdAt" | "purpose" | "model" | "outcome" | "escalatedFrom" | "usage">[];
  developerRuns: readonly DeveloperRun[];
}): SpendReport {
  const { now } = input;
  const month = monthStartOf(now).toISOString();
  const monthDay = month.slice(0, 10);
  const lines: (SpendLine & { provider: string })[] = input.sources.flatMap((report) => (report.status === "ok" ? report.lines.map((line) => ({ ...line, provider: report.source.provider })) : []));
  const inMonth = lines.filter((line) => line.day >= monthDay);

  const apps = new Map<string, AppSpend>();
  for (const line of inMonth) {
    const app = apps.get(line.app) ?? { app: line.app, usd: 0, byProvider: {}, forecastUsd: 0 };
    app.usd += line.usd;
    app.byProvider[line.provider] = (app.byProvider[line.provider] ?? 0) + line.usd;
    apps.set(line.app, app);
  }
  // A budgeted application with nothing billed yet still shows, at zero.
  for (const app of Object.keys(input.budgets)) if (app !== "total" && !apps.has(app)) apps.set(app, { app, usd: 0, byProvider: {}, forecastUsd: 0 });
  const appList = [...apps.values()]
    .map((app) => ({
      ...app,
      usd: round(app.usd),
      byProvider: Object.fromEntries(Object.entries(app.byProvider).map(([provider, usd]) => [provider, round(usd)])),
      forecastUsd: forecast(app.usd, now),
      ...(input.budgets[app.app] !== undefined ? { budgetUsd: input.budgets[app.app] } : {}),
    }))
    .sort((a, b) => b.usd - a.usd || a.app.localeCompare(b.app));

  const days = new Map<string, DailySpend>();
  const first = spendWindowStart(now);
  for (let at = first.getTime(); at <= now.getTime(); at += 86_400_000) {
    const key = new Date(at).toISOString().slice(0, 10);
    days.set(key, { day: key, usd: 0, byProvider: {} });
  }
  for (const line of lines) {
    const entry = days.get(line.day);
    if (!entry) continue;
    entry.usd += line.usd;
    entry.byProvider[line.provider] = (entry.byProvider[line.provider] ?? 0) + line.usd;
  }

  const monthUsd = round(inMonth.reduce((total, line) => total + line.usd, 0));
  const billing = new Map<string, PlanRuns>();
  for (const run of input.developerRuns) {
    if (run.at < month) continue;
    const key = run.billing ?? "unknown";
    const entry = billing.get(key) ?? { billing: key, runs: 0, usd: 0 };
    entry.runs += 1;
    entry.usd += run.costUsd ?? 0;
    billing.set(key, entry);
  }

  return {
    monthStart: month,
    monthUsd,
    forecastUsd: forecast(monthUsd, now),
    ...(input.budgets.total !== undefined ? { totalBudgetUsd: input.budgets.total } : {}),
    apps: appList,
    accounts: input.sources.map((report) => ({
      label: report.source.label,
      provider: report.source.provider,
      status: report.status,
      usd: report.status === "ok" ? round(report.lines.filter((line) => line.day >= monthDay).reduce((total, line) => total + line.usd, 0)) : 0,
      ...(report.status === "error" ? { error: report.error } : {}),
      ...(report.status === "ok" && report.plan ? { plan: report.plan } : {}),
    })),
    daily: [...days.values()].map((entry) => ({ ...entry, usd: round(entry.usd), byProvider: Object.fromEntries(Object.entries(entry.byProvider).map(([provider, usd]) => [provider, round(usd)])) })),
    journal: summarizeJournal(input.journal.filter((call) => call.createdAt >= month)),
    developer: [...billing.values()].map((entry) => ({ ...entry, usd: round(entry.usd) })).sort((a, b) => b.runs - a.runs),
  };
}

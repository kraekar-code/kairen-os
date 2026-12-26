import type { AppCustomer, CustomersResponse } from "./client";

/**
 * What the Customers pages show, worked out from the applications' answers:
 * a project's figures, and every connected application's customers in one
 * list where a person on several applications names the others. Pure, so the
 * pages and the tests read the same numbers.
 */

/** A project's customers as Kairen could read them. */
export type ProjectCustomers =
  | { project: ProjectRef; state: "not_configured"; message: string }
  | { project: ProjectRef; state: "not_connected" }
  | { project: ProjectRef; state: "error"; message: string; baseUrl?: string }
  | { project: ProjectRef; state: "ok"; baseUrl: string; response: CustomersResponse };

export interface ProjectRef {
  slug: string;
  name: string;
}

export interface CustomersSummary {
  customers: number;
  /** Accounts that sign in or act within the 30 days before the answer. */
  active30d: number;
  /** Accounts created within the 30 days before the answer. */
  new30d: number;
  paying: number;
  trials: number;
  complimentary: number;
  pastDue: number;
  canceled: number;
  /** Accounts with at least one alert. */
  attention: number;
  /** Paid invoices, in the answer's currency; null when the application sells nothing. */
  revenueCents: number | null;
  /** AI cost in USD across the customers that report one; null when none does. */
  aiCostUsd: number | null;
  /** The period of that cost in days, when every customer reporting one gives the same. */
  aiCostDays: number | null;
}

const DAY_MS = 86_400_000;

function within(iso: string | null, ref: number, days: number): boolean {
  if (!iso) return false;
  const at = Date.parse(iso);
  return Number.isFinite(at) && ref - at <= days * DAY_MS;
}

/** The latest of a customer's sign-in and activity: when they were last seen. */
export function lastSeen(customer: Pick<AppCustomer, "lastActiveAt" | "lastSignInAt">): string | null {
  const { lastActiveAt: a, lastSignInAt: b } = customer;
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

/** The common period of a set of AI costs, or null when they differ or give none. */
export function commonDays(days: readonly (number | null)[]): number | null {
  const distinct = new Set(days);
  return distinct.size === 1 ? [...distinct][0]! : null;
}

const roundUsd = (usd: number) => Math.round(usd * 100) / 100;

export function summarizeCustomers(response: CustomersResponse): CustomersSummary {
  const ref = Date.parse(response.generatedAt);
  const withAi = response.customers.filter((c) => c.aiCost !== null);
  const of = (status: AppCustomer["status"]) => response.customers.filter((c) => c.status === status).length;
  return {
    customers: response.customers.length,
    active30d: response.customers.filter((c) => within(lastSeen(c), ref, 30)).length,
    new30d: response.customers.filter((c) => within(c.signedUpAt, ref, 30)).length,
    paying: of("active"),
    trials: of("trial"),
    complimentary: of("complimentary"),
    pastDue: of("past_due"),
    canceled: of("canceled"),
    attention: response.customers.filter((c) => c.alerts.length > 0).length,
    revenueCents: response.commercial ? response.customers.reduce((sum, c) => sum + (c.totalPaidCents ?? 0), 0) : null,
    aiCostUsd: withAi.length ? roundUsd(withAi.reduce((sum, c) => sum + c.aiCost!.usd, 0)) : null,
    aiCostDays: commonDays(withAi.map((c) => c.aiCost!.days)),
  };
}

/** One customer of one application, with what the combined list needs. */
export interface CustomerRow extends AppCustomer {
  /** Unique across applications: `<project slug>:<customer id>`. */
  key: string;
  app: { slug: string; name: string; commercial: boolean; currency: string | null; usageLabel: string | null; creditUnit: string | null };
  /** The other applications the same person (same email) is a customer of, by name. */
  otherApps: string[];
}

export interface AppCard {
  project: ProjectRef;
  state: ProjectCustomers["state"];
  message?: string;
  baseUrl?: string;
  commercial?: boolean;
  currency?: string | null;
  generatedAt?: string;
  summary?: CustomersSummary;
}

export interface CustomersOverview {
  apps: AppCard[];
  rows: CustomerRow[];
  totals: {
    connected: number;
    customers: number;
    /** Distinct people across applications (by email; an account without one counts on its own). */
    people: number;
    attention: number;
    /** Paid invoices per currency, across commercial applications. */
    revenue: { currency: string; cents: number }[];
    /** AI cost in USD across the applications that report one; null when none does. */
    aiCostUsd: number | null;
    aiCostDays: number | null;
  };
}

export function customerRows(result: Extract<ProjectCustomers, { state: "ok" }>): CustomerRow[] {
  const { project, response } = result;
  const app = { slug: project.slug, name: project.name, commercial: response.commercial, currency: response.currency, usageLabel: response.usageLabel, creditUnit: response.creditUnit };
  return response.customers.map((customer) => ({ ...customer, key: `${project.slug}:${customer.id}`, app, otherApps: [] }));
}

export function buildCustomersOverview(results: readonly ProjectCustomers[]): CustomersOverview {
  const apps: AppCard[] = results.map((result) => {
    const card: AppCard = { project: result.project, state: result.state };
    if (result.state === "ok") {
      return { ...card, baseUrl: result.baseUrl, commercial: result.response.commercial, currency: result.response.currency, generatedAt: result.response.generatedAt, summary: summarizeCustomers(result.response) };
    }
    if (result.state === "error") return { ...card, message: result.message, ...(result.baseUrl ? { baseUrl: result.baseUrl } : {}) };
    if (result.state === "not_configured") return { ...card, message: result.message };
    return card;
  });
  const rows = results.flatMap((result) => (result.state === "ok" ? customerRows(result) : []));
  const appsByEmail = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!row.email) continue;
    const set = appsByEmail.get(row.email) ?? new Set<string>();
    set.add(row.app.name);
    appsByEmail.set(row.email, set);
  }
  for (const row of rows) {
    if (row.email) row.otherApps = [...(appsByEmail.get(row.email) ?? [])].filter((name) => name !== row.app.name).sort();
  }
  const revenue = new Map<string, number>();
  for (const card of apps) {
    if (card.summary?.revenueCents != null && card.currency) revenue.set(card.currency, (revenue.get(card.currency) ?? 0) + card.summary.revenueCents);
  }
  const aiApps = apps.filter((card) => card.summary?.aiCostUsd != null);
  return {
    apps,
    rows,
    totals: {
      connected: apps.filter((card) => card.state === "ok").length,
      customers: rows.length,
      people: appsByEmail.size + rows.filter((row) => !row.email).length,
      attention: rows.filter((row) => row.alerts.length > 0).length,
      revenue: [...revenue].map(([currency, cents]) => ({ currency, cents })).sort((a, b) => a.currency.localeCompare(b.currency)),
      aiCostUsd: aiApps.length ? roundUsd(aiApps.reduce((sum, card) => sum + card.summary!.aiCostUsd!, 0)) : null,
      aiCostDays: commonDays(aiApps.map((card) => card.summary!.aiCostDays)),
    },
  };
}

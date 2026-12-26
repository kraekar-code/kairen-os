"use client";

import Link from "next/link";
import { useActionState, useId, useMemo, useState } from "react";
import { UNLIMITED_CREDITS, type AlertSeverity, type CustomerStatus } from "@/lib/control-plane/customers/client";
import type { CustomersSettingsView } from "@/lib/control-plane/customers/desk";
import { commonDays, lastSeen, type AppCard, type CustomerRow, type CustomersOverview, type CustomersSummary, type ProjectCustomers } from "@/lib/control-plane/customers/overview";
import type { ActionState } from "./action-state";
import { ActionButton, ActionResult } from "./forms";
import { buttonClass, Card, CardHeader, cx, EmptyState, ExternalLink, Stat } from "./ui";

/**
 * Customers (docs/control-center/customers.md): each project's application
 * answers Kairen's customers route; the project's Customers tab and the
 * Customers page show what it says. A project that is not connected still
 * shows, with what to set up.
 */

const FIELD = "w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-base text-foreground focus:border-accent focus:outline-none sm:text-sm";
const DAY_MS = 86_400_000;

// ----- formatting ---------------------------------------------------------------------

export function formatMoney(cents: number | null | undefined, currency: string | null | undefined): string {
  if (cents == null || !currency) return "—";
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: currency.toUpperCase(), maximumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency.toUpperCase()}`;
  }
}

/** An AI cost in USD: "$3.75", "< $0.01" under a cent, "—" when unknown. */
export function formatAiCost(usd: number | null | undefined): string {
  if (usd == null) return "—";
  if (usd > 0 && usd < 0.01) return "< $0.01";
  return formatMoney(Math.round(usd * 100), "usd");
}

/** "last 30 days", or "as reported" when the period is not given or differs. */
export function aiPeriod(days: number | null | undefined): string {
  return days ? `last ${days} day${days === 1 ? "" : "s"}` : "as reported";
}

/** 1 250 000 → "1.3M tokens". */
export function formatTokens(tokens: number | null | undefined): string | null {
  if (tokens == null) return null;
  const n = tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(1)}M` : tokens >= 1_000 ? `${(tokens / 1_000).toFixed(1)}k` : String(tokens);
  return `${n} tokens`;
}

export function formatCredits(left: number | null | undefined): string {
  if (left == null) return "—";
  return left >= UNLIMITED_CREDITS ? "Unlimited" : left.toLocaleString("en");
}

/** "today", "3 d ago", "in 5 d" against the answer's own clock, so the server and the browser agree. */
export function daysFrom(iso: string | null | undefined, ref: string): string {
  if (!iso) return "—";
  const days = Math.round((Date.parse(ref) - Date.parse(iso)) / DAY_MS);
  if (!Number.isFinite(days)) return "—";
  if (days === 0) return "today";
  return days > 0 ? `${days} d ago` : `in ${-days} d`;
}

function shortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  if (iso.startsWith("2099")) return "No end";
  return new Date(iso).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
}

const STATUS: Record<CustomerStatus, { label: string; className: string }> = {
  free: { label: "Free", className: "bg-surface-alt text-muted-foreground" },
  trial: { label: "Trial", className: "bg-info-soft text-info-strong" },
  active: { label: "Paying", className: "bg-success-soft text-success-strong" },
  complimentary: { label: "Complimentary", className: "bg-accent-soft text-accent-strong" },
  past_due: { label: "Past due", className: "bg-danger-soft text-danger-strong" },
  canceled: { label: "Canceled", className: "bg-surface-alt text-muted-foreground" },
};

const SEVERITY: Record<AlertSeverity, string> = {
  critical: "bg-danger-soft text-danger-strong",
  warning: "bg-warning-soft text-warning-strong",
  info: "bg-surface-alt text-muted-foreground",
};

function StatusPill({ status }: { status: CustomerStatus }) {
  const s = STATUS[status];
  return <span className={cx("inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium", s.className)}>{s.label}</span>;
}

function AlertPill({ severity, message }: { severity: AlertSeverity; message: string }) {
  return <span className={cx("inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium", SEVERITY[severity])}>{message}</span>;
}

// ----- settings ---------------------------------------------------------------------

/** The project's customers connection: the application's URL and a name of KAIREN_CUSTOMERS_TOKENS, saved together, and a test that calls the route. */
export function CustomersConnectionSettings({ view, saveAction, testAction }: { view: CustomersSettingsView; saveAction: (state: ActionState, form: FormData) => Promise<ActionState>; testAction: () => Promise<ActionState> }) {
  const id = useId();
  const [state, formAction, pending] = useActionState(saveAction, {} as ActionState);
  if (!view.configured) {
    return (
      <div className="space-y-1 px-5 py-4 text-xs leading-5 text-muted-foreground">
        {view.problem ? (
          <p role="alert" className="text-danger-strong">
            Customers are misconfigured on this deployment: {view.problem}.
          </p>
        ) : (
          <p>
            Customers are not configured on this deployment. Set KAIREN_CUSTOMERS_TOKENS (<span className="font-mono">{'{ "your-app": "<token>" }'}</span>, one token per application, the same value as the application&apos;s KAIREN_CUSTOMERS_TOKEN), then come back to connect this project.
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-3 px-5 py-4">
      <form action={formAction} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,14rem)_auto] sm:items-end">
        <div className="min-w-0 space-y-1">
          <label htmlFor={`${id}-url`} className="block text-xs font-semibold text-foreground">
            Application URL <span className="font-normal text-muted-foreground">— where its customers route answers</span>
          </label>
          <input id={`${id}-url`} name="customersUrl" type="url" inputMode="url" defaultValue={view.baseUrl ?? ""} placeholder="https://app.example.com" spellCheck={false} className={cx(FIELD, "font-mono")} />
        </div>
        <div className="min-w-0 space-y-1">
          <label htmlFor={`${id}-connection`} className="block text-xs font-semibold text-foreground">
            Token
          </label>
          <select id={`${id}-connection`} name="customersConnection" defaultValue={view.connection ?? ""} className={cx(FIELD, "font-mono")}>
            <option value="">Not connected</option>
            {view.unknownConnection && view.connection ? (
              <option value={view.connection} disabled>
                {view.connection} (no longer in KAIREN_CUSTOMERS_TOKENS)
              </option>
            ) : null}
            {view.names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" disabled={pending} className={cx(buttonClass("secondary", "sm"), "pointer-coarse:min-h-11")}>
          {pending ? "Saving…" : "Save"}
        </button>
      </form>
      <ActionResult state={state} />
      {view.unknownConnection ? (
        <p role="alert" className="text-xs text-warning-strong">
          “{view.connection}” is no longer a connection of KAIREN_CUSTOMERS_TOKENS: customers are not read until you choose another.
        </p>
      ) : null}
      <ActionButton action={testAction} label="Test connection" pendingLabel="Calling the application…" size="sm" disabled={!view.connection || !view.baseUrl || view.unknownConnection} />
    </div>
  );
}

// ----- figures --------------------------------------------------------------------

function SummaryStats({ summary, commercial, currency }: { summary: CustomersSummary; commercial: boolean; currency: string | null }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
      <Stat label="Customers" value={summary.customers.toLocaleString("en")} hint={`${summary.new30d} new in 30 days`} />
      <Stat label="Active" value={summary.active30d.toLocaleString("en")} hint="seen in the last 30 days" />
      {commercial ? (
        <>
          <Stat label="Paying" value={summary.paying.toLocaleString("en")} tone={summary.paying ? "success" : "default"} hint={summary.pastDue ? `${summary.pastDue} past due` : "up to date"} />
          <Stat label="Trials" value={summary.trials.toLocaleString("en")} hint={`${summary.complimentary} complimentary`} />
          <Stat label="Paid to date" value={formatMoney(summary.revenueCents, currency)} hint="paid invoices" />
        </>
      ) : null}
      {summary.aiCostUsd !== null ? <Stat label="AI cost" value={formatAiCost(summary.aiCostUsd)} hint={aiPeriod(summary.aiCostDays)} /> : null}
      <Stat label="Needs attention" value={summary.attention.toLocaleString("en")} tone={summary.attention ? "attention" : "default"} hint="customers with an alert" />
    </div>
  );
}

function AttentionList({ rows, showApp }: { rows: CustomerRow[]; showApp: boolean }) {
  const flagged = rows.filter((row) => row.alerts.length > 0);
  const rank: Record<AlertSeverity, number> = { critical: 0, warning: 1, info: 2 };
  flagged.sort((a, b) => rank[a.alerts[0].severity] - rank[b.alerts[0].severity]);
  return (
    <Card>
      <CardHeader title="Needs attention" count={flagged.length} description="Failed payments, cancellations, trials and offers ending, credits running out, customers gone quiet. Each application sets its own rules." />
      {flagged.length === 0 ? (
        <EmptyState title="Nothing to follow up">No customer has an alert right now.</EmptyState>
      ) : (
        <ul className="divide-y divide-surface-border">
          {flagged.map((row) => (
            <li key={row.key} className="flex flex-col gap-1.5 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{row.name ?? row.email ?? row.id}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {showApp ? `${row.app.name} · ` : ""}
                  {row.email ?? row.account ?? ""}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5 sm:justify-end">
                {row.alerts.map((alert, index) => (
                  <AlertPill key={index} severity={alert.severity} message={alert.message} />
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ----- table ----------------------------------------------------------------------

type SortKey = "name" | "app" | "plan" | "status" | "credits" | "usage" | "ai" | "seen" | "paid" | "signedUp";

const SORT_VALUE: Record<SortKey, (row: CustomerRow) => string | number | null> = {
  name: (row) => (row.name ?? row.email ?? row.id).toLowerCase(),
  app: (row) => row.app.name.toLowerCase(),
  plan: (row) => row.plan?.toLowerCase() ?? null,
  status: (row) => row.status,
  credits: (row) => row.credits?.left ?? null,
  usage: (row) => row.usage?.total ?? null,
  ai: (row) => row.aiCost?.usd ?? null,
  seen: (row) => lastSeen(row),
  paid: (row) => row.totalPaidCents,
  signedUp: (row) => row.signedUpAt,
};

function compare(a: string | number | null, b: string | number | null): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
}

/**
 * Every customer, searchable and sortable; with `apps`, a filter by
 * application and an Application column. Plan, credits and payment columns
 * show only when one of the listed applications sells; the AI cost column
 * only when one of them reports it.
 */
export function CustomersTable({ rows, apps, generatedAt }: { rows: CustomerRow[]; apps?: { slug: string; name: string }[]; generatedAt: string }) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [app, setApp] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "seen", dir: -1 });
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = rows.filter((row) => (!app || row.app.slug === app) && (!q || [row.name, row.email, row.account, row.plan, row.app.name, STATUS[row.status].label].some((v) => v?.toLowerCase().includes(q))));
    const value = SORT_VALUE[sort.key];
    return [...filtered].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      if (va === null || vb === null) return compare(va, vb);
      return compare(va, vb) * sort.dir;
    });
  }, [rows, query, app, sort]);
  const commercial = visible.some((row) => row.app.commercial) || (!visible.length && rows.some((row) => row.app.commercial));
  const usageLabel = [...new Set(visible.map((row) => row.app.usageLabel).filter(Boolean))];
  const aiRows = (visible.length ? visible : rows).filter((row) => row.aiCost !== null);
  const aiDays = commonDays(aiRows.map((row) => row.aiCost!.days));
  const header = (key: SortKey, label: string, align: "left" | "right" = "left") => (
    <th scope="col" aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : undefined} className={cx("sticky top-0 z-10 bg-surface px-3 py-2 font-medium first:pl-5 last:pr-5", align === "right" ? "text-right" : "text-left")}>
      <button
        type="button"
        onClick={() => setSort((current) => (current.key === key ? { key, dir: current.dir === 1 ? -1 : 1 } : { key, dir: key === "name" || key === "app" || key === "plan" || key === "status" ? 1 : -1 }))}
        className={cx("rounded-sm whitespace-nowrap transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent", sort.key === key ? "text-foreground" : "")}
      >
        {label}
        {sort.key === key ? <span aria-hidden="true">{sort.dir === 1 ? " ↑" : " ↓"}</span> : null}
      </button>
    </th>
  );
  return (
    <Card>
      <CardHeader title="All customers" count={rows.length} description="One row per account. Sort by any column; search by name, email, plan or status." />
      <div className="flex flex-col gap-2 border-b border-surface-border px-5 py-3 sm:flex-row sm:items-center">
        <label htmlFor={`${id}-search`} className="sr-only">
          Search customers
        </label>
        <input id={`${id}-search`} type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search a name, an email, a plan…" className={cx(FIELD, "sm:max-w-xs")} />
        {apps && apps.length > 1 ? (
          <>
            <label htmlFor={`${id}-app`} className="sr-only">
              Application
            </label>
            <select id={`${id}-app`} value={app} onChange={(event) => setApp(event.target.value)} className={cx(FIELD, "sm:max-w-[12rem]")}>
              <option value="">All applications</option>
              {apps.map((a) => (
                <option key={a.slug} value={a.slug}>
                  {a.name}
                </option>
              ))}
            </select>
          </>
        ) : null}
        <p className="text-xs text-muted-foreground sm:ml-auto" aria-live="polite">
          {visible.length === rows.length ? `${rows.length} customer${rows.length === 1 ? "" : "s"}` : `${visible.length} of ${rows.length}`}
        </p>
      </div>
      {visible.length === 0 ? (
        <EmptyState title={rows.length ? "No customer matches" : "No customer yet"}>{rows.length ? "Change the search or the application filter." : "Accounts appear here as soon as the application has its first one."}</EmptyState>
      ) : (
        <div className="max-h-[36rem] overflow-auto">
          <table className="w-full min-w-[56rem] text-sm">
            <thead className="text-[11px] uppercase tracking-wide text-muted-foreground">
              <tr className="border-b border-surface-border">
                {header("name", "Customer")}
                {apps ? header("app", "Application") : null}
                {commercial ? header("plan", "Plan") : null}
                {header("status", "Status")}
                {commercial ? header("credits", "Credits left", "right") : null}
                {header("usage", usageLabel.length === 1 ? usageLabel[0]! : "Usage", "right")}
                {aiRows.length ? header("ai", aiDays ? `AI cost (${aiDays} d)` : "AI cost", "right") : null}
                {header("seen", "Last seen")}
                {commercial ? header("paid", "Paid", "right") : null}
                {header("signedUp", "Signed up")}
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-border">
              {visible.map((row) => (
                <tr key={row.key} className="align-top">
                  <td className="max-w-[18rem] px-3 py-2.5 pl-5">
                    <p className="truncate font-medium text-foreground">{row.name ?? row.email ?? row.id}</p>
                    <p className="truncate text-xs text-muted-foreground">{[row.email, row.account && row.account !== row.name ? row.account : null].filter(Boolean).join(" · ")}</p>
                    {row.otherApps.length ? <p className="truncate text-[11px] text-accent-strong">Also on {row.otherApps.join(", ")}</p> : null}
                    {row.alerts.length ? (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {row.alerts.map((alert, index) => (
                          <AlertPill key={index} severity={alert.severity} message={alert.message} />
                        ))}
                      </div>
                    ) : null}
                  </td>
                  {apps ? <td className="whitespace-nowrap px-3 py-2.5 text-foreground">{row.app.name}</td> : null}
                  {commercial ? (
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <p className="text-foreground">{row.app.commercial ? (row.plan ?? "—") : "—"}</p>
                      {row.app.commercial && row.periodEnd ? <p className="text-xs text-muted-foreground">{row.cancelAtPeriodEnd ? "Ends" : "Renews"} {shortDate(row.periodEnd)}</p> : null}
                    </td>
                  ) : null}
                  <td className="px-3 py-2.5">
                    <StatusPill status={row.status} />
                    {row.paymentFailed ? <p className="mt-1 text-[11px] text-danger-strong">Payment failed</p> : null}
                  </td>
                  {commercial ? (
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                      <p className="text-foreground">{row.app.commercial ? formatCredits(row.credits?.left) : "—"}</p>
                      {row.app.commercial && row.credits?.included != null && row.credits.included < UNLIMITED_CREDITS ? (
                        <p className="text-xs text-muted-foreground">
                          {row.credits.used ?? 0} of {row.credits.included} used{row.app.creditUnit ? ` ${row.app.creditUnit}` : ""}
                        </p>
                      ) : null}
                    </td>
                  ) : null}
                  <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                    <p className="text-foreground">{row.usage?.total != null ? row.usage.total.toLocaleString("en") : "—"}</p>
                    {row.usage?.lastAt ? <p className="text-xs text-muted-foreground">last {daysFrom(row.usage.lastAt, generatedAt)}</p> : null}
                  </td>
                  {aiRows.length ? (
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums">
                      <p className="text-foreground">{formatAiCost(row.aiCost?.usd)}</p>
                      {row.aiCost?.tokens != null ? <p className="text-xs text-muted-foreground">{formatTokens(row.aiCost.tokens)}</p> : null}
                    </td>
                  ) : null}
                  <td className="whitespace-nowrap px-3 py-2.5 text-foreground">{daysFrom(lastSeen(row), generatedAt)}</td>
                  {commercial ? <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-foreground">{row.app.commercial ? formatMoney(row.totalPaidCents, row.app.currency) : "—"}</td> : null}
                  <td className="whitespace-nowrap px-3 py-2.5 pr-5 text-muted-foreground">{shortDate(row.signedUpAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// ----- states ---------------------------------------------------------------------

function NotConnected({ slug, name, message }: { slug: string; name: string; message?: string }) {
  return (
    <Card>
      <EmptyState title={`${name} is not connected`}>
        {message ? <p className="text-danger-strong">{message}</p> : null}
        <p>
          Give the application a customers route (<span className="font-mono">GET /api/kairen/customers</span>, see docs/control-center/customers.md), then enter its URL and token in{" "}
          <Link href={`/projects/${slug}/settings#customers`} className="font-medium text-accent-strong hover:underline">
            the project&apos;s settings
          </Link>
          .
        </p>
      </EmptyState>
    </Card>
  );
}

function LoadFailed({ slug, message }: { slug: string; message: string }) {
  return (
    <div role="status" className="rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger-strong">
      Kairen could not read the customers: {message}{" "}
      <Link href={`/projects/${slug}/settings#customers`} className="font-medium underline">
        Check the connection
      </Link>
      .
    </div>
  );
}

/** A project's Customers tab. */
export function ProjectCustomersView({ result, rows, summary }: { result: ProjectCustomers; rows: CustomerRow[]; summary?: CustomersSummary }) {
  const { project } = result;
  if (result.state === "not_connected") return <NotConnected slug={project.slug} name={project.name} />;
  if (result.state === "not_configured") return <NotConnected slug={project.slug} name={project.name} message={result.message} />;
  if (result.state === "error") return <LoadFailed slug={project.slug} message={result.message} />;
  const { response } = result;
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-muted-foreground">
          {response.commercial ? "Selling" : "Not selling yet: accounts and activity only"} · read from <ExternalLink href={result.baseUrl}>{result.baseUrl.replace(/^https?:\/\//, "")}</ExternalLink> · {new Date(response.generatedAt).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC
        </p>
      </div>
      {summary ? <SummaryStats summary={summary} commercial={response.commercial} currency={response.currency} /> : null}
      <AttentionList rows={rows} showApp={false} />
      <CustomersTable rows={rows} generatedAt={response.generatedAt} />
    </div>
  );
}

function AppSummaryCard({ card }: { card: AppCard }) {
  const settings = `/projects/${card.project.slug}/settings#customers`;
  const tab = `/projects/${card.project.slug}/customers`;
  return (
    <Card className="flex flex-col">
      <div className="flex items-start justify-between gap-3 border-b border-surface-border px-5 py-3.5">
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold text-foreground">
            <Link href={card.state === "ok" ? tab : settings} className="hover:underline">
              {card.project.name}
            </Link>
          </h2>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{card.state === "ok" ? (card.commercial ? "Selling" : "Not selling yet") : card.state === "error" ? "Could not read" : "Not connected"}</p>
        </div>
        <span className={cx("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", card.state === "ok" ? "bg-success-soft text-success-strong" : card.state === "error" ? "bg-danger-soft text-danger-strong" : "bg-surface-alt text-muted-foreground")}>
          {card.state === "ok" ? "Connected" : card.state === "error" ? "Error" : "Not connected"}
        </span>
      </div>
      {card.state === "ok" && card.summary ? (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 px-5 py-3 text-sm">
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">Customers</dt>
            <dd className="font-semibold tabular-nums text-foreground">{card.summary.customers.toLocaleString("en")}</dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">Active 30 d</dt>
            <dd className="font-semibold tabular-nums text-foreground">{card.summary.active30d.toLocaleString("en")}</dd>
          </div>
          {card.commercial ? (
            <>
              <div>
                <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">Paying</dt>
                <dd className="font-semibold tabular-nums text-foreground">{card.summary.paying.toLocaleString("en")}</dd>
              </div>
              <div>
                <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">Paid to date</dt>
                <dd className="font-semibold tabular-nums text-foreground">{formatMoney(card.summary.revenueCents, card.currency)}</dd>
              </div>
            </>
          ) : null}
          {card.summary.aiCostUsd !== null ? (
            <div className="col-span-2">
              <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">AI cost · {aiPeriod(card.summary.aiCostDays)}</dt>
              <dd className="font-semibold tabular-nums text-foreground">{formatAiCost(card.summary.aiCostUsd)}</dd>
            </div>
          ) : null}
          <div className="col-span-2">
            <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">Needs attention</dt>
            <dd className={cx("font-semibold tabular-nums", card.summary.attention ? "text-warning-strong" : "text-foreground")}>{card.summary.attention.toLocaleString("en")}</dd>
          </div>
        </dl>
      ) : (
        <div className="px-5 py-3 text-xs leading-5 text-muted-foreground">
          {card.state === "error" ? <p className="text-danger-strong">{card.message}</p> : card.message ? <p className="text-danger-strong">{card.message}</p> : <p>Add the customers route to this application, then set its URL and token.</p>}
          <Link href={settings} className="mt-1 inline-block font-medium text-accent-strong hover:underline">
            {card.state === "error" ? "Check the connection" : "Connect it"}
          </Link>
        </div>
      )}
    </Card>
  );
}

/** The Customers page: one card per active project, then every connected application's customers. */
export function CustomersOverviewView({ overview, generatedAt }: { overview: CustomersOverview; generatedAt: string }) {
  const { apps, rows, totals } = overview;
  if (apps.length === 0) {
    return (
      <Card>
        <EmptyState title="No project yet">Create a project for each application, then connect its customers route in the project&apos;s settings.</EmptyState>
      </Card>
    );
  }
  const connectedApps = apps.filter((card) => card.state === "ok").map((card) => card.project);
  return (
    <div className="space-y-6">
      <div className={cx("grid grid-cols-2 gap-3 sm:grid-cols-4", totals.aiCostUsd !== null && "lg:grid-cols-5")}>
        <Stat label="Applications" value={`${totals.connected} of ${apps.length}`} hint="connected" />
        <Stat label="Customers" value={totals.customers.toLocaleString("en")} hint={`${totals.people.toLocaleString("en")} distinct people`} />
        <Stat label="Paid to date" value={totals.revenue.length ? totals.revenue.map((r) => formatMoney(r.cents, r.currency)).join(" + ") : "—"} hint="across selling applications" />
        {totals.aiCostUsd !== null ? <Stat label="AI cost" value={formatAiCost(totals.aiCostUsd)} hint={aiPeriod(totals.aiCostDays)} /> : null}
        <Stat label="Needs attention" value={totals.attention.toLocaleString("en")} tone={totals.attention ? "attention" : "default"} hint="customers with an alert" />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {apps.map((card) => (
          <AppSummaryCard key={card.project.slug} card={card} />
        ))}
      </div>
      {totals.connected ? (
        <>
          <AttentionList rows={rows} showApp />
          <CustomersTable rows={rows} apps={connectedApps} generatedAt={generatedAt} />
        </>
      ) : null}
    </div>
  );
}

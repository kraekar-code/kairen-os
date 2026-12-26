import { deploymentEnvironment } from "@/lib/accounts";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ColumnTrend, MeterBar, TimeAxis } from "@/components/control/charts";
import { Card, CardHeader, PageHeader, Stat, cx } from "@/components/control/ui";
import { aiEnvironment, getControlPlane } from "@/lib/control-plane/runtime";
import { readSources } from "@/lib/spend/providers";
import { spendReport, spendWindowStart, type AppSpend } from "@/lib/spend/report";
import { appBudgetsFromEnv, canViewSpend, spendSourcesFromEnv } from "@/lib/spend/sources";
import { currentUser, loadDashboard } from "../../data";

export const metadata: Metadata = { title: "Spend — Kairen" };

const PROVIDER_LABELS: Record<string, string> = { anthropic: "Anthropic", openai: "OpenAI", elevenlabs: "ElevenLabs" };
const BILLING_LABELS: Record<string, string> = { plan: "Claude plan (no API cost)", api: "API key", unknown: "Billing not reported" };

function usd(value: number): string {
  if (value === 0) return "$0";
  if (value < 0.01) return "<$0.01";
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function usdTick(value: number): string {
  return value >= 100 ? `$${Math.round(value)}` : `$${value.toFixed(value >= 10 ? 0 : 1)}`;
}

function budgetTone(spent: number, budget: number | undefined): "default" | "attention" | "success" {
  if (budget === undefined) return "default";
  return spent >= budget ? "attention" : spent >= budget * 0.8 ? "attention" : "success";
}

function BudgetLine({ app }: { app: AppSpend }) {
  const fraction = app.budgetUsd ? Math.min(1, app.usd / app.budgetUsd) : 0;
  const over = app.budgetUsd !== undefined && app.forecastUsd > app.budgetUsd;
  return (
    <li className="space-y-1.5 px-5 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="font-medium capitalize text-foreground">{app.app}</span>
        <span className="tabular-nums text-foreground">
          {usd(app.usd)}
          {app.budgetUsd !== undefined ? <span className="text-muted-foreground"> / {usd(app.budgetUsd)}</span> : null}
        </span>
      </div>
      {app.budgetUsd !== undefined ? <MeterBar fraction={fraction} title={`${Math.round((app.usd / app.budgetUsd) * 100)}% of the monthly budget`} /> : null}
      <p className={cx("text-[11px]", over ? "text-warning-strong" : "text-muted-foreground")}>
        {Object.entries(app.byProvider)
          .map(([provider, value]) => `${PROVIDER_LABELS[provider] ?? provider} ${usd(value)}`)
          .join(" · ") || "Nothing billed yet"}
        {" · "}month-end at this pace: {usd(app.forecastUsd)}
        {over ? " — over budget" : ""}
      </p>
    </li>
  );
}

/**
 * Every AI bill in one place: what Anthropic, OpenAI and ElevenLabs charged
 * this month, per application (its workspace or project) and per account,
 * against the monthly budgets; Kairen's own journal for what its agents
 * spent it on; and the Developer's Claude Code runs, which the Claude plan
 * covers. Setup: docs/control-center/configuration.md.
 */
export default async function SpendPage() {
  const user = await currentUser();
  if (!canViewSpend(user.email, deploymentEnvironment())) notFound();
  const now = new Date();
  const since = spendWindowStart(now);
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const { store } = getControlPlane();
  const [sources, journal, dashboard] = await Promise.all([
    readSources(spendSourcesFromEnv(deploymentEnvironment()), await aiEnvironment(user.id), since, now),
    store.listModelCalls({ since: monthStart }),
    loadDashboard(user.id),
  ]);
  const developerRuns = dashboard.projects.flatMap(({ missions }) => missions.flatMap((mission) => (mission.developerUsage?.reports ?? []).map((run) => ({ at: run.at, billing: run.billing, costUsd: run.costUsd }))));
  const report = spendReport({ now, sources, budgets: appBudgetsFromEnv(deploymentEnvironment()), journal, developerRuns });
  const connected = report.accounts.filter((account) => account.status === "ok");
  const missing = report.accounts.filter((account) => account.status !== "ok");
  const monthLabel = new Date(report.monthStart).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const plan = report.developer.find((entry) => entry.billing === "plan");
  const dayLabels = report.daily.map((entry) => new Date(`${entry.day}T00:00:00Z`).toLocaleDateString("en-US", { day: "numeric", month: "short", timeZone: "UTC" }));

  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader
        eyebrow="Control center"
        title="Spend"
        description={`What every AI provider billed in ${monthLabel}, across all applications and accounts, against their budgets.`}
        actions={
          <Link href="/costs" className="text-xs font-medium text-accent-strong hover:underline">
            Kairen&apos;s agents in detail →
          </Link>
        }
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label={`Billed · ${monthLabel}`} value={usd(report.monthUsd)} hint={connected.length ? `${connected.length} of ${report.accounts.length} accounts connected` : "No account connected yet"} tone="accent" />
        <Stat label="Month-end at this pace" value={usd(report.forecastUsd)} hint={report.totalBudgetUsd !== undefined ? `Budget ${usd(report.totalBudgetUsd)}` : "No total budget set"} tone={budgetTone(report.forecastUsd, report.totalBudgetUsd)} />
        <Stat label="Kairen's journal · estimate" value={usd(report.journal.usd)} hint={`${report.journal.calls} calls this month${report.journal.unpricedCalls ? ` · ${report.journal.unpricedCalls} unpriced` : ""}`} />
        <Stat label="Developer on the Claude plan" value={plan ? `${plan.runs} runs` : "0 runs"} hint={plan ? `${usd(plan.usd)} at API prices, not billed` : "No run on the plan this month"} tone="success" />
      </div>

      {missing.length ? (
        <Card className="p-4">
          <p className="text-sm font-medium text-foreground">Accounts not connected</p>
          <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
            {missing.map((account) => (
              <li key={account.label}>
                <span className="font-medium text-foreground">{account.label}</span>: {account.status === "error" ? `the provider refused the report (${account.error})` : "no key set"}.
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-muted-foreground">
            Each account reads its bill with a read-only admin key; the list of keys to create and where they go is in <code className="font-mono">docs/control-center/configuration.md</code>.
          </p>
        </Card>
      ) : null}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <Card>
          <CardHeader title="By application" description="This month, against each application's budget (KAIREN_APP_MONTHLY_BUDGETS)" />
          {report.apps.length ? (
            <ul className="divide-y divide-surface-border">
              {report.apps.map((app) => (
                <BudgetLine key={app.app} app={app} />
              ))}
            </ul>
          ) : (
            <p className="px-5 py-6 text-center text-sm text-muted-foreground">Nothing billed yet this month.</p>
          )}
        </Card>
        <Card>
          <CardHeader title="Per day" description="Last 30 days, every connected account" />
          <div className="space-y-2 px-5 py-4">
            <ColumnTrend
              label="Billed per day in USD"
              points={report.daily.map((entry, index) => ({
                value: entry.usd,
                title: `${dayLabels[index]}: ${usd(entry.usd)}${Object.keys(entry.byProvider).length ? ` (${Object.entries(entry.byProvider).map(([provider, value]) => `${PROVIDER_LABELS[provider] ?? provider} ${usd(value)}`).join(", ")})` : ""}`,
              }))}
              format={usdTick}
            />
            <TimeAxis labels={dayLabels} />
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="By account" description="What each provider account billed this month" />
          <ul className="divide-y divide-surface-border text-sm">
            {report.accounts.map((account) => (
              <li key={account.label} className="flex flex-wrap items-baseline justify-between gap-2 px-5 py-2.5">
                <span className="text-foreground">{account.label}</span>
                <span className="tabular-nums text-muted-foreground">
                  {account.status !== "ok"
                    ? account.status === "error"
                      ? "error"
                      : "not connected"
                    : account.plan
                      ? `${account.plan.used.toLocaleString("en-US")} / ${account.plan.limit.toLocaleString("en-US")} ${account.plan.unit}${account.plan.resetsAt ? `, resets ${account.plan.resetsAt.slice(0, 10)}` : ""}`
                      : usd(account.usd)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
        <Card>
          <CardHeader title="Developer runs" description="Claude Code in GitHub Actions this month, by what paid for them" />
          {report.developer.length ? (
            <ul className="divide-y divide-surface-border text-sm">
              {report.developer.map((entry) => (
                <li key={entry.billing} className="flex flex-wrap items-baseline justify-between gap-2 px-5 py-2.5">
                  <span className="text-foreground">{BILLING_LABELS[entry.billing] ?? entry.billing}</span>
                  <span className="tabular-nums text-muted-foreground">
                    {entry.runs} runs · {usd(entry.usd)} at API prices
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-5 py-6 text-center text-sm text-muted-foreground">No developer run this month.</p>
          )}
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader
            title="What Kairen spent it on"
            description={`Kairen's journal at list prices, by purpose · failed calls ${usd(report.journal.failedUsd)} · ${report.journal.escalations} answers escalated to a stronger model (${usd(report.journal.escalatedUsd)})`}
          />
          <JournalTable rows={report.journal.byPurpose.map((row) => ({ label: row.purpose, usd: row.usd, calls: row.calls }))} />
        </Card>
        <Card>
          <CardHeader title="By model" description="Kairen's journal this month" />
          <JournalTable rows={report.journal.byModel.map((row) => ({ label: row.model, usd: row.usd, calls: row.calls }))} />
        </Card>
      </div>

      <p className="text-[11px] leading-5 text-muted-foreground">
        Provider figures are their own reports (Anthropic&apos;s cost report, OpenAI&apos;s costs, ElevenLabs&apos; subscription), refreshed every 10 minutes and a few minutes behind. Kairen&apos;s journal is its estimate at list prices, for the detail the bills do not have. Developer runs on the Claude plan cost the API nothing: their figure is what they would cost on it.
      </p>
    </div>
  );
}

function JournalTable({ rows }: { rows: { label: string; usd: number; calls: number }[] }) {
  if (rows.length === 0) return <p className="px-5 py-6 text-center text-sm text-muted-foreground">No model call this month.</p>;
  const max = Math.max(...rows.map((row) => row.usd), 0);
  return (
    <ul className="divide-y divide-surface-border text-xs">
      {rows.map((row) => (
        <li key={row.label} className="space-y-1 px-5 py-2">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate font-mono text-foreground">{row.label}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {usd(row.usd)} · {row.calls} calls
            </span>
          </div>
          <MeterBar fraction={max > 0 ? row.usd / max : 0} title={usd(row.usd)} />
        </li>
      ))}
    </ul>
  );
}

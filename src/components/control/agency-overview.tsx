import Link from "next/link";
import type { ReactNode } from "react";
import { roleDisplayName } from "@/lib/control-plane/agents/catalog";
import { type AIUsageRecord, DEFAULT_USAGE_PERIOD, groupUsage, PERIOD_INFO, usageReport, USAGE_PERIODS, withinPeriod, type UsagePeriod } from "@/lib/control-plane/ai-usage";
import { totalTokens } from "@/lib/control-plane/usage";
import { ChangeBadge, CompactActivity, CostTrend, formatSpent, ModelUsage, UsageTable } from "./control-center";
import { AgencySeatList, type AgencySeat } from "./settings-agency";
import { Card, CardHeader, Stat } from "./ui";
import { formatTokens } from "./usage";

/**
 * The /agency page's sections (Mission #303): Billing, AI team, Costs and
 * Activity, stacked in that order, each a Card with a real heading and an
 * anchor (`/agency#billing`, `#agents`, `#costs`, `#activity`). They compose
 * the Costs and Activity pages' own components; /costs and /activity keep
 * their filters and full lists.
 */

/** The anchors of the page's sections, in order. */
export const AGENCY_SECTIONS = [
  { id: "billing", title: "Billing" },
  { id: "agents", title: "AI team" },
  { id: "costs", title: "Costs" },
  { id: "activity", title: "Activity" },
] as const;

/** The period the Costs section reads, as /costs does by default. */
const COSTS_PERIOD: UsagePeriod = DEFAULT_USAGE_PERIOD;

const SECTION = "scroll-mt-20 space-y-5";
const OPEN_LINK = "text-xs font-medium text-accent-strong hover:underline";

function LoadError({ children }: { children: ReactNode }) {
  return <p className="px-5 py-6 text-sm text-danger-strong">{children}</p>;
}

/** Billing: what Kairen's agents spent over each period, then whatever billing setup the page passes as `children`. `usage` is undefined when it could not be read. */
export function BillingSection({ usage, now, children }: { usage?: readonly AIUsageRecord[]; now: number; children?: ReactNode }) {
  return (
    <section id="billing" aria-label="Billing" className={SECTION}>
      <Card>
        <CardHeader title="Billing" description="What Kairen's agents spent, estimated from list prices." />
        {usage ? (
          <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3">
            {USAGE_PERIODS.map((period) => {
              const report = usageReport(usage, period, now);
              return (
                <Stat
                  key={period}
                  label={`Spent · ${PERIOD_INFO[period].short}`}
                  value={formatSpent(report.total)}
                  hint={report.change ? <ChangeBadge change={report.change} period={period} withContext /> : `${report.total.calls} model calls`}
                  tone={period === COSTS_PERIOD ? "accent" : "default"}
                />
              );
            })}
          </div>
        ) : (
          <LoadError>Could not load billing.</LoadError>
        )}
      </Card>
      {children}
    </section>
  );
}

/** AI team: the owner team's seats, as the Settings overlay's Agency tab lists them; `seats` is undefined when they could not be read. */
export function AgentsSection({ seats }: { seats?: readonly AgencySeat[] }) {
  return (
    <section id="agents" aria-label="AI team" className={SECTION}>
      <Card>
        <CardHeader
          title="AI team"
          description="The same seats work on all your projects. Open a role to change its agent or model."
          action={
            <Link href="/agents" className={OPEN_LINK}>
              Open agents
            </Link>
          }
        />
        {seats ? <AgencySeatList seats={seats} className="px-4 py-1" /> : <LoadError>Could not load your AI team.</LoadError>}
      </Card>
    </section>
  );
}

/** Costs: the Costs page's tiles, trend, model usage and per-agent table over its default period; /costs keeps the filters and the rest. */
export function CostsSection({ usage, now }: { usage?: readonly AIUsageRecord[]; now: number }) {
  if (!usage) {
    return (
      <section id="costs" aria-label="Costs" className={SECTION}>
        <Card>
          <CardHeader title="Costs" />
          <LoadError>Could not load costs.</LoadError>
        </Card>
      </section>
    );
  }
  const report = usageReport(usage, COSTS_PERIOD, now);
  const inPeriod = withinPeriod(usage, COSTS_PERIOD, now);
  const { total } = report;
  return (
    <section id="costs" aria-label="Costs" className={SECTION}>
      <Card>
        <CardHeader
          title="Costs"
          description={`Tokens and estimated cost of every model call, ${PERIOD_INFO[COSTS_PERIOD].label.toLowerCase()}.`}
          action={
            <Link href="/costs" className={OPEN_LINK}>
              Open costs
            </Link>
          }
        />
        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3">
          <Stat label={`Cost · ${PERIOD_INFO[COSTS_PERIOD].short}`} value={formatSpent(total)} hint={report.change ? <ChangeBadge change={report.change} period={COSTS_PERIOD} withContext /> : "No earlier period to compare"} tone="accent" />
          <Stat
            label={`Tokens · ${PERIOD_INFO[COSTS_PERIOD].short}`}
            value={formatTokens(totalTokens(total))}
            hint={`${formatTokens(total.inputTokens)} in · ${formatTokens(total.outputTokens)} out · ${formatTokens(total.cacheReadTokens + total.cacheWriteTokens)} cache`}
          />
          <Stat label="Model calls" value={total.calls} hint={total.unpricedCalls ? `${total.unpricedCalls} without a known price, left out of the cost` : "All priced from list prices"} />
        </div>
      </Card>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title="Cost trend" description={`Tokens and cost, ${PERIOD_INFO[COSTS_PERIOD].label.toLowerCase()}`} />
          <CostTrend report={report} />
        </Card>
        <Card>
          <CardHeader title="Model usage" description={PERIOD_INFO[COSTS_PERIOD].label} />
          <ModelUsage groups={groupUsage(inPeriod, (record) => record.modelLabel)} />
        </Card>
      </div>
      <Card>
        <CardHeader title="By agent" description="The role on the team that made the calls" />
        <UsageTable nameHeader="Agent" rows={groupUsage(inPeriod, (record) => record.role).map((group) => ({ ...group, label: roleDisplayName(group.key), href: `/costs?agent=${group.key}` }))} />
      </Card>
    </section>
  );
}

/** Activity: the Activity page's list; `activity` is undefined when it could not be read. */
export function ActivitySection({ activity, now }: { activity?: Parameters<typeof CompactActivity>[0]["activity"]; now: number }) {
  return (
    <section id="activity" aria-label="Activity" className={SECTION}>
      <Card>
        <CardHeader
          title="Activity"
          description="Agent work, GitHub events and your decisions, across every project."
          action={
            <Link href="/activity" className={OPEN_LINK}>
              Open activity
            </Link>
          }
        />
        {activity ? <CompactActivity activity={activity} now={now} /> : <LoadError>Could not load activity.</LoadError>}
      </Card>
    </section>
  );
}

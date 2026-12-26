import type { ReactNode } from "react";
import type { CoachAction, CoachRun } from "@/lib/control-plane/domain/types";
import type { BusinessCoachView } from "@/lib/control-plane/service";
import { Card, CardHeader, EmptyState, cx, relativeTime } from "./ui";

function dollars(amount: number): string {
  return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** What the project cost and earned when the coach ran, stated whatever the coach wrote. */
export function coachSpendLine(run: Pick<CoachRun, "spentUsd" | "noRevenue" | "revenue">): string {
  if (run.noRevenue) return `${dollars(run.spentUsd)} spent so far, no revenue yet.`;
  return `${dollars(run.spentUsd)} spent so far; current revenue: ${run.revenue}.`;
}

/**
 * The project's Coach page: the Coach seat's state, the launch button
 * (`launch`), and the latest run's actions, ranked by estimated revenue
 * impact. `ctas` renders what the owner can do with one action (open an
 * exploration, keep it as an idea); the actions themselves never change.
 */
export function BusinessCoachPanel({
  latest,
  seat,
  launch,
  ctas,
  now,
}: Pick<BusinessCoachView, "latest" | "seat"> & { launch: ReactNode; ctas?: (run: CoachRun, action: CoachAction) => ReactNode; now: number }) {
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Business Coach"
          description={
            seat.available
              ? `${seat.agent} reads the brief, the business context, what shipped and what it cost, and proposes 3 to 5 actions ranked by revenue impact, mostly commercial.`
              : `The Coach can't run: ${seat.reason}. Seat a Business Coach on the Agents screen.`
          }
          action={launch}
        />
      </Card>
      <Card>
        <CardHeader
          title="Latest actions"
          count={latest?.actions.length}
          description={latest ? `Proposed ${relativeTime(latest.createdAt, now)}. ${coachSpendLine(latest)}` : undefined}
        />
        {latest ? (
          <div className="space-y-4 px-5 py-4">
            <p className="text-sm leading-6 text-foreground">{latest.summary}</p>
            <ol className="space-y-3">
              {latest.actions.map((action) => (
                <li key={action.rank} className="rounded-xl border border-surface-border px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-muted-foreground">#{action.rank}</span>
                    <span className="text-sm font-semibold text-foreground">{action.title}</span>
                    <span
                      className={cx(
                        "rounded-full px-2 py-px text-[11px] font-semibold",
                        action.kind === "commercial" ? "bg-success-soft text-success-strong" : "bg-surface-alt text-muted-foreground",
                      )}
                    >
                      {action.kind === "commercial" ? "Commercial" : "Technical"}
                    </span>
                    <span className="ml-auto text-xs text-muted-foreground">≈ {dollars(action.estimatedMonthlyRevenueUsd)}/month</span>
                  </div>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">{action.rationale}</p>
                  {action.unblocksSelling ? <p className="mt-1 text-xs leading-5 text-muted-foreground">Unblocks selling: {action.unblocksSelling}</p> : null}
                  {ctas ? <div className="mt-3 flex flex-wrap items-start gap-2">{ctas(latest, action)}</div> : null}
                </li>
              ))}
            </ol>
          </div>
        ) : (
          <EmptyState title="The coach hasn't run on this project yet">Launch it to get 3 to 5 actions ranked by their estimated revenue impact.</EmptyState>
        )}
      </Card>
    </div>
  );
}

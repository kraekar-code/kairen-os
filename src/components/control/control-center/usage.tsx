import Link from "next/link";
import type { ReactNode } from "react";
import { foldGroups, type UsageGroup, type UsageReport } from "@/lib/control-plane/ai-usage";
import type { TokenUsage } from "@/lib/control-plane/domain/types";
import { groupRecommendations } from "@/lib/control-plane/recommendation-groups";
import type { RecommendationCategory } from "@/lib/control-plane/recommendations";
import type { RecommendationListItem } from "@/lib/control-plane/service";
import { sumUsage, totalTokens } from "@/lib/control-plane/usage";
import { ColumnTrend, Donut, LineTrend, OTHER_COLOR, SERIES_COLORS, TimeAxis } from "../charts";
import { RecommendationExplorationAction } from "../recommendation-exploration";
import { EmptyState } from "../ui";
import { formatTokens, formatUsd } from "../usage";
import { bucketLabel, formatSpent, hasCost } from "./shared";

/** Usage analytics and cost recommendations. */

// ----- usage analytics ----------------------------------------------------------------------

export function percent(share: number): string {
  const value = share * 100;
  return value > 0 && value < 1 ? "<1%" : `${Math.round(value)}%`;
}

/** Which models the tokens went to: one bar split by model, then each model's tokens, cost and share. */
export function ModelUsage({ groups, emptyText = "No model calls in this period." }: { groups: UsageGroup[]; emptyText?: string }) {
  if (groups.length === 0) return <p className="px-5 py-6 text-center text-sm text-muted-foreground">{emptyText}</p>;
  const { top, others } = foldGroups(groups, SERIES_COLORS.length - 1);
  const rows = [
    ...top.map((group, index) => ({ key: group.key, label: group.key, usage: group.usage, share: group.share, color: SERIES_COLORS[index] })),
    ...(others ? [{ key: "others", label: `Others (${others.count})`, usage: others.usage, share: others.share, color: OTHER_COLOR }] : []),
  ];
  const total = sumUsage(rows.map((row) => row.usage));
  return (
    <div className="flex flex-col items-center gap-5 px-5 py-4 sm:flex-row sm:items-center">
      <Donut
        label="Share of tokens by model"
        segments={rows.map((row) => ({ key: row.key, share: row.share, color: row.color, title: `${row.label}: ${percent(row.share)} of tokens` }))}
        center={{ value: formatTokens(totalTokens(total)), hint: formatSpent(total) }}
      />
      <div className="min-w-0 flex-1 self-stretch">
        <ul className="space-y-2.5">
          {rows.map((row) => (
            <li key={row.key} className="flex items-start gap-2.5">
              <span className="mt-1 h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: row.color }} aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="flex items-baseline justify-between gap-2 text-[13px]">
                  <span className="truncate font-medium text-foreground">{row.label}</span>
                  <span className="shrink-0 tabular-nums text-foreground">{percent(row.share)}</span>
                </p>
                <p className="text-xs tabular-nums text-muted-foreground">
                  {formatTokens(totalTokens(row.usage))} tokens · {formatSpent(row.usage)}
                </p>
              </div>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[11px] text-muted-foreground">Share of tokens.</p>
      </div>
    </div>
  );
}

/** An axis tick: "0", "500k", "1.5M" — no trailing zeros. */
function tokenTick(value: number): string {
  if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(2))}M`;
  if (value >= 1000) return `${Number((value / 1000).toFixed(1))}k`;
  return String(Math.round(value));
}

function usdTick(value: number): string {
  if (value === 0) return "$0";
  return value < 1 ? `$${value.toFixed(2)}` : formatUsd(value).replace(/\.00$/, "");
}

/** Tokens and cost over the period, as two charts on one time axis (never two scales on one chart). */
export function CostTrend({ report }: { report: UsageReport }) {
  if (report.total.calls === 0) return <p className="px-5 py-6 text-center text-sm text-muted-foreground">No model calls in this period.</p>;
  const labels = report.series.map((point) => bucketLabel(point.from, report.period));
  const title = (index: number) => `${labels[index]}: ${formatTokens(totalTokens(report.series[index].usage))} tokens · ${formatSpent(report.series[index].usage)}`;
  const unit = report.period === "24h" ? "hour" : "day";
  return (
    <div className="space-y-3 px-5 py-4">
      <div>
        <p className="mb-1.5 text-[11px] font-medium text-muted-foreground">Tokens per {unit}</p>
        <ColumnTrend label={`Tokens per ${unit}`} points={report.series.map((point, index) => ({ value: totalTokens(point.usage), title: title(index) }))} format={tokenTick} />
      </div>
      <div>
        <p className="mb-1.5 text-[11px] font-medium text-muted-foreground">Cost per {unit} (USD)</p>
        {hasCost(report.total) ? (
          <LineTrend label={`Cost per ${unit} in USD`} points={report.series.map((point, index) => ({ value: point.usage.costUsd ?? 0, title: title(index) }))} format={usdTick} color="#8b5cf6" />
        ) : (
          <p className="text-xs text-muted-foreground">No call in this period has a known price.</p>
        )}
      </div>
      <TimeAxis labels={labels} />
    </div>
  );
}

export interface UsageRow {
  key: string;
  label: ReactNode;
  href?: string;
  usage: TokenUsage;
  share: number;
}

/** A breakdown as a table: every value in text, what the charts summarize. */
export function UsageTable({ rows, nameHeader, empty = "Nothing in this period." }: { rows: UsageRow[]; nameHeader: string; empty?: string }) {
  if (rows.length === 0) return <p className="px-5 py-6 text-center text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead>
          <tr className="border-b border-surface-border text-[10px] uppercase tracking-wide text-muted-foreground">
            <th scope="col" className="px-5 py-2 font-medium">
              {nameHeader}
            </th>
            <th scope="col" className="px-2 py-2 text-right font-medium">
              Tokens
            </th>
            <th scope="col" className="px-2 py-2 text-right font-medium">
              Cost
            </th>
            <th scope="col" className="px-5 py-2 text-right font-medium">
              <span title="Share of the tokens">Share</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-surface-border">
          {rows.map((row) => (
            <tr key={row.key} className="hover:bg-surface-alt/50">
              <td className="max-w-0 px-5 py-2">
                <span className="block truncate font-medium text-foreground">
                  {row.href ? (
                    <Link href={row.href} className="hover:underline">
                      {row.label}
                    </Link>
                  ) : (
                    row.label
                  )}
                </span>
              </td>
              <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-muted-foreground">{formatTokens(totalTokens(row.usage))}</td>
              <td className="whitespace-nowrap px-2 py-2 text-right font-medium tabular-nums text-foreground">{formatSpent(row.usage)}</td>
              <td className="whitespace-nowrap px-5 py-2 text-right tabular-nums text-muted-foreground">{percent(row.share)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ----- cost recommendations -----------------------------------------------------------------

export const RECOMMENDATION_CATEGORY_LABEL: Record<RecommendationCategory, string> = {
  rework: "Rework",
  model_choice: "Model choice",
  run_cost: "Run cost",
  timeline: "Timeline",
  seat_effort: "Seat effort",
  send_backs: "Send-backs",
  agent_rework: "Agent rework",
};

/** What the Costs page has of the recommendations: still loading, failed, or the list (possibly empty). */
export type RecommendationsState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; recommendations: RecommendationListItem[] };

/**
 * The recommendations made on merged missions, one entry per improvement
 * (recommendation-groups.ts), most money saved first: the action to execute,
 * how many missions it was found on and what it could have saved on all of
 * them, with what was seen on each mission behind "Why".
 */
export function RecommendationList({ state }: { state: RecommendationsState }) {
  if (state.status === "loading") {
    return (
      <p role="status" className="px-5 py-6 text-center text-sm text-muted-foreground">
        Loading recommendations…
      </p>
    );
  }
  if (state.status === "error") {
    return (
      <p role="alert" className="px-5 py-6 text-center text-sm text-danger-strong">
        {state.message}
      </p>
    );
  }
  if (state.recommendations.length === 0) {
    return (
      <EmptyState title="No recommendations yet">
        Once a mission merges, Kairen analyzes what it cost — rework rounds, the model each role used, expensive runs, time spent blocked — and lists here what would have made it cheaper.
      </EmptyState>
    );
  }
  return (
    <ul className="divide-y divide-surface-border">
      {groupRecommendations(state.recommendations).map((group) => (
        <li key={group.key} className="flex flex-col gap-1.5 px-5 py-3.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-surface-alt px-2 py-px text-[11px] font-medium text-muted-foreground">{RECOMMENDATION_CATEGORY_LABEL[group.category]}</span>
              <span className="text-[13px] font-medium text-foreground">{group.title}</span>
              <span className="text-[11px] tabular-nums text-muted-foreground">
                {group.missionCount} mission{group.missionCount === 1 ? "" : "s"}
              </span>
            </div>
            <p className="mt-1 text-xs leading-5 text-foreground">
              <span className="font-medium">Do: </span>
              {group.action}
            </p>
            <details className="recommendation-evidence mt-1 text-xs leading-5 text-muted-foreground">
              <summary className="cursor-pointer select-none">Why: what Kairen saw on {group.missionCount === 1 ? "the mission" : `${group.missionCount} missions`}</summary>
              <ul className="mt-1 space-y-1">
                {group.recommendations.map((recommendation) => (
                  <li key={recommendation.id}>
                    <Link href={`/projects/${encodeURIComponent(recommendation.projectSlug)}/missions/${recommendation.missionNumber}`} className="font-medium text-accent-strong hover:underline">
                      Mission #{recommendation.missionNumber} →
                    </Link>{" "}
                    {recommendation.estimatedSavingsUsd !== undefined ? <span className="tabular-nums">({formatUsd(recommendation.estimatedSavingsUsd)}) </span> : null}
                    {recommendation.rationale}
                  </li>
                ))}
              </ul>
            </details>
          </div>
          <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
            {group.totalSavingsUsd !== undefined ? (
              <span className="text-xs tabular-nums text-muted-foreground sm:text-right">
                Could have saved <span className="font-semibold text-success-strong">{formatUsd(group.totalSavingsUsd)}</span>
                {group.missionCount > 1 ? ` across ${group.missionCount} missions` : null}
              </span>
            ) : null}
            <RecommendationExplorationAction recommendation={group.lead} />
          </div>
        </li>
      ))}
    </ul>
  );
}

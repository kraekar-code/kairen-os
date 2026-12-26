import { Fragment } from "react";
import { ExternalLink, relativeTime } from "@/components/control/ui";
import { roleDisplayName } from "@/lib/control-plane/agents/catalog";
import type { DeveloperUsageReport, TokenUsage } from "@/lib/control-plane/domain/types";
import { totalTokens, usageOfReport, type DevelopmentRound, type RoundBreakdown, type RoundColumn, type UsageBreakdown } from "@/lib/control-plane/usage";

/**
 * What agents spent (lib/control-plane/usage.ts): an estimated cost in
 * dollars when prices are known, else the tokens. A total with unpriced
 * calls says so, and reads as "at least".
 */

export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`;
  return `${(count / 1_000_000).toFixed(count < 10_000_000 ? 2 : 1)}M`;
}

export function formatUsd(usd: number): string {
  if (usd === 0) return "$0";
  if (usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(usd < 100 ? 2 : 0)}`;
}

/** "$1.24", "≥ $1.24" when some calls have no price, "$—" when none has. */
export function formatCost(usage: TokenUsage): string {
  if (usage.costUsd === undefined) return "$—";
  return `${usage.unpricedCalls > 0 ? "≥ " : ""}${formatUsd(usage.costUsd)}`;
}

/** One line for a run or a mission: "$0.42 · 128k tokens" — always both, "$—" when no call has a price. */
export function usageLine(usage: TokenUsage): string {
  return `${formatCost(usage)} · ${formatTokens(totalTokens(usage))} tokens`;
}

/** The cost in dollars, then the tokens, as a total reads at the top of a card. */
function UsageTotal({ usage }: { usage: TokenUsage }) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-2">
      <span className="text-2xl font-semibold tabular-nums text-foreground">{formatCost(usage)}</span>
      <span className="text-sm font-medium tabular-nums text-muted-foreground">{formatTokens(totalTokens(usage))} tokens</span>
    </p>
  );
}

/** "Spent $1.80 · 212k tokens", for the header of a project or a mission. Nothing before the first call. */
export function SpentChip({ usage }: { usage: TokenUsage }) {
  if (usage.calls === 0) return null;
  return (
    <span className="tabular-nums" title={`${usage.calls} model call${usage.calls === 1 ? "" : "s"}, estimated from list prices`}>
      Spent <span className="font-semibold text-foreground">{formatCost(usage)}</span> · {formatTokens(totalTokens(usage))} tokens
    </span>
  );
}

function tokenDetail(usage: TokenUsage): string {
  const parts = [`${formatTokens(usage.inputTokens)} in`, `${formatTokens(usage.outputTokens)} out`];
  if (usage.cacheReadTokens) parts.push(`${formatTokens(usage.cacheReadTokens)} cache read`);
  if (usage.cacheWriteTokens) parts.push(`${formatTokens(usage.cacheWriteTokens)} cache write`);
  return parts.join(" · ");
}

/** The total, then one row per role. */
export function UsagePanel({ usage, empty, note }: { usage: UsageBreakdown; empty: string; note?: React.ReactNode }) {
  const { total } = usage;
  if (total.calls === 0) return <p className="px-5 py-4 text-sm text-muted-foreground">{empty}</p>;
  return (
    <div className="px-5 py-4 text-sm">
      <UsageTotal usage={total} />
      <p className="mt-1 text-xs text-muted-foreground">
        {total.calls} call{total.calls === 1 ? "" : "s"} · {tokenDetail(total)}
      </p>
      <ul className="mt-3 divide-y divide-surface-border border-t border-surface-border">
        {usage.byRole.map(({ role, usage: entry }) => (
          <li key={role} className="flex items-baseline justify-between gap-3 py-1.5 text-xs">
            <span className="font-medium text-foreground">{roleDisplayName(role)}</span>
            <span className="tabular-nums text-muted-foreground">{usageLine(entry)}</span>
          </li>
        ))}
      </ul>
      {total.unpricedCalls > 0 ? (
        <p className="mt-2 text-[11px] text-muted-foreground">
          {total.unpricedCalls} call{total.unpricedCalls === 1 ? " has" : "s have"} no known price and {total.unpricedCalls === 1 ? "is" : "are"} left out of the cost.
        </p>
      ) : null}
      {note ? <p className="mt-2 text-[11px] text-muted-foreground">{note}</p> : null}
    </div>
  );
}

/**
 * A mission's cost card: the summary (total, per-agent breakdown) is always
 * visible; the run-by-run timeline — one entry per developer report on
 * GitHub — sits behind a "View details" disclosure so the default view stays
 * a quick read. `<details>` does the expand/collapse, so no client state is
 * needed and it keeps working with JavaScript disabled.
 */
export function MissionCostCard({
  usage,
  empty,
  note,
  developerLabel,
  reports,
  now,
}: {
  usage: UsageBreakdown;
  empty: string;
  note?: React.ReactNode;
  developerLabel: string;
  reports: readonly DeveloperUsageReport[];
  now: number;
}) {
  return (
    <>
      <UsagePanel usage={usage} empty={empty} note={note} />
      {reports.length > 0 ? (
        <details className="group border-t border-surface-border">
          <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-2.5 text-xs font-medium text-accent-strong">
            <span className="group-open:hidden">View details</span>
            <span className="hidden group-open:inline">Hide details</span>
          </summary>
          <ul className="divide-y divide-surface-border border-t border-surface-border">
            {reports.map((report) => (
              <li key={report.commentId} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-5 py-2 text-xs">
                <ExternalLink href={report.url}>
                  {developerLabel} run{report.model ? ` (${report.model})` : ""}
                  {report.billing === "plan" ? " · Claude plan" : report.billing === "api" ? " · API key" : ""} · {relativeTime(report.at, now)}
                </ExternalLink>
                <span className="shrink-0 tabular-nums text-muted-foreground">{usageLine(usageOfReport(report))}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

function roundLabel(column: RoundColumn): string {
  return column.round === 0 ? "First build" : `Round ${column.round}${column.andLater ? "+" : ""}`;
}

/** "$1.80 · 42%": what the rounds after the first build cost, and their part of the whole, in dollars when both are priced. */
function reworkShare(breakdown: RoundBreakdown): string {
  const { rework, total } = breakdown;
  const share = total.costUsd ? (rework.costUsd ?? 0) / total.costUsd : totalTokens(total) > 0 ? totalTokens(rework) / totalTokens(total) : 0;
  return `${rework.calls === 0 ? "$0" : formatCost(rework)} · ${Math.round(share * 100)}%`;
}

/**
 * What each role spent in each development round: the first build (refinement,
 * design, the first implementation and its validation), then every time the
 * pull request went back to development. `rounds` names what sent it back.
 */
export function RoundUsageTable({ breakdown, rounds, empty }: { breakdown: RoundBreakdown; rounds?: readonly DevelopmentRound[]; empty: string }) {
  if (breakdown.total.calls === 0) return <p className="px-5 py-4 text-sm text-muted-foreground">{empty}</p>;
  const reason = (column: RoundColumn) => (column.round === 0 ? "Refinement, design, the first implementation and its validation" : rounds?.find((entry) => entry.round === column.round)?.reason);
  const cell = (usage: TokenUsage, strong = false) => (
    <td className={`whitespace-nowrap px-2 py-2 text-right tabular-nums ${usage.calls === 0 ? "text-muted-foreground/60" : strong ? "font-medium text-foreground" : "text-muted-foreground"}`} title={usage.calls ? usageLine(usage) : undefined}>
      {usage.calls === 0 ? "—" : formatCost(usage)}
    </td>
  );
  return (
    <div>
      <p className="px-5 pt-4 text-xs text-muted-foreground">
        Going back to development cost <span className="font-semibold tabular-nums text-foreground">{reworkShare(breakdown)}</span> of {formatCost(breakdown.total)}.
      </p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-surface-border text-[10px] uppercase tracking-wide text-muted-foreground">
              <th scope="col" className="px-5 py-2 font-medium">
                Agent
              </th>
              {breakdown.columns.map((column) => (
                <th key={column.round} scope="col" className="whitespace-nowrap px-2 py-2 text-right font-medium" title={reason(column)}>
                  {roundLabel(column)}
                </th>
              ))}
              <th scope="col" className="px-5 py-2 text-right font-medium">
                Total
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-surface-border">
            {breakdown.byRole.map((row) => (
              <tr key={row.role} className="hover:bg-surface-alt/50">
                <th scope="row" className="whitespace-nowrap px-5 py-2 font-medium text-foreground">
                  {roleDisplayName(row.role)}
                </th>
                {row.cells.map((usage, index) => (
                  <Fragment key={index}>{cell(usage)}</Fragment>
                ))}
                {cell(row.total, true)}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-surface-border">
              <th scope="row" className="px-5 py-2 font-medium text-foreground">
                Total
              </th>
              {breakdown.columns.map((column) => (
                <Fragment key={column.round}>{cell(column.usage, true)}</Fragment>
              ))}
              {cell(breakdown.total, true)}
            </tr>
          </tfoot>
        </table>
      </div>
      {rounds?.length ? (
        <ul className="divide-y divide-surface-border border-t border-surface-border">
          {rounds.map((entry) => (
            <li key={entry.round} className="flex gap-3 px-5 py-1.5 text-xs">
              <span className="shrink-0 font-medium text-foreground">Round {entry.round}</span>
              <span className="min-w-0 text-muted-foreground">{entry.reason}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

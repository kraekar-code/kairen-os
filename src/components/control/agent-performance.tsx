import Link from "next/link";
import { ROLE_INFO, roleNoun } from "@/lib/control-plane/agents/catalog";
import { PERIOD_INFO, type RoleKpis, type RoleKpiTrend, type RoleKpiTrendKey, type UsagePeriod, type UsageReport } from "@/lib/control-plane/ai-usage";
import type { AgentRole } from "@/lib/control-plane/domain/types";
import { groupRecommendations } from "@/lib/control-plane/recommendation-groups";
import type { RecommendationListItem } from "@/lib/control-plane/service";
import { totalTokens } from "@/lib/control-plane/usage";
import { Sparkline } from "./charts";
import { bucketLabel, ChangeBadge, formatSpent, RECOMMENDATION_CATEGORY_LABEL, sparkSeries } from "./control-center";
import { RecommendationExplorationAction } from "./recommendation-exploration";
import { Card, CardHeader, EmptyState } from "./ui";
import { formatTokens, formatUsd } from "./usage";

/**
 * An agent page's Performance tab: what the role spent over the period, how
 * its work holds up (cost per mission, rework, missions merged without
 * correction, its runs' duration and failures when they recorded them), and
 * what Kairen recommends for its seat.
 */

function percent(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

/** "42s", "3m 05s", "1h 12m". */
export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60)
    return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** A KPI's trend with the tooltip of each bucket. */
interface KpiTrendView extends RoleKpiTrend {
  titles: string[];
}

/** A KPI tile; `gauge` (0–1) draws a thin bar under it, `muted` recesses the run tiles, `trend` adds its change badge and sparkline. */
function Kpi({
  label,
  value,
  detail,
  gauge,
  muted,
  trend,
  better,
  period,
}: {
  label: string;
  value: string;
  detail?: string;
  gauge?: number;
  muted?: boolean;
  trend?: KpiTrendView;
  better?: "down" | "up";
  period: UsagePeriod;
}) {
  return (
    <div
      className={`rounded-xl border px-3.5 py-3 ${muted ? "border-transparent bg-surface-alt" : "border-surface-border"}`}
    >
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        {label}
      </dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums text-foreground">
        {value}
      </dd>
      {trend?.change ? (
        <dd>
          <ChangeBadge change={trend.change} period={period} better={better} />
        </dd>
      ) : null}
      {detail ? (
        <dd className="text-[11px] text-muted-foreground">{detail}</dd>
      ) : null}
      {trend ? (
        <dd className="mt-2">
          <Sparkline
            values={trend.values}
            titles={trend.titles}
            label={`${label}, ${PERIOD_INFO[period].label.toLowerCase()}`}
            className="h-8 w-full"
          />
        </dd>
      ) : null}
      {gauge !== undefined ? (
        <dd
          className="mt-2 h-1 overflow-hidden rounded-full bg-accent-soft"
          aria-hidden="true"
        >
          <span
            className="block h-full rounded-full bg-accent"
            style={{
              width: `${Math.round(Math.min(1, Math.max(0, gauge)) * 100)}%`,
            }}
          />
        </dd>
      ) : null}
    </div>
  );
}

/** Where the seat's agent, model and effort are set: the seat editor on the role's own page. */
export function seatSettingsHref(role: AgentRole): string {
  return `/agents/${role}#seat`;
}

/**
 * The role's active recommendations, one entry per improvement: what to do,
 * the missions it was seen on, the "Start exploration" action (never a
 * mission) and a link to tune the seat.
 */
function RoleRecommendations({
  role,
  recommendations,
}: {
  role: AgentRole;
  recommendations?: readonly RecommendationListItem[];
}) {
  const label = ROLE_INFO[role].label;
  if (!recommendations)
    return (
      <EmptyState title="Unavailable">
        The recommendations could not be read.
      </EmptyState>
    );
  if (recommendations.length === 0)
    return (
      <EmptyState title="No recommendations">
        Kairen has no active recommendation for the {label} from the merged
        missions.
      </EmptyState>
    );
  return (
    <ul className="divide-y divide-surface-border" data-field="recommendations">
      {groupRecommendations(recommendations).map((group) => (
        <li key={group.key} className="px-4 py-3.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded-full bg-surface-alt px-2 py-px text-[11px] font-medium text-muted-foreground">
              {RECOMMENDATION_CATEGORY_LABEL[group.category]}
            </span>
            <span className="text-[11px] tabular-nums text-muted-foreground">
              {group.missionCount} mission{group.missionCount === 1 ? "" : "s"}
            </span>
          </div>
          <p className="mt-1.5 text-[13px] font-semibold leading-snug text-foreground">
            {group.title}
          </p>
          <p className="mt-1 text-xs leading-5 text-foreground">
            <span className="font-semibold">To do: </span>
            {group.action}
          </p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            {group.lead.rationale}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <RecommendationExplorationAction recommendation={group.lead} />
            <Link
              href={seatSettingsHref(role)}
              className="text-xs font-medium text-accent-strong hover:underline"
              data-field="seat-settings"
            >
              Tune the seat →
            </Link>
          </div>
        </li>
      ))}
    </ul>
  );
}

export interface AgentPerformanceProps {
  role: AgentRole;
  report?: UsageReport;
  kpis?: RoleKpis;
  /** Each KPI's per-bucket series and change (`roleKpiTrends`); absent: tiles without trends. */
  trends?: Record<RoleKpiTrendKey, RoleKpiTrend>;
  period: UsagePeriod;
  /** The role's active recommendations (`roleRecommendations`); absent when they could not be read. */
  recommendations?: readonly RecommendationListItem[];
}

export function AgentPerformance({ role, report, kpis, trends, period, recommendations }: AgentPerformanceProps) {
  const info = ROLE_INFO[role];
  const periodLabel = PERIOD_INFO[period].label.toLowerCase();
  const spark = report ? sparkSeries(report) : undefined;
  const none = "—";
  const trendOf = (
    key: RoleKpiTrendKey,
    format: (value: number) => string,
  ): KpiTrendView | undefined => {
    const trend = trends?.[key];
    if (!trend || !report) return undefined;
    return {
      ...trend,
      titles: trend.values.map(
        (value, index) =>
          `${bucketLabel(report.series[index]?.from ?? "", period)}: ${value === null ? none : format(value)}`,
      ),
    };
  };
  const durationFormat = (ms: number) => formatDuration(ms);
  const turnsFormat = (turns: number) => String(Math.round(turns * 10) / 10);
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader
          title={`Performance · ${PERIOD_INFO[period].label}`}
          description={`Across all projects · missions ${roleNoun(role)} worked on`}
        />
        {report && spark && kpis ? (
          <div className="grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
            <div className="flex flex-col p-5 lg:border-r lg:border-surface-border">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Spent over the period
              </p>
              <p className="mt-1.5 flex flex-wrap items-baseline gap-x-2.5">
                <span className="text-3xl font-semibold tabular-nums tracking-tight text-foreground">
                  {formatSpent(report.total)}
                </span>
                <span className="text-sm font-medium tabular-nums text-muted-foreground">
                  {formatTokens(totalTokens(report.total))} tokens
                </span>
              </p>
              <ChangeBadge change={report.change} period={period} withContext />
              <Sparkline
                values={spark.values}
                titles={spark.titles}
                label={`${info.label}: ${formatSpent(report.total)} · ${formatTokens(totalTokens(report.total))} tokens, ${periodLabel}`}
                className="mt-4 h-[72px] w-full"
              />
              <div
                className="mt-1.5 flex justify-between text-[10px] text-muted-foreground"
                aria-hidden="true"
              >
                <span>Start of period</span>
                <span>Now</span>
              </div>
            </div>
            {
              <dl className="grid content-start gap-3 p-5 sm:grid-cols-2 xl:grid-cols-3">
                <Kpi
                  label="Average cost per mission"
                  value={
                    kpis.averageCostPerMission !== undefined
                      ? formatUsd(kpis.averageCostPerMission)
                      : none
                  }
                  detail={`${kpis.missions} mission${kpis.missions === 1 ? "" : "s"}`}
                  trend={trendOf("averageCostPerMission", formatUsd)}
                  period={period}
                />
                <Kpi
                  label="Rework share"
                  value={
                    kpis.reworkShare !== undefined
                      ? percent(kpis.reworkShare)
                      : none
                  }
                  detail="Spent after a return to development"
                  gauge={kpis.reworkShare}
                  trend={trendOf("reworkShare", percent)}
                  period={period}
                />
                <Kpi
                  label="Merged without correction"
                  value={
                    kpis.mergedWithoutCorrection
                      ? percent(kpis.mergedWithoutCorrection.share)
                      : none
                  }
                  detail={
                    kpis.mergedWithoutCorrection
                      ? `of ${kpis.mergedWithoutCorrection.merged} merged`
                      : "No merged mission yet"
                  }
                  gauge={kpis.mergedWithoutCorrection?.share}
                  trend={trendOf("mergedWithoutCorrection", percent)}
                  better="up"
                  period={period}
                />
                {kpis.averageRunDurationMs !== undefined ? (
                  <Kpi
                    label="Average run duration"
                    value={formatDuration(kpis.averageRunDurationMs)}
                    muted
                    trend={trendOf("averageRunDurationMs", durationFormat)}
                    period={period}
                  />
                ) : null}
                {kpis.averageTurnsPerRun !== undefined ? (
                  <Kpi
                    label="Average turns per run"
                    value={turnsFormat(kpis.averageTurnsPerRun)}
                    muted
                    trend={trendOf("averageTurnsPerRun", turnsFormat)}
                    period={period}
                  />
                ) : null}
                {kpis.permissionDenials !== undefined ? (
                  <Kpi
                    label="Permission denials"
                    value={String(kpis.permissionDenials)}
                    muted
                    trend={trendOf("permissionDenials", String)}
                    period={period}
                  />
                ) : null}
                {kpis.runFailureRate ? (
                  <Kpi
                    label="Run failure rate"
                    value={percent(kpis.runFailureRate.rate)}
                    detail={`of ${kpis.runFailureRate.runs} run${kpis.runFailureRate.runs === 1 ? "" : "s"}`}
                    gauge={kpis.runFailureRate.rate}
                    muted
                    trend={trendOf("runFailureRate", percent)}
                    period={period}
                  />
                ) : null}
              </dl>
            }
          </div>
        ) : (
          <EmptyState title="Usage unavailable">
            The usage records could not be read.
          </EmptyState>
        )}
      </Card>
      <Card>
        <CardHeader title="Recommendations" description="Drawn from the merged missions" count={recommendations?.length} />
        <RoleRecommendations role={role} recommendations={recommendations} />
      </Card>
    </div>
  );
}

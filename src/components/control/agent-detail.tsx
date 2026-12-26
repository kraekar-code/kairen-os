import Link from "next/link";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { ROLE_INFO, roleNoun, TEAM_ROLES } from "@/lib/control-plane/agents/catalog";
import type { RolePrompt } from "@/lib/control-plane/agents/language-model";
import {
  DEFAULT_USAGE_PERIOD,
  PERIOD_INFO,
  type RoleKpis,
  type RoleKpiTrend,
  type RoleKpiTrendKey,
  type UsagePeriod,
  type UsageReport,
} from "@/lib/control-plane/ai-usage";
import type { AgentRole } from "@/lib/control-plane/domain/types";
import { groupRecommendations } from "@/lib/control-plane/recommendation-groups";
import type { RecommendationListItem } from "@/lib/control-plane/service";
import { totalTokens } from "@/lib/control-plane/usage";
import { Sparkline } from "./charts";
import {
  bucketLabel,
  ChangeBadge,
  formatSpent,
  PeriodSwitch,
  RECOMMENDATION_CATEGORY_LABEL,
  sparkSeries,
} from "./control-center";
import type { ActionState } from "./action-state";
import { RecommendationExplorationAction } from "./recommendation-exploration";
import { RoleAvatar } from "./role-avatar";
import { SeatEditor, type SeatEditorProps } from "./seat-editor";
import { SeatInstructionsEditor } from "./seat-instructions-editor";
import { buttonClass, Card, CardHeader, EmptyState } from "./ui";
import { formatTokens, formatUsd } from "./usage";

/**
 * One role's page (/agents/[role]): its seat, what it spent over the
 * period, and how its work holds up — cost per mission, rework, missions
 * merged without correction, and its runs' duration and failures when
 * they recorded them.
 */

/** The route's role, or a 404 for anything that is not one of the team's roles. */
export function agentRoleParam(value: string): AgentRole {
  const role = TEAM_ROLES.find((candidate) => candidate === value);
  if (!role) notFound();
  return role;
}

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

function PromptText({
  label,
  text,
  kind,
  notice,
}: {
  label: string;
  text: string;
  kind: string;
  /** Shown above the text, e.g. to say the prompt is written from a made-up mission. */
  notice?: ReactNode;
}) {
  return (
    <details
      className="group mt-2 rounded-xl border border-surface-border bg-surface"
      data-field="prompt"
    >
      <summary className="flex cursor-pointer items-center gap-2.5 px-3.5 py-2.5 text-[13px] font-medium text-foreground">
        {label}
        <em className="ml-auto text-[11px] font-normal not-italic text-muted-foreground">
          {kind}
        </em>
      </summary>
      {notice ? (
        <p
          role="note"
          className="mx-3.5 mb-2 rounded-lg bg-info-soft px-2.5 py-2 text-[11.5px] leading-snug text-info-strong"
        >
          {notice}
        </p>
      ) : null}
      <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words border-t border-surface-border px-3.5 py-3 font-mono text-[12px] leading-5 text-muted-foreground">
        {text}
      </pre>
    </details>
  );
}

const SECTION_TITLE =
  "flex items-center gap-2.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground after:h-px after:flex-1 after:bg-surface-border after:content-['']";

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

/** The seat's instructions editor, when the seat takes instructions. */
export interface SeatInstructionsProps {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  instructions?: string;
  revision: number;
}

export function AgentDetail({
  role,
  modelLine,
  report,
  kpis,
  trends,
  period,
  prompts = [],
  taskPreview,
  seatEditor,
  seatInstructions,
  communicationHref,
  veqiHref,
  recommendations,
}: {
  role: AgentRole;
  modelLine?: string;
  report?: UsageReport;
  kpis?: RoleKpis;
  /** Each KPI's per-bucket series and change (`roleKpiTrends`); absent: tiles without trends. */
  trends?: Record<RoleKpiTrendKey, RoleKpiTrend>;
  period: UsagePeriod;
  /** The role's system prompts, read-only (`rolePrompts`). */
  prompts?: readonly RolePrompt[];
  /** The Developer's task, written from a sample mission. */
  taskPreview?: string;
  /** The seat's agent, model and effort editor; absent: none. */
  seatEditor?: Omit<SeatEditorProps, "role">;
  /** Absent: no editor (no seat, Merge, the rules-mode Coordinator). */
  seatInstructions?: SeatInstructionsProps;
  /** Veqi's personality editor: his page only (`/agents/assistant`); absent on every other agent's. */
  /** The link to Veqi's Communication settings: his page only, and only while `ren-multi-channel` is on; absent: no link. */
  communicationHref?: string;
  /** Veqi's settings (/veqi), on Veqi's agent page. */
  veqiHref?: string;
  /** The role's active recommendations (`roleRecommendations`); absent when they could not be read. */
  recommendations?: readonly RecommendationListItem[];
}) {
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
      <header>
        <nav
          aria-label="Breadcrumb"
          className="flex gap-1.5 text-xs text-muted-foreground"
        >
          <Link
            href="/agents"
            className="font-medium text-accent-strong hover:underline"
          >
            Agents
          </Link>
          <span aria-hidden="true">/</span>
          <span>{info.firstName}</span>
        </nav>
        <div className="mt-2.5 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between lg:gap-5">
          <div className="flex items-center gap-4">
            <RoleAvatar
              role={role}
              size={64}
              className="h-16 w-16 shrink-0 rounded-full"
            />
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold leading-tight tracking-tight text-foreground">
                {info.firstName}
              </h1>
              <p className="mt-0.5 text-[13px] text-muted-foreground">
                {info.firstName !== info.label ? `${info.label} · ` : null}
                {info.tagline}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span
                  className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-surface-border-strong bg-surface-alt px-2.5 py-0.5 text-xs font-medium text-foreground"
                  title={modelLine ?? "Not seated"}
                  data-field="seat"
                >
                  <span
                    className={`h-[7px] w-[7px] shrink-0 rounded-full ${modelLine ? "bg-success" : "bg-muted"}`}
                    aria-hidden="true"
                  />
                  <span className="truncate">{modelLine ?? "Not seated"}</span>
                </span>
              </div>
              <p className="mt-2 max-w-xl text-xs leading-5 text-muted-foreground">
                {info.description}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <PeriodSwitch
              period={period}
              href={(option) =>
                option === DEFAULT_USAGE_PERIOD
                  ? `/agents/${role}`
                  : `/agents/${role}?period=${option}`
              }
            />
            {role === "product_owner" ? (
              <Link
                href="/friction"
                className={buttonClass("secondary", "sm")}
                data-field="friction-review"
              >
                Friction review
              </Link>
            ) : null}
            <Link
              href={seatSettingsHref(role)}
              className={buttonClass("secondary", "sm")}
            >
              Edit the seat
            </Link>
            {communicationHref ? (
              <Link href={communicationHref} className={buttonClass("secondary", "sm")} data-field="communication-settings-link">
                Communication settings
              </Link>
            ) : null}
            {veqiHref ? (
              <Link href={veqiHref} className={buttonClass("secondary", "sm")} data-field="veqi-settings-link">
                Veqi: personality, instructions, memory
              </Link>
            ) : null}
          </div>
        </div>
      </header>

      <h2 className={SECTION_TITLE}>Measures</h2>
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

      <h2 className={SECTION_TITLE}>Settings</h2>
      <div
        className={`grid items-start gap-5 ${seatEditor || seatInstructions ? "lg:grid-cols-3" : ""}`}
      >
        {seatEditor || seatInstructions ? (
          <Card id="seat" className="lg:col-span-2">
            <CardHeader
              title="Seat and instructions"
              description={`The agent, model and effort ${roleNoun(role)} runs on, and your guidance for it, in every project`}
            />
            {seatEditor ? <SeatEditor role={role} {...seatEditor} /> : null}
            {seatInstructions ? (
              <SeatInstructionsEditor
                action={seatInstructions.action}
                instructions={seatInstructions.instructions}
                revision={seatInstructions.revision}
              />
            ) : role === "assistant" && veqiHref ? (
              <p className="border-t border-surface-border px-5 py-4 text-xs leading-5 text-muted-foreground" data-field="veqi-profile-note">
                Veqi&apos;s personality and instructions are its own, the same in
                Kairen, your browser and your messages: set them on{" "}
                <Link href={veqiHref} className="font-medium text-accent-strong underline-offset-2 hover:underline">
                  Veqi&apos;s page
                </Link>
                .
              </p>
            ) : (
              <p className="border-t border-surface-border px-5 py-4 text-xs leading-5 text-muted-foreground">
                This seat takes no instructions: {roleNoun(role)} follows
                Kairen&apos;s rules and prompts alone.
              </p>
            )}
          </Card>
        ) : null}
        <Card>
          <CardHeader
            title="Recommendations"
            description="Drawn from the merged missions"
            count={recommendations?.length}
          />
          <RoleRecommendations role={role} recommendations={recommendations} />
        </Card>
      </div>

      <h2 className={SECTION_TITLE}>Reference</h2>
      <section className="rounded-2xl border border-surface-border bg-surface-alt px-5 py-4">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4">
          <h3 className="flex items-center gap-2 text-[13px] font-semibold text-muted-foreground">
            Kairen&apos;s prompts · read-only
            <span className="rounded-full bg-surface px-1.5 py-px text-[11px] font-semibold">
              {prompts.length + (taskPreview ? 1 : 0)}
            </span>
          </h3>
          <p className="text-[11px] text-muted-foreground">
            What Kairen tells {roleNoun(role)}. Not editable: your instructions
            are added to them.
          </p>
        </div>
        {prompts.length || taskPreview ? (
          <div>
            {prompts.map((prompt) => (
              <PromptText
                key={prompt.label}
                label={prompt.label}
                text={prompt.text}
                kind="System prompt"
              />
            ))}
            {taskPreview ? (
              <PromptText
                label="Task template (preview with a sample mission)"
                text={taskPreview}
                kind="Task"
                notice={
                  <>
                    <span className="font-semibold">Example: a made-up mission.</span>{" "}
                    This text is never sent. For a real mission, the{" "}
                    {info.label} receives its title, specification and branch,
                    followed by your instructions for this seat.
                  </>
                }
              />
            ) : null}
          </div>
        ) : (
          <EmptyState title="No prompt">
            {roleNoun(role)} decides by Kairen&apos;s rules and sends no prompt
            to a model.
          </EmptyState>
        )}
      </section>
    </div>
  );
}

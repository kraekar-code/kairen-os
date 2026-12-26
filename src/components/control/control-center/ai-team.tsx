import Link from "next/link";
import { ROLE_INFO } from "@/lib/control-plane/agents/catalog";
import { PERIOD_INFO, type UsagePeriod, type UsageReport } from "@/lib/control-plane/ai-usage";
import type { RosterEntry } from "@/lib/control-plane/control-center";
import type { AgentRole } from "@/lib/control-plane/domain/types";
import { totalTokens } from "@/lib/control-plane/usage";
import { Sparkline } from "../charts";
import { CARD_AVATAR_SIZE, RoleAvatar } from "../role-avatar";
import { Card, CardHeader, cx, EmptyState, WorkingDot } from "../ui";
import { formatTokens } from "../usage";
import { ChangeBadge, sparkSeries } from "./projects";
import { formatSpent } from "./shared";

/** The AI team. */

/** One line of what a role is doing: the activity, its mission and the project. */
function RosterWorkLine({ work }: { work: RosterEntry["work"][number] }) {
  const activity = work.external ? `On GitHub — ${work.activity}` : work.activity;
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-foreground">
      <WorkingDot />
      <span className="truncate" title={`${activity}${work.missionNumber ? ` · #${work.missionNumber}` : ""} · ${work.projectName}`}>
        {activity}
        {work.missionNumber ? (
          <>
            {" · "}
            <Link href={`/projects/${work.projectSlug}/missions/${work.missionNumber}`} className="relative z-10 font-medium hover:underline">
              #{work.missionNumber}
            </Link>
          </>
        ) : null}
        <span className="text-muted-foreground"> · {work.projectName}</span>
      </span>
    </p>
  );
}

function RosterStatus({ working }: { working: boolean }) {
  return <span className={cx("shrink-0 rounded-full px-1.5 py-px text-[10px] font-semibold", working ? "bg-success-soft text-success-strong" : "bg-surface-alt text-muted-foreground")}>{working ? "Active" : "Idle"}</span>;
}

/**
 * A role card's footer: the role's own usage over the period as the same
 * micro timeline ProjectCard draws, its change against the period before on
 * the right. Always the sparkline's height, whatever the state.
 */
function RoleUsageTimeline({ label, report, period, unavailable }: { label: string; report?: UsageReport; period: UsagePeriod; unavailable: boolean }) {
  if (unavailable) {
    return (
      <div className="flex h-8 items-center text-[11px] text-muted-foreground">
        <span>Usage unavailable</span>
      </div>
    );
  }
  const empty = !report || (report.total.calls === 0 && totalTokens(report.total) === 0);
  const { ms, bucketMs } = PERIOD_INFO[period];
  const spark = report ? sparkSeries(report) : { values: Array.from({ length: Math.round(ms / bucketMs) }, () => 0), titles: [] };
  const summary =
    empty || !report
    ? `${label}: no usage yet, ${PERIOD_INFO[period].label.toLowerCase()}`
    : `${label}: ${formatSpent(report.total)} · ${formatTokens(totalTokens(report.total))} tokens, ${PERIOD_INFO[period].label.toLowerCase()}${report.change ? ` (${report.change.ratio > 0 ? "+" : ""}${Math.round(report.change.ratio * 100)}% vs previous ${PERIOD_INFO[period].short})` : ""}`;
  return (
    <div className="flex items-end justify-between gap-3" title={summary}>
      <div className={cx("relative min-w-0 flex-1", empty && "opacity-60")}>
        <Sparkline values={spark.values} titles={spark.titles} label={summary} className="h-8 w-full" />
        {empty ? <span className="absolute inset-x-0 top-0 text-[11px] text-muted-foreground">No usage yet</span> : null}
      </div>
      {empty ? null : <ChangeBadge change={report?.change} period={period} />}
    </div>
  );
}

/**
 * The whole team as cards, each role behind its portrait: its one seat's
 * model, everything it works on, and its own usage over the period.
 * `modelLines` holds each seated role's line (`seatModelLabel`); `reports`
 * each role's usage report, absent when usage could not be loaded. A card
 * opens its role's page through a stretched link on its name, so its
 * mission links stay beside it, clickable above it, never nested.
 */
export function AgentCards({ roster, modelLines, reports, period }: { roster: RosterEntry[]; modelLines: Map<AgentRole, string>; reports?: Map<AgentRole, UsageReport>; period: UsagePeriod }) {
  if (roster.length === 0) return <EmptyState title="No agents yet">Create a project: its AI team appears here.</EmptyState>;
  return (
    <ul className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      {roster.map((entry) => {
        const modelLine = modelLines.get(entry.role);
        const working = entry.work.length > 0;
        return (
          <li key={entry.role} className={cx("relative flex overflow-hidden rounded-xl border bg-surface transition hover:shadow-sm", working ? "border-accent ring-1 ring-accent" : "border-surface-border")}>
            <RoleAvatar role={entry.role} size={CARD_AVATAR_SIZE} className="self-start" list />
            <div className="flex min-w-0 flex-1 flex-col gap-2 p-4">
              <div>
                <p className="flex items-center justify-between gap-2">
                  <Link href={`/agents/${entry.role}`} className="truncate text-sm font-semibold text-foreground after:absolute after:inset-0 after:content-['']">
                    {ROLE_INFO[entry.role].firstName}
                  </Link>
                  <RosterStatus working={working} />
                </p>
                {ROLE_INFO[entry.role].firstName !== entry.label ? <p className="truncate text-xs font-medium text-foreground/80">{entry.label}</p> : null}
                <p className="truncate text-xs text-muted-foreground" title={modelLine ?? "Not seated"}>
                  {modelLine ?? "Not seated"}
                </p>
                <p className="text-xs text-muted-foreground">{ROLE_INFO[entry.role].tagline}</p>
              </div>
              <div className="space-y-1">{working ? entry.work.map((work) => <RosterWorkLine key={`${work.projectSlug}:${work.missionId}`} work={work} />) : <p className="text-xs text-muted">Waiting for work</p>}</div>
              <div className="mt-auto border-t border-surface-border pt-2">
                <RoleUsageTimeline label={entry.label} report={reports?.get(entry.role)} period={period} unavailable={!reports} />
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

export function rosterCounts(roster: RosterEntry[]): { working: number; idle: number } {
  const working = roster.filter((entry) => entry.work.length > 0).length;
  return { working, idle: roster.length - working };
}

/** Every role of the team in pipeline order, those no project seats or works for (an empty Business Coach seat) included. */
export function teamRoster(roster: readonly RosterEntry[], roles: readonly AgentRole[]): RosterEntry[] {
  return roles.map((role) => roster.find((entry) => entry.role === role) ?? { role, label: ROLE_INFO[role].label, agents: [], work: [] });
}

/**
 * The Agents screen's team: one card per role, nothing else. A seat's agent,
 * model and effort are edited on its role's page, which each card opens.
 */
export function AgentsTeam({ roster, modelLines, reports, period }: { roster: RosterEntry[]; modelLines: Map<AgentRole, string>; reports?: Map<AgentRole, UsageReport>; period: UsagePeriod }) {
  const counts = rosterCounts(roster);
  return (
    <Card>
      <CardHeader title="Team" description={roster.length ? `${counts.working} working · ${counts.idle} idle · usage: ${PERIOD_INFO[period].label.toLowerCase()}` : undefined} />
      <AgentCards roster={roster} modelLines={modelLines} reports={reports} period={period} />
    </Card>
  );
}

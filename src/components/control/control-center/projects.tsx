import Link from "next/link";
import { type ReactNode, useId } from "react";
import { PERIOD_INFO, USAGE_PERIODS, type UsageChange, type UsagePeriod, type UsageReport } from "@/lib/control-plane/ai-usage";
import { PROJECT_VIEWS, type ProjectListView } from "@/lib/control-plane/control-center";
import type { DashboardProject } from "@/lib/control-plane/service";
import { totalTokens } from "@/lib/control-plane/usage";
import type { ProjectHealth } from "@/lib/control-plane/views";
import { Sparkline } from "../charts";
import { FilledImage } from "../filled-image";
import { ArchivedBadge, cx, relativeTime } from "../ui";
import { formatTokens } from "../usage";
import { bucketLabel, formatSpent, hasCost } from "./shared";

/** Project cards and their period. */

// ----- the period, and change against the one before ----------------------------------------

/** 24h · 7d · 30d, as links: the period scopes every usage figure below it. */
export function PeriodSwitch({ period, href }: { period: UsagePeriod; href: (period: UsagePeriod) => string }) {
  return (
    <nav aria-label="Usage period" className="inline-flex rounded-lg border border-surface-border bg-surface-alt/60 p-0.5">
      {USAGE_PERIODS.map((option) => (
        <Link
          key={option}
          href={href(option)}
          scroll={false}
          aria-current={option === period ? "true" : undefined}
          className={cx("rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors", option === period ? "bg-surface-elevated text-foreground shadow-sm dark:ring-1 dark:ring-surface-border-strong" : "text-muted-foreground hover:text-foreground")}
        >
          {option}
        </Link>
      ))}
    </nav>
  );
}

/** Active · Archived, each with its count: the filter above a project list. Reflected in the URL, so refresh and back navigation keep it. */
export function ProjectViewSwitch({ view, counts, href }: { view: ProjectListView; counts: { active: number; archived: number }; href: (view: ProjectListView) => string }) {
  return (
    <nav aria-label="Project filter" className="inline-flex rounded-lg border border-surface-border bg-surface-alt/60 p-0.5">
      {PROJECT_VIEWS.map((option) => (
        <Link
          key={option}
          href={href(option)}
          scroll={false}
          aria-current={option === view ? "true" : undefined}
          className={cx("rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors", option === view ? "bg-surface-elevated text-foreground shadow-sm dark:ring-1 dark:ring-surface-border-strong" : "text-muted-foreground hover:text-foreground")}
        >
          {option} <span className="tabular-nums">{counts[option]}</span>
        </Link>
      ))}
    </nav>
  );
}

/** "↓ 12%": down reads green, up red, against the period before. */
export function ChangeBadge({ change, period, withContext = false, better = "down" }: { change?: UsageChange; period: UsagePeriod; withContext?: boolean; /** Which way is good news: a cost going down, a share merged clean going up. */ better?: "down" | "up" }) {
  if (!change) return null;
  const percent = Math.round(change.ratio * 100);
  const context = `vs previous ${PERIOD_INFO[period].short}${change.basis === "tokens" ? " (tokens)" : ""}`;
  const direction = percent === 0 ? "flat" : percent < 0 ? "down" : "up";
  return (
    <span className={cx("inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-medium tabular-nums", direction === "flat" ? "text-muted-foreground" : direction === better ? "text-success-strong" : "text-danger-strong")} title={`${percent > 0 ? "+" : ""}${percent}% ${context}`}>
      <span aria-hidden="true">{direction === "down" ? "↓" : direction === "up" ? "↑" : "→"}</span>
      <span className="sr-only">{direction === "down" ? "down" : direction === "up" ? "up" : "unchanged"}</span>
      {Math.abs(percent)}%{withContext ? <span className="font-normal text-muted-foreground"> {context}</span> : null}
    </span>
  );
}

export function sparkSeries(report: UsageReport): { values: number[]; titles: string[] } {
  const byCost = hasCost(report.total);
  return {
    values: report.series.map((point) => (byCost ? (point.usage.costUsd ?? 0) : totalTokens(point.usage))),
    titles: report.series.map((point) => `${bucketLabel(point.from, report.period)}: ${formatSpent(point.usage)} · ${formatTokens(totalTokens(point.usage))} tokens`),
  };
}

// ----- projects -----------------------------------------------------------------------------

/** A stable pick from a name, so a project keeps the same color and banner wherever it appears. */
function nameSeed(name: string, modulo: number): number {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % modulo;
}

// Decorative hues with no semantic token: each pairs a tint with its text color in both themes.
const AVATAR_STYLES = [
  "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-200",
  "bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-200",
  "bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-200",
  "bg-cyan-50 text-cyan-800 dark:bg-cyan-950 dark:text-cyan-200",
  "bg-fuchsia-50 text-fuchsia-700 dark:bg-fuchsia-950 dark:text-fuchsia-200",
  "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200",
];

/** A project's initial on its own color, the same wherever the project appears; its uploaded favicon (`imageUrl`) instead when it has one. */
export function ProjectAvatar({ name, size = "md", imageUrl }: { name: string; size?: "sm" | "md"; imageUrl?: string }) {
  if (imageUrl) {
    return <FilledImage src={imageUrl} alt="" className={cx("rounded-lg", size === "sm" ? "h-6 w-6" : "h-9 w-9")} />;
  }
  return (
    <span className={cx("flex shrink-0 items-center justify-center rounded-lg font-bold", AVATAR_STYLES[nameSeed(name, AVATAR_STYLES.length)], size === "sm" ? "h-6 w-6 text-[11px]" : "h-9 w-9 text-sm")} aria-hidden="true">
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

/** One hue family for a project's banner: a sky, and the two mountain tones drawn over it. */
const BANNER_PALETTES = [
  { sky: ["#5b8def", "#1d3f9e"], near: "#16265c", far: "#3457b8" },
  { sky: ["#9b7ce8", "#4a2f9e"], near: "#2c1a5e", far: "#6c4bc4" },
  { sky: ["#5da0e8", "#1c4f8f"], near: "#0f2a4d", far: "#2f76b8" },
  { sky: ["#38b6b0", "#0e6b6e"], near: "#0a3d3f", far: "#1f9490" },
  { sky: ["#e07ab8", "#8c2e88"], near: "#4a1650", far: "#b4499e" },
  { sky: ["#64748b", "#1e293b"], near: "#0f172a", far: "#334155" },
] as const;

/** A small, generated landscape so every project card carries imagery, not just an initial. Purely decorative. */
export function ProjectBanner({ name }: { name: string }) {
  const palette = BANNER_PALETTES[nameSeed(name, BANNER_PALETTES.length)];
  const gradientId = `banner-sky-${useId()}`;
  const shadeId = `banner-shade-${useId()}`;
  return (
    <svg viewBox="0 0 400 110" preserveAspectRatio="xMidYMid slice" className="h-24 w-full" aria-hidden="true">
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={palette.sky[0]} />
          <stop offset="1" stopColor={palette.sky[1]} />
        </linearGradient>
        {/* Darkens the banner's bottom so the title overlapping it from below stays legible. */}
        <linearGradient id={shadeId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#000000" stopOpacity="0" />
          <stop offset="1" stopColor="#000000" stopOpacity="0.8" />
        </linearGradient>
      </defs>
      <rect width="400" height="110" fill={`url(#${gradientId})`} />
      <circle cx="80" cy="34" r="20" fill="#ffffff" opacity="0.25" />
      <path d="M0 90 L70 45 L120 75 L170 30 L230 80 L290 50 L340 78 L400 55 L400 110 L0 110 Z" fill={palette.far} opacity="0.75" />
      <path d="M0 110 L50 70 L110 100 L160 60 L220 105 L270 72 L330 108 L400 80 L400 110 Z" fill={palette.near} />
      <rect x="0" y="50" width="400" height="60" fill={`url(#${shadeId})`} />
    </svg>
  );
}

const HEALTH_PILL: Record<ProjectHealth, { label: string; style: string; dot: string }> = {
  attention: { label: "Needs you", style: "bg-warning-soft text-warning-strong", dot: "bg-warning" },
  blocked: { label: "Blocked", style: "bg-danger-soft text-danger-strong", dot: "bg-danger" },
  working: { label: "In progress", style: "bg-accent-soft text-accent-strong", dot: "bg-accent" },
  idle: { label: "Idle", style: "bg-surface-alt text-muted-foreground", dot: "bg-muted/60" },
};

export function HealthPill({ health }: { health: ProjectHealth }) {
  const pill = HEALTH_PILL[health];
  return (
    <span className={cx("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium", pill.style)}>
      <span className={cx("h-1.5 w-1.5 rounded-full", pill.dot)} aria-hidden="true" />
      {pill.label}
    </span>
  );
}

/**
 * A project's mini control center: health, who works, what moves, what it
 * spends. Opens the project. `action` renders below the card, outside the
 * link, so it can carry its own button (e.g. Unarchive) without nesting
 * interactive controls inside the anchor.
 */
export function ProjectCard({ card, report, action }: { card: DashboardProject; report: UsageReport; action?: ReactNode }) {
  const { project, summary } = card;
  const archived = project.status === "archived";
  const spark = sparkSeries(report);
  return (
    <div
      className={cx(
        "group flex min-w-0 flex-col overflow-hidden rounded-2xl border border-surface-border bg-surface transition hover:border-surface-border-strong hover:shadow-sm",
        archived && "opacity-75 saturate-50",
      )}
    >
      <Link href={`/projects/${project.slug}`} className="contents">
        <div className="relative">
          <ProjectBanner name={project.name} />
          {/* Anchored to the banner itself (not the avatar row below) so the title always sits over the darkened shade, whatever the avatar's height. */}
          <p className="absolute bottom-3 left-16 right-4 truncate text-[15px] font-semibold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)] group-hover:text-accent-soft dark:group-hover:text-accent-strong">
            {project.name}
          </p>
        </div>
        <div className="flex min-w-0 flex-1 flex-col p-4 pt-3">
          <span className="-mt-9 inline-block w-fit rounded-lg ring-4 ring-surface">
            <ProjectAvatar name={project.name} imageUrl={project.faviconUrl} />
          </span>
          <div className="mt-1.5">
            <p className="line-clamp-2 text-xs text-muted-foreground" title={project.description || undefined}>
              {project.description || "No description"}
            </p>
          </div>

          <div className="mt-2">
            <HealthPill health={summary.health} />
          </div>

          <dl className="mt-3 grid grid-cols-3 border-y border-surface-border py-2 text-center">
            <div>
              <dt className="text-[10px] font-medium uppercase text-muted-foreground">Active</dt>
              <dd className="text-sm font-semibold tabular-nums">{summary.active}</dd>
            </div>
            <div>
              <dt className="whitespace-nowrap text-[10px] font-medium uppercase text-muted-foreground">To merge</dt>
              <dd className="text-sm font-semibold tabular-nums">{summary.readyToMerge}</dd>
            </div>
            <div>
              <dt className="whitespace-nowrap text-[10px] font-medium uppercase text-muted-foreground">Next release</dt>
              <dd className="text-sm font-semibold tabular-nums">{summary.nextRelease ? `v${summary.nextRelease.version}` : "—"}</dd>
            </div>
          </dl>

          <div className="mt-3">
            <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">AI usage · {PERIOD_INFO[report.period].short}</p>
            <div className="mt-1 flex items-end justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold tabular-nums text-foreground">{formatTokens(totalTokens(report.total))} tokens</p>
                <p className="flex flex-wrap items-center gap-x-2 text-xs tabular-nums text-muted-foreground">
                  <span className="font-medium text-foreground">{formatSpent(report.total)}</span>
                  <ChangeBadge change={report.change} period={report.period} />
                </p>
              </div>
              <Sparkline values={spark.values} titles={spark.titles} label={`${project.name}: AI usage over ${PERIOD_INFO[report.period].label.toLowerCase()}`} className="h-8 w-24 shrink-0" />
            </div>
          </div>
          {archived ? (
            <p className="mt-2 flex items-center gap-1.5">
              <ArchivedBadge />
              {project.archivedAt ? <span className="text-[11px] text-muted-foreground">Archived {relativeTime(project.archivedAt)}</span> : null}
            </p>
          ) : project.status !== "active" ? (
            <p className="mt-2 text-[11px] font-medium uppercase tracking-wide text-warning-strong">{project.status}</p>
          ) : null}
        </div>
      </Link>
      {action ? <div className="border-t border-surface-border px-4 py-2.5">{action}</div> : null}
    </div>
  );
}

import Link from "next/link";
import type { ReactNode } from "react";
import type { AIUsageRecord, UsageReport } from "@/lib/control-plane/ai-usage";
import { WORKFLOW_COLUMNS, type WorkflowColumn, type WorkflowItem } from "@/lib/control-plane/control-center";
import type { TokenUsage } from "@/lib/control-plane/domain/types";
import type { DashboardProject } from "@/lib/control-plane/service";
import { sumUsage } from "@/lib/control-plane/usage";
import { MeterBar } from "./charts";
import { ChangeBadge, formatSpent, MODE_LABEL, MODE_TITLE, ProjectBanner, ViewAllLink } from "./control-center";
import { ProjectMark } from "./project-mark";
import { projectMarkSrc } from "./project-mark-src";
import { Card, CardHeader, cx, EmptyState, relativeTime, StatusBadge, WorkingDot } from "./ui";

/**
 * The main dashboard, the "usine à missions" (Mission #285): four figures,
 * the AI Factory (every mission in motion, one row each, behind its
 * project's mark) and the projects. Nothing else.
 */

/** How many missions one page of the AI Factory shows. */
export const FACTORY_PAGE_SIZE = 5;

/** The project a factory row needs: its name, where its Overview is and its mark. */
export interface FactoryProject {
  name: string;
  slug: string;
  markSrc?: string;
}

/** A mission in motion, and how far along the pipeline its stage is. */
export interface FactoryEntry {
  item: WorkflowItem;
  /** 1 for the first stage after the inbox, up to `stages`. */
  stage: number;
  stages: number;
}

/** The missions in motion (past the inbox), those an agent works on now first, then the most recently moved. */
export function factoryEntries(columns: readonly WorkflowColumn[]): FactoryEntry[] {
  const moving = WORKFLOW_COLUMNS.filter((column) => column.id !== "inbox").map((column) => column.id);
  return columns
    .flatMap((column) => {
      const index = moving.indexOf(column.id);
      return index < 0 ? [] : column.items.map((item) => ({ item, stage: index + 1, stages: moving.length }));
    })
    .sort((a, b) => Number(b.item.working) - Number(a.item.working) || Date.parse(b.item.updatedAt) - Date.parse(a.item.updatedAt));
}

/** What each mission has cost so far, by mission id. */
export function missionCosts(usage: readonly AIUsageRecord[]): Map<string, TokenUsage> {
  const byMission = new Map<string, TokenUsage[]>();
  for (const record of usage) {
    if (!record.missionId) continue;
    byMission.set(record.missionId, [...(byMission.get(record.missionId) ?? []), record.usage]);
  }
  return new Map([...byMission].map(([id, records]) => [id, sumUsage(records)]));
}

/** The 1-based page asked for in the URL, kept within the pages there are. */
export function factoryPage(param: string | string[] | undefined, total: number): { page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(total / FACTORY_PAGE_SIZE));
  const asked = Number.parseInt(Array.isArray(param) ? (param[0] ?? "") : (param ?? ""), 10);
  return { page: Number.isFinite(asked) ? Math.min(Math.max(asked, 1), pages) : 1, pages };
}

// ----- the figures ---------------------------------------------------------------------------------

function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="h-4.5 w-4.5">
      {children}
    </svg>
  );
}

function StatTile({ icon, tone, value, label, extra }: { icon: ReactNode; tone: string; value: ReactNode; label: string; extra?: ReactNode }) {
  return (
    <li className="flex items-center gap-3 rounded-xl border border-surface-border bg-surface px-4 py-3 shadow-card">
      <span className={cx("inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full", tone)} aria-hidden="true">
        {icon}
      </span>
      <span className="min-w-0">
        <span className="block text-xl font-semibold leading-6 tabular-nums text-foreground">{value}</span>
        <span className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="truncate">{label}</span>
          {extra}
        </span>
      </span>
    </li>
  );
}

/** Active projects, missions running, delivered in 7 days and the AI cost over 7 days. */
export function DashboardStats({ activeProjects, running, delivered, cost }: { activeProjects: number; running: number; delivered: number; cost: UsageReport }) {
  return (
    <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Dashboard figures">
      <StatTile
        tone="bg-surface-alt text-muted-foreground"
        value={activeProjects}
        label="Active projects"
        icon={
          <Glyph>
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
          </Glyph>
        }
      />
      <StatTile
        tone="bg-accent-soft text-accent-strong"
        value={running}
        label="Missions running"
        icon={
          <Glyph>
            <path d="m8 5 11 7-11 7z" />
          </Glyph>
        }
      />
      <StatTile
        tone="bg-success-soft text-success-strong"
        value={delivered}
        label="Delivered (7d)"
        icon={
          <Glyph>
            <path d="m5 12 5 5L20 7" />
          </Glyph>
        }
      />
      <StatTile
        tone="bg-surface-alt text-muted-foreground"
        value={formatSpent(cost.total)}
        label="AI cost (7d)"
        extra={<ChangeBadge change={cost.change} period={cost.period} />}
        icon={
          <Glyph>
            <circle cx="12" cy="12" r="9" />
            <path d="M15 9.5c-.5-1-1.6-1.5-3-1.5-1.7 0-3 .8-3 2s1.3 1.7 3 2 3 .8 3 2-1.3 2-3 2c-1.4 0-2.5-.5-3-1.5M12 6.5v11" />
          </Glyph>
        }
      />
    </ul>
  );
}

// ----- the AI Factory ------------------------------------------------------------------------------

/**
 * One mission in motion: its project's mark (to the project's Overview), its
 * number and title (to the mission), what moves it and when, then its mode,
 * how far along the pipeline it is, its status and its cost so far.
 */
export function FactoryRow({ entry, project, cost, now }: { entry: FactoryEntry; project: FactoryProject; cost?: TokenUsage; now: number }) {
  const { item } = entry;
  const blocked = item.status === "blocked";
  return (
    <li className="relative flex items-center gap-3 rounded-xl bg-surface-alt/60 px-5 py-3 transition-colors hover:bg-surface-alt">
      <Link href={`/projects/${project.slug}`} title={`${project.name} — Overview`} className="relative z-10 shrink-0 rounded-full">
        <ProjectMark name={project.name} src={project.markSrc} />
        <span className="sr-only">{project.name}</span>
      </Link>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">
          <span className="mr-1.5 font-mono text-muted-foreground">#{item.number}</span>
          <Link href={`/projects/${project.slug}/missions/${item.number}`} title={item.note ? `${item.title} — ${item.note}` : item.title} className="after:absolute after:inset-0 after:rounded-xl after:content-['']">
            {item.title}
          </Link>
        </p>
        <p className="truncate text-xs text-muted-foreground">
          {project.name} · <span title={item.updatedAt}>{relativeTime(item.updatedAt, now)}</span> · {blocked ? <span className="font-medium text-danger-strong">Blocked</span> : item.roleLabel}
        </p>
      </div>
      {item.mode ? (
        <span className={cx("hidden shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold md:inline-flex", item.mode === "autopilot" ? "bg-accent-soft text-accent-strong" : "bg-surface text-muted-foreground")} title={MODE_TITLE[item.mode]}>
          {MODE_LABEL[item.mode]}
        </span>
      ) : null}
      <div className="hidden w-32 shrink-0 lg:block">
        <MeterBar fraction={entry.stage / entry.stages} title={`Stage ${entry.stage} of ${entry.stages}`} />
      </div>
      <span className="flex shrink-0 items-center gap-1.5">
        {item.working ? <WorkingDot /> : null}
        <StatusBadge status={item.status} />
      </span>
      <span className="hidden w-14 shrink-0 text-right text-xs tabular-nums text-muted-foreground sm:block" title="AI cost so far">
        {cost && cost.calls > 0 ? formatSpent(cost) : "—"}
      </span>
    </li>
  );
}

function PagerLink({ page, label, disabled, href, children }: { page: number; label: string; disabled: boolean; href: (page: number) => string; children: ReactNode }) {
  const style = "inline-flex h-7 w-7 items-center justify-center rounded-lg border border-surface-border text-sm";
  if (disabled) {
    return (
      <span className={cx(style, "text-muted")} aria-disabled="true" aria-label={label}>
        {children}
      </span>
    );
  }
  return (
    <Link href={href(page)} scroll={false} aria-label={label} className={cx(style, "text-foreground hover:bg-surface-alt")}>
      {children}
    </Link>
  );
}

/** The AI Factory: every mission in motion across the projects, a page at a time, on the ink panel. */
export function AiFactory({ entries, projects, costs, page, pages, now, pageHref, newMissionHref }: { entries: FactoryEntry[]; projects: Map<string, FactoryProject>; costs: Map<string, TokenUsage>; page: number; pages: number; now: number; pageHref: (page: number) => string; newMissionHref: string }) {
  const working = entries.filter((entry) => entry.item.working).length;
  const shown = entries.slice((page - 1) * FACTORY_PAGE_SIZE, page * FACTORY_PAGE_SIZE);
  return (
    <Card className="theme-ink">
      <CardHeader
        title="AI Factory"
        count={entries.length}
        description={working ? `${working} mission${working === 1 ? "" : "s"} being worked on right now` : entries.length ? "No agent at work right now" : "Nothing running right now"}
        action={
          <div className="flex items-center gap-2">
            {pages > 1 ? (
              <nav aria-label="AI Factory pages" className="flex items-center gap-1.5">
                <PagerLink page={page - 1} label="Previous page" disabled={page <= 1} href={pageHref}>
                  ‹
                </PagerLink>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {page} / {pages}
                </span>
                <PagerLink page={page + 1} label="Next page" disabled={page >= pages} href={pageHref}>
                  ›
                </PagerLink>
              </nav>
            ) : null}
            <ViewAllLink href="/workflows" label="View all missions" />
          </div>
        }
      />
      {shown.length === 0 ? (
        <EmptyState title="Nothing running right now">
          <p>No mission is being refined, built, reviewed or merged. Start one and the AI team picks it up.</p>
          <Link href={newMissionHref} className="mt-2 inline-block font-semibold text-accent-strong hover:underline">
            + New mission
          </Link>
        </EmptyState>
      ) : (
        <ul className="space-y-1.5 p-4" aria-label="Missions in motion">
          {shown.map((entry) => {
            const project = projects.get(entry.item.projectSlug) ?? { name: entry.item.projectName, slug: entry.item.projectSlug };
            return <FactoryRow key={entry.item.missionId} entry={entry} project={project} cost={costs.get(entry.item.missionId)} now={now} />;
          })}
        </ul>
      )}
    </Card>
  );
}

/** The AI Factory's rows while the dashboard loads: shaped like the final ones, so nothing jumps. */
export function FactoryRowsSkeleton({ rows = FACTORY_PAGE_SIZE }: { rows?: number }) {
  return (
    <ul className="space-y-1.5 p-4" aria-busy="true" aria-label="Loading missions">
      {Array.from({ length: rows }, (_, index) => (
        <li key={index} className="flex animate-pulse items-center gap-3 rounded-xl bg-surface-alt/60 px-5 py-3">
          <span className="h-8 w-8 shrink-0 rounded-full bg-surface-alt" />
          <span className="min-w-0 flex-1 space-y-2">
            <span className="block h-3.5 w-2/5 rounded bg-surface-alt" />
            <span className="block h-3 w-1/4 rounded bg-surface-alt" />
          </span>
          <span className="hidden h-2 w-32 rounded-full bg-surface-alt lg:block" />
          <span className="h-5 w-20 rounded-full bg-surface-alt" />
        </li>
      ))}
    </ul>
  );
}

// ----- the projects ------------------------------------------------------------------------------

/** A project at a glance: its banner and mark, its name and description, what runs and what is in review. */
export function DashboardProjectCard({ card }: { card: DashboardProject }) {
  const { project, summary, work } = card;
  return (
    <li className="group relative flex min-w-0 flex-col overflow-hidden rounded-2xl border border-surface-border bg-surface shadow-card transition hover:border-surface-border-strong">
      <ProjectBanner name={project.name} />
      <div className="flex min-w-0 flex-1 flex-col px-4 pb-4">
        <span className="-mt-5 w-fit rounded-full ring-4 ring-surface">
          <ProjectMark name={project.name} src={projectMarkSrc(project)} />
        </span>
        <Link href={`/projects/${project.slug}`} className="mt-2 truncate text-sm font-semibold text-foreground after:absolute after:inset-0 after:rounded-2xl after:content-[''] group-hover:underline">
          {project.name}
        </Link>
        <p className="truncate text-xs text-muted-foreground" title={project.description || undefined}>
          {project.description || "No description"}
        </p>
        <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
          {work.length ? <WorkingDot /> : <span className="h-2 w-2 shrink-0 rounded-full bg-muted/50" aria-hidden="true" />}
          <span className="tabular-nums">
            {summary.active} running · {summary.inReview} in review
          </span>
        </p>
        <div className="mt-2">
          <MeterBar fraction={summary.active ? summary.inReview / summary.active : 0} title={`${summary.inReview} of ${summary.active} active missions in review`} />
        </div>
      </div>
    </li>
  );
}

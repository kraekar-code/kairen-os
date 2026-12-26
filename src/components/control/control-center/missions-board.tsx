import Link from "next/link";
import type { ReactNode } from "react";
import { type MissionTiles, STALE_AFTER_HOURS, type WorkflowColumn, type WorkflowItem } from "@/lib/control-plane/control-center";
import type { MissionMode } from "@/lib/control-plane/domain/types";
import { RoleAvatar } from "../role-avatar";
import { cx, EmptyState, ExternalLink, MISSION_STATUS_TONE, relativeTime, STATUS_TONES, StatusBadge, WorkingDot } from "../ui";
import { SplitBadge, SplitParentLink } from "./mission-detail";

/** The missions screen. */

/** Each pipeline column's marker: the dot of its status tone, the one StatusBadge shows. */
const COLUMN_DOT: Record<string, string> = Object.fromEntries(
  (["inbox", "refining", "ready", "in_progress", "review", "ready_to_merge"] as const).map((status) => [status, STATUS_TONES[MISSION_STATUS_TONE[status]].dot]),
);

function Glyph({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={cx("h-4 w-4 shrink-0", className)}>
      {children}
    </svg>
  );
}

function FolderGlyph({ className }: { className?: string }) {
  return (
    <Glyph className={className}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </Glyph>
  );
}

function StackGlyph({ className }: { className?: string }) {
  return (
    <Glyph className={className}>
      <path d="m12 3 9 5-9 5-9-5z" />
      <path d="m3 13 9 5 9-5" />
    </Glyph>
  );
}

/**
 * The missions screen's four tiles: open decisions, blocked missions,
 * missions idle for more than STALE_AFTER_HOURS, and missions shipped in the
 * last week (see `missionTiles`).
 */
export function MissionStats({ tiles: figures, modern = false }: { tiles: MissionTiles; modern?: boolean }) {
  const tiles: Array<{ label: string; value: number; dot: string; tone?: string }> = [
    { label: "Awaiting your decision", value: figures.decisions, dot: "bg-warning", tone: "text-warning-strong" },
    { label: "Blocked", value: figures.blocked, dot: "bg-danger", tone: "text-danger-strong" },
    { label: `No movement for > ${STALE_AFTER_HOURS} h`, value: figures.stale, dot: "bg-muted", tone: "text-warning-strong" },
    { label: "Shipped this week", value: figures.shipped, dot: "bg-success" },
  ];
  return (
    <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Mission totals">
      {tiles.map((tile) => (
        <li key={tile.label} className={cx("flex items-center gap-3 rounded-xl border border-surface-border bg-surface px-4 py-3", modern && "shadow-card")}>
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-alt" aria-hidden="true">
            <span className={cx("h-2.5 w-2.5 rounded-full", tile.dot)} />
          </span>
          <span className="min-w-0">
            <span className={cx("block text-lg font-semibold leading-6 tabular-nums", tile.value > 0 && tile.tone ? tile.tone : "text-foreground")}>{tile.value}</span>
            <span className="block truncate text-xs text-muted-foreground">{tile.label}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * One mission on the missions screen: who moves it next, its status, mode and
 * number, its title in full, what it waits for, then its project and seat,
 * and — below a rule — the split it belongs to and its pull request. The
 * whole card opens the mission through a stretched link; the parent link
 * sits above it, so a click on the parent opens the parent only.
 */
export const MODE_LABEL: Record<MissionMode, string> = { autopilot: "Autopilot", pair: "Pair", guided: "Guided" };

export const MODE_TITLE: Record<MissionMode, string> = {
  autopilot: "The agents take it all the way: Kairen answers their questions, merges it and releases it on its own.",
  pair: "You build it in your own Claude Code session from its GitHub issue; Kairen attaches the pull request and waits for its CI.",
  guided: "Kairen asks you as it goes and follows the project's merge and release policies.",
};

function MissionBoardCard({ item, columnId, now }: { item: WorkflowItem; columnId: string; now: number }) {
  const blocked = item.status === "blocked";
  const href = `/projects/${item.projectSlug}/missions/${item.number}`;
  const parent = item.split?.parent;
  const children = item.split?.children.length ?? 0;
  return (
    <li
      className={cx(
        "relative rounded-xl border bg-surface p-3 transition hover:border-surface-border-strong hover:shadow-sm dark:hover:bg-surface-alt",
        blocked ? "border-danger-border" : item.working ? "border-accent" : "border-surface-border",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <RoleAvatar role={item.role} size={24} className="rounded-md" />
        {item.status !== columnId ? <StatusBadge status={item.status} className="px-1.5 py-px text-[10px]" /> : null}
        {item.mode ? (
          <span className={cx("rounded-full px-1.5 py-px text-[10px] font-semibold", item.mode === "autopilot" ? "bg-accent-soft text-accent-strong" : "bg-surface-alt text-muted-foreground")} title={MODE_TITLE[item.mode]}>
            {MODE_LABEL[item.mode]}
          </span>
        ) : null}
      </div>
      <div className="mt-2 flex min-w-0 items-baseline gap-1.5">
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">#{item.number}</span>
        <Link href={href} title={item.note ? `${item.title} — ${item.note}` : item.title} className="min-w-0 break-words text-sm font-semibold leading-5 text-foreground after:absolute after:inset-0 after:rounded-xl after:content-['']">
          {item.title}
        </Link>
      </div>
      {item.note ? <p className={cx("mt-1 line-clamp-2 text-xs leading-4", blocked ? "text-danger-strong" : "text-muted-foreground")}>{item.note}</p> : null}
      <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
        <span className="flex min-w-0 items-center gap-1 text-accent-strong">
          <FolderGlyph className="h-3.5 w-3.5" />
          <span className="truncate font-medium">{item.projectName}</span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5">
          {item.working ? <WorkingDot /> : <span className={cx("h-2 w-2 shrink-0 rounded-full", blocked ? "bg-danger" : "bg-muted/50")} aria-hidden="true" />}
          <span className={cx("truncate", blocked ? "font-medium text-danger-strong" : item.working ? "font-medium text-foreground" : "text-muted-foreground")}>
            {blocked ? "Blocked" : item.roleLabel}
            {!blocked && item.agentLabel ? <span className="font-normal text-muted-foreground"> · {item.agentLabel}</span> : null}
          </span>
        </span>
      </div>
      <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-surface-border pt-2 text-[11px] text-muted-foreground">
        {parent || children ? (
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            {parent ? (
              <span className="relative z-10 min-w-0">
                <SplitParentLink parent={parent} slug={item.projectSlug} />
              </span>
            ) : null}
            {children ? (
              <span>
                <SplitBadge count={children} />
              </span>
            ) : null}
          </div>
        ) : null}
        <span className="shrink-0" title={`Last updated ${item.updatedAt}`}>
          {relativeTime(item.updatedAt, now)}
        </span>
        {item.pullRequest ? (
          <span className="relative z-10 ml-auto shrink-0 font-mono">
            <ExternalLink href={item.pullRequest.url}>PR #{item.pullRequest.number}</ExternalLink>
          </span>
        ) : null}
      </div>
    </li>
  );
}

/**
 * The missions screen's board: one bordered column per stage with its marker
 * and count, a card per mission in the order the board was given, and a
 * dashed placeholder where a stage is empty. No mission at all: one empty
 * state across the board instead of six empty columns.
 */
export function MissionsBoard({ columns, now, modern = false }: { columns: WorkflowColumn[]; now: number; modern?: boolean }) {
  if (columns.every((column) => column.items.length === 0)) {
    if (!modern) {
      return (
        <div className="p-4">
          <div className="flex flex-col items-center rounded-xl border border-dashed border-surface-border-strong px-5 py-12 text-center">
            <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-surface-alt text-muted-foreground">
              <StackGlyph className="h-5 w-5" />
            </span>
            <p className="mt-3 text-sm font-semibold text-foreground">No missions in the pipeline</p>
            <p className="mt-1 max-w-md text-xs leading-5 text-muted-foreground">Missions appear here as soon as one of your projects has one to refine, build, review or merge.</p>
          </div>
        </div>
      );
    }
    return <EmptyState title="No missions in the pipeline">Missions appear here as soon as one of your projects has one to refine, build, review or merge.</EmptyState>;
  }
  return (
    <div className="overflow-x-auto">
      <div className="flex gap-3 p-4">
        {columns.map((column) =>
          column.items.length === 0 ? (
            <section key={column.id} aria-label={column.label} data-collapsed="true" className="flex w-10 shrink-0 flex-col items-center gap-2 rounded-xl border border-surface-border bg-surface-alt/50 px-1 py-3">
              <span className={cx("h-2.5 w-2.5 shrink-0 rounded-full", COLUMN_DOT[column.id] ?? "bg-muted")} aria-hidden="true" />
              <span className="rounded-md bg-surface px-1.5 py-px text-[11px] font-semibold tabular-nums text-muted-foreground">0</span>
              <h3 className="text-xs font-semibold text-muted-foreground [writing-mode:vertical-rl]">{column.label}</h3>
            </section>
          ) : (
            <section key={column.id} aria-label={column.label} className="flex min-w-[170px] flex-1 basis-0 flex-col rounded-xl border border-surface-border bg-surface-alt/50 p-2">
              <div className="flex items-center gap-2 px-1.5 pb-2 pt-1">
                <span className={cx("h-2.5 w-2.5 shrink-0 rounded-full", COLUMN_DOT[column.id] ?? "bg-muted")} aria-hidden="true" />
                <h3 className="min-w-0 truncate text-sm font-semibold text-foreground">{column.label}</h3>
                <span className="ml-auto rounded-md bg-surface px-1.5 py-px text-[11px] font-semibold tabular-nums text-muted-foreground">{column.items.length}</span>
              </div>
              <ul className="space-y-2">
                {column.items.map((item) => (
                  <MissionBoardCard key={item.missionId} item={item} columnId={column.id} now={now} />
                ))}
              </ul>
            </section>
          ),
        )}
      </div>
    </div>
  );
}

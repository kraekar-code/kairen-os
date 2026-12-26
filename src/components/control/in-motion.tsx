"use client";

import Link from "next/link";
import { useState } from "react";
import type { InMotion as InMotionModel, InMotionKind, InMotionRow, InMotionWho } from "@/lib/control-plane/overview";
import { ExplorationActivityBadge, ExplorationNextActionBadge } from "./explore";
import { RoleAvatar } from "./role-avatar";
import { buttonClass, Card, CardHeader, cx, EmptyState, ProgressBar, relativeTime, StatusToneBadge, Table, WorkingDot, type StatusTone } from "./ui";
import { formatCost } from "./usage";

/**
 * In motion (Mission #208): the active missions and open explorations in one
 * compact table, most recently active first, filtered client-side by kind.
 * Below `lg:` the Who and Spend columns are hidden, so the table fits the
 * width without scrolling sideways.
 */

export type InMotionFilter = "all" | InMotionKind;

export const IN_MOTION_FILTERS: ReadonlyArray<{ value: InMotionFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "mission", label: "Missions" },
  { value: "exploration", label: "Explorations" },
];

/** The rows a filter keeps. */
export function filterInMotion(rows: readonly InMotionRow[], filter: InMotionFilter): InMotionRow[] {
  return filter === "all" ? [...rows] : rows.filter((row) => row.kind === filter);
}

/** Columns shown from `lg:` only. */
const WIDE_ONLY = "hidden lg:table-cell";
/** Below sm the Updated column moves under the work item, which would otherwise wrap a few letters per line. */
const SM_UP = "hidden sm:table-cell";
/** The first and last cells line up with the card header's `px-5`, over a lightly tinted header row. */
const TABLE_EDGES = "[&_th:first-child]:pl-5 [&_td:first-child]:pl-5 [&_th:last-child]:pr-5 [&_td:last-child]:pr-5 [&_thead_th]:bg-surface-alt/60";

const MARKER: Record<InMotionKind, { box: string; glyph: string }> = {
  mission: { box: "bg-accent-soft text-accent-strong", glyph: "rounded-sm bg-accent" },
  exploration: { box: "bg-info-soft text-info-strong", glyph: "rounded-full bg-info" },
};

const ROW_STATE: Record<NonNullable<InMotionRow["attention"]>, { row: string; note: string; tone: StatusTone }> = {
  waiting: { row: "bg-warning-soft/40 shadow-[inset_3px_0_0_var(--warning)]", note: "text-warning-strong", tone: "warning" },
  blocked: { row: "bg-danger-soft/40 shadow-[inset_3px_0_0_var(--danger)]", note: "text-danger-strong", tone: "failed" },
};

export function Who({ who }: { who: InMotionWho | undefined }) {
  if (!who) return <span className="text-muted-foreground">—</span>;
  if (who.kind === "owner") {
    return (
      <span className="flex items-center gap-2">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-alt text-[10px] font-bold text-warning-strong ring-1 ring-warning/50" aria-hidden="true">
          Y
        </span>
        <span className="font-medium text-warning-strong">You</span>
      </span>
    );
  }
  const detail = [who.agentLabel, who.model].filter(Boolean).join(" · ");
  return (
    <span className="flex min-w-0 items-center gap-2">
      <RoleAvatar role={who.role} size={24} className="rounded-full" />
      <span className="min-w-0">
        <span className="block truncate font-medium text-foreground">{who.roleLabel}</span>
        {detail ? <span className="block truncate text-[11px] text-muted-foreground">{detail}</span> : null}
      </span>
    </span>
  );
}

function Status({ row, href }: { row: InMotionRow; href: string }) {
  if (row.kind === "exploration") {
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        <ExplorationActivityBadge activity={row.activity} />
        <ExplorationNextActionBadge nextAction={row.nextAction} />
        {row.draftReady ? (
          <Link href={href} className={cx(buttonClass("secondary", "sm"), "px-2 py-0.5 text-[11px] pointer-coarse:min-h-11")}>
            Review draft
          </Link>
        ) : null}
      </span>
    );
  }
  const tone: StatusTone = row.attention ? ROW_STATE[row.attention].tone : row.live ? "in_progress" : "pending";
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {row.live ? <WorkingDot /> : null}
      <StatusToneBadge tone={tone}>{row.statusLabel}</StatusToneBadge>
      {row.planPercent !== undefined ? (
        <span className="inline-flex items-center gap-1.5" data-testid="plan-percent">
          <ProgressBar value={row.planPercent} label={`Plan ${row.planPercent}% done`} className="w-12" />
          <span className="text-[11px] tabular-nums text-muted-foreground">{row.planPercent}%</span>
        </span>
      ) : null}
    </span>
  );
}

const PLAY_ICON = (
  <svg viewBox="0 0 16 16" className="h-4.5 w-4.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 3.5v9l7-4.5z" />
  </svg>
);

export interface InMotionProps {
  motion: InMotionModel;
  slug: string;
  now: number;
  /** aiTeamNow()'s next autonomous action ("The Product Owner will pick up #180."); none when no agent has one. */
  nextAction?: string;
  initialFilter?: InMotionFilter;
}

/** The In motion card: the filter, the table of missions and explorations, and the footer with what happens next. */
export function InMotion({ motion, slug, now, nextAction, initialFilter = "all" }: InMotionProps) {
  const [filter, setFilter] = useState<InMotionFilter>(initialFilter);
  const base = `/projects/${slug}`;
  const workflows = `/workflows?project=${encodeURIComponent(slug)}`;
  const rows = filterInMotion(motion.rows, filter);
  const count = (value: InMotionFilter) => filterInMotion(motion.rows, value).length;
  const total = filter === "all" ? motion.total : motion.totals[filter];

  if (motion.total === 0) {
    return (
      <Card labelledBy="in-motion-title">
        <CardHeader id="in-motion-title" icon={PLAY_ICON} title="In motion" />
        <EmptyState title="No mission or exploration is in motion." />
      </Card>
    );
  }

  return (
    <Card labelledBy="in-motion-title">
      <CardHeader
        id="in-motion-title"
        icon={PLAY_ICON}
        title="In motion"
        action={
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div role="group" aria-label="Work type" className="inline-flex rounded-lg border border-surface-border bg-surface-alt p-0.5">
              {IN_MOTION_FILTERS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={filter === option.value}
                  onClick={() => setFilter(option.value)}
                  className={cx(
                    "rounded-md px-2.5 py-1 text-xs font-medium transition-colors pointer-coarse:min-h-11",
                    filter === option.value ? "bg-accent-soft text-accent-strong ring-1 ring-accent/40" : "text-muted-foreground hover:bg-surface hover:text-foreground",
                  )}
                >
                  {option.label}
                  <span className="ml-1 text-[11px] tabular-nums opacity-80">{count(option.value)}</span>
                </button>
              ))}
            </div>
            <Link href={workflows} className="whitespace-nowrap text-sm font-medium text-accent-strong hover:underline">
              View all in Workflows <span aria-hidden="true">→</span>
            </Link>
          </div>
        }
      />
      {rows.length === 0 ? (
        <EmptyState title="Nothing of this kind among the latest work." />
      ) : (
        <Table label="In motion" scroll={false} className={TABLE_EDGES}>
          <thead>
            <tr>
              <th scope="col" className="w-24">Type</th>
              <th scope="col" className="min-w-0">Work item</th>
              <th scope="col" className={cx(WIDE_ONLY, "w-48")}>Who</th>
              <th scope="col" className="lg:w-56">Status</th>
              <th scope="col" className={cx(WIDE_ONLY, "w-20 text-right")}>Spend</th>
              <th scope="col" className={cx(SM_UP, "w-24")}>Updated</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const href = row.kind === "mission" ? `${base}/missions/${row.number}` : `${base}/explore/${row.number}`;
              return (
                <tr key={`${row.kind}-${row.id}`} data-kind={row.kind} data-attention={row.attention} className={cx("align-middle", row.attention ? ROW_STATE[row.attention].row : undefined)}>
                  <td>
                    <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold", MARKER[row.kind].box)}>
                      <span className={cx("h-2.5 w-2.5", MARKER[row.kind].glyph)} aria-hidden="true" />
                      {row.marker}
                    </span>
                  </td>
                  <td className="min-w-0">
                    <Link href={href} title={row.title} className="line-clamp-2 text-[13px] font-medium text-foreground wrap-anywhere hover:underline">
                      {row.title}
                    </Link>
                    {row.note ? <p className={cx("mt-0.5 line-clamp-2 text-[11px] wrap-anywhere", row.attention ? ROW_STATE[row.attention].note : "text-muted-foreground")}>{row.note}</p> : null}
                    <time dateTime={row.updatedAt} data-narrow-updated className="mt-0.5 block text-[11px] text-muted-foreground sm:hidden">
                      {relativeTime(row.updatedAt, now)}
                    </time>
                  </td>
                  <td className={cx(WIDE_ONLY, "text-xs")}>
                    <Who who={row.who} />
                  </td>
                  <td>
                    <Status row={row} href={href} />
                  </td>
                  <td className={cx(WIDE_ONLY, "whitespace-nowrap text-right tabular-nums text-[13px]", row.kind === "mission" ? "font-semibold text-foreground" : "text-muted-foreground")}>
                    {row.kind === "mission" ? formatCost(row.spend) : "—"}
                  </td>
                  <td className={cx(SM_UP, "whitespace-nowrap text-xs text-muted-foreground")}>
                    <time dateTime={row.updatedAt}>{relativeTime(row.updatedAt, now)}</time>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
      <div className="flex flex-col gap-2 border-t border-surface-border px-5 py-3 sm:flex-row sm:items-center sm:gap-3">
        {nextAction ? (
          <p data-testid="next-autonomous-action" className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-lg border border-success/35 bg-success-soft px-3 py-1.5 text-xs text-foreground">
            <span className="font-semibold text-success-strong">
              <span aria-hidden="true">→ </span>Next autonomous action
            </span>
            <span>{nextAction}</span>
          </p>
        ) : null}
        <Link href={workflows} className="whitespace-nowrap text-[13px] font-medium text-accent-strong hover:underline sm:ml-auto">
          {rows.length} of {total} shown · View all in Workflows <span aria-hidden="true">→</span>
        </Link>
      </div>
    </Card>
  );
}

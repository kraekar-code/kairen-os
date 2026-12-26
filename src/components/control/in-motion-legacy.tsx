"use client";

import Link from "next/link";
import { useState } from "react";
import type { InMotionKind, InMotionRow } from "@/lib/control-plane/overview";
import { ExplorationActivityBadge, ExplorationNextActionBadge } from "./explore";
import { filterInMotion, IN_MOTION_FILTERS, type InMotionFilter, type InMotionProps, Who } from "./in-motion";
import { buttonClass, cx, relativeTime, WorkingDot } from "./ui";
import { formatCost } from "./usage";

/**
 * The In motion card as it was before the Modern Light Tech restyle (Mission
 * #354), shown while the `modern-light-tech` flag is off. Remove it once the
 * flag ships.
 */

/** Columns shown from `lg:` only. */
const WIDE_ONLY = "hidden lg:table-cell";
/** Below sm the Updated column moves under the work item, which would otherwise wrap a few letters per line. */
const SM_UP = "hidden sm:table-cell";

const MARKER: Record<InMotionKind, { box: string; glyph: string }> = {
  mission: { box: "bg-accent-soft text-accent-strong", glyph: "rounded-sm bg-accent" },
  exploration: { box: "bg-info-soft text-info-strong", glyph: "rounded-full bg-info" },
};

const ROW_STATE: Record<NonNullable<InMotionRow["attention"]>, { row: string; note: string; pill: string }> = {
  waiting: { row: "bg-warning-soft/40 shadow-[inset_3px_0_0_var(--warning)]", note: "text-warning-strong", pill: "bg-warning-soft text-warning-strong" },
  blocked: { row: "bg-danger-soft/40 shadow-[inset_3px_0_0_var(--danger)]", note: "text-danger-strong", pill: "bg-danger-soft text-danger-strong" },
};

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
  const pill = row.attention ? ROW_STATE[row.attention].pill : row.live ? "bg-accent-soft text-accent-strong" : "bg-surface-alt text-muted-foreground";
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {row.live ? <WorkingDot /> : null}
      <span className={cx("inline-flex rounded-full px-2 py-px text-[11px] font-semibold whitespace-nowrap", pill)}>{row.statusLabel}</span>
      {row.planPercent !== undefined ? (
        <span className="inline-flex items-center gap-1.5" data-testid="plan-percent">
          <span className="block h-1.5 w-12 overflow-hidden rounded-full bg-surface-alt" role="img" aria-label={`Plan ${row.planPercent}% done`}>
            <span className="block h-full bg-accent" style={{ width: `${row.planPercent}%` }} />
          </span>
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

/** The legacy In motion card: the filter, the table of missions and explorations, and the footer with what happens next. */
export function LegacyInMotion({ motion, slug, now, nextAction, initialFilter = "all" }: InMotionProps) {
  const [filter, setFilter] = useState<InMotionFilter>(initialFilter);
  const base = `/projects/${slug}`;
  const workflows = `/workflows?project=${encodeURIComponent(slug)}`;
  const rows = filterInMotion(motion.rows, filter);
  const count = (value: InMotionFilter) => filterInMotion(motion.rows, value).length;
  const total = filter === "all" ? motion.total : motion.totals[filter];
  const title = (
    <h2 id="in-motion-title" className="flex items-center gap-2.5 text-base font-semibold text-foreground">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-strong" aria-hidden="true">
        {PLAY_ICON}
      </span>
      In motion
    </h2>
  );

  if (motion.total === 0) {
    return (
      <section aria-labelledby="in-motion-title" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-surface-border bg-surface px-5 py-4">
        {title}
        <p className="text-sm text-muted-foreground">No mission or exploration is in motion.</p>
      </section>
    );
  }

  return (
    <section aria-labelledby="in-motion-title" className="rounded-2xl border border-surface-border bg-surface">
      <div className="flex flex-wrap items-center gap-3 px-5 pb-3 pt-4">
        {title}
        <div role="group" aria-label="Work type" className="inline-flex rounded-lg border border-surface-border bg-surface-alt p-0.5">
          {IN_MOTION_FILTERS.map((option) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={filter === option.value}
              onClick={() => setFilter(option.value)}
              className={cx(
                "rounded-md px-2.5 py-0.5 text-xs font-medium pointer-coarse:min-h-11",
                filter === option.value ? "bg-surface-elevated text-foreground ring-1 ring-surface-border-strong" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {option.label}
              <span className="ml-1 text-[11px] tabular-nums opacity-80">{count(option.value)}</span>
            </button>
          ))}
        </div>
        <Link href={workflows} className="ml-auto whitespace-nowrap text-sm font-medium text-accent-strong hover:underline">
          View all in Workflows <span aria-hidden="true">→</span>
        </Link>
      </div>
      {rows.length === 0 ? (
        <p className="border-t border-surface-border px-5 py-4 text-sm text-muted-foreground">Nothing of this kind among the latest work.</p>
      ) : (
        <table aria-label="In motion" className="w-full text-left text-xs">
          <thead>
            <tr className="border-y border-surface-border text-[11px] text-muted-foreground">
              <th scope="col" className="w-20 py-2 pl-5 pr-2 font-medium">Type</th>
              <th scope="col" className="px-2 py-2 font-medium">Work item</th>
              <th scope="col" className={cx(WIDE_ONLY, "w-48 px-2 py-2 font-medium")}>Who</th>
              <th scope="col" className="px-2 py-2 font-medium lg:w-52">Status</th>
              <th scope="col" className={cx(WIDE_ONLY, "w-20 px-2 py-2 text-right font-medium")}>Spend</th>
              <th scope="col" className={cx(SM_UP, "w-16 py-2 pl-2 pr-5 font-medium")}>Updated</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-surface-border">
            {rows.map((row) => {
              const href = row.kind === "mission" ? `${base}/missions/${row.number}` : `${base}/explore/${row.number}`;
              return (
                <tr key={`${row.kind}-${row.id}`} data-kind={row.kind} data-attention={row.attention} className={cx("align-middle", row.attention ? ROW_STATE[row.attention].row : "hover:bg-surface-alt/50")}>
                  <td className="py-2.5 pl-5 pr-2">
                    <span className={cx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium", MARKER[row.kind].box)}>
                      <span className={cx("h-2.5 w-2.5", MARKER[row.kind].glyph)} aria-hidden="true" />
                      {row.marker}
                    </span>
                  </td>
                  <td className="px-2 py-2.5">
                    <Link href={href} className="text-[13px] font-medium text-foreground wrap-anywhere hover:underline">
                      {row.title}
                    </Link>
                    {row.note ? <p className={cx("mt-0.5 line-clamp-2 text-[11px] wrap-anywhere", row.attention ? ROW_STATE[row.attention].note : "text-muted-foreground")}>{row.note}</p> : null}
                    <time dateTime={row.updatedAt} data-narrow-updated className="mt-0.5 block text-[11px] text-muted-foreground sm:hidden">
                      {relativeTime(row.updatedAt, now)}
                    </time>
                  </td>
                  <td className={cx(WIDE_ONLY, "px-2 py-2.5")}>
                    <Who who={row.who} />
                  </td>
                  <td className="px-2 py-2.5">
                    <Status row={row} href={href} />
                  </td>
                  <td className={cx(WIDE_ONLY, "whitespace-nowrap px-2 py-2.5 text-right tabular-nums", row.kind === "mission" ? "font-medium text-foreground" : "text-muted-foreground")}>
                    {row.kind === "mission" ? formatCost(row.spend) : "—"}
                  </td>
                  <td className={cx(SM_UP, "whitespace-nowrap py-2.5 pl-2 pr-5 text-muted-foreground")}>
                    <time dateTime={row.updatedAt}>{relativeTime(row.updatedAt, now)}</time>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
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
    </section>
  );
}

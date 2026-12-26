"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { ExplorationActivityBadge, ExplorationNextActionBadge } from "./explore";
import { EXPLORATION_FILTERS, filterExplorations, matchesFilter, type ExplorationFilter, type ExplorationRow } from "./exploration-filters";
import { Card, EmptyState, relativeTime } from "./ui";

const STATUS_LABEL: Record<ExplorationRow["status"], string> = { open: "Open", converted: "Became a mission", archived: "Set aside" };

const EMPTY: Record<ExplorationFilter, string> = {
  open: "No open exploration",
  yours: "Nothing is waiting for your reply",
  converted: "No exploration became a mission yet",
  archived: "No exploration set aside",
};

/**
 * The explorations of one project or of all of them, under the filter tabs
 * (open, waiting for you, converted, set aside) and a title search. The rows
 * arrive already sorted; the tabs and the search only narrow them.
 */
export function ExplorationList({ rows, now, emptyHint }: { rows: ExplorationRow[]; now: number; emptyHint?: string }) {
  const [filter, setFilter] = useState<ExplorationFilter>("open");
  const [search, setSearch] = useState("");
  const searchId = useId();
  const shown = filterExplorations(rows, filter, search);

  return (
    <Card>
      <div className="flex flex-col gap-3 border-b border-surface-border px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div role="tablist" aria-label="Filter explorations" className="flex flex-wrap gap-1">
          {EXPLORATION_FILTERS.map((tab) => {
            const active = tab.id === filter;
            const count = rows.filter((row) => matchesFilter(row, tab.id)).length;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(tab.id)}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium ${active ? "bg-accent-soft text-accent-strong" : "text-muted-foreground hover:bg-surface-alt hover:text-foreground"}`}
              >
                {tab.label} <span className="ml-0.5 text-[11px] opacity-80">{count}</span>
              </button>
            );
          })}
        </div>
        <label htmlFor={searchId} className="sr-only">
          Search explorations by title
        </label>
        <input
          id={searchId}
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search by title"
          className="h-8 w-full min-w-0 rounded-lg border border-surface-border-strong bg-surface px-2.5 text-xs text-foreground focus:border-accent focus:outline-none sm:w-56"
        />
      </div>
      {shown.length === 0 ? (
        <EmptyState title={search.trim() ? "No exploration matches this search" : EMPTY[filter]}>{search.trim() ? null : emptyHint}</EmptyState>
      ) : (
        <ul role="tabpanel" className="divide-y divide-surface-border">
          {shown.map((row) => (
            <li key={row.id}>
              <Link href={row.href} className="flex flex-col items-start justify-between gap-2 px-5 py-3 hover:bg-surface-alt sm:flex-row sm:gap-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">
                    <span className="text-muted-foreground">#{row.number}</span> {row.title}
                  </p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {row.projectName ? <>{row.projectName} · </> : null}
                    {row.questions} question{row.questions === 1 ? "" : "s"} · {relativeTime(row.updatedAt, now)}
                    {row.mission ? <> · Mission #{row.mission.number}</> : null}
                  </p>
                </div>
                <span className="flex shrink-0 flex-wrap items-center gap-2">
                  <ExplorationActivityBadge activity={row.activity} />
                  <ExplorationNextActionBadge nextAction={row.nextAction} />
                  <span className="rounded-full bg-surface-alt px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{STATUS_LABEL[row.status]}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

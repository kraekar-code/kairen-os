"use client";

import Link from "next/link";
import { useId, useState, type ReactNode } from "react";
import { filterReleases, paginate, sortReleasesNewestFirst, type ReleaseHistoryRow } from "./release-history-model";
import { buttonClass, Card, CardHeader, cx, EmptyState, ExternalLink, NotesText, relativeTime, StatusBadge, WorkingDot } from "./ui";

/** "Oct 13, 2026", in UTC so the server and the browser render the same day. */
function releaseDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function ReleaseDate({ iso, now }: { iso?: string; now: number }) {
  if (!iso) return <span className="text-muted-foreground">—</span>;
  return (
    <time dateTime={iso} className="flex flex-col tabular-nums">
      <span>{releaseDate(iso)}</span>
      {now - Date.parse(iso) < SEVEN_DAYS_MS ? <span className="text-[11px] text-muted-foreground">{relativeTime(iso, now)}</span> : null}
    </time>
  );
}

const SEARCH_CLASS = "h-8 w-full rounded-lg border border-surface-border-strong bg-surface px-2.5 text-xs text-foreground focus:border-accent focus:outline-none pointer-coarse:min-h-11 sm:w-56";

/**
 * The Releases page's history: what was published, newest first, 10 to a
 * page, searchable by version or title. A row expands in place to its linked
 * missions and its release notes. Paging, search and expansion are local
 * state over the releases the page already loaded.
 */
export function ReleaseHistory({ slug, releases, now, error, emptyTitle }: { slug: string; releases: readonly ReleaseHistoryRow[]; now: number; error?: string; emptyTitle: string }) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<string | undefined>();
  return (
    <ReleaseHistoryTable
      slug={slug}
      releases={releases}
      now={now}
      error={error}
      emptyTitle={emptyTitle}
      query={query}
      page={page}
      expanded={expanded}
      onQuery={(value) => {
        setQuery(value);
        setPage(1);
      }}
      onPage={setPage}
      onToggle={(id) => setExpanded((current) => (current === id ? undefined : id))}
    />
  );
}

/** The history's markup for a given search, page and expanded row; `ReleaseHistory` holds that state. */
export function ReleaseHistoryTable({
  slug,
  releases,
  now,
  error,
  emptyTitle,
  query,
  page,
  expanded,
  onQuery,
  onPage,
  onToggle,
}: {
  slug: string;
  releases: readonly ReleaseHistoryRow[];
  now: number;
  error?: string;
  emptyTitle: string;
  query: string;
  page: number;
  expanded?: string;
  onQuery: (query: string) => void;
  onPage: (page: number) => void;
  onToggle: (id: string) => void;
}) {
  const searchId = useId();
  const panelPrefix = useId();
  const matches = filterReleases(sortReleasesNewestFirst(releases), query);
  const current = paginate(matches, page);

  let body: ReactNode;
  if (error) {
    body = (
      <p role="alert" className="m-5 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-strong">
        The release history could not be loaded: {error} Reload the page to try again.
      </p>
    );
  } else if (releases.length === 0) {
    body = <EmptyState title={emptyTitle}>A release appears here once Kairen publishes it, from the Next release panel above.</EmptyState>;
  } else if (matches.length === 0) {
    body = <EmptyState title={`No release matches “${query.trim()}”`}>Search by version (1.4.0) or by title.</EmptyState>;
  } else {
    const panelId = (id: string) => `${panelPrefix}-${id}`;
    const toggle = (row: ReleaseHistoryRow) => (
      <button type="button" aria-expanded={expanded === row.id} aria-controls={panelId(row.id)} onClick={() => onToggle(row.id)} className={cx(buttonClass("ghost", "sm"), "pointer-coarse:min-h-11")}>
        <span aria-hidden="true" className={cx("inline-block transition-transform", expanded === row.id && "rotate-90")}>
          ▸
        </span>
        {expanded === row.id ? "Hide details" : "Details"}
        <span className="sr-only"> of v{row.version}</span>
      </button>
    );
    const actions = (row: ReleaseHistoryRow) => (
      <div className="flex flex-wrap items-center gap-1">
        {toggle(row)}
        {row.githubUrl ? (
          <a href={row.githubUrl} target="_blank" rel="noreferrer" className={cx(buttonClass("ghost", "sm"), "pointer-coarse:min-h-11")}>
            GitHub release
          </a>
        ) : null}
      </div>
    );
    body = (
      <>
        <table className="hidden w-full table-fixed text-sm sm:table" data-release-history="table">
          <thead>
            <tr className="border-b border-surface-border text-left text-xs font-medium uppercase tracking-wide text-muted-foreground">
              <th scope="col" className="w-28 px-5 py-2 font-medium">Version</th>
              <th scope="col" className="px-3 py-2 font-medium">Title</th>
              <th scope="col" className="w-28 px-3 py-2 font-medium">Status</th>
              <th scope="col" className="w-32 px-3 py-2 font-medium">Released</th>
              <th scope="col" className="w-24 px-3 py-2 font-medium">Missions</th>
              <th scope="col" className="w-56 px-5 py-2 font-medium">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-surface-border">
            {current.rows.map((row) => (
              <ReleaseTableRow key={row.id} row={row} now={now} slug={slug} open={expanded === row.id} panelId={panelId(row.id)} actions={actions(row)} />
            ))}
          </tbody>
        </table>
        <ul className="flex flex-col gap-2 p-3 sm:hidden" data-release-history="cards">
          {current.rows.map((row) => (
            <li key={row.id} className="flex min-w-0 flex-col gap-1 rounded-xl border border-surface-border p-3 text-sm">
              <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                <dt className="text-xs text-muted-foreground">Version</dt>
                <dd className="font-mono font-semibold tabular-nums">v{row.version}</dd>
                <dt className="text-xs text-muted-foreground">Title</dt>
                <dd className="min-w-0 break-words">{row.title || <span className="text-muted-foreground">—</span>}</dd>
                <dt className="text-xs text-muted-foreground">Status</dt>
                <dd>
                  <StatusBadge status="released" />
                </dd>
                <dt className="text-xs text-muted-foreground">Date</dt>
                <dd>
                  <ReleaseDate iso={row.releasedAt} now={now} />
                </dd>
                <dt className="text-xs text-muted-foreground">Missions</dt>
                <dd className="tabular-nums">{row.missions.length}</dd>
              </dl>
              {actions(row)}
              {expanded === row.id ? <ReleaseDetails id={panelId(row.id)} row={row} slug={slug} /> : null}
            </li>
          ))}
        </ul>
      </>
    );
  }

  const showControls = !error && releases.length > 0;
  return (
    <Card>
      <CardHeader title="Release history" count={error ? undefined : releases.length} description="Published releases, newest first. Open a release for its missions and notes." />
      {showControls ? (
        <div className="flex flex-col gap-3 border-b border-surface-border px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <label htmlFor={searchId} className="sr-only">
              Search releases
            </label>
            <input id={searchId} type="search" value={query} onChange={(event) => onQuery(event.target.value)} placeholder="Search by version or title…" className={SEARCH_CLASS} />
          </div>
          <p className="text-xs text-muted-foreground tabular-nums" aria-live="polite">
            {matches.length === releases.length ? `${releases.length} release${releases.length === 1 ? "" : "s"}` : `${matches.length} of ${releases.length} releases`}
          </p>
        </div>
      ) : null}
      {body}
      {showControls && matches.length > 0 ? (
        <nav aria-label="Release history pages" className="flex flex-col gap-2 border-t border-surface-border px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-muted-foreground tabular-nums">
            Page {current.page} of {current.pages}
          </p>
          <div className="flex gap-2">
            <button type="button" aria-label="Previous page" disabled={current.page <= 1} onClick={() => onPage(current.page - 1)} className={cx(buttonClass("secondary", "sm"), "flex-1 pointer-coarse:min-h-11 sm:flex-none")}>
              Previous
            </button>
            <button type="button" aria-label="Next page" disabled={current.page >= current.pages} onClick={() => onPage(current.page + 1)} className={cx(buttonClass("secondary", "sm"), "flex-1 pointer-coarse:min-h-11 sm:flex-none")}>
              Next
            </button>
          </div>
        </nav>
      ) : null}
    </Card>
  );
}

function ReleaseTableRow({ row, now, slug, open, panelId, actions }: { row: ReleaseHistoryRow; now: number; slug: string; open: boolean; panelId: string; actions: ReactNode }) {
  return (
    <>
      <tr className="align-middle">
        <td className="px-5 py-2.5 font-mono font-semibold tabular-nums">v{row.version}</td>
        <td className="min-w-0 truncate px-3 py-2.5" title={row.title || undefined}>
          {row.title || <span className="text-muted-foreground">—</span>}
        </td>
        <td className="px-3 py-2.5">
          <StatusBadge status="released" />
        </td>
        <td className="px-3 py-2.5">
          <ReleaseDate iso={row.releasedAt} now={now} />
        </td>
        <td className="px-3 py-2.5 tabular-nums">{row.missions.length}</td>
        <td className="px-5 py-2.5">{actions}</td>
      </tr>
      {open ? (
        <tr className="bg-surface-alt/40">
          <td colSpan={6} className="px-5 py-3">
            <ReleaseDetails id={panelId} row={row} slug={slug} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** An expanded release: the missions it shipped, linked to their pages, then its notes as the Release Manager wrote them (deliverable sections, Improvements, Fixes, maintenance line). */
function ReleaseDetails({ id, row, slug }: { id: string; row: ReleaseHistoryRow; slug: string }) {
  return (
    <div id={id} className="grid min-w-0 gap-4 pt-1 text-sm lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]" data-release-details={row.id}>
      <div className="min-w-0">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Linked missions</h3>
        {row.missions.length === 0 ? (
          <p className="mt-1 text-xs text-muted-foreground">No mission linked to this release.</p>
        ) : (
          <ul className="mt-1 space-y-1">
            {row.missions.map((mission) => (
              <li key={mission.number} className="min-w-0 truncate">
                <Link href={`/projects/${slug}/missions/${mission.number}`} className="hover:underline">
                  Mission #{mission.number} — {mission.title}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="min-w-0 break-words">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Release notes</h3>
        <div className="mt-1">{row.notes ? <NotesText text={row.notes} /> : <p className="text-xs text-muted-foreground">No release notes were recorded.</p>}</div>
        {row.githubUrl ? (
          <p className="mt-2 text-xs">
            <ExternalLink href={row.githubUrl}>Open the GitHub release</ExternalLink>
          </p>
        ) : null}
      </div>
    </div>
  );
}

/** The history card while the Releases page loads, before its first data arrives. */
export function ReleaseHistorySkeleton() {
  return (
    <Card>
      <CardHeader title="Release history" />
      <p role="status" className="flex items-center gap-2 px-5 py-4 text-xs text-muted-foreground">
        <WorkingDot />
        Loading releases…
      </p>
    </Card>
  );
}

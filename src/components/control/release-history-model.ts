/** Releases shown on one page of the history table. */
export const RELEASES_PER_PAGE = 10;

/** One published release as the history table shows it: real release data only, computed server-side by the Releases page. */
export interface ReleaseHistoryRow {
  id: string;
  version: string;
  /** The release plan's summary, else the first line of its notes; empty when it has neither. */
  title: string;
  releasedAt?: string;
  notes?: string;
  githubUrl?: string;
  missions: { number: number; title: string }[];
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();

/** The title a release goes by in the history: its plan's summary, else the first line of its notes without Markdown markers. Pure. */
export function releaseTitle(summary: string | undefined, notes: string | undefined): string {
  if (summary?.trim()) return summary.trim();
  const line = notes?.split("\n").map((text) => text.trim()).find((text) => text.length > 0);
  return line ? line.replace(/^(#+|[-*])\s+/, "") : "";
}

/** Newest release first, by release date; a release without one goes last. Pure. */
export function sortReleasesNewestFirst<T extends { releasedAt?: string }>(rows: readonly T[]): T[] {
  const time = (row: T) => (row.releasedAt ? Date.parse(row.releasedAt) : Number.NEGATIVE_INFINITY);
  return [...rows].sort((a, b) => (time(a) === time(b) ? 0 : time(b) > time(a) ? 1 : -1));
}

/** The releases whose version or title contains the query, ignoring case and accents ("v1.2" and "1.2" both match version 1.2.0). Pure. */
export function filterReleases<T extends { version: string; title: string }>(rows: readonly T[], query: string): T[] {
  const needle = fold(query);
  if (!needle) return [...rows];
  return rows.filter((row) => fold(`v${row.version}`).includes(needle) || fold(row.title).includes(needle));
}

/** One page of rows, the page clamped to those that exist (1-based), and how many pages there are (at least 1). Pure. */
export function paginate<T>(rows: readonly T[], page: number, perPage = RELEASES_PER_PAGE): { rows: T[]; page: number; pages: number } {
  const pages = Math.max(1, Math.ceil(rows.length / perPage));
  const current = Math.min(Math.max(1, Math.floor(page)), pages);
  return { rows: rows.slice((current - 1) * perPage, current * perPage), page: current, pages };
}

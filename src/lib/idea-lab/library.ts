import type { InspirationStatus, LibraryEntry } from "./store";

/**
 * The /idea-lab library's filters, shared by the server page and the client
 * list: a text search over core idea, summary and note, and one theme.
 */

export const STATUS_LABEL: Record<InspirationStatus, string> = {
  received: "Received",
  processing: "Processing",
  analyzed: "Analyzed",
  partial: "Partial",
  failed: "Failed",
};

const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** The entries whose core idea, summary or note contains the search (case and accents aside) and that carry `theme` when one is chosen, in the order given. */
export function filterLibrary(entries: readonly LibraryEntry[], search: string, theme: string): LibraryEntry[] {
  const needle = fold(search.trim());
  return entries.filter(({ inspiration, analysis }) => {
    if (theme && !(analysis?.themes as readonly string[] | undefined)?.includes(theme)) return false;
    if (!needle) return true;
    return [analysis?.core_idea, analysis?.summary, inspiration.userNote].some((text) => text && fold(text).includes(needle));
  });
}

/**
 * The semantic search's list: the entries carrying `theme` when one is
 * chosen, those ranked in `rankedIds` first in that order (most similar
 * first), then the others (no embedding yet) in the order given.
 */
export function rankLibrary(entries: readonly LibraryEntry[], rankedIds: readonly string[], theme: string): LibraryEntry[] {
  const rank = new Map(rankedIds.map((id, index) => [id, index]));
  const themed = filterLibrary(entries, "", theme);
  const ranked = themed.filter((entry) => rank.has(entry.inspiration.id)).sort((a, b) => rank.get(a.inspiration.id)! - rank.get(b.inspiration.id)!);
  return [...ranked, ...themed.filter((entry) => !rank.has(entry.inspiration.id))];
}

/** The themes the entries carry, alphabetically, once each: the theme filter's choices. */
export function libraryThemes(entries: readonly LibraryEntry[]): string[] {
  return [...new Set(entries.flatMap((entry) => entry.analysis?.themes ?? []))].sort();
}

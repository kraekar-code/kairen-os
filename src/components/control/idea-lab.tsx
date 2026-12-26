"use client";

import Link from "next/link";
import { useEffect, useId, useState, type ReactNode } from "react";
import type { SemanticSearchResult } from "@/lib/idea-lab/embeddings";
import { filterLibrary, libraryThemes, rankLibrary, STATUS_LABEL } from "@/lib/idea-lab/library";
import type { InspirationStatus, LibraryEntry } from "@/lib/idea-lab/store";
import { Card, EmptyState, relativeTime } from "./ui";

const STATUS_CLASS: Record<InspirationStatus, string> = {
  received: "bg-surface-alt text-muted-foreground",
  processing: "bg-accent-soft text-accent-strong",
  analyzed: "bg-success-soft text-success-strong",
  partial: "bg-warning-soft text-warning-strong",
  failed: "bg-danger-soft text-danger-strong",
};

/** How long typing pauses before the semantic search ranks. */
const SEMANTIC_DELAY_MS = 400;

/** Where an inspiration stands in processing, as a pill. */
export function InspirationStatusBadge({ status }: { status: InspirationStatus }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-px text-[11px] font-semibold ${STATUS_CLASS[status]}`}>{STATUS_LABEL[status]}</span>;
}

export function ThemeTag({ children }: { children: ReactNode }) {
  return <span className="rounded-full bg-info-soft px-2 py-0.5 text-[11px] font-medium text-info-strong">{children}</span>;
}

/**
 * Idea Lab's library: the inspirations newest first (as they arrive), under a
 * search over core idea, summary and note and a theme filter, which only
 * narrow them. `initialSearch` and `initialTheme` start the filters elsewhere
 * than empty.
 */
export function IdeaLabLibrary({
  entries,
  now,
  initialSearch = "",
  initialTheme = "",
  semanticSearch,
  initialSemantic = false,
  initialRankedIds = [],
}: {
  entries: LibraryEntry[];
  now: number;
  initialSearch?: string;
  initialTheme?: string;
  /** The "Semantic search" toggle's search (flag `idea-lab-launch`); without it the toggle is not shown. */
  semanticSearch?: (query: string) => Promise<SemanticSearchResult>;
  initialSemantic?: boolean;
  /** The ranking the semantic search starts from, most similar first. */
  initialRankedIds?: string[];
}) {
  const [search, setSearch] = useState(initialSearch);
  const [theme, setTheme] = useState(initialTheme);
  const [semantic, setSemantic] = useState(Boolean(semanticSearch) && initialSemantic);
  const [ranking, setRanking] = useState<{ query: string; ids: string[]; error?: string }>({ query: initialSearch.trim(), ids: initialRankedIds });
  const searchId = useId();
  const themeId = useId();
  const themes = libraryThemes(entries);
  const query = search.trim();
  const ranked = semantic && query !== "";
  const shown = ranked ? rankLibrary(entries, ranking.query === query ? ranking.ids : [], theme) : filterLibrary(entries, search, theme);
  const filtered = Boolean(query || theme);

  useEffect(() => {
    if (!semanticSearch || !ranked || ranking.query === query) return;
    let current = true;
    // Ranks once typing pauses, so each keystroke does not call the embedding model.
    const timer = setTimeout(() => {
      void semanticSearch(query).then(
        (result) => current && setRanking("ids" in result ? { query, ids: result.ids } : { query, ids: [], error: result.error }),
        () => current && setRanking({ query, ids: [], error: "Couldn’t run the semantic search, try again." }),
      );
    }, SEMANTIC_DELAY_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [semanticSearch, ranked, query, ranking.query]);
  const semanticNote = !ranked ? null : ranking.query !== query ? "Ranking…" : (ranking.error ?? null);

  return (
    <Card>
      <div className="flex flex-col gap-3 border-b border-surface-border px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
        <label htmlFor={themeId} className="sr-only">
          Filter by theme
        </label>
        <select
          id={themeId}
          value={theme}
          onChange={(event) => setTheme(event.target.value)}
          className="h-8 w-full min-w-0 rounded-lg border border-surface-border-strong bg-surface px-2.5 text-xs text-foreground focus:border-accent focus:outline-none pointer-coarse:min-h-11 sm:w-48"
        >
          <option value="">All themes</option>
          {themes.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <label htmlFor={searchId} className="sr-only">
          Search inspirations by core idea, summary or note
        </label>
        <input
          id={searchId}
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search ideas, summaries, notes"
          className="h-8 w-full min-w-0 rounded-lg border border-surface-border-strong bg-surface px-2.5 text-xs text-foreground focus:border-accent focus:outline-none pointer-coarse:min-h-11 sm:w-56"
        />
        {semanticSearch ? (
          <label className="flex items-center gap-2 text-xs font-medium text-foreground pointer-coarse:min-h-11">
            <input type="checkbox" name="semantic" checked={semantic} onChange={(event) => setSemantic(event.target.checked)} className="h-4 w-4 accent-accent" />
            Semantic search
          </label>
        ) : null}
      </div>
      {semanticNote ? (
        <p role="status" className="border-b border-surface-border px-5 py-2 text-xs text-muted-foreground">
          {semanticNote}
        </p>
      ) : null}
      {shown.length === 0 ? (
        <EmptyState title={filtered ? "No inspiration matches these filters" : "No inspiration yet"}>
          {filtered ? null : "Share an Instagram reel with the Idea Lab bot on Telegram to add one."}
        </EmptyState>
      ) : (
        <ul className="divide-y divide-surface-border">
          {shown.map(({ inspiration, analysis }) => (
            <li key={inspiration.id}>
              <Link href={`/idea-lab/${inspiration.id}`} className="flex flex-col items-start justify-between gap-2 px-5 py-3 hover:bg-surface-alt sm:flex-row sm:gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">{analysis?.core_idea || <span className="text-muted-foreground">Not analyzed yet</span>}</p>
                  {inspiration.userNote ? <p className="mt-0.5 line-clamp-2 text-xs text-foreground/80">“{inspiration.userNote}”</p> : null}
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {inspiration.author ? <>@{inspiration.author} · </> : null}
                    {relativeTime(inspiration.receivedAt, now)}
                  </p>
                  {analysis?.themes.length ? (
                    <span className="mt-1.5 flex flex-wrap gap-1">
                      {analysis.themes.map((name) => (
                        <ThemeTag key={name}>{name}</ThemeTag>
                      ))}
                    </span>
                  ) : null}
                </div>
                <span className="flex shrink-0 items-center">
                  <InspirationStatusBadge status={inspiration.status} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

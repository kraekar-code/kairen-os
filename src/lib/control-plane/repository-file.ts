import type { GitHubFile } from "./github/port";

/**
 * How `read_repository_file` pages a file: each answer holds at most this
 * many characters of content, counted as the model reads them (JSON-escaped),
 * and at most this many lines, whatever range was asked for. It stays under
 * what the Veqi engine keeps of a tool result (`VEQI_TOOL_RESULT_CHARS`).
 */
export const REPOSITORY_FILE_LIMITS = { chars: 4500, lines: 400, matches: 20, context: 2, patternChars: 200 };

/** Characters a piece of text takes once JSON-escaped, quotes left out. */
function escapedLength(text: string): number {
  return JSON.stringify(text).length - 2;
}

/** A file's lines, one trailing newline not counting as an empty last line. */
export function fileLines(content: string): string[] {
  const lines = content.split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** The longest start of `line` that fits in `budget` escaped characters. */
function clipLine(line: string, budget: number): string {
  let clipped = line.slice(0, budget);
  while (clipped && escapedLength(clipped) > budget) clipped = clipped.slice(0, Math.max(0, clipped.length - Math.ceil((escapedLength(clipped) - budget) / 2)));
  return clipped;
}

export interface LineRange {
  startLine: number;
  endLine: number;
}

/** What one read of a file returns: its whole content, a bounded range of its lines, or why the range asked for has none. */
export type FileRead =
  | { totalLines: number; content: string }
  | { totalLines: number; content: string; truncated: boolean; returnedRange: LineRange; nextRange?: LineRange; clippedLine?: number }
  | { status: "out_of_range"; totalLines: number; message: string };

/**
 * Lines `startLine` to `endLine` of a file (1-based, inclusive; `endLine`
 * past the end stops at the last line), bounded by `REPOSITORY_FILE_LIMITS`.
 * With no range, a file that fits comes back whole; a longer one, its
 * beginning. `nextRange` names the lines to ask for next while any remain.
 */
export function readFileRange(content: string, range: { startLine?: number; endLine?: number } = {}, limits = REPOSITORY_FILE_LIMITS): FileRead {
  const lines = fileLines(content);
  const totalLines = lines.length;
  const ranged = range.startLine !== undefined || range.endLine !== undefined;
  if (!ranged && escapedLength(content) <= limits.chars && totalLines <= limits.lines) return { totalLines, content };
  const startLine = range.startLine ?? 1;
  const requestedEnd = range.endLine ?? totalLines;
  if (startLine < 1 || startLine > totalLines) return { status: "out_of_range", totalLines, message: `start_line ${startLine} is outside the file, which has lines 1 to ${totalLines}.` };
  if (requestedEnd < startLine) return { status: "out_of_range", totalLines, message: `end_line ${requestedEnd} comes before start_line ${startLine}; the file has lines 1 to ${totalLines}.` };
  const lastWanted = Math.min(requestedEnd, totalLines);
  const taken: string[] = [];
  let used = 0;
  let clippedLine: number | undefined;
  for (let index = startLine - 1; index < lastWanted && taken.length < limits.lines; index++) {
    // Each line after the first costs its escaped newline too.
    const cost = escapedLength(lines[index]) + (taken.length ? 2 : 0);
    if (used + cost > limits.chars) {
      // A single line longer than the budget: its start, so the read still moves on.
      if (!taken.length) {
        taken.push(clipLine(lines[index], limits.chars));
        clippedLine = index + 1;
      }
      break;
    }
    taken.push(lines[index]);
    used += cost;
  }
  const endLine = startLine + taken.length - 1;
  const truncated = endLine < totalLines || clippedLine !== undefined;
  return {
    totalLines,
    content: taken.join("\n"),
    truncated,
    returnedRange: { startLine, endLine },
    ...(endLine < totalLines ? { nextRange: { startLine: endLine + 1, endLine: Math.min(totalLines, endLine + limits.lines) } } : {}),
    ...(clippedLine !== undefined ? { clippedLine } : {}),
  };
}

/** The lines of a file holding a text, with a few lines around each, bounded like a read. */
export interface FileSearch {
  totalLines: number;
  pattern: string;
  totalMatches: number;
  matches: Array<{ line: number; startLine: number; content: string }>;
  truncated: boolean;
}

/** Where a file holds `pattern` (plain text, case ignored), each match with `limits.context` lines either side. */
export function searchFile(content: string, pattern: string, limits = REPOSITORY_FILE_LIMITS): FileSearch {
  const lines = fileLines(content);
  const needle = pattern.toLowerCase();
  const hits = lines.flatMap((line, index) => (line.toLowerCase().includes(needle) ? [index] : []));
  const matches: FileSearch["matches"] = [];
  let used = 0;
  for (const index of hits) {
    if (matches.length >= limits.matches) break;
    const from = Math.max(0, index - limits.context);
    const around = lines.slice(from, index + limits.context + 1).join("\n");
    const cost = escapedLength(around) + 40;
    if (used + cost > limits.chars) {
      if (!matches.length) matches.push({ line: index + 1, startLine: from + 1, content: clipLine(around, limits.chars) });
      break;
    }
    matches.push({ line: index + 1, startLine: from + 1, content: around });
    used += cost;
  }
  return { totalLines: lines.length, pattern, totalMatches: hits.length, matches, truncated: matches.length < hits.length };
}

/** How long a fetched file is kept for the next reads of the same conversation turn. */
export const REPOSITORY_FILE_CACHE_MS = 5 * 60_000;
const CACHE_ENTRIES = 20;

/**
 * The files one conversation turn fetched from GitHub, by repository, ref and
 * path, so paging through a file fetches it once. Short-lived: an entry is
 * dropped after `REPOSITORY_FILE_CACHE_MS`, and the oldest past 20 entries.
 */
export interface RepositoryFileCache {
  file(key: { repository: string; ref: string; path: string }, fetch: () => Promise<GitHubFile | undefined>): Promise<GitHubFile | undefined>;
}

export function repositoryFileCache(now: () => number = Date.now): RepositoryFileCache {
  const entries = new Map<string, { at: number; file: Promise<GitHubFile | undefined> }>();
  return {
    file({ repository, ref, path }, fetch) {
      const key = `${repository}\n${ref}\n${path}`;
      const cached = entries.get(key);
      if (cached && now() - cached.at < REPOSITORY_FILE_CACHE_MS) return cached.file;
      entries.delete(key);
      // A failed fetch is not kept: the next read tries again.
      const file = fetch().catch((error: unknown) => {
        if (entries.get(key)?.file === file) entries.delete(key);
        throw error;
      });
      entries.set(key, { at: now(), file });
      while (entries.size > CACHE_ENTRIES) entries.delete(entries.keys().next().value as string);
      return file;
    },
  };
}

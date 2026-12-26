import type { RepositoryFile } from "../agents/contracts";
import type { GitHubPort } from "../github/port";

/** Which repository files the explorer reads, and how much of them. */

/**
 * What one answer may read from the repository, both passes together: per
 * file, and in all. A large module is read whole; the total (about 75K
 * tokens) keeps the answer, with the layout and the conversation, below
 * 100K input tokens: past that Claude Haiku 5.5 bills five times its list
 * price, and OpenAI its long-context rates.
 */
export const EXPLORER_FILE_CHARS = 60_000;

export const EXPLORER_TOTAL_CHARS = 300_000;

export const EXPLORER_TOTAL_FILES = 30;

/** Deep enough to reach the modules of a typical app, bounded so the layout fits the prompt. */
export const EXPLORER_TREE_DEPTH = 8;

export const EXPLORER_TREE_LIMIT = 1500;

/**
 * Each file of `files` by the endings of its path, from its name up
 * (`types.ts`, `domain/types.ts`, …), when the ending names that file alone
 * (else `null`). Only endings with a `.` or a `/`, so a plain word such as
 * `dev` never names `bin/dev`.
 */
function pathEndings(files: readonly string[]): Map<string, string | null> {
  const endings = new Map<string, string | null>();
  for (const path of files) {
    for (let slash = path.indexOf("/"); slash >= 0; slash = path.indexOf("/", slash + 1)) {
      const ending = path.slice(slash + 1);
      if (!ending || !/[./]/.test(ending)) continue;
      endings.set(ending, endings.has(ending) && endings.get(ending) !== path ? null : path);
    }
  }
  return endings;
}

/**
 * The repository files a message names (`src/app/page.tsx`,
 * `./package.json`, `src/a.ts:42`), in the order it names them: only paths
 * of `files`, the whole tree, so a word that is not a file is never read.
 * A path may be cut from the left (`domain/types.ts`, `store.ts`) as long
 * as it names one file of the tree; an ending shared by several is left out.
 */
export function citedPaths(message: string, files: readonly string[]): string[] {
  const known = new Set(files);
  const endings = pathEndings(files);
  const resolve = (candidate: string) => (known.has(candidate) ? candidate : (endings.get(candidate) ?? undefined));
  const cited: string[] = [];
  // A quoted span is a candidate whole, so `"src/my file.ts"` is found; every word between quotes and separators is one too.
  const tokens = [
    ...[...message.matchAll(/["“”«»`'‘’]([^"“”«»`'‘’\n]+)["“”«»`'‘’]/g)].map((match) => ({ index: match.index, text: match[1] })),
    ...[...message.matchAll(/[^\s`'"“”«»‘’,;<>]+/g)].map((match) => ({ index: match.index, text: match[0] })),
  ].sort((a, b) => a.index - b.index);
  for (const { text } of tokens) {
    let candidate = text.trim().replace(/^[([{*]+/, "").replace(/^\.\//, "");
    let path = resolve(candidate);
    // Trailing punctuation and a line reference are stripped one at a time, so `page.tsx).` still names `page.tsx`.
    for (let step = 0; candidate && step < 6 && !path; step += 1) {
      const next = candidate.replace(/:\d+(-\d+|:\d+)?$/, "").replace(/[.:!?)\]}*]$/, "");
      if (next === candidate) break;
      candidate = next;
      path = resolve(candidate);
    }
    if (path && !cited.includes(path)) cited.push(path);
  }
  return cited;
}

/** What is left of one answer's reading budget, shared by both passes. */
export interface ReadingBudget {
  chars: number;
  files: number;
}

export function readingBudget(): ReadingBudget {
  return { chars: EXPLORER_TOTAL_CHARS, files: EXPLORER_TOTAL_FILES };
}

/**
 * Reads the chosen files from the default branch, within the per-file and
 * total budgets; missing or unreadable files are left out, and so are the
 * `skip` ones (read by an earlier pass). The `cited` files (the paths the
 * human named) come first, so the budget always reaches them. What is read
 * is taken from `budget`, so a later pass gets only what is left.
 */
export async function readRepositoryFiles(
  github: GitHubPort,
  ref: string,
  paths: readonly string[],
  cited: readonly string[] = [],
  budget: ReadingBudget = readingBudget(),
  skip: ReadonlySet<string> = new Set(),
): Promise<RepositoryFile[]> {
  const unique = [...new Set([...cited, ...paths])].filter((path) => !skip.has(path));
  const fetched = await Promise.allSettled(unique.map((path) => github.getFile(path, ref)));
  const files: RepositoryFile[] = [];
  fetched.forEach((result, index) => {
    if (result.status !== "fulfilled" || !result.value || budget.chars <= 0 || budget.files <= 0) return;
    const limit = Math.min(EXPLORER_FILE_CHARS, budget.chars);
    const content = result.value.content;
    // Binary files decode to noise; the Explorer has nothing to learn from them.
    if (content.includes("\u0000")) return;
    files.push({ path: unique[index], content: content.slice(0, limit), truncated: content.length > limit });
    budget.chars -= Math.min(content.length, limit);
    budget.files -= 1;
  });
  return files;
}

const IMPORT_SPECIFIER = /(?:\bfrom|\bimport|\bimport\s*\(|\brequire\s*\()\s*["']([^"'\n]+)["']/g;

/** What a specifier may leave out: the extension, or the whole `index` file of a directory. */
const IMPORT_SUFFIXES = ["", ".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs", "/index.ts", "/index.tsx", "/index.js", "/index.jsx"];

/** The path with `.` and `..` resolved; undefined when it climbs above the root. */
function normalizePath(path: string): string | undefined {
  const parts: string[] = [];
  for (const segment of path.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!parts.length) return undefined;
      parts.pop();
    } else parts.push(segment);
  }
  return parts.join("/");
}

/** The file of `known` an import of `specifier` from `from` names, if any: relative and `@/` imports only. */
function resolveImport(from: string, specifier: string, known: ReadonlySet<string>): string | undefined {
  const bare = specifier.replace(/[?#].*$/, "");
  const directory = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
  // `@/` usually points at `src/`, sometimes at the root.
  const bases = bare.startsWith("@/") ? [`src/${bare.slice(2)}`, bare.slice(2)] : /^\.\.?\//.test(bare) ? [`${directory}/${bare}`] : [];
  for (const base of bases) {
    const normalized = normalizePath(base);
    if (!normalized) continue;
    // An ESM-style `./a.js` names `a.ts` in a TypeScript project.
    const stems = /\.[mc]?jsx?$/.test(normalized) ? [normalized, normalized.replace(/\.([mc]?)js(x?)$/, ".$1ts$2")] : [normalized];
    for (const stem of stems) {
      const match = IMPORT_SUFFIXES.map((suffix) => `${stem}${suffix}`).find((candidate) => known.has(candidate));
      if (match) return match;
    }
  }
  return undefined;
}

/**
 * The files of `known` that `files` import (relative and `@/` imports), in
 * the order they are imported, each once; the files themselves left out.
 */
export function importedPaths(files: readonly RepositoryFile[], known: ReadonlySet<string>): string[] {
  const own = new Set(files.map((file) => file.path));
  const imported: string[] = [];
  for (const file of files) {
    for (const match of file.content.matchAll(IMPORT_SPECIFIER)) {
      const path = resolveImport(file.path, match[1], known);
      if (path && !own.has(path) && !imported.includes(path)) imported.push(path);
    }
  }
  return imported;
}

/** What Product Design draws from: the files the answer rests on, else everything read for it. */
export function filesForDrawing(read: readonly RepositoryFile[], cited: readonly string[]): RepositoryFile[] {
  const relied = read.filter((file) => cited.includes(file.path));
  return relied.length ? relied : [...read];
}

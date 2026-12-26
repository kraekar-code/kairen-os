/**
 * Hardcoded colors a pull request adds, found deterministically on the added
 * lines of its diff. Code Review reports them as remarks, never as a reason
 * to send the pull request back.
 */

export interface HardcodedColor {
  file: string;
  /** Line number in the file after the change. */
  line: number;
  /** The color as written: `#ff0000`, `rgb(0 0 0)`. */
  color: string;
}

/** A file of a pull request, with its unified-diff patch when GitHub gives one. */
export interface DiffFile {
  filename: string;
  patch?: string | null;
}

const CHECKED_FILE = /\.(tsx|ts|css)$/i;
const HEX = /(?<![\w&#-])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/gi;
const FUNCTION = /\b(?:rgba?|hsla?)\(/gi;
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The colors written on one line of code. */
function colorsIn(content: string): string[] {
  const found: string[] = [];
  for (const match of content.matchAll(HEX)) found.push(match[0]);
  for (const match of content.matchAll(FUNCTION)) {
    const start = match.index ?? 0;
    const end = content.indexOf(")", start);
    found.push(content.slice(start, end === -1 ? undefined : end + 1));
  }
  return found;
}

/**
 * The hardcoded colors on the lines the patches add, in `.tsx`, `.ts` and
 * `.css` files outside `designSystemPath` (the design system defines colors;
 * it does not misuse them).
 */
export function findHardcodedColors(files: readonly DiffFile[], designSystemPath?: string): HardcodedColor[] {
  const folder = designSystemPath ? (designSystemPath.endsWith("/") ? designSystemPath : `${designSystemPath}/`) : undefined;
  const findings: HardcodedColor[] = [];
  for (const file of files) {
    if (!file.patch || !CHECKED_FILE.test(file.filename)) continue;
    if (folder && file.filename.startsWith(folder)) continue;
    let line = 0;
    for (const raw of file.patch.split("\n")) {
      const hunk = HUNK.exec(raw);
      if (hunk) {
        line = Number(hunk[1]);
        continue;
      }
      if (raw.startsWith("+")) {
        for (const color of colorsIn(raw.slice(1))) findings.push({ file: file.filename, line, color });
        line += 1;
      } else if (raw.startsWith(" ")) {
        line += 1;
      }
    }
  }
  return findings;
}

/** At most this many remarks name a color; the rest are counted. */
const MAX_REMARKS = 10;

/** The remarks Code Review keeps on its verdict for these findings. */
export function hardcodedColorRemarks(findings: readonly HardcodedColor[]): string[] {
  const remarks = findings.slice(0, MAX_REMARKS).map((finding) => `Hardcoded color ${finding.color} added at ${finding.file}:${finding.line}: use a design-system token instead.`);
  if (findings.length > MAX_REMARKS) remarks.push(`${findings.length - MAX_REMARKS} more hardcoded colors were added.`);
  return remarks;
}

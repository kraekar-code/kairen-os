import Link from "next/link";
import type { ReactNode } from "react";

/**
 * The Markdown subset the Explorer and the Assistant write, built as React
 * elements and never as HTML: a "<" is text (except the collapsible section
 * below), a link is shown only for http(s), and a color is only one of five
 * named tones mapped to design tokens. Partial input (an unclosed marker, a
 * table still missing its rows, a section not yet closed) stays readable
 * text, so a reply can be rendered while it streams.
 *
 * A collapsible section is the one HTML form recognized, on its own lines:
 * "<details>" (or "<details open>"), an optional "<summary>Title</summary>"
 * (on the same line or the next), the content as blocks, "</details>". It
 * becomes a React <details>, folded unless opened, so an answer can keep its
 * detail behind a title the reader opens on demand.
 */
const TONES = {
  success: "font-medium text-success-strong",
  warning: "font-medium text-warning-strong",
  danger: "font-medium text-danger-strong",
  info: "font-medium text-info-strong",
  accent: "font-medium text-accent-strong",
} as const;

const RICH_INLINE = /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^\n]+?)\*\*|~~([^\n]+?)~~|==([^\n]+?)==|:(success|warning|danger|info|accent)\[([^\]\n]+)\]|\*(?![\s*])([^*\n]+?)\*/g;

// With references on, any other Markdown link (relative, mailto:, …) is kept as plain text so its label is not linked.
// The regex only finds the "[label](" opener; linkEnd then scans the destination (escapes, balanced parentheses, any depth).
const RICH_INLINE_REFERENCES = new RegExp(`${RICH_INLINE.source}|(\\[[^\\]\\n]+\\]\\()`, "g");

/** Index just after the ")" closing a link destination that starts at `from`, or -1 when it is not closed on this line. */
function linkEnd(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const char = text[i];
    if (char === "\n") return -1;
    if (char === "\\") i++;
    else if (char === "(") depth++;
    else if (char === ")") {
      if (depth === 0) return i + 1;
      depth--;
    }
  }
  return -1;
}

/** Opt-in: link "Mission #N" and "Exploration #N" in plain text to this project's pages. */
export type RichReferences = { slug: string };

const REFERENCE = /\b(Mission|Exploration) #(\d+)\b/g;

function referenceNodes(text: string, references: RichReferences | undefined, keyBase: number): ReactNode[] {
  if (!references) return [text];
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(REFERENCE)) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    last = match.index + match[0].length;
    const section = match[1] === "Mission" ? "missions" : "explore";
    nodes.push(
      <Link key={`${keyBase}-${match.index}`} href={`/projects/${encodeURIComponent(references.slug)}/${section}/${match[2]}`} className="inline-flex rounded-md bg-accent-soft px-1.5 py-px text-[12px] font-semibold text-accent-strong">
        {match[0]}
      </Link>,
    );
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function richInline(text: string, references?: RichReferences): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  const pattern = new RegExp(references ? RICH_INLINE_REFERENCES : RICH_INLINE);
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const key = nodes.length;
    let link: string | undefined;
    if (match[10] !== undefined) {
      const end = linkEnd(text, match.index + match[0].length);
      if (end === -1) {
        pattern.lastIndex = match.index + 1;
        continue;
      }
      link = text.slice(match.index, end);
      pattern.lastIndex = end;
    }
    if (match.index > last) nodes.push(...referenceNodes(text.slice(last, match.index), references, last));
    last = link === undefined ? match.index + match[0].length : match.index + link.length;
    if (link !== undefined) nodes.push(link);
    else if (match[1] !== undefined) {
      nodes.push(
        <code key={key} className="rounded bg-surface-alt px-1.5 py-px font-mono text-[12px]">
          {match[1]}
        </code>,
      );
    } else if (match[2] !== undefined) {
      nodes.push(
        <a key={key} href={match[3]} target="_blank" rel="noopener noreferrer" className="font-medium text-accent-strong underline decoration-accent-soft underline-offset-2 [overflow-wrap:anywhere] hover:decoration-accent-strong hover:underline">
          {richInline(match[2])}
        </a>,
      );
    } else if (match[4] !== undefined) nodes.push(<strong key={key}>{richInline(match[4], references)}</strong>);
    else if (match[5] !== undefined) nodes.push(<del key={key}>{richInline(match[5], references)}</del>);
    else if (match[6] !== undefined) {
      nodes.push(
        <mark key={key} className="rounded bg-warning-soft px-0.5 text-foreground">
          {richInline(match[6], references)}
        </mark>,
      );
    } else if (match[7] !== undefined) {
      nodes.push(
        <span key={key} className={TONES[match[7] as keyof typeof TONES]}>
          {richInline(match[8], references)}
        </span>,
      );
    } else nodes.push(<em key={key}>{richInline(match[9], references)}</em>);
  }
  if (last < text.length) nodes.push(...referenceNodes(text.slice(last), references, last));
  return nodes;
}

type ListItem = { indent: number; ordered: boolean; text: string };

const LIST_LINE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const FENCE = /^\s*```/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;

function listItem(line: string): ListItem | null {
  const match = LIST_LINE.exec(line);
  if (!match) return null;
  return { indent: match[1].replace(/\t/g, "    ").length, ordered: /\d/.test(match[2]), text: match[3] };
}

function buildList(items: ListItem[], start: number, key: number, references?: RichReferences): [ReactNode, number] {
  const base = items[start].indent;
  const ordered = items[start].ordered;
  const children: ReactNode[] = [];
  let pos = start;
  while (pos < items.length && !(items[pos].indent < base || (items[pos].indent === base && items[pos].ordered !== ordered))) {
    const content: ReactNode[] = [...richInline(items[pos].text, references)];
    pos += 1;
    if (pos < items.length && items[pos].indent > base) {
      const [nested, next] = buildList(items, pos, pos, references);
      content.push(nested);
      pos = next;
    }
    children.push(<li key={children.length}>{content}</li>);
  }
  const Tag = ordered ? "ol" : "ul";
  return [
    <Tag key={key} className={ordered ? "list-decimal space-y-1 pl-5 marker:text-muted-foreground" : "list-disc space-y-1 pl-5 marker:text-muted-foreground"}>
      {children}
    </Tag>,
    pos,
  ];
}

function cells(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

const ALIGN = { left: "text-left", center: "text-center", right: "text-right" } as const;

function alignment(cell: string): keyof typeof ALIGN {
  if (cell.startsWith(":") && cell.endsWith(":")) return "center";
  return cell.endsWith(":") ? "right" : "left";
}

const DETAILS_OPEN = /^\s*<details(\s+open)?>\s*(?:<summary>(.*?)<\/summary>)?\s*$/i;
const DETAILS_SUMMARY = /^\s*<summary>(.*?)<\/summary>\s*$/i;
const DETAILS_CLOSE = /^\s*<\/details>\s*$/i;
/** The title of a section whose summary is missing. */
const DETAILS_DEFAULT_SUMMARY = "Details";

function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index];
  return FENCE.test(line) || HEADING.test(line) || /^\s*>/.test(line) || LIST_LINE.test(line) || DETAILS_OPEN.test(line) || DETAILS_CLOSE.test(line) || (line.includes("|") && index + 1 < lines.length && TABLE_SEPARATOR.test(lines[index + 1]) && lines[index + 1].includes("-"));
}

/** The lines of a collapsible section: its summary, its content and the line after it (the end when it is not closed yet). */
function detailsSection(lines: string[], index: number): { open: boolean; summary: string; content: string[]; next: number } {
  const head = DETAILS_OPEN.exec(lines[index])!;
  const open = Boolean(head[1]);
  let summary = head[2]?.trim() ?? "";
  let pos = index + 1;
  while (pos < lines.length && !lines[pos].trim()) pos += 1;
  if (!summary && pos < lines.length && DETAILS_SUMMARY.test(lines[pos])) {
    summary = DETAILS_SUMMARY.exec(lines[pos])![1].trim();
    pos += 1;
  }
  const content: string[] = [];
  let depth = 0;
  for (; pos < lines.length; pos += 1) {
    if (DETAILS_OPEN.test(lines[pos])) depth += 1;
    else if (DETAILS_CLOSE.test(lines[pos])) {
      if (depth === 0) return { open, summary: summary || DETAILS_DEFAULT_SUMMARY, content, next: pos + 1 };
      depth -= 1;
    }
    content.push(lines[pos]);
  }
  return { open, summary: summary || DETAILS_DEFAULT_SUMMARY, content, next: pos };
}

function parseBlocks(lines: string[], references?: RichReferences): ReactNode[] {
  const blocks: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const key = blocks.length;
    if (!line.trim()) {
      index += 1;
    } else if (DETAILS_OPEN.test(line)) {
      const section = detailsSection(lines, index);
      index = section.next;
      blocks.push(
        <details key={key} open={section.open || undefined} className="my-2 rounded-xl border border-surface-border px-3.5 py-2.5">
          <summary className="cursor-pointer select-none text-[13px] font-semibold text-foreground hover:text-accent-strong pointer-coarse:min-h-11 pointer-coarse:leading-[2.75rem]">{richInline(section.summary, references)}</summary>
          <div className="mt-2 [&>ol]:mb-2 [&>ul]:mb-2">{parseBlocks(section.content, references)}</div>
        </details>,
      );
    } else if (DETAILS_CLOSE.test(line)) {
      // A close with no open section: nothing to show.
      index += 1;
    } else if (FENCE.test(line)) {
      const code: string[] = [];
      for (index += 1; index < lines.length && !FENCE.test(lines[index]); index += 1) code.push(lines[index]);
      index += 1;
      blocks.push(
        <pre key={key} className="my-2 max-w-full overflow-x-auto rounded-lg border border-surface-border bg-surface-alt p-3 font-mono text-xs leading-5">
          {code.join("\n")}
        </pre>,
      );
    } else if (HEADING.test(line)) {
      const [, hashes, title] = HEADING.exec(line)!;
      const Tag = hashes.length <= 2 ? "h3" : "h4";
      blocks.push(
        <Tag key={key} className={hashes.length <= 2 ? "mb-1.5 mt-4 text-sm font-semibold text-foreground first:mt-0" : "mb-1.5 mt-4 text-[13px] font-semibold text-foreground first:mt-0"}>
          {richInline(title, references)}
        </Tag>,
      );
      index += 1;
    } else if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      for (; index < lines.length && /^\s*>/.test(lines[index]); index += 1) quote.push(lines[index].replace(/^\s*>\s?/, ""));
      blocks.push(
        <blockquote key={key} className="border-l-2 border-surface-border-strong pl-3 text-muted-foreground">
          {quote.map((part, i) => (
            <p key={i}>{richInline(part, references)}</p>
          ))}
        </blockquote>,
      );
    } else if (LIST_LINE.test(line)) {
      const items: ListItem[] = [];
      for (let item = listItem(lines[index]); index < lines.length && item; item = index < lines.length ? listItem(lines[index]) : null) {
        items.push(item);
        index += 1;
      }
      for (let pos = 0; pos < items.length; ) {
        const [list, next] = buildList(items, pos, blocks.length, references);
        blocks.push(list);
        pos = next;
      }
    } else if (line.includes("|") && index + 1 < lines.length && lines[index + 1].includes("-") && TABLE_SEPARATOR.test(lines[index + 1])) {
      const head = cells(line);
      const aligns = cells(lines[index + 1]).map(alignment);
      const rows: string[][] = [];
      for (index += 2; index < lines.length && lines[index].trim() && lines[index].includes("|"); index += 1) rows.push(cells(lines[index]));
      const cellClass = (column: number) => `border-b border-surface-border px-2 py-1 text-xs ${ALIGN[aligns[column] ?? "left"]}`;
      blocks.push(
        <div key={key} className="my-2 max-w-full overflow-x-auto">
          <table className="w-full border-collapse">
            <thead className="bg-surface-alt">
              <tr>
                {head.map((cell, column) => (
                  <th key={column} scope="col" className={`${cellClass(column)} font-semibold`}>
                    {richInline(cell, references)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, r) => (
                <tr key={r}>
                  {head.map((_, column) => (
                    <td key={column} className={cellClass(column)}>
                      {richInline(row[column] ?? "", references)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
    } else {
      const paragraph = [line.trim()];
      for (index += 1; index < lines.length && lines[index].trim() && !startsBlock(lines, index); index += 1) paragraph.push(lines[index].trim());
      blocks.push(
        <p key={key} className="mb-2 last:mb-0">
          {paragraph.map((part, i) => (
            <span key={i}>
              {i > 0 ? <br /> : null}
              {richInline(part, references)}
            </span>
          ))}
        </p>,
      );
    }
  }
  return blocks;
}

export function RichAnswerText({ text, references }: { text: string; references?: RichReferences }) {
  const blocks = parseBlocks(text.replace(/\r\n?/g, "\n").split("\n"), references);
  return <div className="min-w-0 break-words text-[13px] leading-6 text-foreground [&>ol]:mb-2 [&>ul]:mb-2">{blocks}</div>;
}

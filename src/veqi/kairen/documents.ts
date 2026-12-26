import type { ServiceCallRecorder } from "@/lib/control-plane/service-calls";
import { inflateRawSync } from "node:zlib";
import { ANTHROPIC_MESSAGES_URL } from "@/veqi/core/anthropic-model";
import type { VeqiAttachment, VeqiDocumentExtract, VeqiDocumentFormat } from "@/veqi/core/types";

/**
 * The documents attached in Veqi Focus, read as structured text: a PDF by
 * Anthropic's Messages API (a document block it reads itself), a Word,
 * Excel or PowerPoint file (an Office Open XML zip, which Anthropic cannot
 * read) converted here first, from its XML, to text, tables and slides; a
 * slide's pictures then go to the same Messages API as images. Nothing else
 * reads a document: no parsing service, no library beyond Node's zlib.
 */

const FORMATS: Readonly<Record<string, VeqiDocumentFormat>> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "word",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "excel",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "powerpoint",
};

/** The document format of a content type; undefined for what is not read as a document. */
export function documentFormat(contentType: string): VeqiDocumentFormat | undefined {
  return FORMATS[contentType.split(";")[0].trim().toLowerCase()];
}

export const DOCUMENT_LIMITS = {
  /** An Office file read whole. */
  fileBytes: 50 * 1024 * 1024,
  /** One part of the zip, once inflated. */
  partBytes: 64 * 1024 * 1024,
  /** What an extract keeps of the document's text. */
  chars: 100_000,
  /** A sheet's rows. */
  rows: 500,
  /** The pictures of a presentation shown to the model, and the size of each. */
  images: 8,
  imageBytes: 3 * 1024 * 1024,
};

export class DocumentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DocumentError";
  }
}

// ----- zip ---------------------------------------------------------------------------------

export interface ZipArchive {
  names: string[];
  read(name: string): Uint8Array | undefined;
  text(name: string): string | undefined;
}

/** An Office file's parts, read from its zip directory; a part inflates when read. */
export function openZip(bytes: Uint8Array): ZipArchive {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at--) {
    if (view.getUint32(at, true) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new DocumentError("The file is not an Office document");
  const decoder = new TextDecoder();
  const entries = new Map<string, { method: number; compressed: number; size: number; offset: number }>();
  let at = view.getUint32(end + 16, true);
  for (let index = view.getUint16(end + 10, true); index > 0; index--) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) throw new DocumentError("The document is damaged");
    const nameLength = view.getUint16(at + 28, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    entries.set(name, { method: view.getUint16(at + 10, true), compressed: view.getUint32(at + 20, true), size: view.getUint32(at + 24, true), offset: view.getUint32(at + 42, true) });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  const read = (name: string): Uint8Array | undefined => {
    const entry = entries.get(name);
    if (!entry) return undefined;
    if (entry.size > DOCUMENT_LIMITS.partBytes) throw new DocumentError("The document is too large to read");
    if (entry.offset + 30 > bytes.length || view.getUint32(entry.offset, true) !== 0x04034b50) throw new DocumentError("The document is damaged");
    const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
    const data = bytes.subarray(start, start + entry.compressed);
    if (entry.method === 0) return data;
    if (entry.method === 8) return new Uint8Array(inflateRawSync(data, { maxOutputLength: DOCUMENT_LIMITS.partBytes }));
    throw new DocumentError("The document uses a compression Kairen does not read");
  };
  return {
    names: [...entries.keys()],
    read,
    text: (name) => {
      const data = read(name);
      return data ? decoder.decode(data) : undefined;
    },
  };
}

// ----- xml ---------------------------------------------------------------------------------

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** XML character data as text. */
export function xmlText(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, entity: string) => {
    if (entity[0] !== "#") return ENTITIES[entity.toLowerCase()] ?? whole;
    const code = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

function attr(attributes: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes);
  return match ? xmlText(match[1]) : undefined;
}

/** A part's path, from the part that names it and the relative target it gives. */
export function resolvePart(from: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = from.split("/").slice(0, -1);
  for (const segment of target.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment && segment !== ".") parts.push(segment);
  }
  return parts.join("/");
}

/** A part's relationships, by id: the path each points to and its type. */
function relationships(zip: ZipArchive, part: string): Map<string, { path: string; type: string }> {
  const slash = part.lastIndexOf("/");
  const xml = zip.text(`${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`) ?? "";
  const out = new Map<string, { path: string; type: string }>();
  for (const [, attributes] of xml.matchAll(/<Relationship\b([^>]*)>/g)) {
    const id = attr(attributes, "Id");
    const target = attr(attributes, "Target");
    if (id && target && attr(attributes, "TargetMode") !== "External") out.set(id, { path: resolvePart(part, target), type: attr(attributes, "Type") ?? "" });
  }
  return out;
}

/** Cells as a Markdown table, the first row as its header. */
export function markdownTable(rows: readonly (readonly string[])[]): string {
  if (rows.length === 0) return "";
  const width = Math.max(...rows.map((row) => row.length));
  const line = (row: readonly string[]) => `| ${Array.from({ length: width }, (_, index) => (row[index] ?? "").replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ")).join(" | ")} |`;
  return [line(rows[0]), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line)].join("\n");
}

// ----- Word --------------------------------------------------------------------------------

function wordParagraph(xml: string): string {
  let text = "";
  for (const [token, run] of xml.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g)) text += run !== undefined ? xmlText(run) : token === "<w:tab/>" ? "\t" : "\n";
  return text.trim();
}

/** A Word document (.docx) as sections, one per heading, its tables as Markdown. */
export function wordExtract(zip: ZipArchive): VeqiDocumentExtract {
  const xml = zip.text("word/document.xml");
  if (!xml) throw new DocumentError("The Word document has no body");
  const body = /<w:body\b[\s\S]*<\/w:body>/.exec(xml)?.[0] ?? xml;
  const sections: VeqiDocumentExtract["sections"] = [];
  let current = { title: "Document", lines: [] as string[] };
  const close = () => {
    if (current.lines.length) sections.push({ title: current.title, text: current.lines.join("\n") });
  };
  for (const chunk of body.split(/(<w:tbl\b[\s\S]*?<\/w:tbl>)/)) {
    if (chunk.startsWith("<w:tbl")) {
      const rows = [...chunk.matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/g)].map(([row]) => [...row.matchAll(/<w:tc\b[\s\S]*?<\/w:tc>/g)].map(([cell]) => [...cell.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].map(([p]) => wordParagraph(p)).filter(Boolean).join(" ")));
      if (rows.length) current.lines.push(markdownTable(rows));
      continue;
    }
    for (const [paragraph] of chunk.matchAll(/<w:p\b[^>]*\/>|<w:p\b[\s\S]*?<\/w:p>/g)) {
      const text = wordParagraph(paragraph);
      if (!text) continue;
      if (/<w:pStyle w:val="(?:Heading|Titre|Title)\d*"/i.test(paragraph)) {
        close();
        current = { title: text, lines: [] };
      } else current.lines.push(/<w:numPr>/.test(paragraph) ? `- ${text}` : text);
    }
  }
  close();
  return { format: "word", sections };
}

// ----- Excel -------------------------------------------------------------------------------

function columnIndex(reference: string): number {
  let index = 0;
  for (const letter of /^[A-Z]+/i.exec(reference)?.[0].toUpperCase() ?? "") index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

function runsText(xml: string): string {
  return [...xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map(([, text]) => xmlText(text)).join("");
}

/** A workbook (.xlsx) as one table per sheet, in the workbook's order. */
export function excelExtract(zip: ZipArchive): VeqiDocumentExtract {
  const workbook = zip.text("xl/workbook.xml");
  if (!workbook) throw new DocumentError("The workbook has no sheets");
  const links = relationships(zip, "xl/workbook.xml");
  const shared = [...(zip.text("xl/sharedStrings.xml") ?? "").matchAll(/<si\b[\s\S]*?<\/si>/g)].map(([item]) => runsText(item));
  let truncated = false;
  const sections: VeqiDocumentExtract["sections"] = [];
  for (const [, attributes] of workbook.matchAll(/<sheet\b([^>]*)>/g)) {
    const path = links.get(attr(attributes, "r:id") ?? "")?.path;
    const xml = path ? zip.text(path) : undefined;
    if (!xml) continue;
    const grid: string[][] = [];
    for (const [, rowXml] of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      if (grid.length >= DOCUMENT_LIMITS.rows) {
        truncated = true;
        break;
      }
      const row: string[] = [];
      for (const [, cellAttributes, inner = ""] of (rowXml ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const reference = attr(cellAttributes, "r");
        const type = attr(cellAttributes, "t");
        const value = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        const text = type === "s" ? (shared[Number(value)] ?? "") : type === "inlineStr" ? runsText(inner) : type === "b" ? (value === "1" ? "TRUE" : "FALSE") : xmlText(value ?? "");
        row[reference ? columnIndex(reference) : row.length] = text;
      }
      if (row.some((cell) => cell?.trim())) grid.push(Array.from(row, (cell) => cell ?? ""));
    }
    sections.push({ title: attr(attributes, "name") ?? `Sheet ${sections.length + 1}`, text: grid.length ? markdownTable(grid) : "(empty sheet)", rows: grid });
  }
  return { format: "excel", sections, ...(truncated ? { truncated } : {}) };
}

// ----- PowerPoint --------------------------------------------------------------------------

const IMAGE_TYPES: Readonly<Record<string, string>> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

/** A picture of a slide, as an image the Messages API reads. */
export interface SlideImage {
  slide: number;
  mediaType: string;
  data: string;
}

function slideText(xml: string): string[] {
  return [...xml.matchAll(/<a:p\b[\s\S]*?<\/a:p>/g)].map(([paragraph]) => [...paragraph.matchAll(/<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/g)].map(([, text]) => xmlText(text)).join("").trim()).filter(Boolean);
}

/** A presentation (.pptx) as one section per slide, in the deck's order, with its speaker notes; its pictures as images. */
export function powerpointSlides(zip: ZipArchive): { extract: VeqiDocumentExtract; images: SlideImage[] } {
  const presentation = zip.text("ppt/presentation.xml");
  if (!presentation) throw new DocumentError("The presentation has no slides");
  const links = relationships(zip, "ppt/presentation.xml");
  const sections: VeqiDocumentExtract["sections"] = [];
  const images: SlideImage[] = [];
  for (const [, attributes] of presentation.matchAll(/<p:sldId\b([^>]*)>/g)) {
    const path = links.get(attr(attributes, "r:id") ?? "")?.path;
    const xml = path ? zip.text(path) : undefined;
    if (!path || !xml) continue;
    const number = sections.length + 1;
    const lines = slideText(xml);
    for (const link of relationships(zip, path).values()) {
      if (link.type.endsWith("/notesSlide")) {
        const notes = slideText(zip.text(link.path) ?? "").filter((line) => !/^\d+$/.test(line));
        if (notes.length) lines.push(`Notes: ${notes.join(" ")}`);
      } else if (link.type.endsWith("/image") && images.length < DOCUMENT_LIMITS.images) {
        const mediaType = IMAGE_TYPES[link.path.split(".").pop()?.toLowerCase() ?? ""];
        const data = mediaType ? zip.read(link.path) : undefined;
        if (mediaType && data && data.byteLength <= DOCUMENT_LIMITS.imageBytes) images.push({ slide: number, mediaType, data: Buffer.from(data).toString("base64") });
      }
    }
    sections.push({ title: `Slide ${number}`, text: lines.join("\n") || "(no text)" });
  }
  return { extract: { format: "powerpoint", sections }, images };
}

// ----- Anthropic ---------------------------------------------------------------------------

type Block = Record<string, unknown>;
type AnthropicReadUsage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };

/** One Messages API call reading the blocks given (a document, images) as the prompt asks; the text it answers. */
export type DocumentReader = (request: { blocks: Block[]; prompt: string }, signal?: AbortSignal) => Promise<string>;

export function anthropicDocumentReader(options: { apiKey: string; model: string; fetch?: typeof fetch; record?: ServiceCallRecorder; ownerId?: string }): DocumentReader {
  return async ({ blocks, prompt }, signal) => {
    const startedAt = Date.now();
    // Each read is recorded with what it cost (Veqi's documents, in the Costs pages).
    const record = (outcome: "succeeded" | "failed", usage?: AnthropicReadUsage, errorCode?: string) =>
      options.record?.({
        provider: "anthropic",
        model: options.model,
        purpose: "veqi_document_read",
        agent: "veqi",
        ...(options.ownerId ? { ownerId: options.ownerId } : {}),
        outcome,
        ...(errorCode ? { errorCode } : {}),
        latencyMs: Date.now() - startedAt,
        ...(usage ? { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cachedInputTokens: usage.cache_read_input_tokens, cacheWriteInputTokens: usage.cache_creation_input_tokens } : {}),
      });
    const response = await (options.fetch ?? fetch)(ANTHROPIC_MESSAGES_URL, {
      method: "POST",
      headers: { "x-api-key": options.apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: options.model, max_tokens: 16_000, messages: [{ role: "user", content: [...blocks, { type: "text", text: prompt }] }] }),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      await record("failed", undefined, `http_${response.status}`);
      throw new DocumentError(`Anthropic could not read the document (HTTP ${response.status})`);
    }
    const payload = (await response.json()) as { content?: Array<{ type?: string; text?: string }>; usage?: AnthropicReadUsage };
    await record("succeeded", payload.usage);
    return (payload.content ?? [])
      .filter((block) => block.type === "text")
      .map((block) => block.text ?? "")
      .join("")
      .trim();
  };
}

export const PDF_PROMPT =
  "Transcribe the full text of this PDF, page by page, as plain text. Start each page with a line `=== Page N ===`. Keep headings, lists and the reading order; write tables as Markdown tables. Do not summarize, translate or comment.";

export const SLIDE_IMAGES_PROMPT = "Describe each picture above in one or two sentences, transcribing any text it shows. Answer one line per picture, as `Slide N: description`, and nothing else.";

/** A PDF's transcript as sections, one per page the transcript marks. */
export function pdfSections(transcript: string): VeqiDocumentExtract["sections"] {
  const parts = transcript.split(/^=== Page (\d+) ===\s*$/m);
  const sections: VeqiDocumentExtract["sections"] = [];
  if (parts[0].trim()) sections.push({ title: "Document", text: parts[0].trim() });
  for (let index = 1; index < parts.length; index += 2) {
    const text = (parts[index + 1] ?? "").trim();
    if (text) sections.push({ title: `Page ${parts[index]}`, text });
  }
  return sections;
}

/** An extract cut to `DOCUMENT_LIMITS.chars` of text. */
function clipped(extract: VeqiDocumentExtract): VeqiDocumentExtract {
  let left = DOCUMENT_LIMITS.chars;
  const sections: VeqiDocumentExtract["sections"] = [];
  for (const section of extract.sections) {
    if (left <= 0) break;
    const cut = section.text.length > left;
    const { rows, ...rest } = section;
    // A table cut short is shown as its text.
    sections.push({ ...rest, text: cut ? `${section.text.slice(0, left)}…` : section.text, ...(rows && !cut ? { rows } : {}) });
    left -= section.text.length;
  }
  return { ...extract, sections, ...(extract.truncated || left < 0 ? { truncated: true } : {}) };
}

/** An extract as the text the model reads: each section under its title. */
export function documentExtractText(extract: VeqiDocumentExtract): string {
  const body = extract.sections.map((section) => `## ${section.title}\n${section.text}`).join("\n\n");
  return extract.truncated ? `${body}\n\n(The document was cut to fit.)` : body;
}

/**
 * An attached document's content: a PDF read by `reader` (none, none read),
 * an Office file fetched from the store and converted here, a presentation's
 * pictures then described by `reader` beside its slides. Undefined for a
 * file that is not a document.
 */
export async function extractDocument(attachment: Pick<VeqiAttachment, "url" | "name" | "contentType">, deps: { fetch: typeof fetch; reader?: DocumentReader; signal?: AbortSignal }): Promise<VeqiDocumentExtract | undefined> {
  const format = documentFormat(attachment.contentType);
  if (!format) return undefined;
  if (format === "pdf") {
    if (!deps.reader) return undefined;
    const transcript = await deps.reader({ blocks: [{ type: "document", source: { type: "url", url: attachment.url }, title: attachment.name }], prompt: PDF_PROMPT }, deps.signal);
    return clipped({ format, sections: pdfSections(transcript) });
  }
  const response = await deps.fetch(attachment.url, deps.signal ? { signal: deps.signal } : {});
  if (!response.ok) throw new DocumentError(`The document could not be fetched (HTTP ${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > DOCUMENT_LIMITS.fileBytes) throw new DocumentError("The document is too large to read");
  const zip = openZip(bytes);
  if (format === "word") return clipped(wordExtract(zip));
  if (format === "excel") return clipped(excelExtract(zip));
  const { extract, images } = powerpointSlides(zip);
  if (deps.reader && images.length) {
    const blocks = images.flatMap((image): Block[] => [
      { type: "text", text: `Picture on slide ${image.slide}:` },
      { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.data } },
    ]);
    const described = await deps.reader({ blocks, prompt: SLIDE_IMAGES_PROMPT }, deps.signal).catch(() => "");
    for (const [, slide, description] of described.matchAll(/^Slide (\d+):\s*(.+)$/gm)) {
      const section = extract.sections[Number(slide) - 1];
      if (section) section.text = section.text === "(no text)" ? `Picture: ${description.trim()}` : `${section.text}\nPicture: ${description.trim()}`;
    }
  }
  return clipped(extract);
}

import type { MissionAttachment } from "./types";

/**
 * Files attached to a mission request: design direction, mockups, screenshots,
 * specifications. The browser uploads them straight to Vercel Blob (the
 * function body limit is far below a design PDF), then hands the server only
 * their URLs; the server re-reads each blob's metadata from the store before
 * the mission keeps it, so a forged name, size or type never reaches an issue.
 *
 * Blobs are public — GitHub has to render them in the issue and the coding
 * agent has to open them — behind an unguessable random suffix.
 */

export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const ATTACHMENT_PREFIX = "missions/";

/**
 * Images a browser and GitHub render, PDFs, and HTML files — UI references
 * the owner built with an AI UI builder, read by the developer as source and
 * never rendered by Kairen. No SVG: it can carry script.
 */
export const ATTACHMENT_CONTENT_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/html"];
export const ATTACHMENT_ACCEPT = ".png,.jpg,.jpeg,.gif,.webp,.pdf,.html";

export function isHtmlAttachment(attachment: Pick<MissionAttachment, "contentType">): boolean {
  return attachment.contentType === "text/html";
}

/** How many files of which kinds and sizes a form accepts. */
export interface AttachmentLimits {
  maxFiles: number;
  maxBytes: number;
  contentTypes: readonly string[];
  /** The file picker's `accept`. */
  accept: string;
  /** What the accepted files are, for a refusal: "Images (PNG, JPEG, GIF, WebP) or PDF". */
  kinds: string;
}

export const MISSION_ATTACHMENT_LIMITS: AttachmentLimits = {
  maxFiles: MAX_ATTACHMENTS,
  maxBytes: MAX_ATTACHMENT_BYTES,
  contentTypes: ATTACHMENT_CONTENT_TYPES,
  accept: ATTACHMENT_ACCEPT,
  kinds: "Images (PNG, JPEG, GIF, WebP), PDF or HTML",
};

/** A question to the Explorer carries screenshots only: images, smaller, fewer. */
export const EXPLORATION_ATTACHMENT_LIMITS: AttachmentLimits = {
  maxFiles: 4,
  maxBytes: 5 * 1024 * 1024,
  contentTypes: ["image/png", "image/jpeg", "image/gif", "image/webp"],
  accept: ".png,.jpg,.jpeg,.gif,.webp",
  kinds: "Images (PNG, JPEG, GIF, WebP)",
};

/**
 * What the owner attaches in Veqi Focus: images and screenshots, PDFs and
 * common documents (text, Markdown, CSV, Word, Excel, PowerPoint). Kept as
 * files in the thread; Veqi reads the text, Markdown and CSV ones (and the
 * images and PDFs), the Office ones by their name only.
 */
export const FOCUS_DOCUMENT_CONTENT_TYPES: readonly string[] = [
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
];

export const FOCUS_ATTACHMENT_LIMITS: AttachmentLimits = {
  maxFiles: MAX_ATTACHMENTS,
  maxBytes: MAX_ATTACHMENT_BYTES,
  contentTypes: ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", ...FOCUS_DOCUMENT_CONTENT_TYPES],
  accept: ".png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.md,.csv,.docx,.xlsx,.pptx",
  kinds: "Images (PNG, JPEG, GIF, WebP), PDF or documents (TXT, MD, CSV, DOCX, XLSX, PPTX)",
};

/** Every type the upload route signs a token for: each form re-checks its own limits when it keeps a file. */
export const UPLOAD_CONTENT_TYPES: readonly string[] = [...new Set([...ATTACHMENT_CONTENT_TYPES, ...FOCUS_ATTACHMENT_LIMITS.contentTypes])];

/** The browser's type for a picked file; empty for a Markdown file on most systems, so read from its extension then. */
const TYPE_BY_EXTENSION: Record<string, string> = { md: "text/markdown", markdown: "text/markdown", csv: "text/csv", txt: "text/plain" };

export function attachmentContentType(file: { name: string; type: string }): string {
  const type = file.type.split(";")[0].trim().toLowerCase();
  if (type) return type;
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  return TYPE_BY_EXTENSION[extension] ?? "";
}

/** A project's logo or favicon: one image, small. */
export const PROJECT_IMAGE_LIMITS: AttachmentLimits = {
  maxFiles: 1,
  maxBytes: 2 * 1024 * 1024,
  contentTypes: ["image/png", "image/jpeg", "image/gif", "image/webp"],
  accept: ".png,.jpg,.jpeg,.gif,.webp",
  kinds: "Images (PNG, JPEG, GIF, WebP)",
};

/** Why the browser refuses a picked file before uploading it, or undefined when it may go. */
export function attachmentProblem(file: { type: string; size: number; name?: string }, limits: AttachmentLimits = MISSION_ATTACHMENT_LIMITS): string | undefined {
  if (!limits.contentTypes.includes(attachmentContentType({ name: file.name ?? "", type: file.type }))) return `${limits.kinds} only`;
  if (file.size > limits.maxBytes) return `Larger than ${formatBytes(limits.maxBytes)}`;
  return undefined;
}

export class AttachmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AttachmentError";
  }
}

/** What the browser sends back after its uploads: the blob URL and the file's own name. */
export interface AttachmentReference {
  url: string;
  name: string;
}

/** What the blob store says about a blob (`head` in @vercel/blob). */
export interface StoredBlob {
  url: string;
  pathname: string;
  contentType: string;
  size: number;
}

export function isImageAttachment(attachment: Pick<MissionAttachment, "contentType">): boolean {
  return attachment.contentType.startsWith("image/");
}

/**
 * What a file is, in a word or two. `text/html` is a mockup: one the
 * Explorer's designer drew, carried over from the exploration as its HTML
 * source, or one the owner attached as a UI reference.
 */
export function attachmentKind(attachment: Pick<MissionAttachment, "contentType">): string {
  if (attachment.contentType === "application/pdf") return "PDF";
  if (isHtmlAttachment(attachment)) return "HTML mockup";
  if (isImageAttachment(attachment)) return "image";
  return DOCUMENT_KINDS[attachment.contentType] ?? attachment.contentType;
}

const DOCUMENT_KINDS: Record<string, string> = {
  "text/plain": "Text",
  "text/markdown": "Markdown",
  "text/csv": "CSV",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PowerPoint",
};

/** The word a file card shows in place of a thumbnail: "PDF", "HTML", "Word"… */
export function attachmentBadge(attachment: Pick<MissionAttachment, "contentType">): string {
  if (isHtmlAttachment(attachment)) return "HTML";
  if (attachment.contentType === "application/pdf") return "PDF";
  return DOCUMENT_KINDS[attachment.contentType] ?? "File";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A display name safe inside markdown link text and a table cell. */
export function sanitizeAttachmentName(name: string): string {
  const cleaned = name
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[[\]()<>`|*_\\#!]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.slice(0, 120) || "attachment";
}

/** The `<meta>` that tells the browser which folder the account uploads to; absent with shared accounts. */
export const UPLOAD_FOLDER_META = "kairen-upload-folder";

/** The pathname the browser uploads to, in the account's `folder` when it has its own; the store appends a random suffix. */
export function attachmentPathname(filename: string, folder?: string): string {
  const basename = filename.split(/[\\/]/).pop() ?? "";
  const dot = basename.lastIndexOf(".");
  const extension = dot > 0 ? basename.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "") : "";
  const base = (dot > 0 ? basename.slice(0, dot) : basename)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .toLowerCase();
  return `${attachmentFolder(folder)}${base || "file"}${extension ? `.${extension}` : ""}`;
}

/** Where the files of an account with its own `folder` are; the shared place otherwise. */
export function attachmentFolder(folder: string | undefined): string {
  return folder ? `${ATTACHMENT_PREFIX}${folder}/` : ATTACHMENT_PREFIX;
}

/** The upload route only signs tokens for flat names under the attachment prefix, or in the account's own `folder` there. */
export function isAttachmentPathname(pathname: string, folder?: string): boolean {
  const prefix = attachmentFolder(folder);
  return pathname.startsWith(prefix) && /^[\w.-]+$/.test(pathname.slice(prefix.length)) && !pathname.includes("..");
}

/** A URL of a public Vercel Blob store — never an arbitrary host smuggled through the form. */
export function isBlobUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".public.blob.vercel-storage.com") && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Parses the composer's hidden `attachments` field (JSON); empty or absent means none. */
export function parseAttachmentReferences(raw: string, limits: AttachmentLimits = MISSION_ATTACHMENT_LIMITS): AttachmentReference[] {
  if (!raw.trim()) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new AttachmentError("The attachments could not be read; remove them and attach them again");
  }
  if (!Array.isArray(value)) throw new AttachmentError("The attachments could not be read; remove them and attach them again");
  if (value.length > limits.maxFiles) throw new AttachmentError(`Attach at most ${limits.maxFiles} files`);
  const seen = new Set<string>();
  return value.flatMap((entry): AttachmentReference[] => {
    const url = typeof entry?.url === "string" ? entry.url : "";
    if (!isBlobUrl(url)) throw new AttachmentError("An attachment is not a file uploaded to Kairen");
    if (seen.has(url)) return [];
    seen.add(url);
    return [{ url, name: sanitizeAttachmentName(typeof entry?.name === "string" ? entry.name : "") }];
  });
}

function refusedTypeWords(limits: AttachmentLimits): string {
  const pdf = limits.contentTypes.includes("application/pdf");
  const html = limits.contentTypes.includes("text/html");
  if (pdf && html) return "an image, a PDF or an HTML file";
  if (pdf) return "an image or a PDF";
  return "a PNG, JPEG, GIF or WebP image";
}

/**
 * Checks every reference against the store: the blob must exist, sit under
 * the attachment prefix, and have an allowed type and size. The store's
 * metadata wins over anything the browser claimed. With `folder`, it must be
 * in that folder: the account's own.
 */
export async function verifyAttachments(
  references: readonly AttachmentReference[],
  head: (url: string) => Promise<StoredBlob>,
  limits: AttachmentLimits = MISSION_ATTACHMENT_LIMITS,
  folder?: string,
): Promise<MissionAttachment[]> {
  if (references.length > limits.maxFiles) throw new AttachmentError(`Attach at most ${limits.maxFiles} files`);
  return Promise.all(
    references.map(async (reference) => {
      let blob: StoredBlob;
      try {
        blob = await head(reference.url);
      } catch {
        throw new AttachmentError(`“${reference.name}” is no longer available; attach it again`);
      }
      const contentType = blob.contentType.split(";")[0].trim().toLowerCase();
      if (!isAttachmentPathname(blob.pathname, folder)) throw new AttachmentError(`“${reference.name}” is not a mission attachment`);
      if (!limits.contentTypes.includes(contentType)) throw new AttachmentError(`“${reference.name}” is not ${refusedTypeWords(limits)}`);
      if (blob.size > limits.maxBytes) throw new AttachmentError(`“${reference.name}” is larger than ${formatBytes(limits.maxBytes)}`);
      return { url: blob.url, name: reference.name, contentType, size: blob.size };
    }),
  );
}

/** Markdown for an issue or a comment: images inline, other files as links. */
export function attachmentsMarkdown(attachments: readonly MissionAttachment[]): string {
  return attachments
    .map((attachment) =>
      isImageAttachment(attachment)
        ? `- [${attachment.name}](${attachment.url}) (${formatBytes(attachment.size)})\n\n  ![${attachment.name}](${attachment.url})`
        : `- [${attachment.name}](${attachment.url}) (${attachmentKind(attachment)}, ${formatBytes(attachment.size)})`,
    )
    .join("\n");
}

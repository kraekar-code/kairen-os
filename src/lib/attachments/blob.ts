import { del, head, list, put } from "@vercel/blob";
import { attachmentFolder, attachmentPathname, MISSION_ATTACHMENT_LIMITS, parseAttachmentReferences, verifyAttachments, type AttachmentLimits, type AttachmentReference } from "@/lib/control-plane/domain/attachments";
import { MOCKUP_CONTENT_TYPE, mockupFileName } from "@/lib/control-plane/domain/mockups";
import type { ExplorationMockup, MissionAttachment } from "@/lib/control-plane/domain/types";
import { uploadFolder } from "./folder";

/**
 * Vercel Blob wiring for mission attachments (server only). Attachments are
 * offered only when the project's Blob store is connected, which sets
 * `BLOB_READ_WRITE_TOKEN`; without it the composer shows no attach button.
 */

export function attachmentsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.BLOB_READ_WRITE_TOKEN?.trim());
}

/** Checks files this account uploaded against the store. */
export function verifyUploads(ownerId: string, references: readonly AttachmentReference[], limits: AttachmentLimits): Promise<MissionAttachment[]> {
  return verifyAttachments(references, (url) => head(url), limits, uploadFolder(ownerId));
}

/** Reads the composer's hidden field and checks every file against the store. */
export async function attachmentsFromForm(ownerId: string, raw: string, limits: AttachmentLimits = MISSION_ATTACHMENT_LIMITS): Promise<MissionAttachment[]> {
  const references = parseAttachmentReferences(raw, limits);
  if (references.length === 0) return [];
  if (!attachmentsEnabled()) throw new Error("Attachments need a Vercel Blob store (BLOB_READ_WRITE_TOKEN)");
  return verifyUploads(ownerId, references, limits);
}

/** Stores a screenshot QA took on Kairen's runner, already checked (`Validation.recordVerdictScreenshot`), beside the mission's other files. */
export async function storeScreenshot(name: string, bytes: Uint8Array, contentType: string): Promise<string> {
  return (await put(attachmentPathname(name), Buffer.from(bytes), { access: "public", addRandomSuffix: true, contentType })).url;
}

/**
 * Removes attachments from Vercel Blob when their project is deleted.
 * Historical attachments can exist even if the store is no longer configured, so a
 * missing token with URLs still to delete must fail deletion rather than orphan them.
 */
export async function deleteAttachments(urls: readonly string[]): Promise<void> {
  if (urls.length === 0) return;
  if (!attachmentsEnabled()) {
    throw new Error("Cannot delete Blob attachments: BLOB_READ_WRITE_TOKEN is not configured");
  }
  await del([...urls]);
}

/** Every file in the account's own folder. */
async function* uploads(ownerId: string): AsyncGenerator<{ url: string; size: number }[]> {
  const folder = uploadFolder(ownerId);
  // Without a folder of its own, an account's files are among everyone's.
  if (!folder) throw new Error("This account has no folder of its own");
  let cursor: string | undefined;
  do {
    const page = await list({ prefix: attachmentFolder(folder), limit: 1000, ...(cursor ? { cursor } : {}) });
    yield page.blobs;
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
}

/** What the account's files weigh, in bytes. */
export async function uploadedBytes(ownerId: string): Promise<number> {
  let total = 0;
  for await (const files of uploads(ownerId)) for (const { size } of files) total += size;
  return total;
}

/** Removes every file the account uploaded, whether something still names it or not. */
export async function deleteUploads(ownerId: string): Promise<void> {
  // The whole list first: deleting while paging through it could skip some.
  const pages: string[][] = [];
  for await (const files of uploads(ownerId)) if (files.length) pages.push(files.map(({ url }) => url));
  for (const urls of pages) await del(urls);
}

/**
 * Stores an exploration's mockup as a file its mission carries: the HTML
 * source, served as plain text so the Blob host never renders it as a page.
 * The developer opens it like any other attachment.
 */
export async function publishMockup(mockup: ExplorationMockup, ownerId: string): Promise<MissionAttachment> {
  const name = mockupFileName(mockup);
  const blob = await put(attachmentPathname(name, uploadFolder(ownerId)), mockup.html, { access: "public", addRandomSuffix: true, contentType: "text/plain; charset=utf-8" });
  return { url: blob.url, name, contentType: MOCKUP_CONTENT_TYPE, size: Buffer.byteLength(mockup.html, "utf8") };
}

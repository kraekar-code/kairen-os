import { del, head, put } from "@vercel/blob";
import { attachmentPathname, MISSION_ATTACHMENT_LIMITS, parseAttachmentReferences, verifyAttachments, type AttachmentLimits, type AttachmentReference } from "@/lib/control-plane/domain/attachments";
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

/**
 * Stores an exploration's mockup as a file its mission carries: the HTML
 * source, served as plain text so the Blob host never renders it as a page.
 * The developer opens it like any other attachment.
 */
export async function publishMockup(mockup: ExplorationMockup): Promise<MissionAttachment> {
  const name = mockupFileName(mockup);
  const blob = await put(attachmentPathname(name), mockup.html, { access: "public", addRandomSuffix: true, contentType: "text/plain; charset=utf-8" });
  return { url: blob.url, name, contentType: MOCKUP_CONTENT_TYPE, size: Buffer.byteLength(mockup.html, "utf8") };
}

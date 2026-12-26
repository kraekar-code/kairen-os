"use client";

import { upload } from "@vercel/blob/client";
import { useId, useRef, useState } from "react";
import { attachmentContentType, attachmentPathname, attachmentProblem, FOCUS_ATTACHMENT_LIMITS, formatBytes, type AttachmentLimits, type AttachmentReference } from "@/lib/control-plane/domain/attachments";
import type { FocusAttachment } from "@/lib/control-plane/veqi-focus-wire";
import type { VeqiDocumentExtract } from "@/veqi/core/types";
import { AttachmentGallery } from "./outcomes";
import { cx } from "./ui";

/**
 * Files attached in Veqi Focus: picked (or pasted) in the composer, refused
 * there when Focus does not take their type or size, uploaded straight to
 * Vercel Blob in the background, then kept on the conversation, where they
 * show inline as the thread's thumbnails and file cards. Nothing waits on an
 * upload: the owner keeps typing, sending and talking to Veqi meanwhile.
 */

/** A file on its way: uploading (with its progress), or refused by the store or the server. */
export interface FocusUpload {
  key: string;
  name: string;
  size: number;
  progress: number;
  error?: string;
}

/** The files that may upload, and the line saying why the others may not; nothing refused, no line. */
export function planFocusUploads<T extends { name: string; type: string; size: number }>(files: readonly T[], limits: AttachmentLimits = FOCUS_ATTACHMENT_LIMITS): { accepted: T[]; refused?: string } {
  const accepted: T[] = [];
  const refused: string[] = [];
  for (const file of files) {
    const problem = attachmentProblem(file, limits);
    if (problem) refused.push(`“${file.name}” was not attached: ${problem}.`);
    else accepted.push(file);
  }
  return { accepted, ...(refused.length ? { refused: refused.join(" ") } : {}) };
}

/** Whether a drag carries files (not text or a link): only then does the composer take the drop. */
export function hasDraggedFiles(types: ArrayLike<string> | undefined): boolean {
  return Array.from(types ?? []).includes("Files");
}

/** Keeps an uploaded file on the conversation it was attached to; the error to show when it could not. */
export type KeepFocusAttachment = (reference: AttachmentReference) => Promise<string | undefined>;

export function useFocusAttachments(limits: AttachmentLimits = FOCUS_ATTACHMENT_LIMITS) {
  const [uploads, setUploads] = useState<FocusUpload[]>([]);
  const [refused, setRefused] = useState<string>();
  const counter = useRef(0);
  const pickerId = useId();

  const patch = (key: string, change: Partial<FocusUpload>) => setUploads((current) => current.map((item) => (item.key === key ? { ...item, ...change } : item)));
  const drop = (key: string) => setUploads((current) => current.filter((item) => item.key !== key));

  /** Checks the files first, then uploads what Focus takes, each on its own: `keep` runs once a file is in the store. */
  const add = (files: readonly File[], keep: KeepFocusAttachment) => {
    const plan = planFocusUploads(files, limits);
    setRefused(plan.refused);
    for (const file of plan.accepted) {
      const key = `f${++counter.current}`;
      setUploads((current) => [...current, { key, name: file.name, size: file.size, progress: 0 }]);
      void upload(attachmentPathname(file.name), file, {
        access: "public",
        handleUploadUrl: "/api/attachments",
        contentType: attachmentContentType(file),
        multipart: file.size > 8 * 1024 * 1024,
        onUploadProgress: ({ percentage }) => patch(key, { progress: percentage }),
      })
        .then(async (blob) => {
          patch(key, { progress: 100 });
          const error = await keep({ url: blob.url, name: file.name });
          if (error) patch(key, { error });
          // Kept: the file is in the thread now.
          else drop(key);
        })
        .catch((error: unknown) => patch(key, { error: error instanceof Error ? error.message : "Upload failed" }));
    }
  };

  return { uploads, refused, add, dismiss: drop, clearRefused: () => setRefused(undefined), pickerId, limits };
}

export type FocusAttachments = ReturnType<typeof useFocusAttachments>;

const PAPERCLIP = "M20.5 11.5l-8.1 8.1a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8";

/** The composer's paperclip: opens the file picker, which takes the types Focus accepts. */
export function FocusAttachButton({ pickerId, limits, onPick }: { pickerId: string; limits: AttachmentLimits; onPick: (files: File[]) => void }) {
  return (
    <>
      <input
        id={pickerId}
        type="file"
        multiple
        accept={limits.accept}
        className="hidden"
        onChange={(event) => {
          onPick([...(event.currentTarget.files ?? [])]);
          event.currentTarget.value = "";
        }}
      />
      <button
        type="button"
        aria-label="Attach a file"
        title={`${limits.kinds}, up to ${formatBytes(limits.maxBytes)} each — or paste them here`}
        onClick={() => document.getElementById(pickerId)?.click()}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-alt hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:h-11 pointer-coarse:w-11"
      >
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
          <path d={PAPERCLIP} />
        </svg>
      </button>
    </>
  );
}

/** Above the composer: why a file was refused, and the files uploading or failed. Nothing pending, nothing shown. */
export function FocusUploadList({ uploads, refused, onDismiss, onClearRefused }: { uploads: readonly FocusUpload[]; refused?: string; onDismiss: (key: string) => void; onClearRefused: () => void }) {
  if (uploads.length === 0 && !refused) return null;
  return (
    <div className="flex flex-col gap-1.5 px-2">
      {refused ? (
        <p role="alert" className="flex items-start gap-2 rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-strong">
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{refused}</span>
          <button type="button" onClick={onClearRefused} aria-label="Dismiss" className="shrink-0 text-danger-strong hover:text-foreground pointer-coarse:min-h-11">
            ×
          </button>
        </p>
      ) : null}
      {uploads.length ? (
        <ul aria-label="Uploads" className="flex flex-wrap gap-1.5">
          {uploads.map((item) => (
            <li
              key={item.key}
              className={cx("inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2 py-1 text-xs", item.error ? "border-danger-border bg-danger-soft text-danger-strong" : "veqi-focus-glass text-foreground")}
            >
              <span className="truncate" title={item.name}>
                {item.name}
              </span>
              {item.error ? (
                <>
                  <span role="alert" className="shrink-0">
                    — {item.error}
                  </span>
                  <button type="button" onClick={() => onDismiss(item.key)} aria-label={`Remove ${item.name}`} className="shrink-0 text-muted hover:text-foreground">
                    ×
                  </button>
                </>
              ) : (
                <span role="status" className="shrink-0 tabular-nums text-muted-foreground">
                  Uploading… {Math.round(item.progress)}%
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** The files of a message in the thread: the thumbnails and file cards the exploration chat shows, on the owner's side. */
export function FocusAttachmentCards({ attachments }: { attachments?: readonly FocusAttachment[] }) {
  if (!attachments?.length) return null;
  const extracted = attachments.filter((attachment) => attachment.extract?.sections.length);
  return (
    <>
      <AttachmentGallery attachments={attachments} className="justify-end" />
      {extracted.map((attachment) => (
        <FocusDocumentExtract key={attachment.url} name={attachment.name} extract={attachment.extract!} />
      ))}
    </>
  );
}

const FORMAT_LABELS: Record<VeqiDocumentExtract["format"], { unit: string; units: string }> = {
  pdf: { unit: "page", units: "pages" },
  word: { unit: "section", units: "sections" },
  excel: { unit: "sheet", units: "sheets" },
  powerpoint: { unit: "slide", units: "slides" },
};

/** What Veqi reads of an attached document, folded under its card: one block per page, section, sheet or slide, a sheet as a table. */
export function FocusDocumentExtract({ name, extract }: { name: string; extract: VeqiDocumentExtract }) {
  const count = extract.sections.length;
  const label = FORMAT_LABELS[extract.format];
  return (
    <details className="group ml-auto mt-2 w-full max-w-xl rounded-lg border border-surface-border bg-surface text-xs">
      <summary className="cursor-pointer list-none px-3 py-2 text-muted-foreground hover:text-foreground pointer-coarse:min-h-11">
        <span aria-hidden="true" className="mr-1 inline-block transition-transform group-open:rotate-90">
          ▸
        </span>
        Extracted content of <span className="font-medium text-foreground">{name}</span> · {count} {count === 1 ? label.unit : label.units}
        {extract.truncated ? " (cut to fit)" : ""}
      </summary>
      <div className="flex max-h-96 flex-col gap-3 overflow-y-auto border-t border-surface-border px-3 py-2">
        {extract.sections.map((section, index) => (
          <section key={index} aria-label={section.title}>
            <h5 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{section.title}</h5>
            {section.rows?.length ? (
              <div className="mt-1 overflow-x-auto">
                <table className="min-w-full border-collapse text-left">
                  <tbody>
                    {section.rows.map((row, rowIndex) => (
                      <tr key={rowIndex} className={cx("border-b border-surface-border", rowIndex === 0 && "font-semibold")}>
                        {row.map((cell, cellIndex) => (
                          <td key={cellIndex} className="whitespace-nowrap px-2 py-1 text-foreground">
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="mt-1 whitespace-pre-wrap leading-5 text-foreground [overflow-wrap:anywhere]">{section.text}</p>
            )}
          </section>
        ))}
      </div>
    </details>
  );
}

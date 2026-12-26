"use client";

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { upload } from "@vercel/blob/client";
import { useContext, useEffect, useId, useReducer } from "react";
import { DictationButton } from "@/components/speech/DictationButton";
import { useVoiceInput, VoiceTextarea } from "@/components/speech/VoiceTextarea";
import { attachmentPathname, attachmentProblem, formatBytes, isImageAttachment } from "@/lib/control-plane/domain/attachments";
import { INSTRUCTION_ATTACHMENT_LIMITS, INSTRUCTION_MAX_CHARS, type InstructionThreadItem } from "@/lib/control-plane/domain/instruction-thread";
import { useFlash } from "./flash";
import { buttonClass, cx, relativeTime } from "./ui";

/**
 * The mission page's "Provide instruction" panel (`domain/instruction-thread.ts`):
 * while the mission is blocked on a correction_limit or agent_failure decision
 * (`decisionId`), the owner writes one instruction, attaches at most one image
 * or PDF (up to 25 MB, checked here before the upload) and sends both to
 * Claude Code. Below, the panel's own comments thread: the instructions sent
 * and Claude Code's runs since. Without `decisionId` only the thread shows.
 * Keyed by the decision on the page, so a new blocker starts a fresh form.
 */

/** The picked file: checked, uploading to Vercel Blob, uploaded, or refused. */
export interface PickedFile {
  name: string;
  size: number;
  type: string;
  /** Object URL for the thumbnail of an image. */
  previewUrl?: string;
  width?: number;
  height?: number;
  progress: number;
  /** Set once uploaded. */
  url?: string;
  error?: string;
}

export interface PanelState {
  text: string;
  file?: PickedFile;
  sending: boolean;
  /** Sent: the button stays disabled until a new blocker remounts the panel or the form is reset. */
  sent: boolean;
  error?: string;
  message?: string;
}

export type PanelAction =
  | { type: "type"; text: string }
  | { type: "pick"; file: { name: string; size: number; type: string }; previewUrl?: string }
  | { type: "measured"; width: number; height: number }
  | { type: "progress"; progress: number }
  | { type: "uploaded"; url: string }
  | { type: "upload_failed"; error: string }
  | { type: "remove" }
  | { type: "sending" }
  | { type: "sent"; message: string }
  | { type: "failed"; error: string }
  | { type: "reset" };

export const INITIAL_PANEL_STATE: PanelState = { text: "", sending: false, sent: false };

export function panelReducer(state: PanelState, action: PanelAction): PanelState {
  switch (action.type) {
    case "type":
      return { ...state, text: action.text.slice(0, INSTRUCTION_MAX_CHARS), error: undefined };
    case "pick": {
      const problem = attachmentProblem(action.file, INSTRUCTION_ATTACHMENT_LIMITS);
      return { ...state, error: undefined, file: { ...action.file, progress: 0, ...(action.previewUrl && !problem ? { previewUrl: action.previewUrl } : {}), ...(problem ? { error: problem } : {}) } };
    }
    case "measured":
      return state.file ? { ...state, file: { ...state.file, width: action.width, height: action.height } } : state;
    case "progress":
      return state.file ? { ...state, file: { ...state.file, progress: action.progress } } : state;
    case "uploaded":
      return state.file ? { ...state, file: { ...state.file, url: action.url, progress: 100 } } : state;
    case "upload_failed":
      return state.file ? { ...state, file: { ...state.file, error: action.error } } : state;
    case "remove":
      return { ...state, file: undefined };
    case "sending":
      return { ...state, sending: true, error: undefined, message: undefined };
    case "sent":
      return { text: "", file: undefined, sending: false, sent: true, message: action.message };
    case "failed":
      return { ...state, sending: false, error: action.error };
    case "reset":
      return INITIAL_PANEL_STATE;
  }
}

/** Why the button is disabled, or undefined when the instruction may go. */
export function sendBlocker(state: PanelState): string | undefined {
  if (state.sent) return "Sent";
  if (state.sending) return "Sending";
  if (!state.text.trim()) return "Write an instruction first";
  if (state.file?.error) return "Remove the file or pick another one";
  if (state.file && !state.file.url) return "The file is still uploading";
  return undefined;
}

/** What the server is sent: the instruction, and the uploaded file's URL and name. */
export interface InstructionRequest {
  decisionId: string;
  instruction: string;
  attachment?: { url: string; name: string };
}

export type SendInstruction = (missionId: string, body: InstructionRequest) => Promise<{ ok: boolean; message?: string; error?: string }>;

const postInstruction: SendInstruction = async (missionId, body) => {
  const response = await fetch(`/api/missions/${encodeURIComponent(missionId)}/provide-instruction`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = (await response.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
  if (!response.ok || !result.ok) return { ok: false, error: result.error ?? result.message ?? "Kairen could not send the instruction" };
  return { ok: true, message: result.message };
};

export function ProvideInstruction({
  missionId,
  decisionId,
  items,
  now,
  uploadsEnabled,
  pullRequestNumber,
  send = postInstruction,
}: {
  missionId: string;
  /** The open decision the form answers; absent, the panel shows its thread only. */
  decisionId?: string;
  items: readonly InstructionThreadItem[];
  now: number;
  /** A Vercel Blob store is connected: the "Attach a file" control shows. */
  uploadsEnabled: boolean;
  pullRequestNumber?: number;
  send?: SendInstruction;
}) {
  const [state, dispatch] = useReducer(panelReducer, INITIAL_PANEL_STATE);
  const router = useContext(AppRouterContext);
  const flash = useFlash();
  const textareaId = useId();
  const pickerId = useId();
  const voice = useVoiceInput({ label: "Dictate your instruction", disabled: state.sending || state.sent });
  const previewUrl = state.file?.previewUrl;
  useEffect(() => (previewUrl ? () => URL.revokeObjectURL(previewUrl) : undefined), [previewUrl]);

  const pick = (file: File | undefined) => {
    if (!file) return;
    const accepted = !attachmentProblem(file, INSTRUCTION_ATTACHMENT_LIMITS);
    const image = accepted && file.type.startsWith("image/");
    const preview = image ? URL.createObjectURL(file) : undefined;
    dispatch({ type: "pick", file: { name: file.name, size: file.size, type: file.type }, previewUrl: preview });
    if (!accepted) return;
    if (preview) {
      const probe = new Image();
      probe.onload = () => dispatch({ type: "measured", width: probe.naturalWidth, height: probe.naturalHeight });
      probe.src = preview;
    }
    upload(attachmentPathname(file.name), file, {
      access: "public",
      handleUploadUrl: "/api/attachments",
      contentType: file.type,
      multipart: file.size > 8 * 1024 * 1024,
      onUploadProgress: ({ percentage }) => dispatch({ type: "progress", progress: percentage }),
    }).then(
      (blob) => dispatch({ type: "uploaded", url: blob.url }),
      (error: unknown) => dispatch({ type: "upload_failed", error: error instanceof Error ? error.message : "Upload failed" }),
    );
  };

  const submit = async () => {
    if (!decisionId || sendBlocker(state)) return;
    dispatch({ type: "sending" });
    const { file } = state;
    try {
      const result = await send(missionId, { decisionId, instruction: state.text.trim(), ...(file?.url ? { attachment: { url: file.url, name: file.name } } : {}) });
      if (!result.ok) {
        dispatch({ type: "failed", error: result.error ?? "Kairen could not send the instruction" });
        return;
      }
      const message = result.message ?? "Sent to Claude Code";
      dispatch({ type: "sent", message });
      flash(message);
      router?.refresh();
    } catch {
      dispatch({ type: "failed", error: "Kairen could not be reached: try again" });
    }
  };

  const blocker = sendBlocker(state);
  const nearLimit = state.text.length > INSTRUCTION_MAX_CHARS * 0.9;
  return (
    <section aria-label="Provide instruction" className="rounded-[var(--radius)] border border-surface-border-strong bg-surface-alt p-4">
      <h2 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-foreground">
        <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-accent" />
        Provide instruction
      </h2>
      {decisionId ? (
        <>
          <p className="mt-1 mb-3 text-[13px] leading-normal text-muted-foreground">
            Give Claude Code one targeted instruction to resolve this block — attach a file if it needs one — then send it back for another round, without opening a diagnosis.
          </p>
          <VoiceTextarea
            voice={voice}
            id={textareaId}
            aria-label="Instruction for Claude Code"
            rows={7}
            value={state.text}
            maxLength={INSTRUCTION_MAX_CHARS}
            disabled={state.sending}
            onValueChange={(text) => dispatch({ type: "type", text })}
            placeholder="e.g. Use the attached file as the app's favicon source. Convert it into favicon.ico and reference it from the root layout."
            className="block max-h-56 min-h-36 w-full resize-y rounded-xl border border-surface-border-strong bg-surface px-3 py-2.5 pb-7 text-sm leading-relaxed text-foreground placeholder:text-muted"
            // The counter sits in the field's corner, above the dictation status.
            actions={
              <span className={cx("pointer-events-none rounded-md bg-surface px-1.5 text-[11px] tabular-nums", nearLimit ? "font-semibold text-warning-strong" : "text-muted")}>
                {state.text.length} / {INSTRUCTION_MAX_CHARS}
              </span>
            }
          />

          {uploadsEnabled ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
              <input
                id={pickerId}
                type="file"
                accept={INSTRUCTION_ATTACHMENT_LIMITS.accept}
                className="hidden"
                onChange={(event) => {
                  pick(event.currentTarget.files?.[0]);
                  event.currentTarget.value = "";
                }}
              />
              <label
                htmlFor={pickerId}
                role="button"
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  document.getElementById(pickerId)?.click();
                }}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-dashed border-surface-border-strong bg-surface px-3 py-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground pointer-coarse:min-h-11"
              >
                <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
                  <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                </svg>
                {state.file ? "Replace the file" : "Attach a file"}
              </label>
              <span className="text-[11px] text-muted-foreground">One file · images or PDF, up to {formatBytes(INSTRUCTION_ATTACHMENT_LIMITS.maxBytes)}</span>
            </div>
          ) : null}

          {state.file ? <FilePreview file={state.file} onRemove={() => dispatch({ type: "remove" })} /> : null}

          <div className="mt-3 flex flex-col items-start gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <span className="text-[11px] text-muted-foreground">
              Sent as this round&apos;s instructions; Claude Code starts a new run from {pullRequestNumber ? `PR #${pullRequestNumber}` : "the current branch"}
              {state.file ? " with the file attached" : ""}.
            </span>
            {/* The microphone sits outside the field, left of Send. */}
            <span className="flex shrink-0 items-center gap-2">
              <DictationButton dictation={voice} disabled={state.sending || state.sent} />
              <button type="button" onClick={submit} disabled={Boolean(blocker)} title={blocker} className={cx(buttonClass("primary", "sm"), "shrink-0 pointer-coarse:min-h-11")}>
                {state.sending ? "Sending…" : "Send to Claude Code"}
              </button>
            </span>
          </div>
          {state.error ? (
            <p role="alert" className="mt-2 text-xs text-danger-strong">
              {state.error}
            </p>
          ) : null}
          {state.message ? (
            <p role="status" className="mt-2 text-xs text-success-strong">
              {state.message}
            </p>
          ) : null}
        </>
      ) : (
        <p className="mt-1 text-[13px] leading-normal text-muted-foreground">The instructions you sent Claude Code to unblock this mission, and its runs since.</p>
      )}

      <InstructionThread items={items} now={now} />
    </section>
  );
}

function FilePreview({ file, onRemove }: { file: PickedFile; onRemove: () => void }) {
  const dimensions = file.width && file.height ? `${file.width}×${file.height} · ` : "";
  const status = file.error ? undefined : file.url ? `${dimensions}${formatBytes(file.size)}` : `${dimensions}${formatBytes(file.size)} · uploading ${Math.round(file.progress)}%`;
  return (
    <div className={cx("mt-2.5 flex max-w-sm items-center gap-2.5 rounded-xl border bg-surface px-2.5 py-2", file.error ? "border-danger-border" : "border-surface-border-strong")}>
      <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-surface-border bg-surface-alt text-[10px] font-semibold text-muted-foreground">
        {file.previewUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- a local object URL, not an optimisable asset
          <img src={file.previewUrl} alt={`Preview of ${file.name}`} className="h-full w-full object-cover" />
        ) : file.type === "application/pdf" ? (
          "PDF"
        ) : (
          "FILE"
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-semibold text-foreground" title={file.name}>
          {file.name}
        </div>
        {file.error ? (
          <div role="alert" className="text-[11px] text-danger-strong">
            {file.error}
          </div>
        ) : (
          <div className="text-[11px] text-muted-foreground">{status}</div>
        )}
      </div>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove ${file.name}`}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-alt text-sm text-muted-foreground hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:min-w-11"
      >
        ×
      </button>
    </div>
  );
}

/** The panel's own comments: the owner's instructions ("You") and Claude Code's runs since ("Claude Code"). */
export function InstructionThread({ items, now }: { items: readonly InstructionThreadItem[]; now: number }) {
  return (
    <div className="mt-3.5 border-t border-surface-border pt-3">
      <div className="flex items-center justify-between">
        <h3 className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Comments</h3>
        <span className="text-[11px] text-muted-foreground">{items.length}</span>
      </div>
      {items.length === 0 ? (
        <p className="mt-2 text-xs text-muted-foreground">No instruction sent for this block yet.</p>
      ) : (
        <ol className="mt-1">
          {items.map((item) => (
            <li key={item.id} className="mt-2.5 flex gap-2.5">
              <span
                aria-hidden
                className={cx(
                  "flex h-6.5 w-6.5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white",
                  item.author === "owner" ? "bg-accent-emphasis" : "bg-navy-raised",
                )}
              >
                {item.author === "owner" ? "You" : "CC"}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-foreground">
                  {item.author === "owner" ? "You" : "Claude Code"}{" "}
                  <time dateTime={item.at} title={new Date(item.at).toISOString()} className="ml-1 font-normal text-muted-foreground">
                    · {relativeTime(item.at, now)}
                  </time>
                </div>
                <p className="mt-0.5 text-[13px] leading-normal whitespace-pre-wrap break-words text-foreground">{item.text}</p>
                {item.attachment ? (
                  <a href={item.attachment.url} target="_blank" rel="noreferrer" className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-accent-strong hover:underline">
                    {isImageAttachment(item.attachment) ? "Image" : "File"}: {item.attachment.name} ({formatBytes(item.attachment.size)}) ↗
                  </a>
                ) : null}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

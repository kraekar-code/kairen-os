"use client";

import { AskVeqiPill } from "./ask-veqi-pill";
import Link from "next/link";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { upload } from "@vercel/blob/client";
import { startTransition, useActionState, useContext, useId, useRef, useState, type FormEvent } from "react";
import type { ActionState } from "./action-state";
import { DictationButton } from "@/components/speech/DictationButton";
import { useVoiceInput, VoiceTextarea } from "@/components/speech/VoiceTextarea";
import { attachmentPathname, attachmentProblem, formatBytes, MISSION_ATTACHMENT_LIMITS, type AttachmentLimits } from "@/lib/control-plane/domain/attachments";
import { MISSION_MODES, type MissionMode } from "@/lib/control-plane/domain/types";
import { useFlash } from "./flash";
import { buttonClass, cx } from "./ui";

/** Result line under a form: the error, or Kairen's answer with where to look next. */
export function ActionResult({ state, className, errorsOnly = false }: { state: ActionState; className?: string; errorsOnly?: boolean }) {
  if (state.error) {
    return (
      <p role="alert" className={cx("text-xs text-danger-strong", className)}>
        {state.error}
      </p>
    );
  }
  if (!state.message || errorsOnly) return null;
  return (
    <p role="status" className={cx("text-xs text-success-strong", className)}>
      {state.message}
      {state.href ? (
        <>
          {" "}
          <Link href={state.href} className="font-semibold underline underline-offset-2">
            Open →
          </Link>
        </>
      ) : null}
    </p>
  );
}

/**
 * `useActionState` for a form that stays on screen after its action. React
 * resets a `<form action>` once the action returns, which puts every select
 * back on the option the page first rendered while React's state keeps the
 * latest choice: the Agent column showed Claude beside an OpenAI model, and
 * the next save stored Claude. Submitting from `onSubmit` in a transition
 * skips that reset; `action` stays for a submit before hydration.
 */
export function useFormActionState(action: (state: ActionState, form: FormData) => Promise<ActionState>) {
  const [state, formAction, pending] = useActionState(action, {} as ActionState);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    startTransition(() => formAction(form));
  };
  return { state, formAction, onSubmit, pending };
}

/**
 * Where a successful action goes next: `returnTo` (the mobile shell) with the
 * confirmation in `?done=`, so the page it lands on can show it.
 */
function useReturn(returnTo: string | undefined) {
  // The raw context, null outside the app router (a bare render): `useRouter` throws there.
  const router = useContext(AppRouterContext);
  return (message: string | undefined) => {
    if (returnTo) router?.push(`${returnTo}?done=${encodeURIComponent(message ?? "Done")}`);
  };
}

/** One button bound to one Server Action, with its pending state and result. */
export function ActionButton({
  action,
  label,
  pendingLabel,
  variant = "secondary",
  size = "md",
  confirm,
  disabled,
  className,
  buttonClassName,
  role,
  returnTo,
}: {
  action: () => Promise<ActionState | void>;
  label: string;
  pendingLabel?: string;
  variant?: Parameters<typeof buttonClass>[0];
  size?: "sm" | "md" | "lg";
  confirm?: string;
  disabled?: boolean;
  className?: string;
  /** Added to the button's own classes (the form takes `className`). */
  buttonClassName?: string;
  /** The button's ARIA role: "menuitem" inside a menu. */
  role?: string;
  /** After a success, go to this path with the confirmation (the mobile shell's /m). */
  returnTo?: string;
}) {
  const flash = useFlash();
  const back = useReturn(returnTo);
  const [state, formAction, pending] = useActionState(async () => {
    const result = (await action()) ?? {};
    // The button may be gone after the re-render (a merged PR leaves the queue): confirm in the layout.
    if (result.ok && result.message) flash(result.message);
    if (result.ok) back(result.message);
    return result;
  }, {} as ActionState);
  return (
    <form
      action={formAction}
      className={cx(size === "lg" ? "flex w-full flex-col gap-1" : "inline-flex flex-col items-start gap-1", className)}
      onSubmit={(event) => {
        if (confirm && !window.confirm(confirm)) event.preventDefault();
      }}
    >
      <button type="submit" role={role} disabled={pending || disabled} className={cx(buttonClass(variant, size), buttonClassName)}>
        {pending ? (pendingLabel ?? `${label}…`) : label}
      </button>
      <ActionResult state={state} errorsOnly />
    </form>
  );
}

/** A paused mission's description as an editable textarea with Save: saving stores the text and starts no agent. */
export function DescriptionEditForm({ action, description, maxLength }: { action: (state: ActionState, form: FormData) => Promise<ActionState>; description: string; maxLength: number }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const [text, setText] = useState(description);
  const id = useId();
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-2">
      <label htmlFor={id} className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
        Description
      </label>
      <textarea
        id={id}
        name="description"
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={6}
        maxLength={maxLength}
        className="field w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-base text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft sm:text-sm"
      />
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={pending || !text.trim() || text === description} className={buttonClass("secondary", "sm")}>
          {pending ? "Saving…" : "Save"}
        </button>
        <ActionResult state={state} />
      </div>
    </form>
  );
}

/** A file in the composer: uploading straight to Vercel Blob, uploaded, or refused. */
interface DraftAttachment {
  key: string;
  name: string;
  size: number;
  progress: number;
  url?: string;
  error?: string;
}

/** Uploads files to Vercel Blob as they are picked, dropped or pasted, refusing what `limits` does not allow. */
export function useDraftAttachments(limits: AttachmentLimits = MISSION_ATTACHMENT_LIMITS) {
  const [files, setFiles] = useState<DraftAttachment[]>([]);
  const [dragging, setDragging] = useState(false);
  const counter = useRef(0);
  const pickerId = useId();

  const patch = (key: string, change: Partial<DraftAttachment>) => setFiles((current) => current.map((file) => (file.key === key ? { ...file, ...change } : file)));

  const add = (picked: readonly File[]) => {
    let room = limits.maxFiles - files.filter((file) => !file.error).length;
    const drafts = picked.map((file): DraftAttachment => {
      const draft = { key: `a${++counter.current}`, name: file.name, size: file.size, progress: 0 };
      const problem = attachmentProblem(file, limits);
      if (problem) return { ...draft, error: problem };
      if (room <= 0) return { ...draft, error: `At most ${limits.maxFiles} files` };
      room -= 1;
      return draft;
    });
    setFiles((current) => [...current, ...drafts]);
    drafts.forEach((draft, index) => {
      if (draft.error) return;
      const file = picked[index];
      upload(attachmentPathname(file.name), file, {
        access: "public",
        handleUploadUrl: "/api/attachments",
        contentType: file.type,
        multipart: file.size > 8 * 1024 * 1024,
        onUploadProgress: ({ percentage }) => patch(draft.key, { progress: percentage }),
      }).then(
        (blob) => patch(draft.key, { url: blob.url, progress: 100 }),
        (error: unknown) => patch(draft.key, { error: error instanceof Error ? error.message : "Upload failed" }),
      );
    });
  };

  /** Drag-drop and Cmd/Ctrl+V paste onto the form. */
  const dropProps = {
    onDragOver: (event: React.DragEvent) => {
      if (!event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      setDragging(true);
    },
    onDragLeave: () => setDragging(false),
    onDrop: (event: React.DragEvent) => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      setDragging(false);
      add([...event.dataTransfer.files]);
    },
    onPaste: (event: React.ClipboardEvent) => {
      const pasted = [...event.clipboardData.files];
      if (pasted.length === 0) return;
      event.preventDefault();
      add(pasted);
    },
  };

  const ready = files.filter((file) => file.url);
  return {
    files,
    add,
    remove: (key: string) => setFiles((current) => current.filter((file) => file.key !== key)),
    clear: () => setFiles([]),
    uploading: files.some((file) => !file.url && !file.error),
    ready: ready.length,
    field: JSON.stringify(ready.map((file) => ({ url: file.url, name: file.name }))),
    dragging,
    dropProps,
    pickerId,
    limits,
  };
}

type DraftAttachments = ReturnType<typeof useDraftAttachments>;

/** The hidden field the action reads, the (hidden) file picker and the chips of a form that takes attachments. */
export function AttachmentInputs({ attachments }: { attachments: DraftAttachments }) {
  return (
    <>
      <input type="hidden" name="attachments" value={attachments.field} />
      <input
        id={attachments.pickerId}
        type="file"
        multiple
        accept={attachments.limits.accept}
        className="hidden"
        onChange={(event) => {
          attachments.add([...(event.currentTarget.files ?? [])]);
          event.currentTarget.value = "";
        }}
      />
      <AttachmentChips files={attachments.files} onRemove={attachments.remove} />
    </>
  );
}

/** Opens the file picker of `AttachmentInputs`. */
export function AttachButton({ attachments, label = "+ Attach files" }: { attachments: DraftAttachments; label?: string }) {
  const { limits } = attachments;
  return (
    <label
      htmlFor={attachments.pickerId}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        document.getElementById(attachments.pickerId)?.click();
      }}
      className="cursor-pointer text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      title={`${limits.kinds}, up to ${limits.maxFiles} files of ${formatBytes(limits.maxBytes)} — or drop or paste them here`}
    >
      {label}
    </label>
  );
}

function AttachmentChips({ files, onRemove }: { files: DraftAttachment[]; onRemove: (key: string) => void }) {
  if (files.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Attached files">
      {files.map((file) => (
        <li
          key={file.key}
          className={cx(
            "inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2 py-1 text-xs",
            file.error ? "border-danger-border bg-danger-soft text-danger-strong" : "border-surface-border bg-surface-alt text-foreground",
          )}
        >
          <span className="truncate" title={file.name}>
            {file.name}
          </span>
          <span className="shrink-0 text-muted">{file.error ? `— ${file.error}` : file.url ? formatBytes(file.size) : `${Math.round(file.progress)}%`}</span>
          <button type="button" onClick={() => onRemove(file.key)} aria-label={`Remove ${file.name}`} className="shrink-0 text-muted hover:text-foreground">
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}

export const MISSION_MODE_LABEL: Record<MissionMode, string> = { autopilot: "Autopilot", pair: "Pair (I build it)", guided: "Guided (Kairen asks)" };

/**
 * The mission's mode: Autopilot, Pair or Guided. Uncontrolled with
 * `defaultValue`, controlled with `value`; `guidedValue` is what Guided posts
 * (the composer's track field posts "none").
 */
export function MissionModeSelect({
  name,
  defaultValue,
  value,
  onChange,
  guidedValue = "guided",
  id,
}: {
  name: string;
  defaultValue?: MissionMode;
  value?: MissionMode;
  onChange?: (mode: MissionMode) => void;
  guidedValue?: string;
  id?: string;
}) {
  const posted = (mode: MissionMode | undefined) => (mode === "guided" ? guidedValue : mode);
  return (
    <label
      className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
      title="Autopilot: the agents take it all the way — Kairen answers their questions, merges and releases it. Pair: you build it in your own Claude Code session from its GitHub issue. Guided: the agents build it and Kairen asks you as it goes."
    >
      Mode
      <select
        id={id}
        name={name}
        {...(value !== undefined ? { value: posted(value) } : { defaultValue: posted(defaultValue) })}
        onChange={(event) => onChange?.(event.target.value === guidedValue ? "guided" : (event.target.value as MissionMode))}
        className="rounded-md border border-surface-border-strong bg-surface px-1.5 py-0.5 text-xs text-foreground"
      >
        {MISSION_MODES.map((mode) => (
          <option key={mode} value={posted(mode)}>
            {MISSION_MODE_LABEL[mode]}
          </option>
        ))}
      </select>
    </label>
  );
}

/** "What do you want to work on?" — typed or dictated, handed to Kairen, with files attached when Blob is configured. */
export function MissionComposer({
  action,
  compact = false,
  attachments: attachmentsEnabled = false,
  track: trackDefault,
  veqi,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  compact?: boolean;
  attachments?: boolean;
  /** Offers the tracks, preselecting the project's default (`none`: Kairen asks); absent: no choice shown. */
  track?: "none" | "autopilot" | "pair";
  /** Shows "Ask Veqi", which opens the dock on this project with the draft as context. */
  veqi?: { slug: string; title: string };
}) {
  const [draft, setDraft] = useState("");
  const id = useId();
  const attachments = useDraftAttachments();
  // The microphone sits left of "Send to Kairen", outside the field (#335).
  const voice = useVoiceInput({ label: "Dictate your request" });
  const [state, formAction, pending] = useActionState(async (previous: ActionState, form: FormData) => {
    const result = await action(previous, form);
    if (result.ok) {
      setDraft("");
      attachments.clear();
    }
    return result;
  }, {} as ActionState);

  return (
    <form
      action={formAction}
      className={cx("space-y-2 rounded-xl", attachments.dragging && "ring-2 ring-accent ring-offset-4")}
      {...(attachmentsEnabled ? attachments.dropProps : {})}
    >
      <label htmlFor={id} className={cx("block font-semibold text-foreground", compact ? "text-sm" : "text-base")}>
        What do you want to work on?
      </label>
      <VoiceTextarea
        id={id}
        name="request"
        value={draft}
        onValueChange={setDraft}
        rows={compact ? 2 : 3}
        voice={voice}
        className="w-full resize-y overflow-y-auto rounded-xl border border-surface-border-strong bg-surface px-3.5 py-3 pr-12 text-sm leading-6 text-foreground placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft field field"
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
      />
      {attachmentsEnabled ? <AttachmentInputs attachments={attachments} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          {attachmentsEnabled ? <AttachButton attachments={attachments} /> : null}
          {trackDefault !== undefined ? (
            <>
              <input type="hidden" name="trackChoice" value="1" />
              <MissionModeSelect name="track" guidedValue="none" defaultValue={trackDefault === "none" ? "guided" : trackDefault} />
            </>
          ) : null}
          <ActionResult state={state} />
        </div>
        <div className="ml-auto flex items-center gap-3">
          <span className="hidden text-[11px] text-muted sm:inline">⌘/Ctrl + Enter</span>
          {veqi ? <AskVeqiPill context={{ ...veqi, field: "a mission brief" }} draft={draft} onInsert={setDraft} /> : null}
          <DictationButton dictation={voice} />
          <button type="submit" disabled={pending || !draft.trim() || attachments.uploading} className={buttonClass("primary")}>
            {pending ? "Sending…" : attachments.uploading ? "Uploading…" : "Send to Kairen"}
          </button>
        </div>
      </div>
    </form>
  );
}

export interface DecisionFormProps {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  options: Array<{ id: string; label: string }>;
  allowFreeText: boolean;
  /** Thumb-sized buttons, one per line (the mobile shell). */
  large?: boolean;
  /** After a success, go to this path with the confirmation. */
  returnTo?: string;
}

/** Answer a decision: one button per option, and/or a written answer. */
export function DecisionForm({ action, options, allowFreeText, large = false, returnTo }: DecisionFormProps) {
  const flash = useFlash();
  const back = useReturn(returnTo);
  const size = large ? "lg" : "sm";
  const [state, formAction, pending] = useActionState(async (previous: ActionState, form: FormData) => {
    const result = await action(previous, form);
    // A decided card leaves the screen; the confirmation stays in the layout.
    if (result.ok && result.message) flash(result.message);
    if (result.ok) back(result.message);
    return result;
  }, {} as ActionState);
  const [answer, setAnswer] = useState("");
  const id = useId();
  const writes = allowFreeText || options.length === 0;
  return (
    <form action={formAction} className="mt-3 space-y-2">
      {writes ? (
        <VoiceTextarea
          id={id}
          name="text"
          value={answer}
          onValueChange={setAnswer}
          rows={2}
          dictationLabel="Dictate your answer"
          aria-label="Your answer"
          className="w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 pr-11 text-base sm:text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft field field"
        />
      ) : null}
      <div className={large ? "flex flex-col gap-2" : "flex flex-wrap gap-2"}>
        {options.map((option, index) => (
          <button key={option.id} type="submit" name="optionId" value={option.id} disabled={pending} className={buttonClass(index === 0 ? "primary" : "secondary", size)}>
            {option.label}
          </button>
        ))}
        {options.length === 0 ? (
          <button type="submit" disabled={pending || !answer.trim()} className={buttonClass("primary", size)}>
            {pending ? "Sending…" : "Answer"}
          </button>
        ) : null}
      </div>
      <ActionResult state={state} errorsOnly />
    </form>
  );
}

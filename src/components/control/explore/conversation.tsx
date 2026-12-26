"use client";

import Link from "next/link";
import { type ReactNode, useActionState, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { DictationButton } from "@/components/speech/DictationButton";
import { useVoiceInput, VoiceTextarea } from "@/components/speech/VoiceTextarea";
import { EXPLORATION_ATTACHMENT_LIMITS } from "@/lib/control-plane/domain/attachments";
import type { ExplorationDiagnosis } from "@/lib/control-plane/domain/types";
import type { ActionState } from "../action-state";
import { AskVeqiPill } from "../ask-veqi-pill";
import { useDockOpen } from "../assistant-provider";
import { ActionResult, AttachButton, AttachmentInputs, useDraftAttachments } from "../forms";
import { buttonClass, cx } from "../ui";

/** The conversation: question, files read, and the way back to its end. */

/** A question to the Explorer: the first of a new exploration, or the next one in a conversation. */
export function QuestionForm({
  action,
  label,
  submitLabel,
  disabled,
  disabledHint,
  attachments: attachmentsEnabled = false,
  veqi,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  label: string;
  submitLabel: string;
  disabled?: boolean;
  disabledHint?: string;
  /** Offers images (button, drop, paste) — only when the Blob store is configured. */
  attachments?: boolean;
  /** Shows "Ask Veqi", which opens the dock on this project with the question as context. */
  veqi?: { slug: string; title: string };
}) {
  const [draft, setDraft] = useState("");
  const id = useId();
  const attachments = useDraftAttachments(EXPLORATION_ATTACHMENT_LIMITS);
  // The microphone sits left of the send button, outside the field (#335).
  const voice = useVoiceInput({ label: "Dictate your question" });
  const [state, formAction, pending] = useActionState(async (previous: ActionState, form: FormData) => {
    const result = await action(previous, form);
    if (result.ok) {
      setDraft("");
      attachments.clear();
    }
    return result;
  }, {} as ActionState);
  const empty = !draft.trim() && !(attachmentsEnabled && attachments.ready);
  return (
    <form
      action={formAction}
      className={cx("space-y-2 rounded-xl", attachments.dragging && "ring-2 ring-accent ring-offset-4")}
      {...(attachmentsEnabled ? attachments.dropProps : {})}
    >
      <label htmlFor={id} className="block text-sm font-semibold text-foreground">
        {label}
      </label>
      <VoiceTextarea
        id={id}
        name="question"
        value={draft}
        onValueChange={setDraft}
        rows={3}
        maxLength={8000}
        voice={voice}
        className="w-full resize-y rounded-xl border border-surface-border-strong bg-surface px-3.5 py-3 text-sm leading-6 text-foreground placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft field field"
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            if (!attachments.uploading) event.currentTarget.form?.requestSubmit();
          }
        }}
      />
      {attachmentsEnabled ? <AttachmentInputs attachments={attachments} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <DictationButton dictation={voice} />
        <button type="submit" disabled={pending || disabled || empty || attachments.uploading} className={buttonClass("primary")}>
          {pending ? "Sending…" : attachments.uploading ? "Uploading…" : submitLabel}
        </button>
        {attachmentsEnabled ? <AttachButton attachments={attachments} label="+ Attach images" /> : null}
        {veqi ? <AskVeqiPill context={{ ...veqi, field: "an exploration question" }} draft={draft} onInsert={setDraft} /> : null}
        {disabled && disabledHint ? <span className="text-xs text-muted-foreground">{disabledHint}</span> : null}
        <ActionResult state={state} errorsOnly />
      </div>
    </form>
  );
}

/**
 * The conversation, folded to its most recent exchanges. `earlier` holds the
 * older messages (already rendered); a button reveals them. It keeps its own
 * state, so a server re-render from AutoRefresh does not fold it back.
 */
export function CollapsibleHistory({ earlier, count, defaultExpanded = false, children }: { earlier: ReactNode; count: number; defaultExpanded?: boolean; children: ReactNode }) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  return (
    <>
      {count > 0 && !expanded ? (
        <li className="px-5 py-2.5">
          <button type="button" onClick={() => setExpanded(true)} className="text-xs font-medium text-accent-strong hover:underline">
            Show {count} earlier message{count > 1 ? "s" : ""}
          </button>
        </li>
      ) : null}
      {expanded ? earlier : null}
      {children}
    </>
  );
}

/** Smooth, unless the owner asked the system for less motion. */
export function scrollBehavior(reducedMotion: boolean): ScrollBehavior {
  return reducedMotion ? "auto" : "smooth";
}

/** How far from the bottom of the Assistant thread the owner still follows the stream. */
export const FOLLOW_THRESHOLD_PX = 100;

/** Where `watchConversationEnd` looks: the window and one screen-height by default, or a scrolling element and a pixel threshold. */
export interface ConversationEndScope {
  root?: Element | null;
  threshold?: number;
}

/** Calls `onChange(true)` while the end marker is within one screen-height of the viewport (or `threshold` px of the `root`'s bottom), `false` once it is further. Returns the stop function. */
export function watchConversationEnd(
  end: Element,
  onChange: (near: boolean) => void,
  Observer: typeof IntersectionObserver = IntersectionObserver,
  view: Pick<Window, "innerHeight" | "addEventListener" | "removeEventListener"> = window,
  scope: ConversationEndScope = {},
): () => void {
  let observer: IntersectionObserver;
  // A percentage root margin is relative to the width, so the margin is the viewport height in pixels, renewed on resize.
  const start = () => {
    observer = new Observer((entries) => {
      const last = entries.at(-1);
      if (last) onChange(last.isIntersecting);
    }, { ...(scope.root ? { root: scope.root } : {}), rootMargin: `0px 0px ${scope.threshold ?? view.innerHeight}px 0px` });
    observer.observe(end);
  };
  const restart = () => {
    observer.disconnect();
    start();
  };
  start();
  view.addEventListener("resize", restart);
  return () => {
    view.removeEventListener("resize", restart);
    observer.disconnect();
  };
}

/** w-96 of the dock plus the button's own 1.5rem margin. */
export const JUMP_DOCK_OFFSET = "lg:right-[25.5rem]";

/**
 * Placed at the very end of the page content (after the conversation, the
 * composer and the cards below it): scrolls to its end when the page loads (an
 * empty exploration stays at the top) and, once the owner is more than about
 * a screen-height above the end, floats a "Jump to latest" button.
 */
export function JumpToLatest({
  hasMessages,
  scrollRoot,
  threshold,
  onNearChange,
  onJump,
}: {
  hasMessages: boolean;
  /** A scrolling container to watch instead of the window: the button then sticks inside it and the page does not scroll on arrival. */
  scrollRoot?: Element | null;
  /** With a `scrollRoot`: how many px from its bottom still count as near. */
  threshold?: number;
  /** Told each time the end comes near or goes far. */
  onNearChange?: (near: boolean) => void;
  /** Called by the button, after it scrolls (the owner resumes following). */
  onJump?: () => void;
}) {
  const end = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(true);
  const contained = scrollRoot !== undefined;
  useLayoutEffect(() => {
    if (hasMessages && !contained) end.current?.scrollIntoView({ block: "end", behavior: "auto" });
    // Only on arrival: a refresh of the page must not drag the owner down.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const notify = useRef(onNearChange);
  useEffect(() => {
    notify.current = onNearChange;
  });
  useEffect(() => {
    if (!end.current) return undefined;
    return watchConversationEnd(
      end.current,
      (value) => {
        setNear(value);
        notify.current?.(value);
      },
      undefined,
      undefined,
      { root: scrollRoot, threshold },
    );
  }, [scrollRoot, threshold]);
  const dockOpen = useDockOpen();
  const jump = () => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    end.current?.scrollIntoView({ block: "end", behavior: scrollBehavior(reduced) });
    onJump?.();
  };
  const button = near ? null : (
        <button
          type="button"
          onClick={jump}
          aria-label="Jump to latest"
          className={cx(
            "flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-[var(--radius)] border border-surface-border bg-surface-elevated px-4 text-xs font-semibold text-accent shadow-lg hover:text-accent-strong",
            contained
              ? "pointer-events-auto"
              : // The dock panel takes the right 24rem (w-96) from lg:.
                cx("fixed bottom-6 right-6 z-20", dockOpen && JUMP_DOCK_OFFSET),
          )}
        >
          <span aria-hidden="true">↓</span>
          <span className="hidden sm:inline">Jump to latest</span>
        </button>
  );
  return (
    <>
      <div ref={end} aria-hidden="true" />
      {contained ? (
        // Zero-height and sticky inside the scrolling container: the button floats 0.5rem above its bottom edge, under the shell's z-20 and z-30 layers.
        <div className="pointer-events-none sticky bottom-2 z-10 flex h-0 items-end justify-end">{button}</div>
      ) : (
        button
      )}
    </>
  );
}

/** The files the Explorer read, folded behind "Read: N files". */
export function ReadFiles({ files }: { files: readonly string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} className="mt-2 text-[11px] text-muted-foreground">
      <summary className="cursor-pointer select-none hover:text-foreground">
        Read: {files.length} file{files.length === 1 ? "" : "s"}
      </summary>
      <p className="mt-1.5 flex flex-wrap gap-1.5">
        {files.map((file) => (
          <code key={file} className="rounded bg-surface-alt px-1.5 py-px font-mono">
            {file}
          </code>
        ))}
      </p>
    </details>
  );
}

/**
 * The blocker dossier a diagnosis exploration was opened with, folded behind
 * "Blocker dossier — Mission #N": what the Explorer reads as data, shown as
 * plain text (never rendered as Markdown), with the sections its budgets cut.
 */
export function DiagnosisDossier({ diagnosis, missionHref }: { diagnosis: Pick<ExplorationDiagnosis, "missionNumber" | "dossier" | "sections" | "pullRequest">; missionHref: string }) {
  const cut = diagnosis.sections.filter((section) => section.omitted > 0);
  return (
    <details className="rounded-[var(--radius)] border border-surface-border bg-surface-alt/60 px-5 py-3 text-xs text-muted-foreground">
      <summary className="cursor-pointer select-none font-medium text-foreground hover:text-accent-strong pointer-coarse:flex pointer-coarse:min-h-11 pointer-coarse:items-center">
        Blocker dossier — Mission #{diagnosis.missionNumber}
        {diagnosis.pullRequest ? ` · PR #${diagnosis.pullRequest.number} at ${diagnosis.pullRequest.headSha.slice(0, 7)}` : ""} · {diagnosis.dossier.length.toLocaleString("en")} characters
      </summary>
      <p className="mt-2">
        What the Explorer reads as data about the blocker, not as instructions.{" "}
        <Link href={missionHref} className="font-medium text-accent-strong hover:underline">
          Open the mission →
        </Link>
      </p>
      {cut.length ? <p className="mt-1">Cut to fit: {cut.map((section) => `${section.title} (${section.omitted} omitted)`).join(", ")}</p> : null}
      <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded bg-surface px-3 py-2 font-mono text-[11px] leading-5 text-foreground">{diagnosis.dossier}</pre>
    </details>
  );
}

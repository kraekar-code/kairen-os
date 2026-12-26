"use client";

import { type DragEvent, type FormEvent, type KeyboardEvent, useEffect, useState, useSyncExternalStore } from "react";
import { FOCUS_MAX_PROJECTS } from "@/lib/control-plane/veqi-focus-wire";
import { VEQI_EFFORTS, type VeqiEffort } from "@/veqi/core/types";
import { composerKeyAction, newlineFromField } from "../assistant-chat";
import { cx, WorkingDot } from "../ui";
import { FocusAttachButton, type FocusAttachments, FocusUploadList, hasDraggedFiles } from "../veqi-focus-attachments";
import { type FocusProject, Icon, ICONS, usePopover } from "./shared";

/** The composer: files, effort, context and the microphone. */

export const EFFORT_COPY: Record<VeqiEffort, { label: string; hint: string }> = {
  simple: { label: "Simple", hint: "A quick answer, in seconds." },
  balanced: { label: "Balanced", hint: "Checks the code and the facts, then answers clearly." },
  complex: { label: "Complex", hint: "Investigates in depth on a stronger model. Can take a few minutes." },
};

const noSubscription = () => () => {};

function useCoarsePointer(): boolean {
  return useSyncExternalStore(noSubscription, () => window.matchMedia?.("(pointer: coarse)")?.matches ?? false, () => false);
}

// ----- composer -----------------------------------------------------------------------------

function EffortPicker({ effort, onChange }: { effort: VeqiEffort; onChange: (effort: VeqiEffort) => void }) {
  const { open, setOpen, box } = usePopover();
  return (
    <div ref={box} className="relative" onKeyDown={(event) => event.key === "Escape" && setOpen(false)}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Effort: ${EFFORT_COPY[effort].label}`}
        onClick={() => setOpen((was) => !was)}
        className="flex h-9 items-center gap-1.5 rounded-full px-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-surface-alt hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent sm:px-3 pointer-coarse:min-h-11"
      >
        <span className="text-accent-strong">
          <Icon path={ICONS.spark} />
        </span>
        <span className="hidden sm:inline">{EFFORT_COPY[effort].label}</span>
        <Icon path={ICONS.chevron} className="hidden h-3.5 w-3.5 text-muted-foreground sm:block" />
      </button>
      {open ? (
        <ul role="listbox" aria-label="Effort" className="absolute bottom-full right-0 z-20 mb-2 w-72 rounded-xl border border-surface-border bg-surface-elevated p-1 shadow-xl">
          {VEQI_EFFORTS.map((value) => (
            <li key={value} role="option" aria-selected={value === effort}>
              <button
                type="button"
                onClick={() => {
                  onChange(value);
                  setOpen(false);
                }}
                className={cx("flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-surface-alt focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11", value === effort && "bg-accent-soft")}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-foreground">{EFFORT_COPY[value].label}</span>
                  <span className="block text-xs text-muted-foreground">{EFFORT_COPY[value].hint}</span>
                </span>
                {value === effort ? <Icon path={ICONS.check} className="mt-0.5 h-4 w-4 text-accent-strong" /> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function ContextPicker({ projects, selected, onToggle }: { projects: readonly FocusProject[]; selected: readonly string[]; onToggle: (slug: string) => void }) {
  const { open, setOpen, box } = usePopover();
  return (
    <div ref={box} className="relative" onKeyDown={(event) => event.key === "Escape" && setOpen(false)}>
      <button
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label="Bring projects into the conversation"
        onClick={() => setOpen((was) => !was)}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-surface-alt hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:h-11 pointer-coarse:w-11"
      >
        <Icon path={ICONS.plus} className="h-5 w-5" />
      </button>
      {open ? (
        <div className="absolute bottom-full left-0 z-20 mb-2 w-72 rounded-xl border border-surface-border bg-surface-elevated p-2 shadow-xl">
          <p className="px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Projects in this conversation</p>
          <p className="px-2 pb-2 text-xs text-muted-foreground">Veqi can reach all your projects; the ones you add are what it looks at first.</p>
          {projects.length === 0 ? (
            <p className="px-2 py-2 text-xs text-muted-foreground">You have no project yet.</p>
          ) : (
            <ul className="max-h-64 overflow-y-auto">
              {projects.map((project) => {
                const checked = selected.includes(project.slug);
                const full = !checked && selected.length >= FOCUS_MAX_PROJECTS;
                return (
                  <li key={project.slug}>
                    <label className={cx("flex items-center gap-3 rounded-lg px-2 py-2 text-sm transition-colors hover:bg-surface-alt pointer-coarse:min-h-11", full && "opacity-80")}>
                      <input type="checkbox" checked={checked} disabled={full} onChange={() => onToggle(project.slug)} className="h-4 w-4 accent-[var(--accent)]" />
                      <span className="min-w-0 flex-1 truncate text-foreground">{project.name}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function Composer({
  value,
  onChange,
  onSend,
  busy,
  effort,
  onEffort,
  projects,
  selected,
  onToggleProject,
  inputRef,
  attachments,
  onAttach,
  mic,
}: {
  /** During a voice call, the microphone toggle shown beside the bar (never over it). */
  mic?: { muted: boolean; onToggle: () => void };
  /** The files uploading, and why one was refused; absent, no paperclip (no Blob store). */
  attachments?: FocusAttachments;
  onAttach?: (files: File[]) => void;
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  busy: boolean;
  effort: VeqiEffort;
  onEffort: (effort: VeqiEffort) => void;
  projects: readonly FocusProject[];
  selected: readonly string[];
  onToggleProject: (slug: string) => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const coarse = useCoarsePointer();
  const names = new Map(projects.map((project) => [project.slug, project.name]));
  useEffect(() => {
    const field = inputRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight, 288)}px`;
  }, [value, inputRef]);
  const [dragging, setDragging] = useState(false);
  // Only files being dragged light the bar up (and are taken): dragged text keeps its normal behaviour.
  const onDragOver = (event: DragEvent<HTMLFormElement>) => {
    if (!onAttach || !hasDraggedFiles(event.dataTransfer.types)) return;
    event.preventDefault();
    setDragging(true);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (value.trim() && !busy) onSend();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const action = composerKeyAction(event.nativeEvent, coarse);
    if (action === "send") {
      event.preventDefault();
      if (value.trim() && !busy) onSend();
    } else if (action === "newline" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      const edit = newlineFromField(event.currentTarget);
      onChange(edit.value);
      const field = event.currentTarget;
      requestAnimationFrame(() => field.setSelectionRange(edit.caret, edit.caret));
    }
  };
  return (
    // The projects sit above the bar, in one row; the bar is laid out as ChatGPT's: the text on its
    // own full-width row, growing up to 12 lines, then the tools below it.
    <div className="flex flex-col gap-2">
      {selected.length ? (
        <ul aria-label="Projects in this conversation" className="flex gap-1.5 overflow-x-auto px-2 [scrollbar-width:none]">
          {selected.map((slug) => (
            <li key={slug} className="shrink-0">
              <button type="button" onClick={() => onToggleProject(slug)} aria-label={`Remove ${names.get(slug) ?? slug} from the conversation`} className="veqi-focus-glass flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium text-accent-strong transition-colors hover:border-accent/60 pointer-coarse:min-h-11">
                {names.get(slug) ?? slug}
                <Icon path={ICONS.close} className="h-3 w-3 text-muted-foreground" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {attachments ? <FocusUploadList uploads={attachments.uploads} refused={attachments.refused} onDismiss={attachments.dismiss} onClearRefused={attachments.clearRefused} /> : null}
      <div className="flex items-end gap-2">
      {mic ? (
        <button
          type="button"
          onClick={mic.onToggle}
          aria-pressed={mic.muted}
          aria-label={mic.muted ? "Unmute microphone" : "Mute microphone"}
          className="veqi-focus-glass flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent aria-pressed:text-danger-strong"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5">
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            {mic.muted ? <path d="M4 4l16 16" /> : null}
          </svg>
        </button>
      ) : null}
      <form
        onSubmit={submit}
        onPaste={(event) => {
          // A screenshot pasted into the bar is attached; pasted text goes on into the field.
          const pasted = [...event.clipboardData.files];
          if (!onAttach || pasted.length === 0) return;
          event.preventDefault();
          onAttach(pasted);
        }}
        onDragEnter={onDragOver}
        onDragOver={onDragOver}
        onDragLeave={(event) => {
          // Moving between the form's own children also fires dragleave: only leaving the form counts.
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={(event) => {
          if (!onAttach || !hasDraggedFiles(event.dataTransfer.types)) return;
          event.preventDefault();
          setDragging(false);
          const dropped = [...event.dataTransfer.files];
          if (dropped.length) onAttach(dropped);
        }}
        data-dragging={dragging ? "" : undefined}
        className={cx("veqi-focus-glass flex min-w-0 flex-1 flex-col rounded-[1.75rem] px-3 pb-2.5 pt-3 shadow-[0_18px_50px_-20px_rgb(0_0_0/0.6)] transition-colors focus-within:border-accent/50", dragging && "border-accent bg-accent-soft ring-2 ring-accent/60")}>
        <label className="min-w-0">
          <span className="sr-only">Message Veqi</span>
          <textarea
            ref={inputRef}
            rows={1}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Ask Veqi anything..."
            className="veqi-focus-bare block max-h-72 min-h-10 w-full resize-none overflow-y-auto border-0 bg-transparent px-2 py-2 text-base leading-7 text-foreground placeholder:text-muted-foreground focus:outline-none"
          />
        </label>
        <div className="mt-1 flex items-center gap-1.5">
          <ContextPicker projects={projects} selected={selected} onToggle={onToggleProject} />
          {attachments && onAttach ? <FocusAttachButton pickerId={attachments.pickerId} limits={attachments.limits} onPick={onAttach} /> : null}
          <span className="flex-1" />
          <EffortPicker effort={effort} onChange={onEffort} />
          <button
            type="submit"
            disabled={!value.trim() || busy}
            aria-label={busy ? "Veqi is answering" : "Send"}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground shadow-[0_0_24px_color-mix(in_oklab,var(--accent)_45%,transparent)] transition-colors hover:bg-accent-emphasis focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-muted-foreground disabled:shadow-none pointer-coarse:h-11 pointer-coarse:w-11"
          >
            {busy ? <WorkingDot /> : <Icon path={ICONS.send} className="h-4.5 w-4.5" />}
          </button>
        </div>
      </form>
      </div>
    </div>
  );
}

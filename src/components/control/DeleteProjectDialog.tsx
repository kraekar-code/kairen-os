"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";
import { deleteProjectAction, type ActionState } from "@/app/(app)/actions";
import { buttonClass, cx } from "./ui";
import { useConfirmDialog } from "./use-confirm-dialog";

function TrashIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" className={className} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 4.5h10" />
      <path d="M6 4.5V3.25A.75.75 0 0 1 6.75 2.5h2.5a.75.75 0 0 1 .75.75V4.5" />
      <path d="M4.5 4.5 5 13a1 1 0 0 0 1 .9h4a1 1 0 0 0 1-.9l.5-8.5" />
      <path d="M6.75 7v4.25" />
      <path d="M9.25 7v4.25" />
    </svg>
  );
}

/** Deleting takes a moment (missions are cancelled first): the status text advances on its own since the backend has no percentage to report. */
function useDeletionPhase(pending: boolean): "stopping" | "deleting" {
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    if (!pending) return undefined;
    const timer = setTimeout(() => setDeleting(true), 1200);
    return () => {
      clearTimeout(timer);
      setDeleting(false);
    };
  }, [pending]);
  return pending && deleting ? "deleting" : "stopping";
}

/**
 * "Danger zone" control for permanently deleting a project. Requires typing
 * the exact project name, stays open and non-dismissible while the request
 * is in flight, and reports errors inline without losing what was typed.
 */
export function DeleteProjectDialog({
  slug,
  projectName,
  hasActiveMissions,
  triggerLabel = "Delete project permanently",
  triggerSize = "md",
}: {
  slug: string;
  projectName: string;
  hasActiveMissions: boolean;
  triggerLabel?: string;
  triggerSize?: "sm" | "md";
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [confirmName, setConfirmName] = useState("");
  const titleId = useId();
  const inputId = useId();
  const helpId = useId();

  const [state, formAction, pending] = useActionState(async (): Promise<ActionState> => {
    return (await deleteProjectAction(slug, confirmName)) ?? {};
  }, {} as ActionState);
  const { triggerRef, close } = useConfirmDialog(pending, dialogRef);
  const phase = useDeletionPhase(pending);
  const matches = confirmName.length > 0 && confirmName === projectName;

  function open() {
    setConfirmName("");
    dialogRef.current?.showModal();
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  return (
    <>
      <button ref={triggerRef} type="button" onClick={open} className={buttonClass("danger", triggerSize)}>
        <TrashIcon className="h-3.5 w-3.5" />
        {triggerLabel}
      </button>
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-surface-border bg-surface-elevated p-0 text-foreground shadow-xl backdrop:bg-black/40 sm:w-full dark:backdrop:bg-black/60"
      >
        <form action={formAction} className="flex max-h-[85vh] flex-col">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
            <h2 id={titleId} className="text-base font-semibold text-foreground">
              Permanently delete project?
            </h2>
            <p className="text-sm text-foreground">
              This permanently deletes <strong>{projectName}</strong>. This cannot be undone.
            </p>
            <ul className="list-disc space-y-1 pl-5 text-xs leading-5 text-muted-foreground">
              <li>Every mission, its history and logs</li>
              <li>Agent activity, decisions and pull request / branch links</li>
              <li>Releases and usage records</li>
              <li>Images and attachments stored for this project</li>
            </ul>
            {hasActiveMissions ? (
              <p role="alert" className="rounded-lg border border-warning/30 bg-warning-soft px-3 py-2 text-xs font-medium text-warning-strong">
                Active agent work will be stopped before deletion.
              </p>
            ) : null}
            <div>
              <label htmlFor={inputId} className="block text-sm font-medium text-foreground">
                Type <span className="font-semibold">{projectName}</span> to confirm
              </label>
              <input
                ref={inputRef}
                id={inputId}
                name="confirmName"
                type="text"
                autoComplete="off"
                spellCheck={false}
                aria-describedby={helpId}
                value={confirmName}
                onChange={(event) => setConfirmName(event.target.value)}
                disabled={pending}
                className="mt-1.5 w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft field disabled:bg-surface-alt disabled:text-muted"
              />
              <p id={helpId} className="mt-1 text-xs text-muted-foreground">
                {matches ? "Matches — deletion is enabled." : "Case-sensitive; must match the project name exactly."}
              </p>
            </div>
            <div aria-live="polite" role="status">
              {pending ? (
                <p className="flex items-center gap-2 text-xs font-medium text-foreground">
                  <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-surface-border border-t-accent" aria-hidden="true" />
                  {phase === "deleting" ? "Deleting project data and files…" : "Stopping active agents…"}
                </p>
              ) : null}
            </div>
            {state.error ? (
              <div role="alert" className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-strong">
                {state.error}
              </div>
            ) : null}
          </div>
          <div className="flex items-center justify-end gap-2 border-t border-surface-border bg-surface-elevated p-4">
            <button type="button" onClick={close} disabled={pending} className={cx(buttonClass("secondary", "sm"), "min-h-11 min-w-11")}>
              Cancel
            </button>
            <button type="submit" disabled={pending || !matches} className={cx(buttonClass("danger", "sm"), "min-h-11 min-w-11")}>
              {pending ? "Deleting…" : state.error ? "Try again" : "Delete project permanently"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

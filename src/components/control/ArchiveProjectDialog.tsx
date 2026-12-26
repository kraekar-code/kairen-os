"use client";

import { useActionState, useId, useRef } from "react";
import type { ActionState } from "@/app/(app)/actions";
import { buttonClass, cx } from "./ui";
import { useConfirmDialog } from "./use-confirm-dialog";

/**
 * "Danger zone" control for archiving a project: a lighter confirmation than
 * deletion (no name to type), since archiving is reversible. The project is
 * archived only when the owner confirms; cancelling closes the dialog and
 * leaves it unchanged. Stays open while the request is in flight and reports
 * errors inline.
 */
export function ArchiveProjectDialog({
  action,
  projectName,
  triggerLabel = "Archive project",
  triggerSize = "sm",
}: {
  action: () => Promise<ActionState | void>;
  projectName: string;
  triggerLabel?: string;
  triggerSize?: "sm" | "md";
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const [state, formAction, pending] = useActionState(async (): Promise<ActionState> => {
    const result = (await action()) ?? {};
    if (result.ok) dialogRef.current?.close();
    return result;
  }, {} as ActionState);
  const { triggerRef, close } = useConfirmDialog(pending, dialogRef);

  return (
    <>
      <button ref={triggerRef} type="button" onClick={() => dialogRef.current?.showModal()} className={buttonClass("danger", triggerSize)}>
        {triggerLabel}
      </button>
      <dialog
        ref={dialogRef}
        role="alertdialog"
        aria-labelledby={titleId}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-danger-border bg-surface-elevated p-0 text-foreground shadow-xl backdrop:bg-black/40 sm:w-full dark:backdrop:bg-black/60"
      >
        <form action={formAction} className="flex flex-col">
          <div className="space-y-3 p-5">
            <h2 id={titleId} className="text-base font-semibold text-foreground">
              Archive project?
            </h2>
            <p className="text-sm text-foreground">
              Archive <strong>{projectName}</strong>? Mission scheduling and agent activity pause until you unarchive it.
            </p>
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
            <button type="submit" disabled={pending} className={cx(buttonClass("danger", "sm"), "min-h-11 min-w-11")}>
              {pending ? "Archiving…" : state.error ? "Try again" : "Archive project"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

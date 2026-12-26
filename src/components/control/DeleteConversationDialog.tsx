"use client";

import { useEffect, useId, useRef, useState } from "react";
import { buttonClass, cx } from "./ui";

/**
 * Confirmation before a Veqi Focus conversation is deleted. It opens when
 * rendered; nothing is removed until "Delete conversation" is chosen, and
 * cancelling (the button or Escape) calls `onCancel` only. Stays open while
 * the deletion runs and reports a failure inline.
 */
export function DeleteConversationDialog({ title, onConfirm, onCancel }: { title: string; onConfirm: () => Promise<boolean>; onCancel: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    dialogRef.current?.showModal();
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const onDialogCancel = (event: Event) => {
      event.preventDefault();
      if (!pending) onCancel();
    };
    dialog.addEventListener("cancel", onDialogCancel);
    return () => dialog.removeEventListener("cancel", onDialogCancel);
  }, [pending, onCancel]);

  async function confirm() {
    setPending(true);
    setFailed(false);
    const deleted = await onConfirm();
    setPending(false);
    setFailed(!deleted);
  }

  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-labelledby={titleId}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-danger-border bg-surface-elevated p-0 text-foreground shadow-xl backdrop:bg-black/40 sm:w-full dark:backdrop:bg-black/60"
    >
      <div className="space-y-3 p-5">
        <h2 id={titleId} className="text-base font-semibold text-foreground">
          Delete conversation?
        </h2>
        <p className="text-sm text-foreground">
          Delete <strong>{title}</strong> and all of its messages? This cannot be undone.
        </p>
        {failed ? (
          <div role="alert" className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger-strong">
            The conversation could not be deleted. Try again in a moment.
          </div>
        ) : null}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-surface-border bg-surface-elevated p-4">
        <button type="button" onClick={onCancel} disabled={pending} className={cx(buttonClass("secondary", "sm"), "min-h-11 min-w-11")}>
          Cancel
        </button>
        <button type="button" onClick={() => void confirm()} disabled={pending} className={cx(buttonClass("danger", "sm"), "min-h-11 min-w-11")}>
          {pending ? "Deleting…" : failed ? "Try again" : "Delete conversation"}
        </button>
      </div>
    </dialog>
  );
}

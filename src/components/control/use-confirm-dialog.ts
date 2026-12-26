import { useEffect, useRef } from "react";

/**
 * What the confirmation dialogs share. Escape does nothing while `pending`,
 * the request in flight; closing gives the focus back to the button that
 * opened the dialog.
 */
export function useConfirmDialog(pending: boolean, dialogRef: React.RefObject<HTMLDialogElement | null>) {
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const onCancel = (event: Event) => {
      // Escape fires "cancel" before closing.
      if (pending) event.preventDefault();
    };
    const onClose = () => triggerRef.current?.focus();
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("close", onClose);
    return () => {
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("close", onClose);
    };
  }, [pending, dialogRef]);

  function close() {
    if (pending) return;
    dialogRef.current?.close();
  }

  return { triggerRef, close };
}

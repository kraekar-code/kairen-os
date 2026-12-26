"use client";

import { useActionState } from "react";
import type { ActionState } from "./action-state";
import { ActionResult } from "./forms";
import { buttonClass, cx } from "./ui";

/**
 * "Unblock" (formerly "Diagnose"), shown under the same conditions (`canDiagnose`): opens an exploration with the blocker
 * dossier; on success the action navigates to it, on failure the message shows under the button.
 */
export function DiagnoseButton({ action }: { action: () => Promise<ActionState | void> }) {
  const [state, formAction, pending] = useActionState(async () => (await action()) ?? ({} as ActionState), {} as ActionState);
  return (
    <form action={formAction} className="inline-flex flex-col items-start gap-1">
      <button type="submit" disabled={pending} className={cx(buttonClass("secondary", "sm"), "pointer-coarse:min-h-11")}>
        {pending ? "Opening…" : "Unblock"}
      </button>
      <ActionResult state={state} errorsOnly />
    </form>
  );
}

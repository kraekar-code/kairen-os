"use client";

import { useId, useState } from "react";
import type { ActionState } from "../action-state";
import { ActionResult, useFormActionState } from "../forms";
import { buttonClass, cx } from "../ui";

/** "Create a macro-feature group" at the foot of the Flags page: the button opens an inline name field. */
export function CreateFlagGroup({ slug, revision, create }: { slug: string; revision: number; create: (slug: string, previous: ActionState, form: FormData) => Promise<ActionState> }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const { state, formAction, onSubmit, pending } = useFormActionState(async (previous, form) => {
    const result = await create(slug, previous, form);
    if (result.ok) setOpen(false);
    return result;
  });
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={cx(buttonClass("secondary", "md"), "w-full sm:w-auto sm:self-center pointer-coarse:min-h-11")}>
        + Create a macro-feature group
      </button>
    );
  }
  return (
    <form action={formAction} onSubmit={onSubmit} className="flex flex-wrap items-center gap-2 sm:self-center">
      <input type="hidden" name="revision" value={revision} />
      <label htmlFor={id} className="sr-only">
        Macro-feature name
      </label>
      <input id={id} name="name" required maxLength={80} placeholder="Billing & Invoicing" className="min-w-0 flex-1 rounded-lg border border-surface-border-strong bg-surface px-2.5 py-1.5 text-sm text-foreground pointer-coarse:min-h-11" />
      <button type="submit" disabled={pending} className={cx(buttonClass("primary", "sm"), "pointer-coarse:min-h-11")}>
        {pending ? "Creating…" : "Create"}
      </button>
      <button type="button" onClick={() => setOpen(false)} className={cx(buttonClass("ghost", "sm"), "pointer-coarse:min-h-11")}>
        Cancel
      </button>
      <ActionResult state={state} errorsOnly className="basis-full" />
    </form>
  );
}

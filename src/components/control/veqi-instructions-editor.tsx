"use client";

import { useState } from "react";
import type { ActionState } from "./action-state";
import { VEQI_INSTRUCTIONS_MAX_CHARS } from "@/veqi/core/types";
import { ActionResult, useFormActionState } from "./forms";
import { buttonClass } from "./ui";

/**
 * Veqi's instructions, from Veqi's page: what the owner asks Veqi to do (or
 * not), on every surface, added after each application's rules. The form
 * sends the profile's `updatedAt` it was read at (`basedOn`): a save over a
 * newer profile is refused, and the refusal shows under this form.
 */
export function VeqiInstructionsEditor({ action, instructions, basedOn }: { action: (state: ActionState, form: FormData) => Promise<ActionState>; instructions?: string; basedOn: string }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const [length, setLength] = useState(instructions?.length ?? 0);
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-3 border-t border-surface-border px-5 py-4" data-field="veqi-instructions">
      <input type="hidden" name="basedOn" value={basedOn} />
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor="veqi-instructions" className="text-xs font-medium text-muted-foreground">
          Your instructions for Veqi
        </label>
        <span className="text-[11px] tabular-nums text-muted-foreground">
          {length.toLocaleString("en")} / {VEQI_INSTRUCTIONS_MAX_CHARS.toLocaleString("en")} characters
        </span>
      </div>
      <p className="rounded-lg bg-accent-soft px-2.5 py-2 text-[11.5px] leading-snug text-accent-strong">
        Added <span className="font-semibold">after each application&apos;s rules</span>, which take precedence. Empty: the instructions are cleared. Veqi can also propose changes to them in a chat; nothing changes until you accept.
      </p>
      <textarea
        id="veqi-instructions"
        name="instructions"
        defaultValue={instructions ?? ""}
        maxLength={VEQI_INSTRUCTIONS_MAX_CHARS}
        rows={6}
        placeholder="e.g. Answer in French. Before proposing a mission, check the open ones."
        onChange={(event) => setLength(event.target.value.length)}
        aria-invalid={state.field === "instructions" || undefined}
        className="w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft"
      />
      <div className="flex justify-end">
        <button type="submit" disabled={pending} className={buttonClass("primary", "sm")}>
          {pending ? "Saving…" : "Save instructions"}
        </button>
      </div>
      <ActionResult state={state} />
    </form>
  );
}

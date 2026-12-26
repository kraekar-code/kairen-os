"use client";

import { useState } from "react";
import type { ActionState } from "./action-state";
import { SEAT_INSTRUCTIONS_MAX_CHARS } from "@/lib/control-plane/domain/types";
import { ActionResult, useFormActionState } from "./forms";
import { buttonClass } from "./ui";

/**
 * The seat's own instructions, from its agent page. The form sends the
 * team's revision it was read at: a save over a newer team is refused, and
 * the refusal shows under this form alone.
 */
export function SeatInstructionsEditor({ action, instructions, revision }: { action: (state: ActionState, form: FormData) => Promise<ActionState>; instructions?: string; revision: number }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const [length, setLength] = useState(instructions?.length ?? 0);
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-3 border-t border-surface-border px-5 py-4" data-field="seat-instructions">
      <input type="hidden" name="revision" value={revision} />
      <div className="flex items-baseline justify-between">
        <h3 className="text-[13px] font-semibold text-foreground">Instructions</h3>
        <span className="text-[11px] tabular-nums text-muted-foreground">
          {length.toLocaleString("en")} / {SEAT_INSTRUCTIONS_MAX_CHARS.toLocaleString("en")} characters
        </span>
      </div>
      <p className="rounded-lg bg-accent-soft px-2.5 py-2 text-[11.5px] leading-snug text-accent-strong">
        Added <span className="font-semibold">after Kairen&apos;s prompts</span>, whose rules and schemas take precedence. Empty: the instructions are cleared.
      </p>
      <div>
        <label htmlFor="seat-instructions" className="mb-1 block text-xs font-medium text-muted-foreground">
          Your instructions for this seat
        </label>
        <textarea
          id="seat-instructions"
          name="instructions"
          defaultValue={instructions ?? ""}
          maxLength={SEAT_INSTRUCTIONS_MAX_CHARS}
          rows={6}
          onChange={(event) => setLength(event.target.value.length)}
          aria-invalid={state.field === "instructions" || undefined}
          className="w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-sm text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft field field"
        />
      </div>
      <div className="flex justify-end">
        <button type="submit" disabled={pending} className={buttonClass("primary", "sm")}>
          {pending ? "Saving…" : "Save instructions"}
        </button>
      </div>
      <ActionResult state={state} />
    </form>
  );
}

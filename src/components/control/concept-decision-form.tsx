"use client";

import { useActionState, useId, useState } from "react";
import { DECISIONS, MISSING_REASON } from "@/lib/idea-lab/concepts";
import type { ActionState } from "./action-state";
import { useFlash } from "./flash";
import { ActionResult } from "./forms";
import { buttonClass, cx } from "./ui";

export type ConceptDecisionAction = (state: ActionState, form: FormData) => Promise<ActionState>;

/** Sends the decision only with a reason: without one, the error, and the action is not called. */
export async function submitConceptDecision(action: ConceptDecisionAction, previous: ActionState, form: FormData): Promise<ActionState> {
  const reason = form.get("reason");
  if (typeof reason !== "string" || !reason.trim()) return { error: MISSING_REASON, field: "reason" };
  return action(previous, form);
}

/** Go, Plus tard and Rejeté on one concept, under the one-line reason each of them requires. */
export function ConceptDecisionForm({ action }: { action: ConceptDecisionAction }) {
  const flash = useFlash();
  const [reason, setReason] = useState("");
  const [state, formAction, pending] = useActionState(async (previous: ActionState, form: FormData) => {
    const result = await submitConceptDecision(action, previous, form);
    if (result.ok) {
      setReason("");
      if (result.message) flash(result.message);
    }
    return result;
  }, {} as ActionState);
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <form action={formAction} className="space-y-2">
      <label htmlFor={id} className="text-xs font-medium text-foreground">
        Reason (one line)
      </label>
      <input
        id={id}
        name="reason"
        type="text"
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        aria-invalid={state.error ? true : undefined}
        aria-describedby={state.error ? errorId : undefined}
        className="h-8 w-full min-w-0 rounded-lg border border-surface-border-strong bg-surface px-2.5 text-base text-foreground focus:border-accent focus:outline-none pointer-coarse:min-h-11 sm:text-xs"
      />
      <div className="flex flex-wrap gap-2">
        {DECISIONS.map((decision) => (
          <button
            key={decision.status}
            type="submit"
            name="status"
            value={decision.status}
            disabled={pending}
            className={cx(buttonClass(decision.status === "go" ? "primary" : decision.status === "rejected" ? "danger" : "secondary", "sm"), "pointer-coarse:min-h-11")}
          >
            {decision.label}
          </button>
        ))}
      </div>
      <div id={errorId}>
        <ActionResult state={state} errorsOnly />
      </div>
    </form>
  );
}

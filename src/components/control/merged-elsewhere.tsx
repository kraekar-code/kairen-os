"use client";

import type { ActionState } from "./action-state";
import { ActionResult, useFormActionState } from "./forms";
import { buttonClass } from "./ui";

/**
 * "Already merged in PR #n", from the mission screen: the work reached the
 * base branch through a pull request Kairen never attached (opened by hand,
 * under another branch). Folded away: it is the exception, not the way on.
 */
export function MergedElsewhere({ action, missionNumber }: { action: (state: ActionState, form: FormData) => Promise<ActionState>; missionNumber: number }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  return (
    <details className="text-xs" open={Boolean(state.error) || undefined}>
      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Already merged in another pull request?</summary>
      <form
        action={formAction}
        onSubmit={(event) => {
          if (!window.confirm(`Record Mission #${missionNumber} as merged in this pull request? Kairen checks on GitHub that it is merged, then closes the mission's issue.`)) event.preventDefault();
          else onSubmit(event);
        }}
        className="mt-2 space-y-2"
        data-field="merged-pull-request"
      >
        <p className="leading-5 text-muted-foreground">Kairen only follows the pull request it attached. When the work was merged through another one, give its number: the mission is then merged.</p>
        <div className="flex items-center gap-2">
          <label htmlFor="merged-pull-request" className="sr-only">
            Pull request number
          </label>
          <input
            id="merged-pull-request"
            name="pullRequest"
            inputMode="numeric"
            required
            placeholder="#123"
            aria-invalid={state.field === "pullRequest" || undefined}
            className="w-24 rounded-lg border border-surface-border-strong bg-surface px-2.5 py-1.5 text-sm text-foreground focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft field field"
          />
          <button type="submit" disabled={pending} className={buttonClass("secondary", "sm")}>
            {pending ? "Checking…" : "Record as merged"}
          </button>
        </div>
        <ActionResult state={state} />
      </form>
    </details>
  );
}

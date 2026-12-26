"use client";

import { useActionState } from "react";
import type { ActionState } from "../action-state";
import { ActionResult } from "../forms";
import { buttonClass, cx } from "../ui";

/** The server action of "Refresh feature flags": the Release Manager's analysis of the project's code. */
export type RefreshFlagsAction = (slug: string) => Promise<ActionState>;

/**
 * "Refresh feature flags": asks the Release Manager to analyze the flag files
 * and the source structure for features the flag plan misses. While it runs,
 * the button is disabled and says so; then the error (no agent on the seat, a
 * failed model call) or the answer ("No missing flags were found…"). A
 * proposal itself shows as the banner below, with Accept and Dismiss.
 */
export function RefreshFlags({ slug, refresh }: { slug: string; refresh: RefreshFlagsAction }) {
  const [state, formAction, pending] = useActionState(async () => refresh(slug), {} as ActionState);
  return <RefreshFlagsView action={formAction} pending={pending} state={state} />;
}

/** The button and its outcome, apart from the action's state, so each state renders on its own. */
export function RefreshFlagsView({ action, pending, state }: { action?: () => void; pending: boolean; state: ActionState }) {
  return (
    <form action={action} className="flex flex-col items-stretch gap-1.5 sm:items-end" data-refresh-flags>
      <button type="submit" disabled={pending} aria-busy={pending} className={cx(buttonClass("secondary", "sm"), "pointer-coarse:min-h-11")}>
        {pending ? "Analyzing the code…" : "Refresh feature flags"}
      </button>
      {pending ? (
        <p role="status" className="text-xs text-muted-foreground sm:text-right">
          The Release Manager is reading the flag files and the source structure.
        </p>
      ) : (
        <ActionResult state={state} className="max-w-md wrap-anywhere sm:text-right" />
      )}
    </form>
  );
}

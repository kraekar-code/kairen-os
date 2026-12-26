"use client";

import { useState, useTransition } from "react";
import type { ActionState } from "../action-state";
import { useFlash } from "../flash";
import { buttonClass, cx, WorkingDot } from "../ui";
import type { FlagEnvironment } from "@/lib/control-plane/domain/flag-value";

/**
 * The toggle a row's button runs: the server action, given the slug, the
 * flag, the value asked for, the repository the page showed, the environment
 * it sets (none: every environment) and the sub-option it is about, if any.
 */
export type ToggleFlagAction = (slug: string, flag: string, enabled: boolean, repository?: string, environment?: FlagEnvironment, option?: string) => Promise<ActionState>;

/**
 * Turn on / Turn off for a flag or one of its sub-options, in two steps: the
 * button asks to confirm the exact commit (`Turn <flag> on` on `branch`), and
 * Confirm runs it. The row's chips change only once the commit succeeded (the
 * page reloads its data); a failure shows a danger-soft line with Retry and
 * leaves everything as it was.
 */
export function FlagToggle({ slug, toggle, repository, branch, flag, option, enabled }: { slug: string; toggle: ToggleFlagAction; repository: string; branch: string; flag: string; option?: string; enabled: boolean }) {
  const flash = useFlash();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const label = option === undefined ? flag : `${flag}/${option}`;
  const verb = enabled ? "on" : "off";
  const commit = () =>
    startTransition(async () => {
      setError(undefined);
      const result = await toggle(slug, flag, enabled, repository, undefined, option);
      if (result.error) {
        setError(result.error);
        return;
      }
      setConfirming(false);
      if (result.message) flash(result.message);
    });
  return (
    <div className="flex flex-col items-start gap-1.5 sm:items-end">
      {confirming ? (
        <div role="group" aria-label={`Confirm Turn ${label} ${verb}`} className="flex flex-wrap items-center gap-1.5 sm:justify-end">
          <p className="w-full text-xs text-muted-foreground sm:text-right">
            Commit <span className="font-mono font-medium text-foreground">Turn {label} {verb}</span> to {branch}?
          </p>
          <button type="button" onClick={commit} disabled={pending} className={cx(buttonClass("primary", "sm"), "pointer-coarse:min-h-11")}>
            {pending ? (
              <>
                <WorkingDot />
                {enabled ? "Turning on…" : "Turning off…"}
              </>
            ) : (
              "Confirm"
            )}
          </button>
          <button
            type="button"
            onClick={() => {
              setConfirming(false);
              setError(undefined);
            }}
            disabled={pending}
            className={cx(buttonClass("ghost", "sm"), "pointer-coarse:min-h-11")}
          >
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => setConfirming(true)} className={cx(buttonClass("secondary", "sm"), "pointer-coarse:min-h-11")}>
          {enabled ? "Turn on" : "Turn off"}
        </button>
      )}
      {error ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger-strong wrap-anywhere">
          <span>
            Could not turn {label} {verb}: {error}
          </span>
          <button type="button" onClick={commit} disabled={pending} className="font-semibold underline underline-offset-2">
            Retry
          </button>
        </p>
      ) : null}
    </div>
  );
}

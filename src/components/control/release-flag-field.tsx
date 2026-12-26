"use client";

import Link from "next/link";
import { startTransition, useId, type FormEvent } from "react";
import type { ActionState } from "./action-state";
import { ActionResult, useFormActionState } from "./forms";
import { buttonClass } from "./ui";
import { FLAG_NAME_MAX_LENGTH, type Mission } from "@/lib/control-plane/domain/types";

export interface MergedBehindFlagGroup {
  flag: string;
  deliverableName: string;
  missions: Array<Pick<Mission, "id" | "number" | "title">>;
}

/**
 * The missions of the next release that ship dark: merged behind the release
 * flag of a deliverable that is not complete yet, left out of the public
 * notes. One "Merged behind <flag>" list per flag; nothing when there is none.
 */
export function MergedBehindFlags({ slug, groups }: { slug: string; groups: readonly MergedBehindFlagGroup[] }) {
  if (groups.length === 0) return null;
  return (
    <div className="mt-4 space-y-3">
      {groups.map((group) => (
        <section key={group.flag} data-merged-behind={group.flag}>
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            Merged behind <code className="rounded-full bg-surface-alt px-2 py-0.5 normal-case text-foreground">{group.flag}</code>
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">{group.deliverableName} is not complete: these missions stay out of the release notes until the release that completes it turns the flag on.</p>
          <ul className="mt-2 space-y-1.5">
            {group.missions.map((mission) => (
              <li key={mission.id} className="text-sm">
                <Link href={`/projects/${slug}/missions/${mission.number}`} className="block truncate hover:underline pointer-coarse:min-h-11">
                  Mission #{mission.number} — {mission.title}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/**
 * The release flag of a deliverable on the Releases page: the current flag (or
 * "None"), a labelled field to set it and, when one is set, a button to remove
 * it; a flag the Release Manager proposed shows with Accept and Dismiss
 * buttons and gates nothing until accepted. The server validates the name and refuses a removal once a mission of
 * the deliverable has merged; `updatedAt` lets it refuse a stale page when the owner sets or removes a flag.
 * Accept and Dismiss send the proposal shown and the deliverable's missions instead, so an unrelated edit
 * (a new name or summary) does not refuse them.
 */
export function ReleaseFlagField({
  action,
  deliverableName,
  releaseFlag,
  proposedReleaseFlag,
  missionNumbers,
  updatedAt,
}: {
  /** Server Action bound to the project and the deliverable. */
  action: (previous: ActionState, form: FormData) => Promise<ActionState>;
  deliverableName: string;
  releaseFlag?: string;
  /** A flag the Release Manager proposed: shown with Accept (intent "accept") and Dismiss (intent "dismiss"). */
  proposedReleaseFlag?: string;
  /** The deliverable's missions as shown: Accept is refused once they changed. */
  missionNumbers: readonly number[];
  updatedAt: string;
}) {
  const { state, formAction, pending } = useFormActionState(action);
  const id = useId();
  // The submitter's `intent` (set, remove, accept or dismiss) goes with the form.
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
    startTransition(() => formAction(form));
  };
  return (
    <form action={formAction} onSubmit={onSubmit} className="mt-2 flex flex-wrap items-center gap-2">
      <input type="hidden" name="updatedAt" value={updatedAt} />
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        Release flag
      </label>
      {releaseFlag ? (
        <code data-release-flag={releaseFlag} className="rounded-full bg-surface-alt px-2 py-0.5 text-[11px] font-semibold text-foreground">
          {releaseFlag}
        </code>
      ) : (
        <span className="text-xs text-muted-foreground">None</span>
      )}
      <input
        id={id}
        name="releaseFlag"
        defaultValue={releaseFlag ?? ""}
        maxLength={FLAG_NAME_MAX_LENGTH}
        placeholder="diagnose-flow"
        aria-label={`Release flag of ${deliverableName}`}
        className="min-w-0 flex-1 rounded-md border border-surface-border-strong bg-surface px-2 py-1 font-mono text-xs text-foreground pointer-coarse:min-h-11"
      />
      <button type="submit" name="intent" value="set" disabled={pending} className={buttonClass("secondary", "sm") + " pointer-coarse:min-h-11"}>
        {pending ? "Saving…" : "Set flag"}
      </button>
      {releaseFlag ? (
        <button type="submit" name="intent" value="remove" disabled={pending} className={buttonClass("secondary", "sm") + " pointer-coarse:min-h-11"}>
          Remove
        </button>
      ) : null}
      {proposedReleaseFlag && !releaseFlag ? (
        <div data-proposed-release-flag={proposedReleaseFlag} className="flex basis-full flex-wrap items-center gap-2 rounded-md bg-surface-alt px-3 py-2 text-xs text-muted-foreground">
          <input type="hidden" name="proposedReleaseFlag" value={proposedReleaseFlag} />
          <input type="hidden" name="missionNumbers" value={missionNumbers.join(",")} />
          <span>
            The Release Manager proposes <code className="rounded-full bg-surface px-2 py-0.5 text-[11px] font-semibold text-foreground">{proposedReleaseFlag}</code>: nothing is gated until you accept it.
          </span>
          <button type="submit" name="intent" value="accept" disabled={pending} aria-label={`Accept release flag ${proposedReleaseFlag} for ${deliverableName}`} className={buttonClass("primary", "sm") + " pointer-coarse:min-h-11"}>
            Accept
          </button>
          <button type="submit" name="intent" value="dismiss" disabled={pending} aria-label={`Dismiss release flag ${proposedReleaseFlag} for ${deliverableName}`} className={buttonClass("secondary", "sm") + " pointer-coarse:min-h-11"}>
            Dismiss
          </button>
        </div>
      ) : null}
      <ActionResult state={state} className="basis-full" />
    </form>
  );
}

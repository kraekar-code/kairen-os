"use client";

import type { ActionState } from "../action-state";
import { ActionButton } from "../forms";
import { flagGroupOf } from "@/lib/control-plane/domain/flag-groups";
import type { FlagGroup, FlagGroupProposal } from "@/lib/control-plane/domain/types";

/** The server actions the proposal banner runs, both at the page's revision (form field "revision"). */
export interface FlagGroupProposalActions {
  acceptProposal: (slug: string, previous: ActionState, form: FormData) => Promise<ActionState>;
  dismissProposal: (slug: string, previous: ActionState, form: FormData) => Promise<ActionState>;
}

/** The declared `flags` whose macro-feature (by name, case aside) the proposal changes, Ungrouped counting as one. */
export function affectedFlags(flags: readonly string[], groups: readonly FlagGroup[], proposal: Pick<FlagGroupProposal, "groups">): string[] {
  const proposed = proposal.groups.map((group, order) => ({ id: group.name.toLowerCase(), name: group.name, order, flags: group.flags }));
  return flags.filter((flag) => flagGroupOf(groups, flag)?.name.toLowerCase() !== flagGroupOf(proposed, flag)?.id);
}

/**
 * The Release Manager's proposed grouping of the flags, above the groups of
 * the Flags page: what it suggests, each proposed macro-feature with its
 * flags, how many flags move, and Dismiss / Accept. Accepting applies and
 * saves the grouping; dismissing clears the proposal and changes no group.
 */
export function FlagGroupProposalBanner({ slug, proposal, flags, groups, revision, actions }: { slug: string; proposal: FlagGroupProposal; flags: readonly string[]; groups: readonly FlagGroup[]; revision: number; actions: FlagGroupProposalActions }) {
  const affected = affectedFlags(flags, groups, proposal).length;
  const run = (action: FlagGroupProposalActions["acceptProposal"]) => () => {
    const form = new FormData();
    form.set("revision", String(revision));
    return action(slug, {}, form);
  };
  return (
    <div role="status" data-flag-group-proposal className="flex flex-col gap-3 rounded-xl border border-surface-border bg-info-soft px-5 py-3.5 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 text-xs leading-relaxed text-info-strong">
        <p>
          <span className="font-bold">The Release Manager suggests a regrouping.</span>
          {proposal.rationale ? ` ${proposal.rationale}` : ""} {affected} {affected === 1 ? "flag" : "flags"} affected.
        </p>
        <ul className="mt-1.5 flex flex-col gap-0.5">
          {proposal.groups.map((group) => (
            <li key={group.name} className="wrap-anywhere">
              <span className="font-bold">{group.name}</span>: <span className="font-mono">{group.flags.join(", ")}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex shrink-0 items-start gap-2">
        <ActionButton action={run(actions.dismissProposal)} label="Dismiss" pendingLabel="Dismissing…" variant="secondary" size="sm" buttonClassName="pointer-coarse:min-h-11" />
        <ActionButton action={run(actions.acceptProposal)} label="Accept" pendingLabel="Applying…" variant="primary" size="sm" buttonClassName="pointer-coarse:min-h-11" />
      </div>
    </div>
  );
}

"use client";

import type { ActionState } from "../action-state";
import { ActionButton } from "../forms";
import type { FlagAdditionProposal } from "@/lib/control-plane/domain/types";

/** The server actions the flag additions banner runs, both at the page's revision (form field "revision"). */
export interface FlagAdditionProposalActions {
  acceptAdditions: (slug: string, previous: ActionState, form: FormData) => Promise<ActionState>;
  dismissAdditions: (slug: string, previous: ActionState, form: FormData) => Promise<ActionState>;
}

/**
 * The Release Manager's proposed flag additions after "Refresh feature
 * flags": each new flag (its file, description, sub-options and group) or
 * each flag to extend with sub-options, and Dismiss / Accept. Accepting
 * commits the flag files on the default branch; dismissing changes no file.
 */
export function FlagAdditionProposalBanner({ slug, proposal, revision, actions }: { slug: string; proposal: FlagAdditionProposal; revision: number; actions: FlagAdditionProposalActions }) {
  const count = proposal.changes.length;
  const run = (action: FlagAdditionProposalActions["acceptAdditions"]) => () => {
    const form = new FormData();
    form.set("revision", String(revision));
    return action(slug, {}, form);
  };
  return (
    <div role="status" data-flag-addition-proposal className="flex flex-col gap-3 rounded-xl border border-surface-border bg-info-soft px-5 py-3.5 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 text-xs leading-relaxed text-info-strong">
        <p>
          <span className="font-bold">The Release Manager found features missing from the flag plan.</span>
          {proposal.rationale ? ` ${proposal.rationale}` : ""} {count} {count === 1 ? "change" : "changes"} proposed.
        </p>
        <ul className="mt-1.5 flex flex-col gap-1">
          {proposal.changes.map((change) => (
            <li key={change.flag} data-flag-change={change.kind} className="wrap-anywhere">
              {change.kind === "add" ? (
                <>
                  <span className="font-bold">Add</span> <span className="font-mono">{change.flag}</span> (<span className="font-mono">{change.file}</span>): {change.description}
                  {change.group ? <> In {change.group}.</> : null}
                </>
              ) : (
                <>
                  <span className="font-bold">Extend</span> <span className="font-mono">{change.flag}</span> (<span className="font-mono">{change.file}</span>) with sub-options:
                </>
              )}
              {change.subOptions.length > 0 ? (
                <ul className="ml-4 flex flex-col gap-0.5">
                  {change.subOptions.map((option) => (
                    <li key={option.name}>
                      <span className="font-mono">
                        {change.flag}/{option.name}
                      </span>
                      {option.description ? `: ${option.description}` : ""}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex shrink-0 items-start gap-2">
        <ActionButton action={run(actions.dismissAdditions)} label="Dismiss" pendingLabel="Dismissing…" variant="secondary" size="sm" buttonClassName="pointer-coarse:min-h-11" />
        <ActionButton action={run(actions.acceptAdditions)} label="Accept" pendingLabel="Committing…" variant="primary" size="sm" buttonClassName="pointer-coarse:min-h-11" />
      </div>
    </div>
  );
}

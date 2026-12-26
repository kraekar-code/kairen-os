import type { ActionState } from "./action-state";
import { CreateFlagGroup } from "./flags/create-flag-group";
import { FlagAdditionProposalBanner, type FlagAdditionProposalActions } from "./flags/flag-addition-proposal";
import { FlagGroupCard, type FlagGroupActions } from "./flags/flag-group-card";
import { FlagGroupProposalBanner, type FlagGroupProposalActions } from "./flags/flag-group-proposal";
import { FlagList, type FlagColumns, type FlagToggleTarget } from "./flags/flag-row";
import type { ToggleFlagAction } from "./flags/flag-toggle";
import { RefreshFlags, type RefreshFlagsAction } from "./flags/refresh-flags";
import { Card, CardHeader, EmptyState, PageHeader } from "./ui";
import { flagRegistry, type FeatureFlagsView } from "@/lib/control-plane/feature-flags-admin";

export type { ToggleFlagAction } from "./flags/flag-toggle";

/** The server actions the Flags page runs: the toggle, part 1's group edits, the Release Manager's proposals' Accept and Dismiss, and "Refresh feature flags". */
export interface ProjectFlagsActions extends FlagGroupActions, FlagGroupProposalActions, FlagAdditionProposalActions {
  toggle: ToggleFlagAction;
  refresh: RefreshFlagsAction;
  create: (slug: string, previous: ActionState, form: FormData) => Promise<ActionState>;
}

const DESCRIPTION = "Grouped into macro-features you curate. Turning a flag or a sub-option on or off commits only its enabled field; the grouping is Kairen's own metadata, never a repository change.";

/**
 * The Flags page: the default branch's feature flags in the owner's
 * macro-feature groups (collapsible cards), then the Ungrouped ones, each
 * with its sub-options nested beneath it. A row shows its QA value and, with
 * a production branch, what production runs, and a confirmed Turn on / Turn
 * off that commits the flag's (or sub-option's) `enabled`, for every
 * environment, to the default branch. Without a repository, or when GitHub
 * could not be read, a message and no control at all.
 */
export function ProjectFlags({ slug, view, actions }: { slug: string; view: FeatureFlagsView; actions: ProjectFlagsActions }) {
  return (
    <div className="flex flex-col gap-5">
      <PageHeader eyebrow="Feature flags" title="Flags" description={DESCRIPTION} />
      <Registry slug={slug} view={view} actions={actions} />
    </div>
  );
}

function Registry({ slug, view, actions }: { slug: string; view: FeatureFlagsView; actions: ProjectFlagsActions }) {
  if (view.status === "no-repository") {
    return (
      <Card>
        <EmptyState title="Connect a repository to manage its feature flags.">Kairen reads the flags from the repository&apos;s feature-flags/*.json and feature-flags.json files.</EmptyState>
      </Card>
    );
  }
  if (view.status === "error") {
    return (
      <Card>
        <CardHeader title="Feature flags unavailable" description="Kairen could not read the flags on GitHub, so no flag can be turned on or off until the page loads them." />
        <p role="alert" className="px-5 py-4 text-sm text-danger-strong wrap-anywhere">
          {view.message}
        </p>
      </Card>
    );
  }
  const { repository, defaultBranch, productionBranch, rows, groups, proposal, additionProposal, revision } = view;
  // Page-wide, so every row has the same columns.
  const columns: FlagColumns = { defaultBranch, ...(productionBranch ? { productionBranch } : {}) };
  const target: FlagToggleTarget = { slug, repository, toggle: actions.toggle };
  const registry = flagRegistry(rows, groups);
  return (
    <>
      {proposal ? <FlagGroupProposalBanner slug={slug} proposal={proposal} flags={rows.map((flag) => flag.name)} groups={groups} revision={revision} actions={actions} /> : null}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <p className="text-xs text-muted-foreground">
          {productionBranch
            ? `Turning a flag on or off commits to ${defaultBranch}: QA gets it at once, production (${productionBranch}) at the next release.`
            : `Production follows the default branch (${defaultBranch}): turning a flag on or off commits to it directly.`}
        </p>
        <RefreshFlags slug={slug} refresh={actions.refresh} />
      </div>
      {additionProposal ? <FlagAdditionProposalBanner slug={slug} proposal={additionProposal} revision={revision} actions={actions} /> : null}
      {rows.length === 0 ? (
        <Card>
          <EmptyState title={`No feature flag declared on ${defaultBranch}`}>Flags live in feature-flags/&lt;name&gt;.json or feature-flags.json.</EmptyState>
        </Card>
      ) : (
        <>
          {registry.groups.map(({ group, rows: members }) => (
            <FlagGroupCard key={group.id} slug={slug} group={group} rows={members} columns={columns} target={target} revision={revision} actions={actions} />
          ))}
          {registry.ungrouped.length > 0 ? (
            <Card className="overflow-hidden">
              <CardHeader title="Ungrouped flags" count={registry.ungrouped.length} description="Flags not attached to a macro-feature yet." />
              <FlagList label="Ungrouped flags" slug={slug} rows={registry.ungrouped} columns={columns} target={target} />
            </Card>
          ) : null}
        </>
      )}
      <CreateFlagGroup slug={slug} revision={revision} create={actions.create} />
    </>
  );
}

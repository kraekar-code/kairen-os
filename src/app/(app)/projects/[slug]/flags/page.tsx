import {
  acceptFlagAdditionProposalAction,
  acceptFlagGroupProposalAction,
  createFlagGroupAction,
  dismissFlagAdditionProposalAction,
  dismissFlagGroupProposalAction,
  refreshFeatureFlagsAction,
  renameFlagGroupAction,
  toggleFeatureFlagAction,
  ungroupFlagGroupAction,
} from "@/app/(app)/actions";
import { ProjectFlags } from "@/components/control/project-flags";
import { currentUser, loadFeatureFlags } from "../../../data";

/**
 * The feature flags the project's app declares (`feature-flags/*.json` and
 * `feature-flags.json`), in the owner's macro-feature groups, on the default
 * branch (QA) and the production branch, each turned on or off by a commit
 * on the default branch; and "Refresh feature flags", the Release Manager's
 * analysis of the code for flags to add.
 */
export default async function FlagsPage({ params }: PageProps<"/projects/[slug]/flags">) {
  const { slug } = await params;
  const user = await currentUser();
  const view = await loadFeatureFlags(user.id, slug);
  return (
    <ProjectFlags
      slug={slug}
      view={view}
      actions={{
        toggle: toggleFeatureFlagAction,
        rename: renameFlagGroupAction,
        ungroup: ungroupFlagGroupAction,
        create: createFlagGroupAction,
        acceptProposal: acceptFlagGroupProposalAction,
        dismissProposal: dismissFlagGroupProposalAction,
        refresh: refreshFeatureFlagsAction,
        acceptAdditions: acceptFlagAdditionProposalAction,
        dismissAdditions: dismissFlagAdditionProposalAction,
      }}
    />
  );
}

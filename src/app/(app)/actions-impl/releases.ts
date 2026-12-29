import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/control/action-state";
import { AuthenticationRequiredError } from "@/lib/auth/access";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";
import { noteOwner } from "@/lib/control-plane/action-journal";
import { isFlagEnvironment } from "@/lib/control-plane/domain/flag-value";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { parseProjectRevision, ValidationError } from "@/lib/control-plane/service";
import { failure, ownerId, text } from "../action-helpers";
import { advanceLater } from "./shared";

/** Releases, deliverables and feature flags. */

/** A comma-separated list of mission numbers ("12,14"); anything that is not a positive integer is dropped. */
function missionNumberList(value: string): number[] {
  return value.split(",").map((entry) => Number(entry.trim())).filter((number) => Number.isSafeInteger(number) && number > 0);
}

export async function prepareReleaseAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { message } = await getControlPlane().service.prepareRelease(owner, slug);
    refresh();
    return { ok: true, message };
  } catch (error) {
    return failure(error);
  }
}

export async function regenerateNotesAction(slug: string, releaseId: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.regenerateReleaseNotes(owner, slug, releaseId);
    refresh();
    return { ok: true, message: "Release notes regenerated" };
  } catch (error) {
    return failure(error);
  }
}

export async function approveReleaseAction(slug: string, releaseId: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { project, release } = await getControlPlane().service.approveRelease(owner, slug, releaseId);
    advanceLater(project.id);
    refresh();
    return { ok: true, message: `Release v${release.version} approved${release.githubUrl ? " and published on GitHub" : ""}` };
  } catch (error) {
    return failure(error);
  }
}

export async function publishMajorReleaseAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { project, release } = await getControlPlane().service.publishMajorRelease(owner, slug);
    advanceLater(project.id);
    refresh();
    return { ok: true, message: `Major release v${release.version} published${release.githubUrl ? " on GitHub" : ""}` };
  } catch (error) {
    return failure(error);
  }
}

export async function planIntoReleaseAction(slug: string, releaseId: string, missionId: string, include: boolean): Promise<void> {
  const owner = await ownerId();
  await getControlPlane().service.planIntoRelease(owner, slug, releaseId, missionId, include);
  refresh();
}

/** Renames a deliverable from the Releases page; the name is pinned. */
export async function renameDeliverableAction(slug: string, deliverableId: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.renameDeliverable(owner, slug, deliverableId, text(form, "name"));
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Deliverable renamed" };
}

/** Turns a feature flag (or its sub-option `option`) on (`enabled`) or off from the Flags page, in one environment or all: a commit on the default branch, recorded with who did it. */
export async function toggleFeatureFlagAction(slug: string, flag: string, enabled: boolean, repository?: string, environment?: string, option?: string): Promise<ActionState> {
  let identity;
  try {
    identity = await requireAuthenticatedIdentity();
    noteOwner(identity.id);
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) redirect("/login");
    throw error;
  }
  try {
    if (environment !== undefined && !isFlagEnvironment(environment)) return { error: `Unknown environment ${environment}` };
    await getControlPlane().service.toggleFeatureFlag(identity.id, slug, flag, enabled, identity.name || identity.handle, repository, environment, option || undefined);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: `${option ? `${flag}/${option}` : flag} turned ${enabled ? "on" : "off"}${environment ? ` in ${environment === "qa" ? "QA" : "production"}` : ""}` };
}

/**
 * Sets a deliverable's release flag from the Releases page, or removes it (intent "remove" or an empty name).
 * Intent "accept" sets the flag the Release Manager proposed; intent "dismiss" clears that proposal. Both
 * carry the proposal the page showed ("proposedReleaseFlag", and "missionNumbers" for Accept) instead of
 * the deliverable's revision; a refused one refreshes the page, so the next click acts on the fresh state.
 */
export async function setDeliverableReleaseFlagAction(slug: string, deliverableId: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  const intent = text(form, "intent");
  const updatedAt = text(form, "updatedAt") || undefined;
  const shownProposal = text(form, "proposedReleaseFlag") || undefined;
  const service = getControlPlane().service;
  const flag = intent === "remove" ? "" : text(form, "releaseFlag");
  try {
    if (intent === "accept") await service.acceptReleaseFlagProposal(owner, slug, deliverableId, shownProposal === undefined ? undefined : { proposedReleaseFlag: shownProposal, missionNumbers: missionNumberList(text(form, "missionNumbers")) });
    else if (intent === "dismiss") await service.dismissReleaseFlagProposal(owner, slug, deliverableId, shownProposal);
    else await service.setDeliverableReleaseFlag(owner, slug, deliverableId, flag, updatedAt);
  } catch (error) {
    if (intent === "accept" || intent === "dismiss") refresh();
    return failure(error);
  }
  refresh();
  if (intent === "accept") return { ok: true, message: "Proposed release flag accepted" };
  if (intent === "dismiss") return { ok: true, message: "Proposed release flag dismissed" };
  return { ok: true, message: flag.trim() ? "Release flag saved" : "Release flag removed" };
}

/** One edit of the Flags page's macro-feature groups, at the project revision the page was loaded at (form field "revision"). */
async function editFlagGroups(form: FormData, edit: (owner: string, revision: number) => Promise<unknown>, message: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await edit(owner, parseProjectRevision(form.get("revision")));
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message };
}

/** Creates a macro-feature group (form field "name"), last in the order. */
export async function createFlagGroupAction(slug: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  return editFlagGroups(form, (owner, revision) => getControlPlane().service.createFlagGroup(owner, slug, text(form, "name"), revision), "Macro-feature group created");
}

/** Renames a macro-feature group (form field "name"). */
export async function renameFlagGroupAction(slug: string, groupId: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  return editFlagGroups(form, (owner, revision) => getControlPlane().service.renameFlagGroup(owner, slug, groupId, text(form, "name"), revision), "Macro-feature group renamed");
}

/** Removes a macro-feature group: its flags move to Ungrouped. */
export async function ungroupFlagGroupAction(slug: string, groupId: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  return editFlagGroups(form, (owner, revision) => getControlPlane().service.ungroupFlagGroup(owner, slug, groupId, revision), "Flags moved to Ungrouped");
}

/** Accepts the Release Manager's pending flag grouping: it becomes the macro-feature groups. */
export async function acceptFlagGroupProposalAction(slug: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  return editFlagGroups(form, (owner, revision) => getControlPlane().service.acceptFlagGroupProposal(owner, slug, revision), "Proposed grouping applied");
}

/** Dismisses the Release Manager's pending flag grouping; the groups stay as they are. */
export async function dismissFlagGroupProposalAction(slug: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  return editFlagGroups(form, (owner, revision) => getControlPlane().service.dismissFlagGroupProposal(owner, slug, revision), "Proposal dismissed");
}

/** "Refresh feature flags": the Release Manager analyzes the code for missing flags; a proposal waits for Accept, or the answer says nothing is missing. */
export async function refreshFeatureFlagsAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  let found;
  try {
    ({ found } = await getControlPlane().service.refreshFeatureFlags(owner, slug));
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: found === 0 ? "No missing flags were found: the flag plan covers the features in the code." : `The Release Manager proposes ${found} flag ${found === 1 ? "change" : "changes"}: review the proposal.` };
}

/** Accepts the pending flag additions: one commit per flag file on the default branch, recorded with who did it. */
export async function acceptFlagAdditionProposalAction(slug: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  let identity;
  try {
    identity = await requireAuthenticatedIdentity();
    noteOwner(identity.id);
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) redirect("/login");
    throw error;
  }
  try {
    await getControlPlane().service.acceptFlagAdditionProposal(identity.id, slug, parseProjectRevision(form.get("revision")), identity.name || identity.handle);
  } catch (error) {
    refresh();
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Proposed flags committed" };
}

/** Dismisses the pending flag additions; no file changes. */
export async function dismissFlagAdditionProposalAction(slug: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  return editFlagGroups(form, (owner, revision) => getControlPlane().service.dismissFlagAdditionProposal(owner, slug, revision), "Flag proposal dismissed");
}

/** Moves a mission into another deliverable, or out of every deliverable (target "none"); the membership is pinned. */
export async function moveMissionToDeliverableAction(slug: string, missionNumber: number, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const target = text(form, "target");
    if (!target) throw new ValidationError("Choose where to move the mission", "target");
    await getControlPlane().service.moveMissionToDeliverable(owner, slug, missionNumber, target === "none" ? null : target);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Mission moved" };
}

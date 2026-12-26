import { errorMessage } from "@/lib/error-message";
import { featureFlagHierarchyEnabled } from "@/lib/feature-flags";
import { GITHUB_SETUP_HINT } from "../agents/catalog";
import { dismissReleaseFlagProposal, moveMissionToDeliverable, renameDeliverable, setDeliverableReleaseFlag } from "../deliverables";
import { applyFlagGroupProposal, createFlagGroup, type FlagGroupEdit, lockedFlags, moveFlagToGroup, orderedFlagGroups, parseFlagGroupProposal, pendingActivationFlags, renameFlagGroup, reorderFlagGroups, ungroupFlagGroup } from "../domain/flag-groups";
import type { FlagEnvironment } from "../domain/flag-value";
import { isIntegrated } from "../domain/mission-machine";
import { type Deliverable, type FlagGroup, flagNameError, type Project, type Release } from "../domain/types";
import { featureFlagRows, featureFlagsRepositoryKey, type FeatureFlagsView, FlagReadError, readBranchFlagFiles, readBranchFlags, subOptionLabel, toggleActivityMessage, toggleCommitMessage, toggledContent, toggledValue } from "../feature-flags-admin";
import { changesByFile, flagChangeCommitMessage, flagChangeContent, groupsWithAddedFlags, parseFlagAdditionProposal } from "../flag-additions";
import type { CommandResult } from "../orchestrator";
import { PlanPendingError } from "../plan-tasks";
import { RevisionConflictError } from "../store/store";
import { MissionService } from "./missions";
import { NotFoundError, ValidationError } from "./shared";

/** Refuses an Accept or Dismiss of a release-flag proposal the deliverable no longer holds: accepted, dismissed or replaced since the page showed `shown`. */
function assertProposalShown(deliverable: Deliverable, shown: string): void {
  if (deliverable.proposedReleaseFlag === shown) return;
  throw new ValidationError(deliverable.proposedReleaseFlag ? `The Release Manager now proposes ${deliverable.proposedReleaseFlag} instead of ${shown}: review the new proposal` : `The proposed release flag ${shown} was already accepted or dismissed`, "releaseFlag");
}

/** Whether two lists hold the same mission numbers, in any order. */
function sameNumbers(left: readonly number[], right: readonly number[]): boolean {
  const sorted = (numbers: readonly number[]) => [...new Set(numbers)].sort((a, b) => a - b).join(",");
  return sorted(left) === sorted(right);
}

/** A plausible git branch name: no spaces or control characters, none of git's forbidden sequences, at most 100 characters. */
/** Whether the project's pending flag grouping still passes the strict parser against the flags the default branch declares (`qa`): only then does the Flags page show it. */
function pendingFlagGroupProposal(project: Project, qa: ReadonlyArray<{ name: string }>): boolean {
  return project.flagGroupProposal !== undefined && parseFlagGroupProposal(project.flagGroupProposal, new Set(qa.map((flag) => flag.name))).ok;
}

/** Merges, releases, deliverables and feature flags. */
export abstract class ReleaseService extends MissionService {
  async executeMerge(ownerId: string, slug: string, missionId: string): Promise<{ project: Project; result: CommandResult }> {
    const project = await this.project(ownerId, slug);
    return { project, result: await this.orchestrator.executeMergeStep(project, missionId, ownerId) };
  }

  /** Asks the Coordinator for a fresh pass now, whatever changed. */
  async coordinate(ownerId: string, slug: string): Promise<{ project: Project; result: CommandResult }> {
    const project = await this.project(ownerId, slug);
    const coordinator = this.agents.resolve(project, "coordinator");
    if (!coordinator.ok) return { project, result: { ok: false, message: coordinator.reason } };
    if (!coordinator.provider.coordinate) return { project, result: { ok: false, message: "The Coordinator runs on Kairen's rules; choose a model for it on the Agents screen" } };
    const planned = await this.orchestrator.coordinate(project, { force: true });
    const after = await this.store.getProject(project.id);
    if (planned) return { project, result: { ok: true, message: after?.coordination?.summary || "Plan updated" } };
    if (after?.coordination?.running && this.orchestrator.plan.active) return { project, result: { ok: true, message: new PlanPendingError().message } };
    return { project, result: { ok: false, message: after?.coordination?.error ? `The Coordinator could not plan: ${after.coordination.error}` : after?.coordination?.running ? "The Coordinator is already planning" : "Nothing to coordinate yet" } };
  }

  async prepareRelease(ownerId: string, slug: string): Promise<{ project: Project; message: string }> {
    const project = await this.project(ownerId, slug);
    const { message } = await this.orchestrator.prepareRelease(project.id);
    return { project, message };
  }

  private async ownedRelease(ownerId: string, slug: string, releaseId: string): Promise<{ project: Project; release: Release }> {
    const project = await this.project(ownerId, slug);
    const release = await this.store.getRelease(releaseId);
    if (!release || release.projectId !== project.id) throw new NotFoundError("Release not found");
    return { project, release };
  }

  async regenerateReleaseNotes(ownerId: string, slug: string, releaseId: string): Promise<Project> {
    const { project } = await this.ownedRelease(ownerId, slug, releaseId);
    await this.command("regenerateReleaseNotes", { project, scope: `release-notes:${releaseId}:again`, role: "release_manager", args: [ownerId, slug, releaseId] }, () => this.orchestrator.regenerateReleaseNotes(project, releaseId));
    return project;
  }

  /** The human's major release: the next major version, published now (`Orchestrator.publishMajorRelease`). */
  async publishMajorRelease(ownerId: string, slug: string): Promise<{ project: Project; release: Release }> {
    const project = await this.project(ownerId, slug);
    try {
      return { project, release: await this.orchestrator.publishMajorRelease(project, ownerId) };
    } catch (error) {
      if (error instanceof Error && error.name === "CommandError") throw new ValidationError(error.message, "release");
      throw error;
    }
  }

  async approveRelease(ownerId: string, slug: string, releaseId: string): Promise<{ project: Project; release: Release }> {
    const { project } = await this.ownedRelease(ownerId, slug, releaseId);
    try {
      return { project, release: await this.orchestrator.approveRelease(project, releaseId, ownerId) };
    } catch (error) {
      if (error instanceof Error && error.name === "CommandError") throw new ValidationError(error.message, "release");
      throw error;
    }
  }

  /**
   * For the Releases page: the commits on the default branch that production
   * does not have yet, which the next release ships even without a mission.
   * Undefined without a production branch or when GitHub cannot be read.
   */
  async unreleasedCommits(ownerId: string, slug: string): Promise<{ defaultBranch: string; productionBranch: string; commits: Array<{ sha: string; message: string; url: string }> } | undefined> {
    const project = await this.project(ownerId, slug);
    const productionBranch = project.settings.productionBranch;
    if (!project.repository || !productionBranch) return undefined;
    try {
      const commits = await this.orchestrator.unreleasedCommits(project);
      return commits ? { defaultBranch: project.repository.defaultBranch, productionBranch, commits: commits.map(({ sha, message, url }) => ({ sha, message, url })) } : undefined;
    } catch (error) {
      this.logger?.log("warn", "control.unreleased_commits_failed", { projectId: project.id, message: errorMessage(error) });
      return undefined;
    }
  }

  /** The project's stored deliverables, by lowest mission number. */
  async deliverables(ownerId: string, slug: string): Promise<Deliverable[]> {
    const project = await this.project(ownerId, slug);
    return this.store.listDeliverables(project.id);
  }

  /** The owner renames a deliverable; the name is pinned, so later derivations and Release Manager proposals keep it. */
  async renameDeliverable(ownerId: string, slug: string, deliverableId: string, name: string): Promise<Project> {
    const project = await this.project(ownerId, slug);
    const stored = await this.store.listDeliverables(project.id);
    if (!stored.some((deliverable) => deliverable.id === deliverableId)) throw new NotFoundError("Deliverable not found");
    const trimmed = name.trim();
    if (!trimmed) throw new ValidationError("A deliverable needs a name", "name");
    if (trimmed.length > 120) throw new ValidationError("A deliverable name is at most 120 characters", "name");
    await this.store.replaceDeliverables(project.id, renameDeliverable(stored, deliverableId, trimmed, this.now()));
    return project;
  }

  /** The owner moves an unreleased mission into another deliverable, or out of every deliverable (`targetId` null); the membership is pinned. */
  async moveMissionToDeliverable(ownerId: string, slug: string, missionNumber: number, targetId: string | null): Promise<Project> {
    const project = await this.project(ownerId, slug);
    const [stored, missions] = await Promise.all([this.store.listDeliverables(project.id), this.store.listMissions(project.id)]);
    const mission = missions.find((candidate) => candidate.number === missionNumber);
    if (!mission) throw new NotFoundError("Mission not found");
    if (mission.status === "released" || mission.status === "cancelled") throw new ValidationError("Only an unreleased mission can change deliverable", "mission");
    if (targetId !== null && !stored.some((deliverable) => deliverable.id === targetId)) throw new NotFoundError("Deliverable not found");
    await this.store.replaceDeliverables(project.id, moveMissionToDeliverable(stored, missionNumber, targetId, this.now()));
    return project;
  }

  /**
   * The owner sets the release flag of a deliverable (`FLAG_NAME_PATTERN`), or
   * removes it with an empty name. `expectedUpdatedAt` is the deliverable's
   * `updatedAt` when the page was loaded: a deliverable changed since is
   * refused. Removal is refused once a mission of the deliverable has merged,
   * since that merged code is gated by the flag.
   */
  async setDeliverableReleaseFlag(ownerId: string, slug: string, deliverableId: string, flag: string, expectedUpdatedAt?: string): Promise<Project> {
    return this.writeDeliverableReleaseFlag(ownerId, slug, deliverableId, (deliverable) => {
      if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== deliverable.updatedAt) throw new ValidationError("The deliverable was changed since this page was loaded: reload the page and try again", "releaseFlag");
      return flag;
    });
  }

  /**
   * Sets the release flag `choose` returns for the deliverable as stored at
   * write time (it throws to refuse), with the name validation and the
   * merged-mission guard of `setDeliverableReleaseFlag`.
   */
  private async writeDeliverableReleaseFlag(ownerId: string, slug: string, deliverableId: string, choose: (deliverable: Deliverable) => string): Promise<Project> {
    const project = await this.project(ownerId, slug);
    const [stored, missions] = await Promise.all([this.store.listDeliverables(project.id), this.store.listMissions(project.id)]);
    const deliverable = stored.find((candidate) => candidate.id === deliverableId);
    if (!deliverable) throw new NotFoundError("Deliverable not found");
    const trimmed = choose(deliverable).trim();
    const invalid = trimmed ? flagNameError(trimmed, "A release flag") : undefined;
    if (invalid) throw new ValidationError(invalid, "releaseFlag");
    // Removing the flag, or swapping it for another name, would leave merged code ungated.
    if (deliverable.releaseFlag && trimmed !== deliverable.releaseFlag) {
      const merged = missions.filter((mission) => deliverable.missionNumbers.includes(mission.number) && isIntegrated(mission.status)).map((mission) => `#${mission.number}`);
      if (merged.length > 0) throw new ValidationError(`The release flag ${deliverable.releaseFlag} cannot be ${trimmed ? "changed" : "removed"}: the merged code of mission ${merged.join(", ")} is gated by it`, "releaseFlag");
    }
    await this.store.replaceDeliverables(project.id, setDeliverableReleaseFlag(stored, deliverableId, trimmed || null, this.now()));
    return project;
  }

  /**
   * The owner accepts the release flag the Release Manager proposed for a
   * deliverable: it becomes the release flag with the validation and
   * merged-mission guard of `setDeliverableReleaseFlag`, and the proposal is
   * settled. `shown` is what the page showed: the proposal and the
   * deliverable's missions. Accept is refused when the stored proposal differs
   * (accepted, dismissed or replaced since) or the missions changed (added,
   * removed or moved); a new name or summary does not matter.
   */
  async acceptReleaseFlagProposal(ownerId: string, slug: string, deliverableId: string, shown?: { proposedReleaseFlag: string; missionNumbers: readonly number[] }): Promise<Project> {
    return this.writeDeliverableReleaseFlag(ownerId, slug, deliverableId, (deliverable) => {
      if (shown) {
        assertProposalShown(deliverable, shown.proposedReleaseFlag);
        if (!sameNumbers(deliverable.missionNumbers, shown.missionNumbers)) throw new ValidationError("The missions of this deliverable changed since this page was loaded: review the proposal again", "releaseFlag");
      }
      if (!deliverable.proposedReleaseFlag) throw new ValidationError("The deliverable has no proposed release flag: reload the page", "releaseFlag");
      if (deliverable.releaseFlag) throw new ValidationError(`The deliverable already has the release flag ${deliverable.releaseFlag}`, "releaseFlag");
      return deliverable.proposedReleaseFlag;
    });
  }

  /**
   * The owner dismisses the release flag the Release Manager proposed: nothing
   * is set, and the same name is not proposed again. `shownProposal` is the
   * proposal the page showed: Dismiss is refused only when the stored one
   * differs (accepted, dismissed or replaced since).
   */
  async dismissReleaseFlagProposal(ownerId: string, slug: string, deliverableId: string, shownProposal?: string): Promise<Project> {
    const project = await this.project(ownerId, slug);
    const stored = await this.store.listDeliverables(project.id);
    const deliverable = stored.find((candidate) => candidate.id === deliverableId);
    if (!deliverable) throw new NotFoundError("Deliverable not found");
    if (shownProposal !== undefined) assertProposalShown(deliverable, shownProposal);
    if (!deliverable.proposedReleaseFlag) throw new ValidationError("The deliverable has no proposed release flag: reload the page", "releaseFlag");
    await this.store.replaceDeliverables(project.id, dismissReleaseFlagProposal(stored, deliverableId, this.now()));
    return project;
  }

  /**
   * The Flags page: every feature flag the default branch declares, its value
   * there (QA) and, with a production branch, on that branch, and the
   * deliverable whose release flag it is. A failed GitHub read is the error
   * state, naming the file or the branch.
   */
  async featureFlags(ownerId: string, slug: string): Promise<FeatureFlagsView> {
    const project = await this.project(ownerId, slug);
    if (!project.repository) return { status: "no-repository" };
    const github = this.orchestrator.github(project);
    if (!github) return { status: "error", message: `Kairen cannot read ${project.repository.owner}/${project.repository.name} on GitHub: ${GITHUB_SETUP_HINT}` };
    const defaultBranch = project.repository.defaultBranch;
    const productionBranch = project.settings.productionBranch || undefined;
    try {
      const [qa, production, deliverables, missions, releases] = await Promise.all([
        readBranchFlags(github, defaultBranch),
        productionBranch ? readBranchFlags(github, productionBranch) : undefined,
        this.store.listDeliverables(project.id),
        this.store.listMissions(project.id),
        this.store.listReleases(project.id),
      ]);
      return {
        status: "ok",
        repository: featureFlagsRepositoryKey(project.repository),
        defaultBranch,
        ...(productionBranch ? { productionBranch } : {}),
        rows: featureFlagRows(qa, production, deliverables, pendingActivationFlags(missions, deliverables, releases)),
        groups: orderedFlagGroups(project.flagGroups),
        ...(featureFlagHierarchyEnabled() && pendingFlagGroupProposal(project, qa) ? { proposal: project.flagGroupProposal } : {}),
        ...(project.flagAdditionProposal && parseFlagAdditionProposal(project.flagAdditionProposal, qa).ok ? { additionProposal: project.flagAdditionProposal } : {}),
        revision: project.revision,
      };
    } catch (error) {
      if (error instanceof FlagReadError) return { status: "error", message: error.message };
      throw error;
    }
  }

  /**
   * The owner turns a flag on or off: one commit on the default branch of the
   * file holding it (its own file, else `feature-flags.json`) with `enabled`
   * set and every other field kept, and a line in the project's activity
   * naming `by`. `enabled` is the value asked for: a flag that holds it
   * already was changed since the page was loaded, and is refused, as is a
   * project whose repository or default branch changed since
   * (`expectedRepository`, `featureFlagsRepositoryKey`). With a production
   * branch, `environment` sets the value of QA or production only (still a
   * commit on the default branch: production gets it at the next release);
   * without it, or without a production branch, the value of every
   * environment. With `option`, the same for that sub-option of the flag:
   * only its own `enabled` changes.
   */
  async toggleFeatureFlag(ownerId: string, slug: string, flag: string, enabled: boolean, by: string, expectedRepository?: string, environment?: FlagEnvironment, option?: string): Promise<Project> {
    const project = await this.project(ownerId, slug);
    if (!project.repository) throw new ValidationError("Connect a repository to manage its feature flags.", "flag");
    if (expectedRepository !== undefined && expectedRepository !== featureFlagsRepositoryKey(project.repository)) throw new ValidationError("The project's repository was changed since this page was loaded: reload the page and try again", "flag");
    const github = this.orchestrator.github(project);
    if (!github) throw new ValidationError(GITHUB_SETUP_HINT, "flag");
    const branch = project.repository.defaultBranch;
    if (environment && !project.settings.productionBranch) throw new ValidationError("Without a production branch, a flag has one value for every environment: reload the page", "flag");
    let flags;
    try {
      flags = await readBranchFlags(github, branch);
    } catch (error) {
      if (error instanceof FlagReadError) throw new ValidationError(error.message, "flag");
      throw error;
    }
    const current = flags.find((candidate) => candidate.name === flag);
    if (!current) throw new NotFoundError(`${flag} is not declared on ${branch}`);
    const label = option === undefined ? flag : subOptionLabel(flag, option);
    const target = option === undefined ? current : current.subOptions.find((candidate) => candidate.name === option);
    if (!target) throw new NotFoundError(`${label} is not declared on ${branch}`);
    const next = toggledValue(target.value, enabled, environment);
    if (next.qa === target.value.qa && next.production === target.value.production) {
      throw new ValidationError(`${label} is already ${enabled ? "on" : "off"}${environment ? ` for ${environment === "qa" ? "QA" : "production"}` : ""} on ${branch}: reload the page`, "flag");
    }
    const file = await github.getFile(current.path, branch);
    if (!file) throw new ValidationError(`${current.path} disappeared from ${branch}: reload the page`, "flag");
    await github.putFile({ path: current.path, content: toggledContent(current, file.content, next, option), message: toggleCommitMessage(label, enabled, environment), branch, sha: file.sha });
    await this.store.appendActivity({ id: this.newId(), projectId: project.id, actor: "human", message: toggleActivityMessage(label, enabled, by, environment), tone: "info", at: this.now() });
    return project;
  }

  /** The owner adds a macro-feature group named `name`, empty and last in the order (`createFlagGroup`). */
  async createFlagGroup(ownerId: string, slug: string, name: string, expectedRevision: number): Promise<Project> {
    return this.editFlagGroups(ownerId, slug, expectedRevision, async (groups) => createFlagGroup(groups, this.newId(), name));
  }

  /** The owner renames a macro-feature group (`renameFlagGroup`). */
  async renameFlagGroup(ownerId: string, slug: string, groupId: string, name: string, expectedRevision: number): Promise<Project> {
    return this.editFlagGroups(ownerId, slug, expectedRevision, async (groups) => renameFlagGroup(groups, groupId, name));
  }

  /** The owner puts the macro-feature groups in the order of `groupIds`, every group once (`reorderFlagGroups`). */
  async reorderFlagGroups(ownerId: string, slug: string, groupIds: readonly string[], expectedRevision: number): Promise<Project> {
    return this.editFlagGroups(ownerId, slug, expectedRevision, async (groups) => reorderFlagGroups(groups, groupIds));
  }

  /** The owner removes a macro-feature group: its flags become Ungrouped, never deleted; refused while one is a locked release flag (`ungroupFlagGroup`). */
  async ungroupFlagGroup(ownerId: string, slug: string, groupId: string, expectedRevision: number): Promise<Project> {
    return this.editFlagGroups(ownerId, slug, expectedRevision, async (groups, project) => ungroupFlagGroup(groups, groupId, await this.lockedReleaseFlags(project)));
  }

  /** The owner moves a flag into a macro-feature group, or to Ungrouped (null); refused for the release flag of an incomplete deliverable (`moveFlagToGroup`). */
  async moveFlagToGroup(ownerId: string, slug: string, flag: string, groupId: string | null, expectedRevision: number): Promise<Project> {
    return this.editFlagGroups(ownerId, slug, expectedRevision, async (groups, project) => moveFlagToGroup(groups, flag, groupId, await this.lockedReleaseFlags(project)));
  }

  /**
   * The owner accepts the Release Manager's pending flag grouping: it becomes
   * the project's groups (`applyFlagGroupProposal`) and the proposal is
   * cleared, at the Flags page's revision. Refused when none is pending, when
   * it names a flag the default branch no longer declares or puts one in two
   * groups (`parseFlagGroupProposal`), or when it would move a locked release flag.
   */
  async acceptFlagGroupProposal(ownerId: string, slug: string, expectedRevision: number): Promise<Project> {
    const project = await this.project(ownerId, slug);
    if (project.revision !== expectedRevision) throw new RevisionConflictError("project", project.id);
    const proposal = featureFlagHierarchyEnabled() ? project.flagGroupProposal : undefined;
    if (!proposal) throw new ValidationError("No grouping proposal is pending: reload the page", "group");
    const github = project.repository ? this.orchestrator.github(project) : undefined;
    if (!project.repository || !github) throw new ValidationError("Kairen cannot read the repository's flags on GitHub", "group");
    let qa;
    try {
      qa = await readBranchFlags(github, project.repository.defaultBranch);
    } catch (error) {
      if (error instanceof FlagReadError) throw new ValidationError(error.message, "group");
      throw error;
    }
    const parsed = parseFlagGroupProposal(proposal, new Set(qa.map((flag) => flag.name)));
    if (!parsed.ok) throw new ValidationError(`The proposal no longer fits the flags on ${project.repository.defaultBranch} (${parsed.reason}): dismiss it`, "group");
    const result = applyFlagGroupProposal(orderedFlagGroups(project.flagGroups), parsed.groups, () => this.newId(), await this.lockedReleaseFlags(project));
    if (!result.ok) throw new ValidationError(result.error, result.field);
    const { flagGroupProposal: _accepted, ...rest } = project;
    return this.store.updateProject({ ...rest, flagGroups: result.groups, revision: expectedRevision, updatedAt: this.now() });
  }

  /** The owner dismisses the Release Manager's pending flag grouping: it is cleared and the groups stay as they are. */
  async dismissFlagGroupProposal(ownerId: string, slug: string, expectedRevision: number): Promise<Project> {
    return this.dismissProposal(ownerId, slug, expectedRevision, "flagGroupProposal");
  }

  /**
   * The owner's "Refresh feature flags": the Release Manager's seat analyzes
   * the default branch's flag files and source structure for features the
   * flag plan misses. A proposal the strict parser keeps is stored as
   * `flagAdditionProposal` for the Flags page's Accept or Dismiss, never
   * committed; an empty one (nothing missing) clears any pending one and
   * answers 0. Without a language-model agent on the seat, or when the
   * model call fails or its proposal is rejected, a validation error on
   * `flags` and nothing is stored: there is no simulated analysis.
   */
  async refreshFeatureFlags(ownerId: string, slug: string): Promise<{ project: Project; found: number }> {
    const project = await this.project(ownerId, slug);
    return this.command("refreshFeatureFlags", { project, scope: `flags:${project.id}`, role: "release_manager", args: [ownerId, slug] }, () => this.findMissingFlags(ownerId, slug, project));
  }

  private async findMissingFlags(ownerId: string, slug: string, project: Project): Promise<{ project: Project; found: number }> {
    if (!project.repository) throw new ValidationError("Connect a repository to manage its feature flags.", "flags");
    const resolution = this.agents.resolve(project, "release_manager");
    if (!resolution.ok) throw new ValidationError(`No agent can analyze the flags: ${resolution.reason}`, "flags");
    if (resolution.agent.provider === "kairen" || !resolution.provider.proposeFlagAdditions) {
      throw new ValidationError(`${resolution.agent.label} cannot analyze the code for missing flags: seat a language-model agent as Release Manager`, "flags");
    }
    const github = this.orchestrator.github(project);
    if (!github) throw new ValidationError(GITHUB_SETUP_HINT, "flags");
    const branch = project.repository.defaultBranch;
    let read;
    try {
      read = await readBranchFlagFiles(github, branch);
    } catch (error) {
      if (error instanceof FlagReadError) throw new ValidationError(error.message, "flags");
      throw error;
    }
    const tree = await github.listPaths(branch, 4, 400);
    let output;
    try {
      output = await resolution.provider.proposeFlagAdditions(
        { project, assignment: resolution.assignment, model: resolution.model, github },
        {
          flags: read.flags.map((flag) => ({
            name: flag.name,
            path: flag.path,
            ...(flag.description ? { description: flag.description } : {}),
            subOptions: flag.subOptions.map((option) => ({ name: option.name, ...(option.description ? { description: option.description } : {}) })),
          })),
          files: read.files,
          groups: orderedFlagGroups(project.flagGroups).map((group) => ({ name: group.name, flags: group.flags })),
          paths: tree.paths,
          truncated: tree.truncated,
        },
      );
    } catch (error) {
      throw new ValidationError(`The Release Manager's flag analysis failed: ${errorMessage(error)}`, "flags");
    }
    const parsed = parseFlagAdditionProposal(output, read.flags);
    if (!parsed.ok) throw new ValidationError(`The Release Manager's flag proposal was rejected (${parsed.reason}): refresh again`, "flags");
    // The analysis took a while: write on the project as it is now.
    const current = await this.project(ownerId, slug);
    const { flagAdditionProposal: _previous, ...rest } = current;
    const saved = await this.store.updateProject({
      ...rest,
      ...(parsed.changes.length > 0 ? { flagAdditionProposal: { changes: parsed.changes, rationale: parsed.rationale, proposedAt: this.now() } } : {}),
      updatedAt: this.now(),
    });
    return { project: saved, found: parsed.changes.length };
  }

  /**
   * The owner accepts the pending flag additions: one commit on the default
   * branch per file they write (a new `feature-flags/<flag>.json`, or the
   * flag's file with the sub-options added), the added flags put in the
   * macro-feature group their change names, and the proposal cleared, at
   * the Flags page's revision. Refused, with no commit, when none is pending
   * or it no longer fits the declared flags (`parseFlagAdditionProposal`).
   */
  async acceptFlagAdditionProposal(ownerId: string, slug: string, expectedRevision: number, by: string): Promise<Project> {
    const project = await this.project(ownerId, slug);
    if (project.revision !== expectedRevision) throw new RevisionConflictError("project", project.id);
    const proposal = project.flagAdditionProposal;
    if (!proposal) throw new ValidationError("No flag proposal is pending: reload the page", "flags");
    const github = project.repository ? this.orchestrator.github(project) : undefined;
    if (!project.repository || !github) throw new ValidationError("Kairen cannot read the repository's flags on GitHub", "flags");
    const branch = project.repository.defaultBranch;
    let qa;
    try {
      qa = await readBranchFlags(github, branch);
    } catch (error) {
      if (error instanceof FlagReadError) throw new ValidationError(error.message, "flags");
      throw error;
    }
    const parsed = parseFlagAdditionProposal(proposal, qa);
    if (!parsed.ok) throw new ValidationError(`The proposal no longer fits the flags on ${branch} (${parsed.reason}): dismiss it and refresh`, "flags");
    const files = changesByFile(parsed.changes);
    const existing = new Map<string, Awaited<ReturnType<typeof github.getFile>>>();
    for (const [path, changes] of files) {
      const file = await github.getFile(path, branch);
      if (changes.some((change) => change.kind === "add") && file) throw new ValidationError(`${path} already exists on ${branch}: dismiss the proposal and refresh`, "flags");
      if (changes.some((change) => change.kind === "modify") && !file) throw new ValidationError(`${path} disappeared from ${branch}: dismiss the proposal and refresh`, "flags");
      existing.set(path, file);
    }
    for (const [path, changes] of files) {
      const file = existing.get(path);
      await github.putFile({ path, content: flagChangeContent(path, file?.content, changes), message: flagChangeCommitMessage(changes), branch, ...(file ? { sha: file.sha } : {}) });
    }
    const flags = parsed.changes.map((change) => (change.kind === "add" ? change.flag : `${change.flag} (${change.subOptions.map((option) => option.name).join(", ")})`));
    await this.store.appendActivity({ id: this.newId(), projectId: project.id, actor: "human", message: `Added feature flags ${flags.join(", ")} — by ${by}`, tone: "info", at: this.now() });
    const { flagAdditionProposal: _accepted, ...rest } = project;
    return this.store.updateProject({ ...rest, flagGroups: groupsWithAddedFlags(orderedFlagGroups(project.flagGroups), parsed.changes, () => this.newId()), revision: expectedRevision, updatedAt: this.now() });
  }

  /** The owner dismisses the pending flag additions: the proposal is cleared and no file changes. */
  async dismissFlagAdditionProposal(ownerId: string, slug: string, expectedRevision: number): Promise<Project> {
    return this.dismissProposal(ownerId, slug, expectedRevision, "flagAdditionProposal");
  }

  private async dismissProposal(ownerId: string, slug: string, expectedRevision: number, proposal: "flagGroupProposal" | "flagAdditionProposal"): Promise<Project> {
    const project = await this.project(ownerId, slug);
    if (project.revision !== expectedRevision) throw new RevisionConflictError("project", project.id);
    if (!project[proposal]) return project;
    const { [proposal]: _dismissed, ...rest } = project;
    return this.store.updateProject({ ...rest, revision: expectedRevision, updatedAt: this.now() });
  }

  /** The release flags whose group cannot change yet (`lockedFlags`). */
  private async lockedReleaseFlags(project: Project): Promise<Map<string, Deliverable>> {
    const [missions, deliverables, releases] = await Promise.all([this.store.listMissions(project.id), this.store.listDeliverables(project.id), this.store.listReleases(project.id)]);
    return lockedFlags(missions, deliverables, releases);
  }

  /**
   * One edit of the project's macro-feature groups, written at
   * `expectedRevision`, the revision the Flags page was loaded at: a project
   * saved since is refused whole (`RevisionConflictError`), as is an edit the
   * groups refuse (`ValidationError`).
   */
  private async editFlagGroups(ownerId: string, slug: string, expectedRevision: number, edit: (groups: FlagGroup[], project: Project) => Promise<FlagGroupEdit>): Promise<Project> {
    const project = await this.project(ownerId, slug);
    if (project.revision !== expectedRevision) throw new RevisionConflictError("project", project.id);
    const result = await edit(orderedFlagGroups(project.flagGroups), project);
    if (!result.ok) throw new ValidationError(result.error, result.field);
    return this.store.updateProject({ ...project, flagGroups: result.groups, revision: expectedRevision, updatedAt: this.now() });
  }

  async planIntoRelease(ownerId: string, slug: string, releaseId: string, missionId: string, include: boolean): Promise<Project> {
    const { project } = await this.ownedRelease(ownerId, slug, releaseId);
    try {
      await this.orchestrator.planIntoRelease(project, releaseId, missionId, include);
    } catch (error) {
      if (error instanceof Error && error.name === "CommandError") throw new ValidationError(error.message, "release");
      throw error;
    }
    return project;
  }
}

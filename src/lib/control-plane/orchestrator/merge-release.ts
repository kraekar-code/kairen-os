import { createHash } from "node:crypto";
import { errorMessage } from "@/lib/error-message";
import { automaticBump, isAutopilot, isBaseRepair, isPair, mergesAutomatically, releasesAutomatically } from "../autopilot";
import { designSystemOf, designSystemPathOf, leavesDesignSystemStale, readDesignSystem } from "../design-system";
import { type MergePlan, type MergePreference, planMerges } from "../domain/merge-planner";
import { canApply, isInDevelopment, isIntegrated, isTerminal } from "../domain/mission-machine";
import { atLeastMinor, buildReleaseNotes, bumpVersion, commitReleaseNotes, completedReleaseDeliverables, enableFeatureFlagFile, enableFeatureFlags, fitReleaseNotes, isMajorRelease, pendingBreakingFlags, releaseFlagActivation, type ReleaseFlagPlan, releaseFlagPlan, releaseReadiness, type ReleaseReadiness, renderReleaseNotes, withDeliverableNames } from "../domain/release";
import { overlappingAreas } from "../domain/scheduling";
import { type Deliverable, type Mission, type PatchReleaseCadence, patchReleaseCadenceOf, type Project, type Release, type StaleDesignSystemPullRequest } from "../domain/types";
import { FEATURE_FLAGS_FILE, featureFlagPath } from "../feature-flag-check";
import { type GitHubCommitSummary, GitHubError, type GitHubPort, withoutAgentMentions } from "../github/port";
import { PlanPendingError } from "../plan-tasks";
import { patchWindow, patchWindowSince } from "../release-cadence";
import { RevisionConflictError } from "../store/store";
import { decisionCard } from "../veqi-thread";
import { CommandError, type CommandResult, lastEnteredAt, type StepOutcome } from "./shared";
import { Validation } from "./validation";

/** How long an automatic merge GitHub refused waits before Kairen tries it again. */
const MERGE_RETRY_MS = 15 * 60_000;

/** GitHub's answer when the base branch cannot be merged into a PR automatically. */
function isConflictError(error: unknown): boolean {
  return error instanceof GitHubError ? error.status === 422 || /conflict/i.test(error.message) : /merge conflict/i.test(errorMessage(error));
}

/** Whether the legacy `feature-flags.json` text has an entry for `flag`; false when it is not a JSON object. */
function legacyRegistryHolds(content: string, flag: string): boolean {
  try {
    const parsed: unknown = JSON.parse(content);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && flag in parsed;
  } catch {
    return false;
  }
}

export function approvalContext(release: Release, total: number, withPlan: boolean, pendingFlags: readonly string[] = [], completing: readonly Pick<Deliverable, "name" | "releaseFlag">[] = []): string {
  // One paragraph: the attention item shows only the first one.
  const major = isMajorRelease(pendingFlags) ? ` This is a major release: publishing it activates the breaking flag${pendingFlags.length === 1 ? "" : "s"} ${pendingFlags.map((flag) => `\`${flag}\``).join(", ")}.` : "";
  const shipping = completing.length > 0 ? ` Publishing it ships ${completing.map((deliverable) => `${deliverable.name} (release flag \`${deliverable.releaseFlag}\`)`).join(", ")}.` : "";
  const lines = [`${total} mission${total === 1 ? "" : "s"} included. All included work is merged and validated.${major}${shipping}`];
  const plan = withPlan ? release.plan : undefined;
  if (plan) {
    if (plan.summary) lines.push("", plan.summary);
    lines.push("", `Version: ${plan.bump} — ${plan.bumpReason}`);
    if (plan.risks.length) lines.push("", "Risks:", ...plan.risks.map((risk) => `- ${risk}`));
    if (plan.checklist.length) lines.push("", "Verify after release:", ...plan.checklist.map((item) => `- ${item}`));
    if (plan.rollback) lines.push("", `Rollback: ${plan.rollback}`);
  }
  return lines.join("\n");
}

/** Merges, releases and release notes. */
export abstract class MergeAndRelease extends Validation {
  // Defined further down the chain.
  abstract coordinate(project: Project, options?: { force?: boolean }): Promise<boolean>;

  /** `known`: the project's missions, for a caller that has just read them. */
  async mergePlan(project: Project, known?: readonly Mission[]): Promise<MergePlan> {
    const base = project.repository?.defaultBranch ?? "main";
    const coordination = project.coordination;
    const coordinator = this.activeCoordinator(project);
    const current = coordinator && coordination?.agentId === coordinator.agent.id ? coordination : undefined;
    let preference: MergePreference | undefined = current?.merge ? { order: current.merge.order, rationale: current.merge.rationale } : undefined;
    const missions = known ?? (await this.store.listMissions(project.id));
    // While merges are paused the base repair goes first, so a mission that waits for approval never blocks it.
    const suspended = project.autopilot?.suspended;
    if (suspended) {
      const repairs = missions.filter((mission) => isBaseRepair(suspended, mission)).map((mission) => mission.id);
      if (repairs.length) preference = { ...preference, order: [...repairs, ...(preference?.order ?? [])] };
    }
    const plan = planMerges(missions, base, preference);
    if (coordinator) {
      plan.coordinator = {
        agentLabel: coordinator.agent.label,
        model: current?.model,
        summary: current?.summary,
        warnings: current?.merge?.warnings ?? [],
        at: current?.at,
        running: Boolean(coordination?.running && (this.plan.active || this.clock().getTime() - Date.parse(coordination.running.startedAt) < this.leaseMs)),
        error: coordination?.error,
      };
    }
    return plan;
  }

  protected async awaitMerge(project: Project, mission: Mission): Promise<StepOutcome> {
    const pr = mission.pullRequest;
    if (pr && pr.validatedSha && pr.headSha && pr.headSha !== pr.validatedSha) {
      const saved = await this.store.updateMission(this.event(mission, { type: "pull_request_updated", reason: `New commits on PR #${pr.number} since validation` }));
      await this.record(project, saved, "merge", `PR #${pr.number} changed after validation — revalidating`, "warning");
      return "progressed";
    }
    if (isPair(mission) && pr) {
      const message = pr.mergeable === false ? `PR #${pr.number} conflicts with ${project.repository?.defaultBranch ?? "main"}: resolve it in your session` : `Validated by CI — merge PR #${pr.number} on GitHub when you are happy with it`;
      if (pr.checks === "failing" && canApply(mission, "pull_request_updated")) {
        await this.store.updateMission(this.event(mission, { type: "pull_request_updated", reason: `CI failing on PR #${pr.number}` }));
        return "progressed";
      }
      await this.setWaiting(mission, { reason: "merge_queue", message, relatedMissionIds: [] });
      return "waiting";
    }
    if (pr?.mergeable === false) return this.sendBackForConflict(project, mission);
    // CI that turned red after validation: validated again, which sends the failure back to the developer.
    if (pr?.checks === "failing" && canApply(mission, "pull_request_updated")) {
      const saved = await this.store.updateMission(this.event(mission, { type: "pull_request_updated", reason: `CI failing on PR #${pr.number} after validation` }));
      await this.record(project, saved, "merge", `CI turned red on PR #${pr.number} after it was validated — back to validation`, "warning");
      return "progressed";
    }
    const plan = await this.mergePlan(project);
    const position = plan.steps.findIndex((step) => step.missionId === mission.id);
    const automatic = mergesAutomatically(project, mission, await this.passedChecksForRepair(project, mission));
    if (automatic && position === 0) {
      const blocker = this.automaticMergeBlocker(project, mission);
      if (blocker) {
        await this.setWaiting(mission, { reason: "merge_queue", message: blocker, relatedMissionIds: [] });
        return "waiting";
      }
      const result = await this.executeMergeStep(project, mission.id);
      if (result.ok) return "progressed";
      return (await this.store.getMission(mission.id))?.status !== mission.status ? "progressed" : "waiting";
    }
    const held = plan.held.find((entry) => entry.missionId === mission.id);
    const suspended = project.autopilot?.suspended && (isAutopilot(mission) || project.settings.mergePolicy === "auto") ? " — automatic merges are paused" : "";
    const message = held ? held.message : position >= 0 ? `Position ${position + 1} in the merge queue${automatic ? "" : suspended || " — merges on your approval"}` : "In the merge queue";
    await this.setWaiting(mission, { reason: "merge_queue", message, relatedMissionIds: [] });
    return "waiting";
  }

  /**
   * Why Kairen does not merge on its own right now, although the mission is
   * at the head of the plan and merges automatically: GitHub refused it a
   * moment ago, or the last automatic merge's CI on the base branch is not
   * known yet (one merge at a time, so a red base names its cause).
   */
  private automaticMergeBlocker(project: Project, mission: Mission): string | undefined {
    if (mission.mergeRetryAt && Date.parse(mission.mergeRetryAt) > this.clock().getTime()) return "GitHub refused the merge a moment ago; Kairen tries again shortly";
    const watch = project.autopilot?.watch;
    if (watch && watch.missionId !== mission.id) return `Waiting for CI on ${project.repository?.defaultBranch ?? "main"} after #${watch.prNumber} merged`;
    return undefined;
  }

  /**
   * Executes the head of the merge plan. Only the first step may run: the
   * order is the safety property. An update-then-merge step updates the
   * branch and sends the PR back through validation.
   */
  async executeMergeStep(project: Project, missionId: string, actorId?: string): Promise<CommandResult> {
    const plan = await this.mergePlan(project);
    const step = plan.steps[0];
    if (!step || step.missionId !== missionId) {
      const held = plan.held.find((entry) => entry.missionId === missionId);
      return { ok: false, message: held?.message ?? (step ? `Merge PR #${step.prNumber} first — it is next in the sequence` : "This mission is not in the merge queue") };
    }
    const mission = (await this.store.getMission(missionId))!;
    const pr = mission.pullRequest!;
    const github = this.github(project);
    const by = actorId ? " (approved by you)" : "";

    if (!pr.simulated && !github) return { ok: false, message: "GitHub is not reachable for this project" };

    if (step.kind === "update_then_merge") {
      if (github && !pr.simulated) {
        try {
          await github.updatePullRequestBranch(pr.number, pr.headSha);
        } catch (error) {
          if (isConflictError(error)) return this.conflictOnMerge(project, mission);
          return { ok: false, message: `Could not update PR #${pr.number}: ${errorMessage(error)}` };
        }
      }
      const saved = await this.mutateMission(missionId, (current) =>
        canApply(current, "pull_request_updated")
          ? this.event(
              { ...current, pullRequest: { ...current.pullRequest!, behind: false, headSha: pr.simulated ? `${pr.headSha}-updated` : current.pullRequest!.headSha, checks: pr.simulated ? "passing" : "pending" } },
              { type: "pull_request_updated", reason: `Updated from ${project.repository?.defaultBranch ?? "main"} after #${step.after.join(", #")}` },
            )
          : undefined,
      );
      if (!saved) return { ok: false, message: "The mission changed meanwhile; try again" };
      await this.record(project, saved, "merge", `Updated PR #${pr.number} after #${step.after.join(", #")} merged — revalidating before merge${by}`, "progress");
      return { ok: true, message: `PR #${pr.number} updated; Kairen revalidates it before merging` };
    }

    let mergeSha: string | undefined;
    if (github && !pr.simulated) {
      try {
        const detail = await github.getPullRequest(pr.number);
        if (detail.state === "open" && pr.validatedSha && detail.headSha !== pr.validatedSha) {
          await this.mutateMission(missionId, (current) =>
            canApply(current, "pull_request_updated")
              ? this.event({ ...current, pullRequest: { ...current.pullRequest!, headSha: detail.headSha } }, { type: "pull_request_updated", reason: `PR #${pr.number} changed after validation` })
              : undefined,
          );
          return { ok: false, message: `PR #${pr.number} changed after validation; Kairen is revalidating it` };
        }
        if (detail.state === "open") {
          if (detail.mergeable === false || detail.mergeableState === "dirty") return this.conflictOnMerge(project, mission);
          const merged = await github.mergePullRequest(pr.number, { method: "squash", title: withoutAgentMentions(`${mission.title} (#${pr.number})`), sha: pr.validatedSha });
          if (!merged.merged) {
            const after = await github.getPullRequest(pr.number).catch(() => undefined);
            if (after && after.state === "open" && (after.mergeable === false || after.mergeableState === "dirty")) return this.conflictOnMerge(project, mission);
            await this.record(project, mission, "merge", `GitHub refused to merge PR #${pr.number}: ${merged.message}`, "warning");
            // Not asked again on every pass: an automatic merge waits a while before it tries again.
            if (!actorId) {
              const retryAt = new Date(this.clock().getTime() + MERGE_RETRY_MS).toISOString();
              await this.mutateMission(missionId, (current) => (current.status === "ready_to_merge" ? { ...current, mergeRetryAt: retryAt } : undefined));
            }
            return { ok: false, message: merged.message };
          }
          mergeSha = merged.sha;
        }
      } catch (error) {
        return { ok: false, message: `Merge failed: ${errorMessage(error)}` };
      }
    }
    const saved = await this.mutateMission(missionId, (current) =>
      canApply(current, "merged")
        ? this.event(
            { ...current, mergeRetryAt: undefined, pullRequest: { ...current.pullRequest!, state: "merged", ...(mergeSha ? { mergeSha } : {}) } },
            { type: "merged", reason: `PR #${pr.number} merged${mergeSha ? ` (${mergeSha.slice(0, 7)})` : ""}` },
          )
        : undefined,
    );
    if (!saved) return { ok: false, message: "The mission changed meanwhile; try again" };
    // Kairen merged on its own: it watches the base branch's CI on that merge before the next one.
    if (!actorId && mergeSha && !mission.baseBranch) {
      await this.mutateProject(project.id, (current) => ({ ...current, autopilot: { ...current.autopilot, watch: { sha: mergeSha!, missionId: saved.id, missionNumber: saved.number, prNumber: pr.number, at: this.now() } } }));
    }
    if (saved.status === "merged") {
      await this.missionCompleted(saved);
      await this.refreshDependentFeatureBranches(project, saved);
    }
    await this.record(project, saved, "merge", `Merged PR #${pr.number} — Mission #${saved.number}${by}`, "success");
    const suspended = project.autopilot?.suspended;
    if (!actorId && suspended && isBaseRepair(suspended, mission)) await this.record(project, saved, "merge", "Merged the base repair while automatic merges were paused", "success");
    return { ok: true, message: `PR #${pr.number} merged` };
  }

  /** A merge or branch update refused because of a conflict: the PR goes back to its developer. */
  private async conflictOnMerge(project: Project, mission: Mission): Promise<CommandResult> {
    const outcome = await this.sendBackForConflict(project, { ...mission, pullRequest: mission.pullRequest && { ...mission.pullRequest, mergeable: false } });
    const base = project.repository?.defaultBranch ?? "main";
    const number = mission.pullRequest?.number;
    return {
      ok: false,
      message:
        outcome === "progressed"
          ? `PR #${number} conflicts with ${base}: sent back to its developer to resolve; Kairen revalidates it before merging`
          : `PR #${number} conflicts with ${base}; it needs your decision`,
    };
  }

  /** The release being prepared: the open one, or a new one with the next minor version. */
  async ensureNextRelease(project: Project): Promise<Release> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const open = (await this.store.listReleases(project.id)).find((release) => release.status !== "released");
      if (open) return open;
      const current = (await this.store.getProject(project.id)) ?? project;
      const version = bumpVersion(current.currentVersion);
      // The Coordinator may have renamed an earlier release to this version's id.
      const id = (await this.store.getRelease(`${project.id}:${version}`)) ? `${project.id}:${version}:${this.newId().slice(0, 8)}` : `${project.id}:${version}`;
      const release: Release = { id, projectId: project.id, version, status: "planned", missionIds: [], createdAt: this.now(), revision: 1 };
      try {
        await this.store.createRelease(release);
        return release;
      } catch {
        // Created concurrently: read it back.
      }
    }
    throw new CommandError("Could not prepare the next release");
  }

  /**
   * Every write of a release goes through here, and so do its notes: whoever
   * wrote them (the Release Manager, Kairen, a person), the notes stored are
   * fitted to the release's flag plan (`fitReleaseNotes`), the same plan the
   * Releases page and the published GitHub release derive from.
   */
  protected async mutateRelease(releaseId: string, mutate: (current: Release) => Release | undefined): Promise<Release | undefined> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const current = await this.store.getRelease(releaseId);
      if (!current) return undefined;
      const changed = mutate(current);
      if (!changed) return current;
      // A release already out keeps the notes it was published with.
      const next = changed.notes && current.status !== "released" ? { ...changed, notes: fitReleaseNotes(changed.notes, await this.releaseFlagPlan(changed.projectId, changed)) } : changed;
      try {
        return await this.store.updateRelease(next);
      } catch (error) {
        if (!(error instanceof RevisionConflictError)) throw error;
      }
    }
    return undefined;
  }

  /**
   * A marathon just merged: the missions in development whose pull requests
   * share its files are the ones it may have broken. Each gets one more
   * correction round than its limit, for the conflict or the red CI the
   * merge may bring; the merge plan updates their branches from the base as
   * it does after any overlapping merge. Done once.
   */
  private async afterMarathonMerge(project: Project, marathon: Mission): Promise<Mission> {
    const files = marathon.pullRequest?.files ?? [];
    const touched = (await this.store.listMissions(project.id)).filter(
      (other) => other.id !== marathon.id && !other.marathon && isInDevelopment(other.status === "blocked" ? (other.blocker?.resumeStatus ?? other.status) : other.status) && overlappingAreas(files, other.pullRequest?.files ?? []).length > 0,
    );
    for (const other of touched) {
      await this.mutateMission(other.id, (current) => ({ ...current, correctionAllowance: (current.correctionAllowance ?? 0) + 1, updatedAt: this.now() }));
    }
    const saved = await this.mutateMission(marathon.id, (current) => (current.marathon ? { ...current, marathon: { ...current.marathon, aftercare: true } } : undefined));
    if (touched.length) {
      await this.record(project, saved ?? marathon, "merge", `Marathon #${marathon.number} merged: ${touched.map((other) => `#${other.number}`).join(", ")} share${touched.length === 1 ? "s" : ""} its files and get${touched.length === 1 ? "s" : ""} one extra correction round for what it may have broken`, "info");
    }
    return saved ?? marathon;
  }

  protected async includeInRelease(project: Project, mission: Mission): Promise<StepOutcome> {
    // A part merged on its feature branch is not on the base branch yet: it ships with its feature.
    if (await this.awaitsItsFeature(mission)) return "waiting";
    if (mission.marathon && !mission.marathon.aftercare) mission = await this.afterMarathonMerge(project, mission);
    const open = mission.releaseId ? await this.store.getRelease(mission.releaseId) : undefined;
    const release = open && open.status !== "released" ? open : await this.ensureNextRelease(project);
    const updated = await this.mutateRelease(release.id, (current) =>
      current.missionIds.includes(mission.id) ? undefined : { ...current, missionIds: [...current.missionIds, mission.id], notes: undefined },
    );
    const saved = await this.store.updateMission(this.event({ ...mission, releaseId: release.id }, { type: "added_to_release", reason: `Included in release ${release.version}` }));
    await this.record(project, saved, "release_manager", `Mission #${saved.number} included in the next release (v${(updated ?? release).version})`, "info");
    // A feature ships with its parts, merged on its branch and waiting for it: they join the same release now.
    if (saved.feature) {
      for (const partId of saved.feature.parts) {
        const part = await this.store.getMission(partId);
        if (part?.status === "merged") await this.includeInRelease(project, part);
      }
    }
    // Readiness is judged at the end of the project pass, once every mission has moved (`advanceProject`).
    return "progressed";
  }

  /**
   * A part of a feature that ships together, merged on the feature branch
   * while the feature itself is not merged: it is not on the base branch, so
   * no release ships it — nor ever, when the feature was cancelled.
   */
  private async awaitsItsFeature(mission: Mission, missions?: readonly Mission[]): Promise<boolean> {
    if (!mission.baseBranch || !mission.splitFrom) return false;
    const parent = missions ? missions.find((other) => other.id === mission.splitFrom!.id) : await this.store.getMission(mission.splitFrom.id);
    return Boolean(parent?.feature && !isIntegrated(parent.status));
  }

  /**
   * The release flags `release` touches: the missions it ships dark behind a
   * flag of a deliverable still incomplete, and the deliverables it completes,
   * whose flags it activates on approval.
   */
  private async releaseFlagPlan(projectId: string, release: Pick<Release, "id" | "missionIds">): Promise<ReleaseFlagPlan> {
    return releaseFlagPlan(release, await this.store.listMissions(projectId), await this.store.listDeliverables(projectId), await this.store.listReleases(projectId));
  }

  /**
   * The release's notes, written by the Release Manager, or from Kairen's
   * template without one. On the owner's Claude plan they come later
   * (`PlanPendingError`), unless the release goes out `now`: the template.
   */
  async releaseNotes(project: Project, release: Release, options: { now?: boolean } = {}): Promise<string> {
    const plan = await this.releaseFlagPlan(project.id, release);
    const { dark, completing, published: missions } = plan;
    const deliverables = await this.store.listDeliverables(project.id);
    // The "patch-release-cadence" flag: user-facing notes are always grouped by completed deliverable (`buildReleaseNotes`),
    // even when the release completes none (an empty list still selects the grouped structure).
    const grouped = this.patchReleaseCadence;
    const completed = grouped ? completedReleaseDeliverables(release, await this.store.listMissions(project.id), deliverables, completing) : [];
    const resolution = this.agents.resolve(project, "release_manager");
    if (resolution.ok && resolution.provider.releaseNotes && !(options.now && this.plan.active && resolution.agent.kind === "language_model")) {
      try {
        const shipped = createHash("sha256").update([...release.missionIds].sort().join(",")).digest("hex").slice(0, 12);
        const step = await this.projectStep(project, `release-notes:${release.id}:${release.version}:${shipped}`, "release_manager");
        const { notes } = await step.run(() => resolution.provider.releaseNotes!(
          { project, assignment: resolution.assignment, model: resolution.model, github: this.github(project) },
          { release, missions: withDeliverableNames(missions, deliverables), deliverables, ...(grouped ? { completedDeliverables: completed } : {}) },
        ));
        // Whatever the Release Manager wrote, dark missions stay out and a deliverable the release activates is announced by name.
        const fitted = notes.trim() ? fitReleaseNotes(notes, plan) : "";
        if (fitted) return fitted;
      } catch (error) {
        if (error instanceof PlanPendingError) throw error;
        this.log("warn", "release_notes_failed", { release: release.id, message: errorMessage(error) });
      }
    }
    if (grouped) return fitReleaseNotes(buildReleaseNotes(project, release, missions, completed), { dark, completing });
    return fitReleaseNotes(renderReleaseNotes(project, release, missions, deliverables, completing.map((deliverable) => deliverable.id)), { dark, completing });
  }

  /**
   * The Release Manager's readiness rule, once everything included is merged.
   * Without the "patch-release-cadence" flag, only the "every-merge" rules
   * below apply. With it, a release that completes a deliverable goes out (or is proposed) in the
   * same pass, whatever else is in flight. Otherwise it only ships patches:
   * on "every-merge", published at once (automatic) or proposed once nothing
   * else is in flight; on "daily" or "weekly", published or proposed when the
   * patch window is due (`patchWindow`). Proposing asks the human, once, to
   * approve production.
   */
  async checkReleaseReady(project: Project, release: Release, force = false): Promise<void> {
    if (release.status !== "planned" && release.status !== "ready") return;
    const missions = await this.store.listMissions(project.id);
    const readiness = releaseReadiness(release, missions);
    const shipped = missions.filter((mission) => release.missionIds.includes(mission.id) && mission.status !== "cancelled");
    const automatic = readiness.canApprove && releasesAutomatically(project, shipped);
    // Behind the "patch-release-cadence" feature flag: deliverables in the same pass, patches in their window.
    if (this.patchReleaseCadence && readiness.canApprove) {
      const releaseOrPropose = async () => {
        if (automatic) await this.publishAutomatically(project, release, shipped, missions);
        else if (release.status === "planned") await this.markReleaseReady(project, release, readiness);
      };
      if (await this.completesDeliverable(project, release, missions)) return releaseOrPropose();
      const cadence = patchReleaseCadenceOf(project);
      if (cadence !== "every-merge") {
        if (await this.patchWindowDue(project, shipped, cadence)) await releaseOrPropose();
        return;
      }
    }
    // Published as soon as what it ships is merged, whatever else is in flight.
    if (automatic) {
      await this.publishAutomatically(project, release, shipped, missions);
      return;
    }
    if (release.status !== "planned") return;
    const waitingForFeature = new Set<string>();
    for (const mission of missions) if (mission.status === "merged" && (await this.awaitsItsFeature(mission, missions))) waitingForFeature.add(mission.id);
    const inFlight = missions.some((mission) => isInDevelopment(mission.status) || (mission.status === "merged" && !waitingForFeature.has(mission.id)));
    // The rules wait until nothing is in flight; the Coordinator may cut the release as soon as what it ships is merged.
    const cutNow = Boolean(release.plan?.cutNow && this.planIsCurrent(project, release.plan));
    const unincluded = missions.some((mission) => mission.status === "merged" && mission.releaseId !== release.id && !waitingForFeature.has(mission.id));
    if (!readiness.canApprove || (inFlight && !force && !(cutNow && !unincluded))) return;
    await this.markReleaseReady(project, release, readiness);
  }

  /**
   * `release` completes a deliverable: it activates a deliverable's release
   * flag, or publishes the last mission of a feature (`automaticBump`), dark
   * missions aside.
   */
  private async completesDeliverable(project: Project, release: Release, missions: readonly Mission[]): Promise<boolean> {
    const plan = await this.releaseFlagPlan(project.id, release);
    return plan.completing.length > 0 || automaticBump(plan.published, missions) === "minor";
  }

  /**
   * The patch window of `cadence` is due, counted from the project's cadence
   * anchor (`patchWindowSince`).
   */
  private async patchWindowDue(project: Project, shipped: readonly Mission[], cadence: PatchReleaseCadence): Promise<boolean> {
    const releasedAts = (await this.store.listReleases(project.id)).flatMap((release) => (release.status === "released" && release.releasedAt ? [release.releasedAt] : []));
    const since = patchWindowSince(releasedAts, shipped);
    if (!since) return true;
    return patchWindow(new Date(this.now()), new Date(since), cadence).due;
  }

  private async markReleaseReady(project: Project, release: Release, readiness: ReleaseReadiness): Promise<Release | undefined> {
    const plan = await this.releaseFlagPlan(project.id, release);
    const { completing } = plan;
    const fit = (notes: string) => fitReleaseNotes(notes, plan);
    const notes = release.notes ? fit(release.notes) : await this.releaseNotes(project, release);
    // A release holding a pending breaking flag is proposed as the next major version, before the approval is asked;
    // one completing a flagged deliverable as at least the next minor.
    const pending = pendingBreakingFlags(await this.store.listMissions(project.id), await this.store.listReleases(project.id), release);
    const currentVersion = ((await this.store.getProject(project.id)) ?? project).currentVersion;
    const target = (version: string) => (isMajorRelease(pending) ? bumpVersion(currentVersion, "major") : completing.length > 0 ? atLeastMinor(currentVersion, version) : version);
    const ready = await this.mutateRelease(release.id, (current) => {
      if (current.status !== "planned") return undefined;
      const version = target(current.version);
      const rename = current.version !== version;
      return { ...current, status: "ready", readyAt: this.now(), version, notes: rename ? undefined : current.notes ? fit(current.notes) : notes };
    });
    if (!ready || ready.status !== "ready") return ready;
    const open = await this.store.listDecisions([project.id], { status: "open" });
    if (!open.some((decision) => decision.kind === "release_approval" && decision.releaseId === release.id)) {
      const approval = this.newDecision(project, undefined, "release_approval", `Release v${ready.version} is ready to publish`, [
        { id: "approve", label: "Publish the release" },
        { id: "later", label: "Not yet" },
      ], { releaseId: ready.id, context: approvalContext(ready, readiness.total, this.planIsCurrent(project, ready.plan), pending, completing) });
      await this.store.saveDecision(approval);
      await this.record(project, undefined, "release_manager", `Release v${ready.version} is ready — ${readiness.total} mission${readiness.total === 1 ? "" : "s"} included, waiting for your approval to publish it`, "attention");
      await this.postToVeqiThread(project, { kind: "release_ready", version: ready.version, card: decisionCard(project, approval, [], this.now()) });
    }
    return ready;
  }

  /** "Prepare the next release": include what is merged, report readiness, ask for approval when ready. */
  async prepareRelease(projectId: string): Promise<{ release: Release; readiness: ReleaseReadiness; message: string }> {
    const project = await this.store.getProject(projectId);
    if (!project) throw new CommandError("Unknown project");
    for (const mission of await this.store.listMissions(projectId)) {
      if (mission.status === "merged") await this.advanceMission(mission.id);
    }
    await this.ensureNextRelease(project);
    try {
      await this.coordinate((await this.store.getProject(projectId)) ?? project);
    } catch (error) {
      this.log("warn", "coordination_failed", { projectId, message: errorMessage(error) });
    }
    let release = await this.ensureNextRelease((await this.store.getProject(projectId)) ?? project);
    const missions = await this.store.listMissions(projectId);
    const readiness = releaseReadiness(release, missions);
    let message: string;
    if (readiness.total === 0) {
      message = `Nothing is included in v${release.version} yet. Missions join the release when they merge; you can also plan in-flight missions into it.`;
    } else if (readiness.canApprove) {
      release = (await this.markReleaseReady(project, release, readiness)) ?? release;
      message = `Release v${release.version} is ready: ${readiness.total} mission${readiness.total === 1 ? "" : "s"} included, all merged. Waiting for your approval to publish it.`;
    } else {
      message = `Release v${release.version}: ${readiness.ready}/${readiness.total} missions ready. ${readiness.blockers.map((blocker) => blocker.message).join("; ")}.`;
    }
    await this.record(project, undefined, "release_manager", message, readiness.canApprove ? "attention" : "info");
    return { release, readiness, message };
  }

  async regenerateReleaseNotes(project: Project, releaseId: string): Promise<Release | undefined> {
    const release = await this.store.getRelease(releaseId);
    if (!release || release.projectId !== project.id || release.status === "released") throw new CommandError("This release can no longer change");
    const notes = await this.releaseNotes(project, release);
    return this.mutateRelease(releaseId, (current) => ({ ...current, notes }));
  }

  /**
   * An automatic release (`releasesAutomatically`): the version bumped from
   * the last one by what it ships (`automaticBump`, never a major), tagged on
   * the exact commit the last of its merges made when Kairen knows it.
   */
  private async publishAutomatically(project: Project, release: Release, shipped: readonly Mission[], missions: readonly Mission[]): Promise<void> {
    const current = (await this.store.getProject(project.id)) ?? project;
    const version = bumpVersion(current.currentVersion, automaticBump(shipped, missions));
    const renamed = release.version === version ? release : await this.mutateRelease(release.id, (latest) => (latest.status === "released" ? undefined : { ...latest, version, notes: undefined }));
    if (!renamed || renamed.status === "released") return;
    if (this.plan.active && !renamed.notes) {
      // Written first: publishing does not wait, and would take Kairen's template.
      const notes = await this.releaseNotes(current, renamed);
      await this.mutateRelease(renamed.id, (latest) => (latest.status === "released" ? undefined : { ...latest, notes }));
    }
    const last = [...shipped].filter((mission) => mission.pullRequest?.mergeSha).sort((a, b) => (lastEnteredAt(a, "merged") ?? "").localeCompare(lastEnteredAt(b, "merged") ?? "")).at(-1);
    try {
      await this.approveRelease(current, renamed.id, "release_manager", { automatic: true, target: last?.pullRequest?.mergeSha });
    } catch (error) {
      this.log("warn", "automatic_release_failed", { releaseId: release.id, message: errorMessage(error) });
    }
  }

  /**
   * Reads the project's design system from its repository's default branch
   * and stores the snapshot, on the latest revision of the project. Throws
   * when GitHub cannot be read, leaving the stored snapshot as it is.
   */
  async refreshDesignSystem(projectId: string): Promise<Project> {
    for (let attempt = 0; ; attempt += 1) {
      const current = await this.store.getProject(projectId);
      if (!current) throw new CommandError("Unknown project");
      const designSystem = await readDesignSystem(this.github(current), designSystemPathOf(current), current.repository?.defaultBranch ?? "main", this.now());
      try {
        return await this.store.updateProject({ ...current, designSystem, updatedAt: this.now() });
      } catch (error) {
        if (!(error instanceof RevisionConflictError) || attempt >= 3) throw error;
      }
    }
  }

  /**
   * Remembers on the project the released PRs that changed style files without
   * touching the design system folder, so the Overview can warn. Nothing is
   * recorded for a project without a design system.
   */
  async recordStaleDesignSystem(projectId: string, shipped: readonly Mission[]): Promise<void> {
    const project = await this.store.getProject(projectId);
    const github = project ? this.github(project) : undefined;
    if (!project || !github || !designSystemOf(project)) return;
    const path = designSystemPathOf(project);
    const stale: StaleDesignSystemPullRequest[] = [];
    for (const mission of shipped) {
      const pr = mission.pullRequest;
      if (!pr || pr.simulated) continue;
      const files = (await github.listPullRequestFiles(pr.number)).map((file) => file.filename);
      if (leavesDesignSystemStale(files, path)) stale.push({ number: pr.number, title: pr.title });
    }
    if (stale.length === 0) return;
    for (let attempt = 0; ; attempt += 1) {
      const current = await this.store.getProject(projectId);
      if (!current) return;
      const known = current.designSystemStale ?? [];
      const designSystemStale = [...known, ...stale.filter((pr) => !known.some((other) => other.number === pr.number))];
      try {
        await this.store.updateProject({ ...current, designSystemStale, updatedAt: this.now() });
        return;
      } catch (error) {
        if (!(error instanceof RevisionConflictError) || attempt >= 3) throw error;
      }
    }
  }

  /**
   * Publishes a release: tags it on GitHub with its notes, then marks every
   * included mission released. Production itself deploys when a mission merges
   * (the base branch deploys); the release records and tags what shipped. A
   * project with a production branch is the exception: merges reach its QA
   * environment only, and the release fast-forwards that branch to its tag,
   * which deploys production. The human approves it, unless it is automatic
   * (`publishAutomatically`).
   */
  async approveRelease(project: Project, releaseId: string, actorId: string, options: { automatic?: boolean; target?: string; major?: boolean } = {}): Promise<Release> {
    const stored = await this.store.getRelease(releaseId);
    if (!stored || stored.projectId !== project.id) throw new CommandError("Unknown release");
    if (stored.status === "released") return stored;
    let release = stored;
    const missions = await this.store.listMissions(project.id);
    const readiness = releaseReadiness(release, missions);
    // No mission, but commits on the default branch production does not have yet (a flag toggled from Kairen): a patch ships them.
    let commits: GitHubCommitSummary[] = [];
    if (readiness.total === 0 && !options.major) {
      try {
        commits = (await this.unreleasedCommits(project)) ?? [];
      } catch (error) {
        throw new CommandError(`GitHub could not compare ${project.repository!.defaultBranch} with ${project.settings.productionBranch}; try again: ${errorMessage(error)}`);
      }
    }
    if (!readiness.canApprove && !(options.major && readiness.total === 0) && commits.length === 0) throw new CommandError(`Release v${release.version} is not ready: ${readiness.blockers.map((blocker) => blocker.message).join("; ") || "nothing is included"}`);
    if (commits.length > 0) {
      const version = bumpVersion(((await this.store.getProject(project.id)) ?? project).currentVersion, "patch");
      if (release.version !== version) {
        const renamed = await this.mutateRelease(releaseId, (latest) => (latest.status === "released" ? undefined : { ...latest, version, notes: undefined }));
        if (!renamed || renamed.status === "released") throw new CommandError("The release changed meanwhile; try again");
        release = renamed;
      }
    }

    // Pending breaking flags make the release a major one; they are activated before it is created.
    const pendingFlags = pendingBreakingFlags(missions, await this.store.listReleases(project.id), release);
    if (isMajorRelease(pendingFlags)) {
      const current = (await this.store.getProject(project.id)) ?? project;
      const version = bumpVersion(current.currentVersion, "major");
      if (release.version !== version) {
        const renamed = await this.mutateRelease(releaseId, (latest) => (latest.status === "released" ? undefined : { ...latest, version, notes: undefined }));
        if (!renamed || renamed.status === "released") throw new CommandError("The release changed meanwhile; try again");
        release = renamed;
      }
    }
    // A flagged deliverable whose every mission is integrated ships now: its flag is activated too, in at least a minor release.
    const plan = await this.releaseFlagPlan(project.id, release);
    const { completing } = plan;
    if (!isMajorRelease(pendingFlags) && completing.length > 0) {
      const version = atLeastMinor(((await this.store.getProject(project.id)) ?? project).currentVersion, release.version);
      if (release.version !== version) {
        const renamed = await this.mutateRelease(releaseId, (latest) => (latest.status === "released" ? undefined : { ...latest, version, notes: undefined }));
        if (!renamed || renamed.status === "released") throw new CommandError("The release changed meanwhile; try again");
        release = renamed;
      }
    }
    // Breaking and release flags are worked out apart; the release records only the ones it activates itself.
    const activation = releaseFlagActivation(release, pendingFlags, completing, await this.store.listReleases(project.id));
    const activatedFlags = activation.activated;
    const flagGithub = this.github(project);
    if (flagGithub && activatedFlags.length > 0) {
      try {
        await this.activateFlags(flagGithub, project, activatedFlags, release.version);
      } catch (error) {
        throw new CommandError(`The feature flags could not be activated in ${FEATURE_FLAGS_FILE}; try again: ${errorMessage(error)}`);
      }
    }

    // Stored before anything is released: an approval never succeeds without the documentation review it owes.
    let documentationOwed: boolean;
    try {
      documentationOwed = await this.enqueueDocumentationJob(release, missions);
    } catch (error) {
      throw new CommandError(`The documentation review could not be scheduled; try again: ${errorMessage(error)}`);
    }
    // Notes saved earlier (or edited by hand) are fitted again: the deliverables complete or dark may have changed since.
    const notes = release.notes
      ? fitReleaseNotes(release.notes, plan)
      : commits.length > 0
        ? commitReleaseNotes(project, release.version, project.repository!.defaultBranch, commits)
        : await this.releaseNotes(project, release, { now: true });
    let githubUrl: string | undefined;
    const github = this.github(project);
    const shipsRealCode = missions.some((mission) => release.missionIds.includes(mission.id) && mission.pullRequest && !mission.pullRequest.simulated);
    // A major marks the product's state, so it is tagged even when it ships no mission of its own.
    if (github && (shipsRealCode || options.major || commits.length > 0)) {
      try {
        githubUrl = (await github.createRelease({ tag: `v${release.version}`, name: withoutAgentMentions(`${project.name} v${release.version}`), body: withoutAgentMentions(notes), target: options.target ?? project.repository!.defaultBranch })).url;
      } catch (error) {
        // Published already, by an earlier attempt that did not get to record it: the tag is there.
        if (!(error instanceof GitHubError && error.status === 422 && /already_exists|already exists/i.test(error.message))) {
          throw new CommandError(`GitHub did not publish the release: ${errorMessage(error)}`);
        }
        githubUrl = `https://github.com/${project.repository!.owner}/${project.repository!.name}/releases/tag/v${release.version}`;
      }
    }
    // Behind a QA environment, production is the production branch: it moves to the tag now, before the release is recorded, so a refusal leaves it to approve again.
    const productionBranch = project.settings.productionBranch;
    let promoted = false;
    if (github && githubUrl && productionBranch) {
      try {
        await github.fastForwardToTag(productionBranch, `v${release.version}`);
        promoted = true;
      } catch (error) {
        const diverged = error instanceof GitHubError && error.status === 422 && /fast.?forward/i.test(error.message);
        throw new CommandError(
          diverged
            ? `${productionBranch} has commits that are not on ${project.repository!.defaultBranch}, so it cannot move to v${release.version}: bring them into ${project.repository!.defaultBranch} (or reset ${productionBranch}), then approve again`
            : `GitHub did not move ${productionBranch} to v${release.version}; approve again: ${errorMessage(error)}`,
        );
      }
    }
    const released = await this.mutateRelease(releaseId, (current) =>
      current.status === "released" ? undefined : { ...current, status: "released", notes, releasedAt: this.now(), approvedBy: actorId, githubUrl, readyAt: current.readyAt ?? this.now(), ...(activatedFlags.length > 0 ? { activatedFlags } : {}) },
    );
    if (!released) throw new CommandError("The release changed meanwhile; try again");

    for (const id of release.missionIds) {
      await this.mutateMission(id, (current) => {
        let next = current;
        if (canApply(next, "added_to_release")) next = this.event({ ...next, releaseId }, { type: "added_to_release", reason: `Included in release ${release.version}` });
        if (canApply(next, "released")) next = this.event(next, { type: "released", reason: `Released in v${release.version}` });
        return next === current ? undefined : next;
      });
    }
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const current = await this.store.getProject(project.id);
      if (!current) break;
      try {
        await this.store.updateProject({ ...current, currentVersion: release.version, updatedAt: this.now() });
        break;
      } catch (error) {
        if (!(error instanceof RevisionConflictError)) throw error;
      }
    }
    // The release may have changed the design system; a failed read keeps the previous snapshot.
    try {
      await this.refreshDesignSystem(project.id);
    } catch (error) {
      this.log("warn", "design_system_refresh_failed", { projectId: project.id, message: errorMessage(error) });
    }
    try {
      await this.recordStaleDesignSystem(project.id, missions.filter((mission) => release.missionIds.includes(mission.id)));
    } catch (error) {
      this.log("warn", "design_system_stale_check_failed", { projectId: project.id, message: errorMessage(error) });
    }
    for (const decision of await this.store.listDecisions([project.id], { status: "open" })) {
      if (decision.kind === "release_approval" && decision.releaseId === releaseId) {
        await this.store.saveDecision({ ...decision, status: "resolved", answer: { optionId: "approve" }, resolvedAt: this.now() });
      }
    }
    const count = commits.length > 0 ? `${commits.length} commit${commits.length === 1 ? "" : "s"} on ${project.repository!.defaultBranch}` : `${readiness.total} mission${readiness.total === 1 ? "" : "s"}`;
    const published = `${githubUrl ? " — published on GitHub" : ""}${promoted ? `, ${productionBranch} moved to v${release.version} for production` : ""}`;
    await this.record(
      project,
      undefined,
      options.automatic ? "release_manager" : "human",
      options.automatic ? `Released v${release.version} automatically (${count})${published}` : `Approved release v${release.version} (${count})${published}`,
      "success",
    );
    // The Product Owner reviews the documentation against it in the background; the job stored above outlives this run.
    if (documentationOwed) this.background(() => this.runDocumentationJob(released));
    // What extensions do with what shipped, once per release.
    for (const listener of this.releaseListeners) this.background(async () => void (await listener(project.id, releaseId)));
    // The Release Manager starts collecting the next one straight away.
    await this.ensureNextRelease((await this.store.getProject(project.id)) ?? project);
    return released;
  }

  /**
   * The commits on the default branch that the production branch does not
   * have yet, oldest first: what the next release moves to production even
   * when it ships no mission. Undefined without a production branch, a
   * GitHub connection, or when one of the branches does not exist.
   */
  async unreleasedCommits(project: Project): Promise<GitHubCommitSummary[] | undefined> {
    const productionBranch = project.settings.productionBranch;
    const github = this.github(project);
    if (!productionBranch || !github || !project.repository) return undefined;
    return github.commitsAhead(productionBranch, project.repository.defaultBranch);
  }

  /**
   * Commits `enabled: true` for each of `flags` on the default branch: in its
   * own `feature-flags/<flag-name>.json` when it has one, else in the legacy
   * `feature-flags.json` when that file holds it, else in a new file of its
   * own. Writes nothing for a flag enabled already (an earlier attempt wrote
   * it but did not get to release).
   */
  private async activateFlags(github: GitHubPort, project: Project, flags: readonly string[], version: string): Promise<void> {
    const branch = project.repository!.defaultBranch;
    const message = `Activate ${flags.join(", ")} for release v${version}`;
    const registry = await github.getFile(FEATURE_FLAGS_FILE, branch);
    const legacy: string[] = [];
    for (const flag of flags) {
      const path = featureFlagPath(flag);
      const own = await github.getFile(path, branch);
      if (!own && registry && legacyRegistryHolds(registry.content, flag)) {
        legacy.push(flag);
        continue;
      }
      const content = enableFeatureFlagFile(own?.content);
      if (content !== undefined) await github.putFile({ path, content, message, branch, sha: own?.sha });
    }
    const content = legacy.length ? enableFeatureFlags(registry?.content, legacy) : undefined;
    if (content !== undefined) await github.putFile({ path: FEATURE_FLAGS_FILE, content, message, branch, sha: registry?.sha });
  }

  /**
   * A major release, only ever the human's: the next release under the next
   * major version, published now with whatever merged work it holds — or
   * none, to mark where the product stands.
   */
  async publishMajorRelease(project: Project, actorId: string): Promise<Release> {
    const release = await this.ensureNextRelease(project);
    const missions = await this.store.listMissions(project.id);
    const readiness = releaseReadiness(release, missions);
    if (readiness.blockers.length > 0) throw new CommandError(`v${release.version} includes work that is not merged yet: ${readiness.blockers.map((blocker) => blocker.message).join("; ")}. Take it out of the release or wait for it.`);
    const current = (await this.store.getProject(project.id)) ?? project;
    const version = bumpVersion(current.currentVersion, "major");
    const renamed = await this.mutateRelease(release.id, (latest) => (latest.status === "released" ? undefined : { ...latest, version, notes: undefined }));
    if (!renamed || renamed.status === "released") throw new CommandError("The release changed meanwhile; try again");
    return this.approveRelease(current, renamed.id, actorId, { major: true });
  }

  async planIntoRelease(project: Project, releaseId: string, missionId: string, include: boolean): Promise<void> {
    const release = await this.store.getRelease(releaseId);
    const mission = await this.store.getMission(missionId);
    if (!release || release.projectId !== project.id || release.status === "released") throw new CommandError("This release can no longer change");
    if (!mission || mission.projectId !== project.id || isTerminal(mission.status)) throw new CommandError("This mission cannot be planned into a release");
    if (include && mission.releaseId && mission.releaseId !== releaseId) {
      await this.mutateRelease(mission.releaseId, (current) => (current.status === "released" ? undefined : { ...current, missionIds: current.missionIds.filter((id) => id !== missionId) }));
    }
    await this.mutateRelease(releaseId, (current) => {
      const has = current.missionIds.includes(missionId);
      if (include === has) return undefined;
      return {
        ...current,
        status: "planned",
        readyAt: undefined,
        notes: undefined,
        missionIds: include ? [...current.missionIds, missionId] : current.missionIds.filter((id) => id !== missionId),
      };
    });
    await this.mutateMission(missionId, (current) => {
      if (include) return current.releaseId === releaseId ? undefined : { ...current, releaseId };
      return current.releaseId === releaseId && current.status !== "ready_for_release" ? { ...current, releaseId: undefined } : undefined;
    });
  }
}

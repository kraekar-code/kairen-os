import { parseMissionMode } from "../autopilot";
import { CREATE_DESIGN_SYSTEM_TITLE, createDesignSystemRequest, designSystemPathOf, UPDATE_DESIGN_SYSTEM_TITLE, updateDesignSystemRequest } from "../design-system";
import { isIntegrated, isTerminal } from "../domain/mission-machine";
import { type Decision, type Mission, MISSION_DESCRIPTION_MAX_CHARS, type MissionAttachment, type MissionTrack, type Project, type Release } from "../domain/types";
import type { CommandResult, IntakeResult } from "../orchestrator";
import { DuplicateDesignSystemMissionError, isOpenDesignSystemMission, RevisionConflictError } from "../store/store";
import { IdeaService } from "./ideas";
import { NotFoundError, ValidationError } from "./shared";

/**
 * Why a mission cannot be deleted, or undefined when it can: one with merged
 * code (integrated, or its pull request merged) or held by a release is part
 * of the product's history.
 */
export function missionDeleteRefusal(mission: Pick<Mission, "id" | "number" | "status" | "pullRequest" | "releaseId">, releases: readonly Pick<Release, "version" | "missionIds">[]): string | undefined {
  if (isIntegrated(mission.status) || mission.pullRequest?.state === "merged") return `Mission #${mission.number} has merged code; it cannot be deleted`;
  const release = releases.find((candidate) => candidate.missionIds.includes(mission.id));
  if (mission.releaseId || release) return `Mission #${mission.number} belongs to release${release ? ` v${release.version}` : ""}; it cannot be deleted`;
  return undefined;
}

/** What the owner asks of a mission. */
export abstract class MissionService extends IdeaService {
  async submitRequest(ownerId: string, slug: string, text: string, attachments: MissionAttachment[] = [], track?: MissionTrack | null, origin?: { title: string; idea: { id: string; launch: string } }): Promise<{ project: Project; result: IntakeResult }> {
    const project = await this.project(ownerId, slug);
    if (project.status !== "active") throw new ValidationError(`${project.name} is ${project.status}; reactivate it in settings first`, "request");
    try {
      return { project, result: await this.orchestrator.submitRequest(project, text, ownerId, attachments, origin, track) };
    } catch (error) {
      if (error instanceof Error && error.name === "CommandError") throw new ValidationError(error.message, "request");
      throw error;
    }
  }

  /** The open "Create the design system" mission of the project, else a new Design mission with the templated request (`created` tells which). */
  async createDesignSystemMission(ownerId: string, slug: string): Promise<{ mission: Mission; created: boolean }> {
    const project = await this.project(ownerId, slug);
    if (!project.repository) throw new ValidationError("Connect a repository to create a design system", "designSystemPath");
    const findOpen = async () => (await this.store.listMissions(project.id)).find((mission) => isOpenDesignSystemMission(mission));
    const open = await findOpen();
    if (open) return { mission: open, created: false };
    if (project.status !== "active") throw new ValidationError(`${project.name} is ${project.status}; reactivate it in settings first`, "designSystemPath");
    try {
      const result = await this.orchestrator.submitRequest(project, createDesignSystemRequest(designSystemPathOf(project)), ownerId, [], { title: CREATE_DESIGN_SYSTEM_TITLE, type: "design" });
      if (result.kind !== "mission") throw new ValidationError("The design system mission could not be created", "designSystemPath");
      return { mission: result.mission, created: true };
    } catch (error) {
      // The store refuses a second open one (unique index), so a concurrent call that lost the race returns the winner's mission.
      if (error instanceof DuplicateDesignSystemMissionError) {
        const winner = await findOpen();
        if (winner) return { mission: winner, created: false };
      }
      throw error;
    }
  }

  /** A Design mission "Update the design system" citing the PRs that left it stale; the notice is cleared. Without stale PRs nothing is created. */
  async createDesignSystemUpdateMission(ownerId: string, slug: string): Promise<{ mission: Mission } | undefined> {
    const project = await this.project(ownerId, slug);
    const stale = project.designSystemStale ?? [];
    if (stale.length === 0) return undefined;
    if (project.status !== "active") throw new ValidationError(`${project.name} is ${project.status}; reactivate it in settings first`, "designSystemPath");
    let mission: Mission;
    try {
      const result = await this.orchestrator.submitRequest(project, updateDesignSystemRequest(designSystemPathOf(project), stale), ownerId, [], { title: UPDATE_DESIGN_SYSTEM_TITLE, type: "design" });
      if (result.kind !== "mission") throw new ValidationError("The design system update mission could not be created", "designSystemPath");
      mission = result.mission;
    } catch (error) {
      if (error instanceof Error && error.name === "CommandError") throw new ValidationError(error.message, "designSystemPath");
      throw error;
    }
    // Only the PRs the mission cites are cleared: a release approved meanwhile may have added others.
    for (let attempt = 0; ; attempt += 1) {
      const current = (await this.store.getProject(project.id)) ?? project;
      const remaining = (current.designSystemStale ?? []).filter((pr) => !stale.some((cited) => cited.number === pr.number));
      const { designSystemStale: _cleared, ...rest } = current;
      try {
        await this.store.updateProject({ ...rest, ...(remaining.length > 0 ? { designSystemStale: remaining } : {}), updatedAt: this.now() });
        break;
      } catch (error) {
        if (!(error instanceof RevisionConflictError) || attempt >= 3) throw error;
      }
    }
    return { mission };
  }

  async answerDecision(ownerId: string, decisionId: string, answer: { optionId?: string; text?: string; allowanceUsd?: number }):Promise<{ project: Project; decision: Decision; result: CommandResult }> {
    const { decision, project } = await this.ownedDecision(ownerId, decisionId);
    try {
      return { project, decision, result: await this.orchestrator.answerDecision(project, decisionId, answer, ownerId) };
    } catch (error) {
      if (error instanceof Error && error.name === "CommandError") throw new ValidationError(error.message, "answer");
      throw error;
    }
  }

  /**
   * The mission page's "Provide instruction" panel (`POST /api/missions/[id]/provide-instruction`):
   * the owner's instruction, with at most one verified file, answers the block it names and becomes
   * the next run's feedback (`Orchestrator.provideInstruction`).
   */
  async provideInstruction(
    ownerId: string,
    missionId: string,
    input: { decisionId: string; text: string; attachment?: MissionAttachment },
  ): Promise<{ project: Project; mission: Mission; result: CommandResult }> {
    const mission = await this.store.getMission(missionId);
    const project = mission ? await this.store.getProject(mission.projectId) : undefined;
    if (!mission || !project || project.ownerId !== ownerId) throw new NotFoundError("Mission not found");
    try {
      const result = await this.orchestrator.provideInstruction(project, mission.id, input.decisionId, { text: input.text, ...(input.attachment ? { attachment: input.attachment } : {}) }, ownerId);
      return { project, mission, result };
    } catch (error) {
      if (error instanceof Error && error.name === "CommandError") throw new ValidationError(error.message, "instruction");
      throw error;
    }
  }

  async cancelMission(ownerId: string, slug: string, number: number): Promise<Project> {
    const { project, mission } = await this.ownedMission(ownerId, slug, number);
    await this.orchestrator.cancelMission(project, mission.id);
    return project;
  }

  /**
   * Permanent, with no undo, as deleteProject is but for one mission: refused
   * (`ValidationError`, nothing deleted) once it has merged code or belongs to
   * a release (`missionDeleteRefusal`). A mission still active is cancelled
   * first (closing its GitHub issue) so no agent keeps working on it; its
   * attachments then go from the blob store before the record, so a storage
   * failure leaves the mission and its references in place for a retry.
   */
  async deleteMission(ownerId: string, slug: string, number: number): Promise<{ project: Project; mission: Mission }> {
    const { project, mission } = await this.ownedMission(ownerId, slug, number);
    const refusal = missionDeleteRefusal(mission, await this.store.listReleases(project.id));
    if (refusal) throw new ValidationError(refusal, "mission");
    if (!isTerminal(mission.status)) await this.orchestrator.cancelMission(project, mission.id, "Mission deleted");
    // A mission converted from an exploration shares its images' URLs: those stay while the exploration keeps them.
    const explorations = await this.store.listExplorations(project.id);
    const shared = new Set(explorations.flatMap((exploration) => exploration.messages.flatMap((message) => message.attachments?.map((attachment) => attachment.url) ?? [])));
    await this.deleteAttachments([...new Set(mission.attachments?.map((attachment) => attachment.url) ?? [])].filter((url) => !shared.has(url)));
    if (!(await this.store.deleteMission(mission.id))) {
      const latest = await this.store.getMission(mission.id);
      if (!latest) throw new NotFoundError(`No Mission #${number} on this project`);
      throw new ValidationError(missionDeleteRefusal(latest, await this.store.listReleases(project.id)) ?? `Mission #${number} changed meanwhile; it cannot be deleted`, "mission");
    }
    return { project, mission };
  }

  /**
   * Unblocks a developer agent stuck on GitHub: hands the task over again, or opens the PR from the branch it pushed.
   * `seen` is the hand-over the screen showed (its `at`), so that a stale click makes no second one.
   */
  async unblockDevelopment(ownerId: string, slug: string, number: number, action: "hand_over" | "open_pull_request", seen?: string): Promise<{ project: Project; result: CommandResult }> {
    const { project, mission } = await this.ownedMission(ownerId, slug, number);
    if (project.status !== "active") throw new ValidationError(`${project.name} is ${project.status}; reactivate it in settings first`, "action");
    if (action !== "hand_over" && action !== "open_pull_request") throw new ValidationError("Unknown action", "action");
    if (seen !== undefined && (typeof seen !== "string" || seen.length > 64)) throw new ValidationError("Unknown hand-over", "action");
    try {
      return { project, result: await this.orchestrator.unblockDevelopment(project, mission.id, action, seen) };
    } catch (error) {
      if (error instanceof Error && error.name === "CommandError") throw new ValidationError(error.message, "action");
      throw error;
    }
  }

  /** Records that a mission's work was merged through a pull request Kairen did not attach (see the orchestrator). */
  async recordMergedPullRequest(ownerId: string, slug: string, number: number, pullRequest: number): Promise<{ project: Project; result: CommandResult }> {
    const { project, mission } = await this.ownedMission(ownerId, slug, number);
    if (!Number.isSafeInteger(pullRequest) || pullRequest < 1) throw new ValidationError("Enter the number of the merged pull request", "pullRequest");
    try {
      return { project, result: await this.orchestrator.recordMergedPullRequest(project, mission.id, pullRequest) };
    } catch (error) {
      if (error instanceof Error && error.name === "CommandError") throw new ValidationError(error.message, "pullRequest");
      throw error;
    }
  }

  /** Switches a launched mission's mode (Guided, Autopilot, Pair), as the orchestrator allows it. */
  async setMissionMode(ownerId: string, slug: string, number: number, mode: unknown): Promise<{ project: Project; result: CommandResult }> {
    const { project, mission } = await this.ownedMission(ownerId, slug, number);
    const parsed = parseMissionMode(mode);
    if (!parsed) throw new ValidationError("Choose Autopilot, Pair or Guided", "mode");
    return { project, result: await this.orchestrator.setMissionMode(project, mission.id, parsed) };
  }

  /** The owner's opt-in for the mission's workflow changes ("true" or "false"), which no agent can set. */
  async setWorkflowChanges(ownerId: string, slug: string, number: number, allowed: unknown): Promise<{ project: Project; result: CommandResult }> {
    const { project, mission } = await this.ownedMission(ownerId, slug, number);
    if (allowed !== "true" && allowed !== "false" && typeof allowed !== "boolean") throw new ValidationError("Choose to allow or refuse workflow changes", "allowWorkflowChanges");
    return { project, result: await this.orchestrator.setWorkflowChanges(project, mission.id, allowed === true || allowed === "true") };
  }

  /** The owner's Pause: no further agent work on the mission, and its description becomes editable. */
  async pauseMission(ownerId: string, slug: string, number: number): Promise<{ project: Project; result: CommandResult }> {
    const { project, mission } = await this.ownedMission(ownerId, slug, number);
    return { project, result: await this.orchestrator.pauseMission(project, mission.id, ownerId) };
  }

  /** Saves a paused mission's edited description; no agent runs. */
  async saveMissionDescription(ownerId: string, slug: string, number: number, description: unknown): Promise<{ project: Project; result: CommandResult }> {
    const { project, mission } = await this.ownedMission(ownerId, slug, number);
    if (typeof description !== "string" || !description.trim()) throw new ValidationError("Write a description", "description");
    if (description.trim().length > MISSION_DESCRIPTION_MAX_CHARS) throw new ValidationError(`Keep the description under ${MISSION_DESCRIPTION_MAX_CHARS} characters`, "description");
    return { project, result: await this.orchestrator.saveMissionDescription(project, mission.id, description) };
  }

  /** The owner's Resume: the Product Owner reviews the edited description first, and only its approval lifts the pause. */
  async resumeMission(ownerId: string, slug: string, number: number): Promise<{ project: Project; result: CommandResult }> {
    const { project, mission } = await this.ownedMission(ownerId, slug, number);
    if (project.status !== "active") throw new ValidationError(`${project.name} is ${project.status}; reactivate it in settings first`, "action");
    return { project, result: await this.orchestrator.resumeMission(project, mission.id) };
  }

  async setDependencies(ownerId: string, slug: string, number: number, dependsOnNumbers: number[]): Promise<Project> {
    const { project, mission } = await this.ownedMission(ownerId, slug, number);
    const missions = await this.store.listMissions(project.id);
    const ids = dependsOnNumbers.map((value) => missions.find((other) => other.number === value)?.id).filter((id): id is string => Boolean(id));
    try {
      await this.orchestrator.setDependencies(project, mission.id, ids);
    } catch (error) {
      if (error instanceof Error && error.name === "CommandError") throw new ValidationError(error.message, "dependsOn");
      throw error;
    }
    return project;
  }
}

import { defaultMode, modeTrack } from "../autopilot";
import type { AgentRole, Exploration, Idea, Mission, MissionMode, Project } from "../domain/types";
import { IdeaConvertedError, ideaMissionDraft, MAX_EXPLORATION_MESSAGE, type MissionDraftInput } from "../explorations";
import { groupRecommendations, recommendationExplorationQuestion, recommendationKey } from "../recommendation-groups";
import { isActiveRecommendation, KAIREN_PLATFORM_PROJECT_SLUG, roleRecommendations } from "../recommendations";
import { DuplicateIdeaMissionError } from "../store/store";
import { ExplorationService } from "./explorations";
import { NotFoundError, ValidationError } from "./shared";
import type { IdeaDetail, IdeaListItem, RecommendationListItem } from "./views";

/** How long a mission-from-idea claim holds before a crashed creation no longer blocks the idea. */
const IDEA_MISSION_CLAIM_TTL_MS = 5 * 60_000;

/** Ideas and recommendations. */
export abstract class IdeaService extends ExplorationService {
  /** Keeps the exploration for later: the Explorer summarizes it; no mission is created. */
  async saveIdea(ownerId: string, slug: string, number: number, direction?: string): Promise<{ project: Project; idea: Idea }> {
    const project = await this.project(ownerId, slug);
    return { project, idea: await this.explorerCommand("saveIdea", "idea", project, number, [direction], () => this.orchestrator.explorations.saveIdea(project, number, ownerId, direction)) };
  }

  /** Every active idea of the owner's projects, newest first: those launched as missions have left the list. */
  async ideas(ownerId: string): Promise<IdeaListItem[]> {
    const projects = await this.store.listProjects(ownerId);
    const byId = new Map(projects.map((project) => [project.id, project]));
    const listed = await this.store.listIdeas([...byId.keys()]);
    // A launch cut short is settled here, so its idea comes back to the list or leaves it for good.
    const ideas = await Promise.all(listed.map((idea) => this.settledIdea(byId.get(idea.projectId), idea)));
    return ideas
      .filter((idea) => idea.status === "saved")
      .map((idea) => {
        const project = byId.get(idea.projectId);
        return { ...idea, projectName: project?.name ?? "", projectSlug: project?.slug ?? "", ...(project ? { defaultMode: defaultMode(project) } : {}) };
      });
  }

  /**
   * The cost recommendations made on the owner's merged missions
   * (recommendations.ts), newest first: all of them, one project's (by slug)
   * or one mission's (by project slug and number); `role` keeps those tagged
   * with that role (its agent page).
   */
  async recommendations(ownerId: string, filter: { project?: string; mission?: number; role?: AgentRole } = {}): Promise<RecommendationListItem[]> {
    if (filter.mission !== undefined && !filter.project) throw new ValidationError("A mission is looked up within its project", "project");
    const owned = await this.store.listProjects(ownerId);
    const projects = filter.project ? [await this.project(ownerId, filter.project)] : owned;
    const missionId = filter.mission !== undefined ? (await this.ownedMission(ownerId, filter.project!, filter.mission)).mission.id : undefined;
    const byId = new Map(projects.map((project) => [project.id, project]));
    // Superseded ones (a later mission no longer made them) are not listed.
    const stored = await this.store.listRecommendations([...byId.keys()], { missionId });
    const listed = filter.role ? roleRecommendations(stored, filter.role) : stored.filter(isActiveRecommendation);
    // What was opened from a recommendation may live in any of the owner's projects (the platform project, or the observed mission's for the first missions).
    const ownedProjects = new Map(owned.map((project) => [project.id, project]));
    const created = await this.recommendationMissions(listed.map((recommendation) => recommendation.id));
    // Every item carries its project's slug, so the Costs page can always link to its mission.
    return listed.flatMap((recommendation) => {
      const slug = byId.get(recommendation.projectId)?.slug;
      if (!slug) return [];
      const mission = created.get(recommendation.id);
      const missionSlug = mission && ownedProjects.get(mission.projectId)?.slug;
      const explorationSlug = recommendation.exploration && ownedProjects.get(recommendation.exploration.projectId)?.slug;
      return [
        {
          ...recommendation,
          projectSlug: slug,
          ...(mission && missionSlug ? { createdMission: { id: mission.id, number: mission.number, projectSlug: missionSlug } } : {}),
          ...(recommendation.exploration && explorationSlug ? { createdExploration: { id: recommendation.exploration.id, number: recommendation.exploration.number, projectSlug: explorationSlug } } : {}),
        },
      ];
    });
  }

  /** The missions created from these recommendations, by recommendation id, whichever project they live in. */
  private async recommendationMissions(recommendationIds: readonly string[]): Promise<Map<string, Mission>> {
    const missions = recommendationIds.length ? await this.store.listMissionsFromRecommendations(recommendationIds) : [];
    return new Map(missions.flatMap((mission) => (mission.recommendation ? [[mission.recommendation.id, mission] as const] : [])));
  }

  /**
   * The Costs page's "Explore": opens an exploration in the Kairen platform
   * project (`KAIREN_PLATFORM_PROJECT_SLUG`) — never the observed mission's,
   * since the recommendation is about Kairen itself — seeded with the
   * recommendation's group — the same improvement across the owner's
   * missions (`recommendationExplorationQuestion`) — so the owner can discuss
   * it before any mission exists. No mission is created. The recommendation
   * remembers the exploration (`Recommendation.exploration`): asking again,
   * from it or another of its group, returns that one with `created: false`.
   */
  async exploreRecommendation(ownerId: string, id: string): Promise<{ project: Project; exploration: Exploration; created: boolean }> {
    const projects = await this.store.listProjects(ownerId);
    const all = await this.store.listRecommendations(projects.map((project) => project.id));
    const recommendation = id ? all.find((candidate) => candidate.id === id) : undefined;
    if (!recommendation) throw new NotFoundError("Recommendation not found");
    const byProject = new Map(projects.map((candidate) => [candidate.id, candidate]));
    // The same improvement found on the owner's other missions: the Costs page lists them as one entry, and the exploration covers them all.
    const key = recommendationKey(recommendation);
    const siblings = all.filter((candidate) => candidate.id !== recommendation.id && recommendationKey(candidate) === key && isActiveRecommendation(candidate));
    const members = [recommendation, ...siblings];
    for (const member of members) {
      const owning = member.exploration && byProject.get(member.exploration.projectId);
      const existing = owning && (await this.store.getExploration(member.exploration!.id));
      if (owning && existing) return { project: owning, exploration: existing, created: false };
    }
    const project = projects.find((candidate) => candidate.slug === KAIREN_PLATFORM_PROJECT_SLUG);
    if (!project) throw new ValidationError(`Create the Kairen project (slug “${KAIREN_PLATFORM_PROJECT_SLUG}”) first: explorations from recommendations go there`, "request");
    if (project.status !== "active") throw new ValidationError(`${project.name} is ${project.status}; reactivate it in settings first`, "request");
    const group = groupRecommendations(members.map((member) => ({ ...member, projectSlug: byProject.get(member.projectId)!.slug })))[0];
    const question = recommendationExplorationQuestion(group, MAX_EXPLORATION_MESSAGE);
    const exploration = await this.exploring("question", () => this.orchestrator.explorations.start(project, question, ownerId));
    // Re-read just before writing, so a finding the analysis replaced meanwhile keeps what it now says.
    const current = await this.store.listRecommendations([recommendation.projectId], { missionId: recommendation.missionId });
    const link = { id: exploration.id, projectId: project.id, number: exploration.number };
    await this.store.saveRecommendations(
      recommendation.missionId,
      current.map((entry) => (entry.id === recommendation.id ? { ...entry, exploration: link } : entry)),
    );
    return { project, exploration, created: true };
  }

  /** The idea with an interrupted launch settled; as it was when settling fails, to be tried again on the next read. */
  private async settledIdea(project: Project | undefined, idea: Idea): Promise<Idea> {
    if (!project || idea.status !== "launching") return idea;
    try {
      return await this.orchestrator.explorations.settleIdea(project, idea);
    } catch {
      return idea;
    }
  }

  /** The idea and its project, if the owner's; anyone else's idea is simply not found. */
  private async ownedIdea(ownerId: string, id: string): Promise<{ project: Project; idea: Idea }> {
    const idea = id ? await this.store.getIdea(id) : undefined;
    const project = idea ? await this.store.getProject(idea.projectId) : undefined;
    if (!idea || !project || project.ownerId !== ownerId) throw new NotFoundError("Idea not found");
    return { project, idea: await this.settledIdea(project, idea) };
  }

  /** One idea with the exploration it came from, and the mission form prefilled from both. */
  async idea(ownerId: string, id: string): Promise<IdeaDetail> {
    const { project, idea } = await this.ownedIdea(ownerId, id);
    const exploration = await this.store.getExplorationByNumber(project.id, idea.exploration.number);
    return { idea: { ...idea, projectName: project.name, projectSlug: project.slug, defaultMode: defaultMode(project) }, exploration, draft: ideaMissionDraft(idea, exploration) };
  }

  /**
   * Creates a mission from the idea's request through the composer's path
   * (`submitRequest`: same validation, same initial state, the mode picked
   * by the owner) and links it on the idea, which stays saved. Idempotent:
   * an idea that already has a mission returns it (`created: false`).
   */
  async createMissionFromIdea(ownerId: string, id: string, input: { request: string; mode?: MissionMode }): Promise<{ project: Project; idea: Idea; mission: Mission; created: boolean }> {
    // Ownership first: only the owner's idea is ever looked at or claimed.
    const { project, idea } = await this.ownedIdea(ownerId, id);
    const existing = async (current: Idea) => {
      const mission = current.missionNumber === undefined ? undefined : await this.store.getMissionByNumber(project.id, current.missionNumber);
      return mission && { project, idea: current, mission, created: false };
    };
    const linkedAlready = await existing(idea);
    if (linkedAlready) return linkedAlready;
    // The claim is atomic in the store, so it holds across server instances; the mission is created only by the claim's winner.
    const claim = { id: this.newId(), at: this.now() };
    const staleBefore = new Date(Date.parse(claim.at) - IDEA_MISSION_CLAIM_TTL_MS).toISOString();
    if (!(await this.store.claimIdeaMission(id, claim, staleBefore))) {
      const latest = await this.store.getIdea(id);
      const found = latest && (await existing(latest));
      if (found) return found;
      throw new ValidationError("A mission is already being created from this idea; try again in a moment", "request");
    }
    try {
      // The mission carries the idea as its origin (the store refuses a second mission per idea), so a mission created
      // by an attempt that stopped before linking it is found here and linked, never duplicated.
      let mission = (await this.store.listMissions(project.id)).find((candidate) => candidate.idea?.id === id);
      const created = !mission;
      if (!mission) {
        const { result } = await this.submitRequest(ownerId, project.slug, input.request, [], input.mode ? modeTrack(input.mode) : undefined, { title: "", idea: { id, launch: claim.id } });
        if (result.kind !== "mission") throw new ValidationError("Describe a change to build, not a release", "request");
        mission = result.mission;
      }
      if (!(await this.store.linkIdeaMission(id, claim.id, mission.number, this.now()))) {
        // The claim was taken over meanwhile: its holder links the same mission; otherwise a retry finds it by its origin.
        const latest = await this.store.getIdea(id);
        const found = latest && (await existing(latest));
        if (found) return found;
        throw new ValidationError("The mission was created but not linked to the idea yet; try again in a moment", "request");
      }
      return { project, idea: (await this.store.getIdea(id)) ?? { ...idea, missionNumber: mission.number }, mission, created };
    } catch (error) {
      if (error instanceof DuplicateIdeaMissionError) {
        // Another creation won the race to the idea's only mission.
        const winner = (await this.store.listMissions(project.id)).find((candidate) => candidate.idea?.id === id);
        if (winner && (await this.store.linkIdeaMission(id, claim.id, winner.number, this.now()))) return { project, idea: (await this.store.getIdea(id)) ?? idea, mission: winner, created: false };
      }
      await this.store.releaseIdeaMission(id, claim.id);
      throw error;
    }
  }

  /**
   * Launches a mission from the idea through the ordinary intake, with the
   * draft as the human edited it (the prefilled one when omitted). The idea
   * is converted only once the mission exists; `IdeaConvertedError` when it
   * already was or is being launched.
   */
  async launchIdea(ownerId: string, id: string, draft?: MissionDraftInput): Promise<{ project: Project; idea: Idea; mission: Mission }> {
    const { project, idea } = await this.ownedIdea(ownerId, id);
    if (idea.status !== "saved") throw new IdeaConvertedError(idea);
    if (project.status !== "active") throw new ValidationError(`${project.name} is ${project.status}; reactivate it in settings first`, "request");
    const input = draft ?? ideaMissionDraft(idea, await this.store.getExplorationByNumber(project.id, idea.exploration.number));
    const result = await this.exploring("request", () => this.orchestrator.explorations.launchIdea(project, idea, input, ownerId));
    return { project, ...result };
  }

  /** Deletes the idea for good; a mission already launched from it is not touched. */
  async deleteIdea(ownerId: string, id: string): Promise<{ project: Project; idea: Idea }> {
    const { project, idea } = await this.ownedIdea(ownerId, id);
    if (!(await this.store.deleteIdea(idea.id))) throw new NotFoundError("Idea not found");
    return { project, idea };
  }
}

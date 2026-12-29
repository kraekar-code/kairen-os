import type { AppConnection } from "@/lib/connector/connections";
import type { Member } from "@/lib/auth/membership";
import type { GitHubIdentity } from "../github/access";
import { type AgencyProfile, workspaceIdOf } from "../domain/agency";
import type { AiConnectionRecord, PlanTask } from "../domain/ai";
import { isIntegrated } from "../domain/mission-machine";
import { type Activity, type AgentRole, type AgentRun, type AuditRole, type AuditRun, type BacklogItem, type BacklogJob, type BranchEvent, type ChannelNumber, type CoachRun, type Decision, type Deliverable, type DocumentationJob, type Exploration, type ExplorationListing, type FrictionReview, type Idea, type IdeaSession, type IdeaSessionLaunch, type IdeaSessionMessage, type IdeaSessionStatus, type IdeaStatus, type ISODateTime, type MessagingChannel, type Mission, type MissionStatus, type MockupScreen, mockupScreenKey, type MockupVersion, type MockupVersionDraft, type ModelCall, type Notification, type OwnerSettings, type OwnerTeam, type Project, type ProjectProvisioningUpdate, type ProjectVisit, type PushSubscriptionRecord, type Release, type UsageEvent } from "../domain/types";
import type { ProjectBrief } from "../project-brief";
import type { Recommendation, RecommendationJob } from "../recommendations";
import type { RunnerProgress } from "../runner-progress";
import { runOutcome, type RunUsage } from "../usage";
import { type Erasure, type ControlStore, DuplicateDesignSystemMissionError, DuplicateIdeaMissionError, DuplicateRecommendationMissionError, DuplicateSlugError, type ExtensionRecord, type ExtensionStorage, groupMockupScreens, isOpenDesignSystemMission, type ListOptions, type MissionStatusCount, type MockupScreenState, mockupScreenStateKey, type ProjectCount, RevisionConflictError, type Snapshot } from "./contract";
import type { ArticleRun } from "../agents/article-effect";
import { teamWithLibrary } from "../agents/library";
import { inferOwnerTeam } from "./owner-team";

/** Keeps everything in memory: tests, and the base of the file store. */

function clone<T>(value: T): T {
  return structuredClone(value);
}

function visitKey(ownerId: string, projectId: string): string {
  return JSON.stringify([ownerId, projectId]);
}

export class MemoryControlStore implements ControlStore {
  protected ownerTeams = new Map<string, OwnerTeam>();
  protected agencyProfiles = new Map<string, AgencyProfile>();
  protected projectVisits = new Map<string, ProjectVisit>();
  protected ownerSettings = new Map<string, OwnerSettings>();
  protected expandedProjects = new Map<string, string>();
  protected ownerActivity = new Map<string, ISODateTime>();
  protected projects = new Map<string, Project>();
  protected missionSeq = new Map<string, number>();
  protected missions = new Map<string, Mission>();
  protected runs = new Map<string, AgentRun>();
  protected activities: Activity[] = [];
  protected decisions = new Map<string, Decision>();
  protected releases = new Map<string, Release>();
  protected runnerProgress = new Map<string, RunnerProgress>();
  protected analysisProgress = new Map<string, RunnerProgress>();
  protected explorationSeq = new Map<string, number>();
  protected explorations = new Map<string, Exploration>();
  protected ideas = new Map<string, Idea>();
  protected ideaSessions = new Map<string, IdeaSession>();
  /** Stored with `retained` false: a screen's state says which one is. */
  protected mockupVersions = new Map<string, MockupVersion>();
  /** By `mockupScreenStateKey`. */
  protected mockupScreens = new Map<string, MockupScreenState>();
  protected recommendations = new Map<string, Recommendation>();
  protected recommendationJobs = new Map<string, RecommendationJob>();
  protected documentationJobs = new Map<string, DocumentationJob>();
  protected backlogItems = new Map<string, BacklogItem>();
  protected backlogJobs = new Map<string, BacklogJob>();
  protected coachRuns = new Map<string, CoachRun>();
  protected auditRuns = new Map<string, AuditRun>();
  protected frictionReviews = new Map<string, FrictionReview>();
  protected deliverables = new Map<string, Deliverable>();
  protected notifications = new Map<string, Notification>();
  protected usageEvents: UsageEvent[] = [];
  protected modelCalls: ModelCall[] = [];
  protected branchEvents: BranchEvent[] = [];
  protected aiConnection: AiConnectionRecord | undefined;
  protected accountAiConnections = new Map<string, AiConnectionRecord>();
  protected githubIdentities = new Map<string, GitHubIdentity>();
  protected appConnections = new Map<string, AppConnection>();
  protected erasures = new Map<string, Erasure>();
  protected members = new Map<string, Member>();
  protected planTasks = new Map<string, PlanTask>();
  /** By endpoint. */
  protected pushSubscriptions = new Map<string, PushSubscriptionRecord>();
  /** By `[channel, address]`. */
  protected channelNumbers = new Map<string, ChannelNumber>();
  /** When each delivery was received, by `[channel, deliveryId]`. */
  protected channelDeliveries = new Map<string, ISODateTime>();
  /** In the order they were appended. */
  /** The extensions' collections: in the file, beside this store's own under their own names. */
  protected extensionCollections: Record<string, ExtensionRecord[]> = {};

  /** Called after every write; the file store persists here. */
  protected changed(): void {}

  protected snapshot(): Snapshot {
    return {
      ownerTeams: [...this.ownerTeams.values()],
      agencyProfiles: [...this.agencyProfiles.values()],
      projectVisits: [...this.projectVisits.values()],
      ownerSettings: [...this.ownerSettings.values()],
      expandedProjects: [...this.expandedProjects].map(([ownerId, projectId]) => ({ ownerId, projectId })),
      projects: [...this.projects.values()],
      missionSeq: Object.fromEntries(this.missionSeq),
      missions: [...this.missions.values()],
      runs: [...this.runs.values()],
      activities: this.activities,
      decisions: [...this.decisions.values()],
      releases: [...this.releases.values()],
      runnerProgress: [...this.runnerProgress.values()],
      analysisProgress: [...this.analysisProgress.values()],
      explorationSeq: Object.fromEntries(this.explorationSeq),
      explorations: [...this.explorations.values()],
      ideas: [...this.ideas.values()],
      ideaSessions: [...this.ideaSessions.values()],
      mockupVersions: [...this.mockupVersions.values()],
      mockupScreens: [...this.mockupScreens.values()],
      recommendations: [...this.recommendations.values()],
      recommendationJobs: [...this.recommendationJobs.values()],
      documentationJobs: [...this.documentationJobs.values()],
      backlogItems: [...this.backlogItems.values()],
      backlogJobs: [...this.backlogJobs.values()],
      coachRuns: [...this.coachRuns.values()],
      auditRuns: [...this.auditRuns.values()],
      frictionReviews: [...this.frictionReviews.values()],
      deliverables: [...this.deliverables.values()],
      notifications: [...this.notifications.values()],
      pushSubscriptions: [...this.pushSubscriptions.values()],
      channelNumbers: [...this.channelNumbers.values()],
      channelDeliveries: [...this.channelDeliveries],
      usageEvents: this.usageEvents,
      modelCalls: this.modelCalls,
      branchEvents: this.branchEvents,
      aiConnections: this.aiConnection ? [this.aiConnection] : [],
      accountAiConnections: [...this.accountAiConnections].map(([ownerId, record]) => ({ ownerId, record })),
      githubIdentities: [...this.githubIdentities].map(([ownerId, identity]) => ({ ownerId, identity })),
      appConnections: [...this.appConnections.values()],
      erasures: [...this.erasures.values()],
      members: [...this.members.values()],
      planTasks: [...this.planTasks.values()],
    };
  }

  protected restore(snapshot: Partial<Snapshot>): void {
    // What this store does not know is an extension's, kept even while that extension is not installed.
    const own = new Set(Object.keys(this.snapshot()));
    this.extensionCollections = Object.fromEntries(Object.entries(snapshot).filter(([name, records]) => !own.has(name) && Array.isArray(records))) as Record<string, ExtensionRecord[]>;
    this.ownerTeams = new Map((snapshot.ownerTeams ?? []).map((team) => [team.ownerId, team]));
    this.agencyProfiles = new Map((snapshot.agencyProfiles ?? []).map((profile) => [profile.workspaceId, profile]));
    this.projectVisits = new Map((snapshot.projectVisits ?? []).map((visit) => [visitKey(visit.ownerId, visit.projectId), visit]));
    this.ownerSettings = new Map((snapshot.ownerSettings ?? []).map((settings) => [settings.ownerId, settings]));
    this.expandedProjects = new Map((snapshot.expandedProjects ?? []).map((entry) => [entry.ownerId, entry.projectId]));
    this.projects = new Map((snapshot.projects ?? []).map((project) => [project.id, project]));
    this.missionSeq = new Map(Object.entries(snapshot.missionSeq ?? {}));
    this.missions = new Map((snapshot.missions ?? []).map((mission) => [mission.id, mission]));
    this.runs = new Map((snapshot.runs ?? []).map((run) => [run.id, run]));
    this.activities = snapshot.activities ?? [];
    this.decisions = new Map((snapshot.decisions ?? []).map((decision) => [decision.id, decision]));
    this.releases = new Map((snapshot.releases ?? []).map((release) => [release.id, release]));
    this.runnerProgress = new Map((snapshot.runnerProgress ?? []).flatMap((progress) => (progress.missionId ? [[progress.missionId, progress]] : [])));
    this.analysisProgress = new Map((snapshot.analysisProgress ?? []).flatMap((progress) => (progress.explorationId ? [[progress.explorationId, progress]] : [])));
    this.explorationSeq = new Map(Object.entries(snapshot.explorationSeq ?? {}));
    this.explorations = new Map((snapshot.explorations ?? []).map((exploration) => [exploration.id, exploration]));
    this.ideas = new Map((snapshot.ideas ?? []).map((idea) => [idea.id, idea]));
    this.ideaSessions = new Map((snapshot.ideaSessions ?? []).map((session) => [session.id, session]));
    this.mockupVersions = new Map((snapshot.mockupVersions ?? []).map((version) => [version.id, version]));
    this.mockupScreens = new Map((snapshot.mockupScreens ?? []).map((state) => [mockupScreenStateKey(state), state]));
    this.recommendations = new Map((snapshot.recommendations ?? []).map((recommendation) => [recommendation.id, recommendation]));
    this.recommendationJobs = new Map((snapshot.recommendationJobs ?? []).map((job) => [job.missionId, job]));
    this.documentationJobs = new Map((snapshot.documentationJobs ?? []).map((job) => [job.releaseId, job]));
    this.backlogItems = new Map((snapshot.backlogItems ?? []).map((item) => [item.id, item]));
    this.backlogJobs = new Map((snapshot.backlogJobs ?? []).map((job) => [job.id, job]));
    this.coachRuns = new Map((snapshot.coachRuns ?? []).map((run) => [run.id, run]));
    this.auditRuns = new Map((snapshot.auditRuns ?? []).map((run) => [run.id, run]));
    this.frictionReviews = new Map((snapshot.frictionReviews ?? []).map((review) => [review.id, review]));
    this.deliverables = new Map((snapshot.deliverables ?? []).map((deliverable) => [deliverable.id, deliverable]));
    this.notifications = new Map((snapshot.notifications ?? []).map((notification) => [notification.id, notification]));
    this.pushSubscriptions = new Map((snapshot.pushSubscriptions ?? []).map((subscription) => [subscription.endpoint, subscription]));
    this.channelNumbers = new Map((snapshot.channelNumbers ?? []).map((number) => [JSON.stringify([number.channel, number.address]), number]));
    this.channelDeliveries = new Map(snapshot.channelDeliveries ?? []);
    this.usageEvents = snapshot.usageEvents ?? [];
    this.modelCalls = snapshot.modelCalls ?? [];
    this.branchEvents = snapshot.branchEvents ?? [];
    this.aiConnection = snapshot.aiConnections?.[0];
    this.accountAiConnections = new Map((snapshot.accountAiConnections ?? []).map(({ ownerId, record }) => [ownerId, record]));
    this.githubIdentities = new Map((snapshot.githubIdentities ?? []).map(({ ownerId, identity }) => [ownerId, identity]));
    this.appConnections = new Map((snapshot.appConnections ?? []).map((connection) => [connection.id, connection]));
    this.erasures = new Map((snapshot.erasures ?? []).map((erasure) => [erasure.ownerId, erasure]));
    this.members = new Map((snapshot.members ?? []).map((member) => [member.ownerId, member]));
    this.planTasks = new Map((snapshot.planTasks ?? []).map((task) => [task.id, task]));
  }

  async getOwnerTeam(ownerId: string): Promise<OwnerTeam | undefined> {
    const stored = this.ownerTeams.get(ownerId);
    if (stored) return clone(stored);
    const projects = [...this.projects.values()].filter((project) => project.ownerId === ownerId);
    const team = inferOwnerTeam(projects);
    if (team.length === 0) return undefined;
    const updatedAt = projects.map((project) => project.updatedAt).reduce((a, b) => (a > b ? a : b));
    return this.saveOwnerTeam({ ownerId, team, updatedAt, revision: 0 });
  }

  async saveOwnerTeam(team: OwnerTeam): Promise<OwnerTeam> {
    if ((this.ownerTeams.get(team.ownerId)?.revision ?? 0) !== team.revision) throw new RevisionConflictError("team", team.ownerId);
    const next = { ...clone(team), revision: team.revision + 1 };
    this.ownerTeams.set(team.ownerId, next);
    this.changed();
    return clone(next);
  }

  async getAgencyProfile(workspaceId: string): Promise<AgencyProfile | undefined> {
    const stored = this.agencyProfiles.get(workspaceId);
    return stored ? clone(stored) : undefined;
  }

  async saveAgencyProfile(profile: AgencyProfile): Promise<AgencyProfile> {
    if ((this.agencyProfiles.get(profile.workspaceId)?.revision ?? 0) !== profile.revision) throw new RevisionConflictError("agency", profile.workspaceId);
    const next = { ...clone(profile), revision: profile.revision + 1 };
    this.agencyProfiles.set(profile.workspaceId, next);
    this.changed();
    return clone(next);
  }

  async getProjectVisit(ownerId: string, projectId: string): Promise<ProjectVisit | undefined> {
    const stored = this.projectVisits.get(visitKey(ownerId, projectId));
    return stored ? clone(stored) : undefined;
  }

  async saveProjectVisit(visit: ProjectVisit): Promise<void> {
    this.projectVisits.set(visitKey(visit.ownerId, visit.projectId), clone(visit));
    this.changed();
  }

  async getOwnerSettings(ownerId: string): Promise<OwnerSettings | undefined> {
    const stored = this.ownerSettings.get(ownerId);
    return stored ? clone(stored) : undefined;
  }

  async saveOwnerSettings(settings: OwnerSettings): Promise<void> {
    this.ownerSettings.set(settings.ownerId, clone(settings));
    this.changed();
  }

  async getExpandedProjectId(ownerId: string): Promise<string | undefined> {
    return this.expandedProjects.get(ownerId);
  }

  async saveExpandedProjectId(ownerId: string, projectId: string | null): Promise<void> {
    if (projectId === null) this.expandedProjects.delete(ownerId);
    else this.expandedProjects.set(ownerId, projectId);
    this.changed();
  }

  async getOwnerLastActiveAt(ownerId: string): Promise<ISODateTime | undefined> {
    return this.ownerActivity.get(ownerId);
  }

  // Not in the snapshot: only the last few minutes of it ever matter.
  async saveOwnerLastActiveAt(ownerId: string, at: ISODateTime): Promise<void> {
    this.ownerActivity.set(ownerId, at);
  }

  /** The project as read: with its owner's team. */
  private async hydrate(project: Project): Promise<Project> {
    return { ...clone(project), team: teamWithLibrary(await this.getOwnerTeam(project.ownerId)) };
  }

  async createProject(project: Project): Promise<void> {
    if (this.projects.has(project.id)) throw new Error(`Project '${project.id}' already exists`);
    for (const existing of this.projects.values()) {
      if (existing.ownerId === project.ownerId && existing.slug === project.slug) throw new DuplicateSlugError(project.slug);
    }
    this.projects.set(project.id, clone(project));
    this.missionSeq.set(project.id, 0);
    this.changed();
  }

  async getProject(id: string): Promise<Project | undefined> {
    const project = this.projects.get(id);
    return project && this.hydrate(project);
  }

  async getProjectBySlug(ownerId: string, slug: string): Promise<Project | undefined> {
    for (const project of this.projects.values()) if (project.ownerId === ownerId && project.slug === slug) return this.hydrate(project);
    return undefined;
  }

  async listProjects(ownerId: string): Promise<Project[]> {
    const team = teamWithLibrary(await this.getOwnerTeam(ownerId));
    return [...this.projects.values()]
      .filter((project) => project.ownerId === ownerId)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((project) => ({ ...clone(project), team: clone(team) }));
  }

  async updateProject(project: Project): Promise<Project> {
    const stored = this.projects.get(project.id);
    if (!stored || stored.revision !== project.revision) throw new RevisionConflictError("project", project.id);
    for (const existing of this.projects.values()) {
      if (existing.id !== project.id && existing.ownerId === project.ownerId && existing.slug === project.slug) throw new DuplicateSlugError(project.slug);
    }
    const next = { ...clone(project), revision: project.revision + 1 };
    // The team kept on the project stays what it was: the owner's team is saved on its own.
    this.projects.set(project.id, { ...next, team: stored.team });
    this.changed();
    return clone(next);
  }

  async updateProjectProvisioning(projectId: string, update: ProjectProvisioningUpdate, at: ISODateTime): Promise<Project> {
    const stored = this.projects.get(projectId);
    if (!stored) throw new Error(`Project '${projectId}' does not exist`);
    const next: Project = {
      ...stored,
      provisioning: { ...stored.provisioning, ...clone(update.steps ?? {}) },
      ...(update.previewUrl === undefined ? {} : { previewUrl: update.previewUrl }),
      ...(update.productionUrl === undefined ? {} : { productionUrl: update.productionUrl }),
      updatedAt: at,
      revision: stored.revision + 1,
    };
    this.projects.set(projectId, next);
    this.changed();
    return this.hydrate(next);
  }

  async deleteProject(id: string): Promise<void> {
    if (!this.projects.delete(id)) return;
    this.missionSeq.delete(id);
    this.explorationSeq.delete(id);
    for (const [key, visit] of this.projectVisits) if (visit.projectId === id) this.projectVisits.delete(key);
    for (const [missionId, mission] of this.missions) {
      if (mission.projectId !== id) continue;
      this.missions.delete(missionId);
      this.runnerProgress.delete(missionId);
    }
    for (const [recommendationId, recommendation] of this.recommendations) if (recommendation.projectId === id) this.recommendations.delete(recommendationId);
    for (const [missionId, job] of this.recommendationJobs) if (job.projectId === id) this.recommendationJobs.delete(missionId);
    for (const [releaseId, job] of this.documentationJobs) if (job.projectId === id) this.documentationJobs.delete(releaseId);
    for (const [name, records] of Object.entries(this.extensionCollections)) this.extensionCollections[name] = records.filter((record) => record.projectId !== id);
    for (const [itemId, item] of this.backlogItems) if (item.projectId === id) this.backlogItems.delete(itemId);
    for (const [taskId, task] of this.planTasks) if (task.projectId === id) this.planTasks.delete(taskId);
    for (const [jobId, job] of this.backlogJobs) if (job.projectId === id) this.backlogJobs.delete(jobId);
    for (const [runId, run] of this.coachRuns) if (run.projectId === id) this.coachRuns.delete(runId);
    for (const [runId, run] of this.auditRuns) if (run.projectId === id) this.auditRuns.delete(runId);
    this.usageEvents = this.usageEvents.filter((event) => event.projectId !== id);
    this.branchEvents = this.branchEvents.filter((event) => event.projectId !== id);
    for (const [runId, run] of this.runs) if (run.projectId === id) this.runs.delete(runId);
    for (const [decisionId, decision] of this.decisions) if (decision.projectId === id) this.decisions.delete(decisionId);
    for (const [releaseId, release] of this.releases) if (release.projectId === id) this.releases.delete(releaseId);
    for (const [deliverableId, deliverable] of this.deliverables) if (deliverable.projectId === id) this.deliverables.delete(deliverableId);
    for (const [explorationId, exploration] of this.explorations) {
      if (exploration.projectId !== id) continue;
      this.explorations.delete(explorationId);
      this.analysisProgress.delete(explorationId);
    }
    for (const [ideaId, idea] of this.ideas) if (idea.projectId === id) this.ideas.delete(ideaId);
    this.activities = this.activities.filter((activity) => activity.projectId !== id);
    this.changed();
  }

  async allocateMissionNumber(projectId: string): Promise<number> {
    if (!this.projects.has(projectId)) throw new Error(`Project '${projectId}' does not exist`);
    const next = (this.missionSeq.get(projectId) ?? 0) + 1;
    this.missionSeq.set(projectId, next);
    this.changed();
    return next;
  }

  async createMission(mission: Mission): Promise<void> {
    if (this.missions.has(mission.id)) throw new Error(`Mission '${mission.id}' already exists`);
    for (const existing of this.missions.values()) {
      if (existing.projectId === mission.projectId && existing.number === mission.number) throw new Error(`Mission #${mission.number} already exists`);
      if (existing.projectId === mission.projectId && isOpenDesignSystemMission(mission) && isOpenDesignSystemMission(existing)) throw new DuplicateDesignSystemMissionError(mission.projectId);
      if (mission.idea && existing.idea?.id === mission.idea.id) throw new DuplicateIdeaMissionError(mission.idea.id);
      if (mission.recommendation && existing.recommendation?.id === mission.recommendation.id) throw new DuplicateRecommendationMissionError(mission.recommendation.id);
    }
    this.missions.set(mission.id, clone(mission));
    this.changed();
  }

  async getMission(id: string): Promise<Mission | undefined> {
    const mission = this.missions.get(id);
    return mission && clone(mission);
  }

  async getMissionByNumber(projectId: string, number: number): Promise<Mission | undefined> {
    for (const mission of this.missions.values()) if (mission.projectId === projectId && mission.number === number) return clone(mission);
    return undefined;
  }

  async deleteMission(id: string): Promise<boolean> {
    const stored = this.missions.get(id);
    if (!stored || isIntegrated(stored.status) || stored.pullRequest?.state === "merged" || stored.releaseId) return false;
    for (const release of this.releases.values()) if (release.projectId === stored.projectId && release.missionIds.includes(id)) return false;
    this.missions.delete(id);
    this.runnerProgress.delete(id);
    this.recommendationJobs.delete(id);
    for (const [decisionId, decision] of this.decisions) if (decision.missionId === id) this.decisions.delete(decisionId);
    this.activities = this.activities.filter((activity) => activity.missionId !== id);
    this.changed();
    return true;
  }

  async listMissions(projectId: string): Promise<Mission[]> {
    return [...this.missions.values()]
      .filter((mission) => mission.projectId === projectId)
      .sort((a, b) => a.number - b.number)
      .map(clone);
  }

  async listMissionsInStatuses(projectId: string, statuses: readonly MissionStatus[]): Promise<Mission[]> {
    const wanted = new Set(statuses);
    return (await this.listMissions(projectId)).filter((mission) => wanted.has(mission.status));
  }

  async listMissionsFromRecommendations(recommendationIds: readonly string[]): Promise<Mission[]> {
    const wanted = new Set(recommendationIds);
    return [...this.missions.values()].filter((mission) => mission.recommendation && wanted.has(mission.recommendation.id)).map(clone);
  }

  async countMissionsByStatus(projectIds: readonly string[]): Promise<MissionStatusCount[]> {
    const wanted = new Set(projectIds);
    const counts = new Map<string, MissionStatusCount>();
    for (const mission of this.missions.values()) {
      if (!wanted.has(mission.projectId)) continue;
      const key = `${mission.projectId}:${mission.status}`;
      const entry = counts.get(key) ?? { projectId: mission.projectId, status: mission.status, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    }
    return [...counts.values()];
  }

  async listActiveProjectIdsWithMissionsIn(statuses: readonly MissionStatus[]): Promise<string[]> {
    const wanted = new Set(statuses);
    const ids = new Set<string>();
    for (const mission of this.missions.values()) {
      if (wanted.has(mission.status) && this.projects.get(mission.projectId)?.status === "active") ids.add(mission.projectId);
    }
    return [...ids];
  }

  async listWatchedProjectIdsWithMissionsIn(statuses: readonly MissionStatus[]): Promise<string[]> {
    const ids = await this.listActiveProjectIdsWithMissionsIn(statuses);
    return ids.filter((id) => {
      const autopilot = this.projects.get(id)?.autopilot;
      return Boolean(autopilot?.watch) && !autopilot?.suspended;
    });
  }

  async updateMission(mission: Mission): Promise<Mission> {
    const stored = this.missions.get(mission.id);
    if (!stored || stored.revision !== mission.revision) throw new RevisionConflictError("mission", mission.id);
    const next = { ...clone(mission), revision: mission.revision + 1 };
    this.missions.set(mission.id, next);
    this.changed();
    return clone(next);
  }

  async allocateExplorationNumber(projectId: string): Promise<number> {
    if (!this.projects.has(projectId)) throw new Error(`Project '${projectId}' does not exist`);
    const next = (this.explorationSeq.get(projectId) ?? 0) + 1;
    this.explorationSeq.set(projectId, next);
    this.changed();
    return next;
  }

  async createExploration(exploration: Exploration): Promise<void> {
    if (this.explorations.has(exploration.id)) throw new Error(`Exploration '${exploration.id}' already exists`);
    for (const existing of this.explorations.values()) {
      if (existing.projectId === exploration.projectId && existing.number === exploration.number) throw new Error(`Exploration #${exploration.number} already exists`);
    }
    this.explorations.set(exploration.id, clone(exploration));
    this.changed();
  }

  async getExploration(id: string): Promise<Exploration | undefined> {
    const exploration = this.explorations.get(id);
    return exploration && clone(exploration);
  }

  async getExplorationByNumber(projectId: string, number: number): Promise<Exploration | undefined> {
    for (const exploration of this.explorations.values()) if (exploration.projectId === projectId && exploration.number === number) return clone(exploration);
    return undefined;
  }

  async listExplorations(projectId: string): Promise<Exploration[]> {
    return [...this.explorations.values()]
      .filter((exploration) => exploration.projectId === projectId)
      .sort((a, b) => b.number - a.number)
      .map(clone);
  }

  async listOpenExplorations(projectId: string): Promise<ExplorationListing[]> {
    return this.explorationListings([projectId], (exploration) => exploration.status === "open");
  }

  async countOpenExplorations(projectIds: readonly string[]): Promise<ProjectCount[]> {
    const wanted = new Set(projectIds);
    const counts = new Map<string, number>();
    for (const exploration of this.explorations.values()) {
      if (!wanted.has(exploration.projectId) || exploration.status !== "open" || exploration.mission) continue;
      counts.set(exploration.projectId, (counts.get(exploration.projectId) ?? 0) + 1);
    }
    return [...counts].map(([projectId, count]) => ({ projectId, count }));
  }

  async listExplorationListings(projectIds: readonly string[]): Promise<ExplorationListing[]> {
    const listings = await this.explorationListings(projectIds, () => true);
    return listings.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.number - a.number);
  }

  private async explorationListings(projectIds: readonly string[], keep: (exploration: Exploration) => boolean): Promise<ExplorationListing[]> {
    const ids = new Set(projectIds);
    const kept = new Set([...this.ideas.values()].filter((idea) => ids.has(idea.projectId)).map((idea) => idea.exploration.id));
    return [...this.explorations.values()]
      .filter((exploration) => ids.has(exploration.projectId) && keep(exploration))
      .sort((a, b) => b.number - a.number)
      .map(clone)
      .map(({ id, projectId, number, title, status, mission, updatedAt, messages, pending, analysis, failure, draft }) => ({
        id,
        projectId,
        number,
        title,
        status,
        mission,
        updatedAt,
        messages: messages.map(({ author, content, proposal }) => ({ author, content, ...(proposal ? { proposal: { outcome: proposal.outcome } } : {}) })),
        ...(draft ? { hasDraft: true } : {}),
        ...(kept.has(id) ? { keptAsIdea: true } : {}),
        ...(pending ? { pending } : {}),
        ...(analysis ? { analysis: { status: analysis.status, startedAt: analysis.startedAt } } : {}),
        ...(failure ? { failure } : {}),
      }));
  }

  async updateExploration(exploration: Exploration): Promise<Exploration> {
    const stored = this.explorations.get(exploration.id);
    if (!stored || stored.revision !== exploration.revision) throw new RevisionConflictError("exploration", exploration.id);
    const next = { ...clone(exploration), revision: exploration.revision + 1 };
    this.explorations.set(exploration.id, next);
    this.changed();
    return clone(next);
  }

  async deleteExploration(id: string): Promise<boolean> {
    const stored = this.explorations.get(id);
    if (!stored || stored.status === "converted" || stored.mission) return false;
    for (const mission of this.missions.values()) if (mission.exploration?.id === id) return false;
    for (const idea of this.ideas.values()) if (idea.exploration.id === id) return false;
    this.explorations.delete(id);
    this.analysisProgress.delete(id);
    this.changed();
    return true;
  }

  async createIdea(idea: Idea): Promise<void> {
    if (this.ideas.has(idea.id)) throw new Error(`Idea '${idea.id}' already exists`);
    this.ideas.set(idea.id, clone(idea));
    this.changed();
  }

  async listIdeas(projectIds: readonly string[]): Promise<Idea[]> {
    const ids = new Set(projectIds);
    // Map iteration is insertion order: reversing it breaks timestamp ties newest-first.
    return [...this.ideas.values()]
      .reverse()
      .filter((idea) => ids.has(idea.projectId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(clone);
  }

  async getIdea(id: string): Promise<Idea | undefined> {
    const idea = this.ideas.get(id);
    return idea && clone(idea);
  }

  async updateIdea(idea: Idea, expected: IdeaStatus, launch?: string): Promise<boolean> {
    const stored = this.ideas.get(idea.id);
    if (!stored || stored.status !== expected) return false;
    if (launch !== undefined && stored.launch?.id !== launch) return false;
    this.ideas.set(idea.id, clone(idea));
    this.changed();
    return true;
  }

  async claimIdeaMission(id: string, claim: { id: string; at: string }, staleBefore: string): Promise<boolean> {
    const stored = this.ideas.get(id);
    if (!stored || stored.missionNumber !== undefined) return false;
    if (stored.missionClaim && stored.missionClaim.at >= staleBefore) return false;
    this.ideas.set(id, { ...stored, missionClaim: { ...claim } });
    this.changed();
    return true;
  }

  async linkIdeaMission(id: string, claimId: string, missionNumber: number, at: string): Promise<boolean> {
    const stored = this.ideas.get(id);
    if (!stored || stored.missionClaim?.id !== claimId) return false;
    const { missionClaim: _claim, ...rest } = stored;
    this.ideas.set(id, { ...rest, missionNumber, updatedAt: at });
    this.changed();
    return true;
  }

  async releaseIdeaMission(id: string, claimId: string): Promise<void> {
    const stored = this.ideas.get(id);
    if (!stored || stored.missionClaim?.id !== claimId) return;
    const { missionClaim: _claim, ...rest } = stored;
    this.ideas.set(id, rest);
    this.changed();
  }

  async deleteIdea(id: string): Promise<boolean> {
    if (!this.ideas.delete(id)) return false;
    this.changed();
    return true;
  }

  private ownedIdeaSession(ownerId: string, id: string): IdeaSession | undefined {
    const session = this.ideaSessions.get(id);
    return session?.ownerId === ownerId ? session : undefined;
  }

  async createIdeaSession(session: IdeaSession): Promise<void> {
    if (this.ideaSessions.has(session.id)) throw new Error(`Idea session '${session.id}' already exists`);
    this.ideaSessions.set(session.id, clone(session));
    this.changed();
  }

  async getIdeaSession(ownerId: string, id: string): Promise<IdeaSession | undefined> {
    const session = this.ownedIdeaSession(ownerId, id);
    return session && clone(session);
  }

  async listIdeaSessions(ownerId: string): Promise<IdeaSession[]> {
    // Map iteration is insertion order: reversing it breaks timestamp ties newest-first.
    return [...this.ideaSessions.values()]
      .reverse()
      .filter((session) => session.ownerId === ownerId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(clone);
  }

  async appendIdeaSessionMessage(ownerId: string, id: string, message: IdeaSessionMessage): Promise<boolean> {
    const stored = this.ownedIdeaSession(ownerId, id);
    if (!stored) return false;
    this.ideaSessions.set(id, { ...stored, messages: [...stored.messages, clone(message)], updatedAt: message.createdAt });
    this.changed();
    return true;
  }

  async updateIdeaSession(ownerId: string, id: string, changes: { title?: string; status?: IdeaSessionStatus }, at: string): Promise<boolean> {
    const stored = this.ownedIdeaSession(ownerId, id);
    if (!stored) return false;
    this.ideaSessions.set(id, { ...stored, title: changes.title ?? stored.title, status: changes.status ?? stored.status, updatedAt: at });
    this.changed();
    return true;
  }

  async saveIdeaSessionBrief(ownerId: string, id: string, brief: ProjectBrief, at: string): Promise<boolean> {
    const stored = this.ownedIdeaSession(ownerId, id);
    if (!stored) return false;
    this.ideaSessions.set(id, { ...stored, brief: clone(brief), updatedAt: at });
    this.changed();
    return true;
  }

  async saveIdeaSessionLaunch(ownerId: string, id: string, launch: IdeaSessionLaunch, at: string): Promise<boolean> {
    const stored = this.ownedIdeaSession(ownerId, id);
    if (!stored) return false;
    this.ideaSessions.set(id, { ...stored, launch: clone(launch), updatedAt: at });
    this.changed();
    return true;
  }

  async deleteIdeaSession(ownerId: string, id: string): Promise<boolean> {
    if (!this.ownedIdeaSession(ownerId, id)) return false;
    this.ideaSessions.delete(id);
    this.changed();
    return true;
  }

  async saveMockupVersion(draft: MockupVersionDraft): Promise<MockupVersion> {
    if (this.mockupVersions.has(draft.id)) throw new Error(`Mockup version '${draft.id}' already exists`);
    const screenKey = mockupScreenKey(draft.screen);
    const latest = [...this.mockupVersions.values()]
      .filter((version) => version.ownerId === draft.ownerId && version.conversationId === draft.conversationId && version.screenKey === screenKey)
      .reduce<MockupVersion | undefined>((best, version) => (!best || version.version > best.version ? version : best), undefined);
    const version: MockupVersion = { ...clone(draft), screenKey, version: (latest?.version ?? 0) + 1, ...(latest ? { parentVersionId: latest.id } : {}), retained: false };
    this.mockupVersions.set(version.id, version);
    this.changed();
    return clone(version);
  }

  async getMockupVersion(ownerId: string, id: string): Promise<MockupVersion | undefined> {
    const version = this.mockupVersions.get(id);
    if (!version || version.ownerId !== ownerId) return undefined;
    const state = this.mockupScreens.get(mockupScreenStateKey(version));
    return { ...clone(version), retained: state?.retainedVersionId === version.id };
  }

  async listMockupScreens(ownerId: string, conversationId: string): Promise<MockupScreen[]> {
    const versions = [...this.mockupVersions.values()].filter((version) => version.ownerId === ownerId && version.conversationId === conversationId);
    const states = [...this.mockupScreens.values()].filter((state) => state.ownerId === ownerId && state.conversationId === conversationId);
    return groupMockupScreens(versions.map(clone), states);
  }

  async setMockupRetained(ownerId: string, versionId: string, retained: boolean, expectedRevision: number): Promise<MockupScreen | undefined> {
    const version = this.mockupVersions.get(versionId);
    if (!version || version.ownerId !== ownerId) return undefined;
    const key = mockupScreenStateKey(version);
    const state = this.mockupScreens.get(key) ?? { ownerId, conversationId: version.conversationId, screenKey: version.screenKey, revision: 0 };
    if (state.revision !== expectedRevision) throw new RevisionConflictError("screen", version.screenKey);
    const retainedVersionId = retained ? versionId : state.retainedVersionId === versionId ? undefined : state.retainedVersionId;
    this.mockupScreens.set(key, { ownerId, conversationId: state.conversationId, screenKey: state.screenKey, revision: state.revision + 1, ...(retainedVersionId ? { retainedVersionId } : {}) });
    this.changed();
    return (await this.listMockupScreens(ownerId, version.conversationId)).find((screen) => screen.screenKey === version.screenKey);
  }

  async saveRun(run: AgentRun): Promise<void> {
    this.runs.set(run.id, clone(run));
    this.changed();
  }

  async listRuns(projectId: string, options: ListOptions = {}): Promise<AgentRun[]> {
    // Map iteration is insertion order: reversing it breaks timestamp ties newest-first.
    return [...this.runs.values()]
      .reverse()
      .filter((run) => run.projectId === projectId && (!options.missionId || run.missionId === options.missionId))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, options.limit ?? Number.POSITIVE_INFINITY)
      .map(clone);
  }

  async listRunUsage(projectId: string): Promise<RunUsage[]> {
    return [...this.runs.values()]
      .filter((run) => run.projectId === projectId && run.usage)
      .map((run) =>
        clone({ missionId: run.missionId, role: run.role, agentId: run.agentId, model: run.model, startedAt: run.startedAt, finishedAt: run.finishedAt, status: runOutcome(run.status), usage: run.usage }),
      );
  }

  async listArticleRuns(projectIds: readonly string[], role: AgentRole): Promise<ArticleRun[]> {
    return [...this.runs.values()]
      .flatMap((run) => (projectIds.includes(run.projectId) && run.role === role && run.missionId ? [clone({ missionId: run.missionId, startedAt: run.startedAt, articles: run.articles ?? [] })] : []))
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  async appendActivity(activity: Activity): Promise<void> {
    this.activities.push(clone(activity));
    this.changed();
  }

  async listActivity(projectIds: readonly string[], options: ListOptions = {}): Promise<Activity[]> {
    const ids = new Set(projectIds);
    const matches: Activity[] = [];
    for (let index = this.activities.length - 1; index >= 0 && matches.length < (options.limit ?? Number.POSITIVE_INFINITY); index -= 1) {
      const activity = this.activities[index];
      if (ids.has(activity.projectId) && (!options.missionId || activity.missionId === options.missionId)) matches.push(clone(activity));
    }
    return matches;
  }

  async saveDecision(decision: Decision): Promise<void> {
    this.decisions.set(decision.id, clone(decision));
    this.changed();
  }

  async getDecision(id: string): Promise<Decision | undefined> {
    const decision = this.decisions.get(id);
    return decision && clone(decision);
  }

  async listDecisions(projectIds: readonly string[], options: { status?: Decision["status"]; missionId?: string } = {}): Promise<Decision[]> {
    const ids = new Set(projectIds);
    return [...this.decisions.values()]
      .filter(
        (decision) =>
          ids.has(decision.projectId) &&
          (!options.status || decision.status === options.status) &&
          (!options.missionId || decision.missionId === options.missionId),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(clone);
  }

  async createRelease(release: Release): Promise<void> {
    if (this.releases.has(release.id)) throw new Error(`Release '${release.id}' already exists`);
    this.releases.set(release.id, clone(release));
    this.changed();
  }

  async getRelease(id: string): Promise<Release | undefined> {
    const release = this.releases.get(id);
    return release && clone(release);
  }

  async listReleases(projectId: string): Promise<Release[]> {
    return [...this.releases.values()]
      .filter((release) => release.projectId === projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(clone);
  }

  async updateRelease(release: Release): Promise<Release> {
    const stored = this.releases.get(release.id);
    if (!stored || stored.revision !== release.revision) throw new RevisionConflictError("release", release.id);
    const next = { ...clone(release), revision: release.revision + 1 };
    this.releases.set(release.id, next);
    this.changed();
    return clone(next);
  }

  async listDeliverables(projectId: string): Promise<Deliverable[]> {
    return [...this.deliverables.values()]
      .filter((deliverable) => deliverable.projectId === projectId)
      .sort((a, b) => a.missionNumbers[0] - b.missionNumbers[0] || a.id.localeCompare(b.id))
      .map(clone);
  }

  async replaceDeliverables(projectId: string, deliverables: readonly Deliverable[]): Promise<void> {
    for (const [id, deliverable] of this.deliverables) if (deliverable.projectId === projectId) this.deliverables.delete(id);
    for (const deliverable of deliverables) this.deliverables.set(deliverable.id, clone({ ...deliverable, projectId }));
    this.changed();
  }

  async getRunnerProgress(missionId: string): Promise<RunnerProgress | undefined> {
    const progress = this.runnerProgress.get(missionId);
    return progress && clone(progress);
  }

  async getMissionWithRunnerProgress(missionId: string): Promise<{ mission?: Mission; progress?: RunnerProgress }> {
    return { mission: await this.getMission(missionId), progress: await this.getRunnerProgress(missionId) };
  }

  async saveRunnerProgress(progress: RunnerProgress): Promise<void> {
    if (!progress.missionId) throw new Error("A mission's runner progress names its mission");
    this.runnerProgress.set(progress.missionId, clone(progress));
    this.changed();
  }

  async getAnalysisProgress(explorationId: string): Promise<RunnerProgress | undefined> {
    const progress = this.analysisProgress.get(explorationId);
    return progress && clone(progress);
  }

  async getExplorationWithAnalysisProgress(explorationId: string): Promise<{ exploration?: Exploration; progress?: RunnerProgress }> {
    return { exploration: await this.getExploration(explorationId), progress: await this.getAnalysisProgress(explorationId) };
  }

  async saveAnalysisProgress(progress: RunnerProgress): Promise<void> {
    if (!progress.explorationId) throw new Error("An analysis's progress names its exploration");
    if (!this.explorations.has(progress.explorationId)) throw new Error(`Exploration '${progress.explorationId}' does not exist`);
    this.analysisProgress.set(progress.explorationId, clone(progress));
    this.changed();
  }

  async saveRecommendations(missionId: string, recommendations: readonly Recommendation[]): Promise<void> {
    for (const [id, recommendation] of this.recommendations) if (recommendation.missionId === missionId) this.recommendations.delete(id);
    for (const recommendation of recommendations) this.recommendations.set(recommendation.id, clone({ ...recommendation, missionId }));
    this.changed();
  }

  async listRecommendations(projectIds: readonly string[], options: { missionId?: string } = {}): Promise<Recommendation[]> {
    const ids = new Set(projectIds);
    return [...this.recommendations.values()]
      .filter((recommendation) => ids.has(recommendation.projectId) && (!options.missionId || recommendation.missionId === options.missionId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
      .map(clone);
  }

  async getRecommendationJob(missionId: string): Promise<RecommendationJob | undefined> {
    const job = this.recommendationJobs.get(missionId);
    return job && clone(job);
  }

  async saveRecommendationJob(job: RecommendationJob): Promise<void> {
    this.recommendationJobs.set(job.missionId, clone(job));
    this.changed();
  }

  async listRecommendationJobs(projectId: string): Promise<RecommendationJob[]> {
    return [...this.recommendationJobs.values()].filter((job) => job.projectId === projectId).map(clone);
  }

  async listDueRecommendationJobs(now: string, limit: number): Promise<RecommendationJob[]> {
    return [...this.recommendationJobs.values()]
      .filter((job) => job.status === "pending" && Date.parse(job.dueAt) <= Date.parse(now))
      .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt) || a.missionId.localeCompare(b.missionId))
      .slice(0, limit)
      .map(clone);
  }

  async getDocumentationJob(releaseId: string): Promise<DocumentationJob | undefined> {
    const job = this.documentationJobs.get(releaseId);
    return job && clone(job);
  }

  async saveDocumentationJob(job: DocumentationJob): Promise<void> {
    this.documentationJobs.set(job.releaseId, clone(job));
    this.changed();
  }

  async listDocumentationJobs(projectId: string): Promise<DocumentationJob[]> {
    return [...this.documentationJobs.values()]
      .filter((job) => job.projectId === projectId)
      .sort((a, b) => a.releaseId.localeCompare(b.releaseId))
      .map(clone);
  }

  async listDueDocumentationJobs(now: string, limit: number): Promise<DocumentationJob[]> {
    return [...this.documentationJobs.values()]
      .filter((job) => job.status === "pending" && Date.parse(job.dueAt) <= Date.parse(now))
      .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt) || a.releaseId.localeCompare(b.releaseId))
      .slice(0, limit)
      .map(clone);
  }

  async saveBacklogItem(item: BacklogItem): Promise<void> {
    this.backlogItems.set(item.id, clone(item));
    this.changed();
  }

  async getBacklogItem(id: string): Promise<BacklogItem | undefined> {
    const item = this.backlogItems.get(id);
    return item && clone(item);
  }

  async applyBacklogReconciliation(projectId: string, expected: ReadonlyArray<{ id: string; updatedAt: string }>, items: readonly BacklogItem[]): Promise<boolean> {
    // Synchronous from the first check to the last write: nothing can interleave.
    const key = (title: string) => title.trim().replace(/\s+/g, " ").toLowerCase();
    for (const { id, updatedAt } of expected) {
      const current = this.backlogItems.get(id);
      if (!current || current.projectId !== projectId || current.status !== "active" || current.updatedAt !== updatedAt) return false;
    }
    const changed = new Set(expected.map((entry) => entry.id));
    const taken = new Set([...this.backlogItems.values()].filter((item) => item.projectId === projectId && item.status === "active" && !changed.has(item.id)).map((item) => key(item.title)));
    for (const item of items) {
      if (!changed.has(item.id) && this.backlogItems.has(item.id)) return false;
      if (item.status !== "active") continue;
      if (taken.has(key(item.title))) return false;
      taken.add(key(item.title));
    }
    for (const item of items) this.backlogItems.set(item.id, clone(item));
    this.changed();
    return true;
  }

  async listBacklogItems(projectId: string): Promise<BacklogItem[]> {
    return [...this.backlogItems.values()]
      .filter((item) => item.projectId === projectId)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(clone);
  }

  async saveBacklogJob(job: BacklogJob): Promise<void> {
    if (job.status === "pending") {
      const other = [...this.backlogJobs.values()].find((candidate) => candidate.projectId === job.projectId && candidate.status === "pending" && candidate.id !== job.id);
      if (other) throw new Error(`Project ${job.projectId} already has a pending backlog job`);
    }
    this.backlogJobs.set(job.id, clone(job));
    this.changed();
  }

  async getBacklogJob(id: string): Promise<BacklogJob | undefined> {
    const job = this.backlogJobs.get(id);
    return job && clone(job);
  }

  async listBacklogJobs(projectId: string): Promise<BacklogJob[]> {
    return [...this.backlogJobs.values()]
      .filter((job) => job.projectId === projectId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(clone);
  }

  async listDueBacklogJobs(now: string, limit: number): Promise<BacklogJob[]> {
    return [...this.backlogJobs.values()]
      .filter((job) => job.status === "pending" && Date.parse(job.dueAt) <= Date.parse(now))
      .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt) || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map(clone);
  }

  async startBacklogJob(job: BacklogJob): Promise<{ job: BacklogJob; created: boolean }> {
    // No await between the check and the write: atomic within the process.
    const pending = [...this.backlogJobs.values()].find((candidate) => candidate.projectId === job.projectId && candidate.status === "pending");
    if (pending) return { job: clone(pending), created: false };
    this.backlogJobs.set(job.id, clone({ ...job, status: "pending" }));
    this.changed();
    return { job: clone(this.backlogJobs.get(job.id)!), created: true };
  }

  async createAppConnection(connection: AppConnection): Promise<boolean> {
    if (this.appConnections.has(connection.id)) return false;
    this.appConnections.set(connection.id, clone(connection));
    this.changed();
    return true;
  }

  async getAppConnection(id: string): Promise<AppConnection | undefined> {
    const connection = this.appConnections.get(id);
    return connection && clone(connection);
  }

  async listAppConnections(ownerId: string): Promise<AppConnection[]> {
    return [...this.appConnections.values()]
      .filter((connection) => connection.ownerId === ownerId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
      .map(clone);
  }

  async updateAppConnection(connection: AppConnection, refreshHash: string): Promise<boolean> {
    if (this.appConnections.get(connection.id)?.refreshHash !== refreshHash) return false;
    this.appConnections.set(connection.id, clone(connection));
    this.changed();
    return true;
  }

  async deleteAppConnection(ownerId: string, id: string): Promise<boolean> {
    if (this.appConnections.get(id)?.ownerId !== ownerId) return false;
    this.appConnections.delete(id);
    this.changed();
    return true;
  }

  async getGitHubIdentity(ownerId: string): Promise<GitHubIdentity | undefined> {
    const identity = this.githubIdentities.get(ownerId);
    return identity && clone(identity);
  }

  async saveGitHubIdentity(ownerId: string, identity: GitHubIdentity): Promise<void> {
    this.githubIdentities.set(ownerId, clone(identity));
    this.changed();
  }

  async deleteOwner(ownerId: string): Promise<void> {
    for (const project of [...this.projects.values()]) if (project.ownerId === ownerId) await this.deleteProject(project.id);
    const owned = <T extends { ownerId?: string }>(records: Map<string, T>) => {
      for (const [key, record] of records) if (record.ownerId === ownerId) records.delete(key);
    };
    for (const records of [this.ideaSessions, this.frictionReviews, this.notifications, this.pushSubscriptions, this.channelNumbers, this.mockupVersions, this.mockupScreens, this.projectVisits, this.planTasks, this.appConnections]) owned<{ ownerId?: string }>(records as Map<string, { ownerId?: string }>);
    for (const records of [this.ownerTeams, this.ownerSettings, this.expandedProjects, this.ownerActivity, this.accountAiConnections, this.githubIdentities]) records.delete(ownerId);
    this.agencyProfiles.delete(workspaceIdOf(ownerId));
    this.usageEvents = this.usageEvents.filter((event) => event.ownerId !== ownerId);
    this.modelCalls = this.modelCalls.filter((call) => call.ownerId !== ownerId);
    this.changed();
  }

  async saveErasure(erasure: Erasure): Promise<void> {
    const veqiAccountId = erasure.veqiAccountId ?? this.erasures.get(erasure.ownerId)?.veqiAccountId;
    this.erasures.set(erasure.ownerId, { ...erasure, ...(veqiAccountId ? { veqiAccountId } : {}) });
    this.changed();
  }

  async listErasures(): Promise<Erasure[]> {
    return [...this.erasures.values()].map(clone);
  }

  async deleteErasure(ownerId: string): Promise<void> {
    if (this.erasures.delete(ownerId)) this.changed();
  }

  async listMembers(): Promise<Member[]> {
    return [...this.members.values()].sort((a, b) => b.invitedAt.localeCompare(a.invitedAt) || a.login.localeCompare(b.login)).map(clone);
  }

  async getMember(ownerId: string): Promise<Member | undefined> {
    const member = this.members.get(ownerId);
    return member && clone(member);
  }

  async inviteMember(member: Member): Promise<boolean> {
    if (this.members.has(member.ownerId)) return false;
    this.members.set(member.ownerId, clone(member));
    this.changed();
    return true;
  }

  async joinMember(ownerId: string, login: string, at: string): Promise<Member | undefined> {
    const member = this.members.get(ownerId);
    if (member && !member.leavingAt) {
      this.members.set(ownerId, { ...member, login, joinedAt: member.joinedAt ?? at });
      this.changed();
    }
    return this.getMember(ownerId);
  }

  async setMemberLeaving(ownerId: string, at: string): Promise<void> {
    const member = this.members.get(ownerId);
    if (!member) return;
    this.members.set(ownerId, { ...member, leavingAt: at });
    this.changed();
  }

  async removeMember(ownerId: string): Promise<void> {
    if (this.members.delete(ownerId)) this.changed();
  }

  async listAccountAiConnections(): Promise<{ ownerId: string; record: AiConnectionRecord }[]> {
    return [...this.accountAiConnections].map(([ownerId, record]) => ({ ownerId, record: clone(record) }));
  }

  async getAccountAiConnection(ownerId: string): Promise<AiConnectionRecord | undefined> {
    const record = this.accountAiConnections.get(ownerId);
    return record && clone(record);
  }

  async saveAccountAiConnection(ownerId: string, record: AiConnectionRecord): Promise<void> {
    this.accountAiConnections.set(ownerId, clone(record));
    this.changed();
  }

  async getAiConnection(): Promise<AiConnectionRecord | undefined> {
    return this.aiConnection && clone(this.aiConnection);
  }

  async saveAiConnection(record: AiConnectionRecord): Promise<void> {
    this.aiConnection = clone(record);
    this.changed();
  }

  async openPlanTask(task: PlanTask): Promise<{ task: PlanTask; created: boolean }> {
    // No await between the check and the write: atomic within the process.
    const open = [...this.planTasks.values()].find((candidate) => candidate.scope === task.scope);
    if (open) return { task: clone(open), created: false };
    this.planTasks.set(task.id, clone(task));
    this.changed();
    return { task: clone(task), created: true };
  }

  async getPlanTask(id: string): Promise<PlanTask | undefined> {
    const task = this.planTasks.get(id);
    return task && clone(task);
  }

  async getPlanTaskByScope(scope: string): Promise<PlanTask | undefined> {
    const task = [...this.planTasks.values()].find((candidate) => candidate.scope === scope);
    return task && clone(task);
  }

  async updatePlanTask(task: PlanTask): Promise<PlanTask> {
    if (this.planTasks.get(task.id)?.revision !== task.revision) throw new RevisionConflictError("plan task", task.id);
    const next = clone({ ...task, revision: task.revision + 1 });
    this.planTasks.set(task.id, next);
    this.changed();
    return clone(next);
  }

  async deletePlanTask(id: string): Promise<boolean> {
    const open = this.planTasks.delete(id);
    if (open) this.changed();
    return open;
  }

  async listPlanTasks(ownerId?: string): Promise<PlanTask[]> {
    return [...this.planTasks.values()]
      .filter((task) => ownerId === undefined || task.ownerId === ownerId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .map(clone);
  }

  async saveCoachRun(run: CoachRun): Promise<void> {
    this.coachRuns.set(run.id, clone(run));
    this.changed();
  }

  async listCoachRuns(projectId: string, options: { limit?: number } = {}): Promise<CoachRun[]> {
    // Map iteration is insertion order: reversing it breaks timestamp ties newest-first.
    return [...this.coachRuns.values()]
      .reverse()
      .filter((run) => run.projectId === projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, options.limit ?? Number.POSITIVE_INFINITY)
      .map(clone);
  }

  async saveAuditRun(run: AuditRun): Promise<void> {
    this.auditRuns.set(run.id, clone(run));
    this.changed();
  }

  async listAuditRuns(projectId: string, options: { role?: AuditRole; limit?: number } = {}): Promise<AuditRun[]> {
    // Map iteration is insertion order: reversing it breaks timestamp ties newest-first.
    return [...this.auditRuns.values()]
      .reverse()
      .filter((run) => run.projectId === projectId && (!options.role || run.role === options.role))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, options.limit ?? Number.POSITIVE_INFINITY)
      .map(clone);
  }

  async startFrictionReview(review: FrictionReview, now: string): Promise<boolean> {
    for (const [id, stored] of this.frictionReviews) {
      if (stored.ownerId !== review.ownerId || stored.status !== "running") continue;
      if (stored.leaseExpiresAt && stored.leaseExpiresAt > now) return false;
      this.frictionReviews.delete(id);
    }
    this.frictionReviews.set(review.id, clone({ ...review, status: "running" }));
    this.changed();
    return true;
  }

  async hasRunningFrictionReview(ownerId: string, now: string): Promise<boolean> {
    return [...this.frictionReviews.values()].some((review) => review.ownerId === ownerId && review.status === "running" && (review.leaseExpiresAt ?? "") > now);
  }

  async saveFrictionReview(review: FrictionReview): Promise<void> {
    this.frictionReviews.set(review.id, clone(review));
    this.changed();
  }

  async deleteFrictionReview(ownerId: string, id: string): Promise<void> {
    if (this.frictionReviews.get(id)?.ownerId !== ownerId) return;
    this.frictionReviews.delete(id);
    this.changed();
  }

  async listFrictionReviews(ownerId: string, options: { limit?: number } = {}): Promise<FrictionReview[]> {
    return [...this.frictionReviews.values()]
      .reverse()
      .filter((review) => review.ownerId === ownerId && review.status === "done")
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, options.limit ?? Number.POSITIVE_INFINITY)
      .map(clone);
  }

  async addNotifications(notifications: readonly Notification[]): Promise<Notification[]> {
    const added: Notification[] = [];
    for (const notification of notifications) {
      const exists = [...this.notifications.values()].some((stored) => stored.ownerId === notification.ownerId && stored.itemKey === notification.itemKey);
      if (exists || this.notifications.has(notification.id)) continue;
      this.notifications.set(notification.id, clone(notification));
      added.push(clone(notification));
    }
    if (added.length > 0) this.changed();
    return added;
  }

  async listNotifications(ownerId: string, options: { limit?: number } = {}): Promise<Notification[]> {
    // Map iteration is insertion order: reversing it breaks timestamp ties newest-first.
    return [...this.notifications.values()]
      .reverse()
      .filter((notification) => notification.ownerId === ownerId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, options.limit ?? Number.POSITIVE_INFINITY)
      .map(clone);
  }

  async listUnreadNotifications(ownerId: string): Promise<Notification[]> {
    return (await this.listNotifications(ownerId)).filter((notification) => !notification.readAt);
  }

  async countUnreadNotifications(ownerId: string): Promise<number> {
    return [...this.notifications.values()].filter((notification) => notification.ownerId === ownerId && !notification.readAt).length;
  }

  async markNotificationRead(ownerId: string, id: string, readAt: string): Promise<boolean> {
    const stored = this.notifications.get(id);
    if (!stored || stored.ownerId !== ownerId || stored.readAt) return false;
    stored.readAt = readAt;
    this.changed();
    return true;
  }

  async markAllNotificationsRead(ownerId: string, readAt: string): Promise<number> {
    let marked = 0;
    for (const notification of this.notifications.values()) {
      if (notification.ownerId !== ownerId || notification.readAt) continue;
      notification.readAt = readAt;
      marked += 1;
    }
    if (marked > 0) this.changed();
    return marked;
  }

  async appendUsageEvent(event: UsageEvent): Promise<void> {
    this.usageEvents.push(clone(event));
    this.changed();
  }

  async listUsageEvents(ownerId: string, options: { since?: string } = {}): Promise<UsageEvent[]> {
    const { since } = options;
    return this.usageEvents.filter((event) => event.ownerId === ownerId && (since === undefined || event.createdAt >= since)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(clone);
  }

  async appendModelCall(call: ModelCall): Promise<void> {
    this.modelCalls.push(clone(call));
    this.changed();
  }

  async modelSpendSince(since: string, projectId?: string): Promise<number> {
    return this.modelCalls.filter((call) => call.createdAt >= since && (projectId === undefined || call.projectId === projectId)).reduce((total, call) => total + (call.usage.costUsd ?? 0), 0);
  }

  async listModelCalls(options: { ownerId?: string; since?: string } = {}): Promise<ModelCall[]> {
    const { ownerId, since } = options;
    return this.modelCalls
      .filter((call) => (ownerId === undefined || call.ownerId === ownerId) && (since === undefined || call.createdAt >= since))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map(clone);
  }

  async appendBranchEvents(events: BranchEvent[]): Promise<void> {
    const known = new Set(this.branchEvents.map((event) => event.id));
    for (const event of events) {
      if (known.has(event.id) || !this.projects.has(event.projectId)) continue;
      known.add(event.id);
      this.branchEvents.push(clone(event));
    }
    this.changed();
  }

  async listBranchEvents(projectIds: string[], options: { since?: string; limit?: number } = {}): Promise<BranchEvent[]> {
    const { since, limit } = options;
    const ids = new Set(projectIds);
    const events = this.branchEvents
      .filter((event) => ids.has(event.projectId) && (since === undefined || event.at >= since))
      .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    return (limit === undefined ? events : events.slice(-limit)).map(clone);
  }

  async findProjectsByRepository(owner: string, name: string): Promise<Project[]> {
    const matches = [...this.projects.values()].filter(
      (project) => project.repository?.owner.toLowerCase() === owner.toLowerCase() && project.repository?.name.toLowerCase() === name.toLowerCase(),
    );
    return Promise.all(matches.map(async (project) => ({ ...clone(project), team: clone(teamWithLibrary(await this.getOwnerTeam(project.ownerId))) })));
  }

  // ----- push subscriptions ---------------------------------------------------

  async savePushSubscription(subscription: PushSubscriptionRecord): Promise<void> {
    this.pushSubscriptions.set(subscription.endpoint, clone(subscription));
    this.changed();
  }

  async deletePushSubscription(ownerId: string, endpoint: string): Promise<boolean> {
    const stored = this.pushSubscriptions.get(endpoint);
    if (!stored || stored.ownerId !== ownerId) return false;
    this.pushSubscriptions.delete(endpoint);
    this.changed();
    return true;
  }

  async listPushSubscriptions(ownerId: string): Promise<PushSubscriptionRecord[]> {
    return [...this.pushSubscriptions.values()].filter((subscription) => subscription.ownerId === ownerId).map(clone);
  }

  // ----- messaging channels ---------------------------------------------------

  async saveChannelNumber(number: ChannelNumber): Promise<void> {
    this.channelNumbers.set(JSON.stringify([number.channel, number.address]), clone(number));
    this.changed();
  }

  async getChannelNumber(channel: MessagingChannel, address: string): Promise<ChannelNumber | undefined> {
    const stored = this.channelNumbers.get(JSON.stringify([channel, address]));
    return stored ? clone(stored) : undefined;
  }

  async listChannelNumbers(ownerId: string, channel: MessagingChannel): Promise<ChannelNumber[]> {
    return [...this.channelNumbers.values()]
      .filter((number) => number.ownerId === ownerId && number.channel === channel)
      .sort((a, b) => a.verifiedAt.localeCompare(b.verifiedAt))
      .map(clone);
  }

  async listOwnersWithCommunicationNumber(address: string): Promise<string[]> {
    return [...this.ownerTeams.values()]
      .filter((owner) => owner.team.some((seat) => seat.role === "assistant" && seat.communication?.number === address))
      .map((owner) => owner.ownerId);
  }

  async claimChannelDelivery(channel: MessagingChannel, deliveryId: string, at: ISODateTime): Promise<boolean> {
    const key = JSON.stringify([channel, deliveryId]);
    if (this.channelDeliveries.has(key)) return false;
    this.channelDeliveries.set(key, at);
    this.changed();
    return true;
  }

  extensionStorage(): ExtensionStorage {
    return { kind: "memory", collections: this.extensionCollections, changed: () => this.changed() };
  }
}

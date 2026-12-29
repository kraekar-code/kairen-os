import type { Member, MemberStore } from "@/lib/auth/membership";
import type { GitHubIdentity } from "../github/access";
import type { AppConnection } from "@/lib/connector/connections";
import type { SqlClient } from "@/lib/council/sql";
import { CREATE_DESIGN_SYSTEM_TITLE } from "../design-system";
import type { AgencyProfile } from "../domain/agency";
import type { AiConnectionRecord, PlanTask } from "../domain/ai";
import { isTerminal } from "../domain/mission-machine";
import type { Activity, AgentRole, AgentRun, AuditRole, AuditRun, BacklogItem, BacklogJob, BranchEvent, ChannelNumber, CoachRun, Decision, Deliverable, DocumentationJob, Exploration, ExplorationListing, FrictionReview, Idea, IdeaSession, IdeaSessionLaunch, IdeaSessionMessage, IdeaSessionStatus, IdeaStatus, ISODateTime, MessagingChannel, Mission, MissionStatus, MockupScreen, MockupVersion, MockupVersionDraft, ModelCall, Notification, OwnerSettings, OwnerTeam, Project, ProjectProvisioningUpdate, ProjectVisit, PushSubscriptionRecord, Release, UsageEvent } from "../domain/types";
import type { ProjectBrief } from "../project-brief";
import type { Recommendation, RecommendationJob } from "../recommendations";
import type { RunnerProgress } from "../runner-progress";
import type { RunUsage } from "../usage";
import type { ArticleRun } from "../agents/article-effect";

/** What a store answers, whatever keeps the data. */

/**
 * Persistence boundary of the control plane. Three implementations share
 * one contract (store.test.ts): Postgres in production, a JSON file for local
 * development, memory for tests.
 *
 * Projects, missions and releases are updated with optimistic concurrency:
 * the entity passed to `update*` carries the revision it was read at, the
 * store writes it with the next revision only if nobody else did first, and
 * throws `RevisionConflictError` otherwise. Orchestration relies on this to
 * run safely from several serverless invocations at once.
 */

export class RevisionConflictError extends Error {
  constructor(
    readonly entity: "project" | "mission" | "release" | "exploration" | "team" | "agency" | "screen" | (string & {}),
    readonly id: string,
  ) {
    super(`The ${entity} '${id}' was changed by someone else`);
    this.name = "RevisionConflictError";
  }
}

export class DuplicateSlugError extends Error {
  constructor(readonly slug: string) {
    super(`A project with the address '${slug}' already exists`);
    this.name = "DuplicateSlugError";
  }
}

/** An idea launches at most one mission: a second one for the same idea is refused, however its launch was claimed. */
export class DuplicateIdeaMissionError extends Error {
  constructor(readonly ideaId: string) {
    super(`A mission was already launched from the idea '${ideaId}'`);
    this.name = "DuplicateIdeaMissionError";
  }
}

/** A cost recommendation creates at most one mission: a second one for the same recommendation is refused. */
export class DuplicateRecommendationMissionError extends Error {
  constructor(readonly recommendationId: string) {
    super(`A mission was already created from the recommendation '${recommendationId}'`);
    this.name = "DuplicateRecommendationMissionError";
  }
}

/** A project has at most one open "Create the design system" mission: a second one is refused until the first is released or cancelled. */
export class DuplicateDesignSystemMissionError extends Error {
  constructor(readonly projectId: string) {
    super(`An open design system mission already exists in the project '${projectId}'`);
    this.name = "DuplicateDesignSystemMissionError";
  }
}

/** Whether `mission` is the open design system mission that the one-per-project rule counts. */
export function isOpenDesignSystemMission(mission: Pick<Mission, "title" | "status">): boolean {
  return mission.title === CREATE_DESIGN_SYSTEM_TITLE && !isTerminal(mission.status);
}

export interface ListOptions {
  missionId?: string;
  limit?: number;
}

export interface MissionStatusCount {
  projectId: string;
  status: MissionStatus;
  count: number;
}

export interface ProjectCount {
  projectId: string;
  count: number;
}

/** A record of an extension's collection. One with a `projectId` is deleted with that project. */
export type ExtensionRecord = Record<string, unknown> & { projectId?: string };

/**
 * An extension's own storage, on whatever holds the control plane's: its
 * tables, created by its `schemaStatements`, or named collections in memory
 * (in the JSON file too), where it calls `changed` after every write.
 */
export type ExtensionStorage =
  | { kind: "sql"; /** The client, with the schema applied. */ sql(): Promise<SqlClient> }
  | { kind: "memory"; collections: Record<string, ExtensionRecord[]>; changed(): void };

/** An account erased a moment ago (`account-deletion.ts`). */
export interface Erasure {
  ownerId: string;
  at: ISODateTime;
  /** A host may come back at once with the same account: only Veqi's leftovers are swept then. */
  host: boolean;
  veqiAccountId?: string;
}

export interface ControlStore extends MemberStore {
  /**
   * The owner's team. With none saved yet, the first read builds it from the
   * teams their projects kept (`inferOwnerTeam`) and saves it; undefined
   * while no project has a seat to build it from.
   */
  getOwnerTeam(ownerId: string): Promise<OwnerTeam | undefined>;
  /**
   * Optimistic: `team.revision` is the revision it was read at (0 when there
   * was none), and `RevisionConflictError` is thrown when someone else saved
   * first. Returns the stored team with its new revision.
   */
  saveOwnerTeam(team: OwnerTeam): Promise<OwnerTeam>;

  /** The workspace's agency profile; undefined until its first save. */
  getAgencyProfile(workspaceId: string): Promise<AgencyProfile | undefined>;
  /** Optimistic like `saveOwnerTeam`: `RevisionConflictError` ("agency") when someone else saved first. */
  saveAgencyProfile(profile: AgencyProfile): Promise<AgencyProfile>;

  /** When the owner last viewed the project's Overview; undefined before the first visit. */
  getProjectVisit(ownerId: string, projectId: string): Promise<ProjectVisit | undefined>;
  /** Insert or replace, one per owner and project. */
  saveProjectVisit(visit: ProjectVisit): Promise<void>;

  /** The owner's record (their theme); undefined until its first save. */
  getOwnerSettings(ownerId: string): Promise<OwnerSettings | undefined>;
  /** Insert or replace, one per owner. */
  saveOwnerSettings(settings: OwnerSettings): Promise<void>;
  /** The id of the one project open in the owner's sidebar; undefined when none is. Independent of the theme: saving either keeps the other. */
  getExpandedProjectId(ownerId: string): Promise<string | undefined>;
  /** Saves (or, with null, clears) the open sidebar project, without touching the owner's theme. */
  saveExpandedProjectId(ownerId: string, projectId: string | null, updatedAt: ISODateTime): Promise<void>;
  /** When the owner last used Kairen in a visible, focused tab; undefined before the first report. */
  getOwnerLastActiveAt(ownerId: string): Promise<ISODateTime | undefined>;
  /** Records the owner's web activity, without touching their theme or sidebar. */
  saveOwnerLastActiveAt(ownerId: string, at: ISODateTime): Promise<void>;

  /** Stores `project.team` as given; reads return the owner's team instead. */
  createProject(project: Project): Promise<void>;
  /** The project reads below carry the owner's team (`getOwnerTeam`, empty without one) as `team`. */
  getProject(id: string): Promise<Project | undefined>;
  getProjectBySlug(ownerId: string, slug: string): Promise<Project | undefined>;
  listProjects(ownerId: string): Promise<Project[]>;
  /** Returns the stored project with its new revision. Never changes the team: `saveOwnerTeam` does. */
  updateProject(project: Project): Promise<Project>;
  /**
   * Applies a provisioning update atomically, whatever the project's revision:
   * the steps given replace theirs, the URLs given replace theirs, `updatedAt`
   * becomes `at` and the revision goes up by one. Returns the project as read.
   * Throws when the project does not exist.
   */
  updateProjectProvisioning(projectId: string, update: ProjectProvisioningUpdate, at: ISODateTime): Promise<Project>;
  /** Permanent: the project and everything under it (missions, history, runs, activity, decisions, releases, explorations, ideas, runner progress, recommendations, documentation jobs, coach runs). No-op if it does not exist. */
  deleteProject(id: string): Promise<void>;
  /** Next mission number of the project, atomically: 1, 2, 3… */
  allocateMissionNumber(projectId: string): Promise<number>;

  /**
   * Throws `DuplicateIdeaMissionError` when another mission was already launched from `mission.idea`,
   * `DuplicateRecommendationMissionError` when one was already created from `mission.recommendation`,
   * `DuplicateDesignSystemMissionError` when the project already has an open design system mission and `mission` is one too.
   */
  createMission(mission: Mission): Promise<void>;
  getMission(id: string): Promise<Mission | undefined>;
  getMissionByNumber(projectId: string, number: number): Promise<Mission | undefined>;
  /**
   * Permanent, with its decisions, activity, runner progress and
   * recommendation job (its runs stay, for the project's spend): only while
   * the mission is not integrated (merged, ready for release, released), its
   * pull request is not merged and no release holds it (`releaseId`, or a
   * release's `missionIds`), checked in the same step as the delete. False
   * when it is gone or one of those holds.
   */
  deleteMission(id: string): Promise<boolean>;
  /** Ordered by number. */
  listMissions(projectId: string): Promise<Mission[]>;
  /** The project's missions in one of `statuses`, by number: what the scheduled advance works on, without the released history. */
  listMissionsInStatuses(projectId: string, statuses: readonly MissionStatus[]): Promise<Mission[]>;
  /** The missions created from these recommendations (`mission.recommendation`), in whichever project each lives. */
  listMissionsFromRecommendations(recommendationIds: readonly string[]): Promise<Mission[]>;
  /** How many missions each of the given projects has in each status, without reading the missions themselves. */
  countMissionsByStatus(projectIds: readonly string[]): Promise<MissionStatusCount[]>;
  /** Across every owner: the active projects with at least one mission in one of `statuses`, in no particular order. */
  listActiveProjectIdsWithMissionsIn(statuses: readonly MissionStatus[]): Promise<string[]>;
  /**
   * Across every owner: the active projects holding an autopilot watch (an automatic merge whose
   * base-branch CI is not known yet) and not suspended, with at least one mission in one of `statuses`.
   * Filtered in the database so the two-minute merge follow-up reads no project when none waits.
   */
  listWatchedProjectIdsWithMissionsIn(statuses: readonly MissionStatus[]): Promise<string[]>;
  updateMission(mission: Mission): Promise<Mission>;

  /** Insert or replace by id. */
  /** Next exploration number of the project (1, 2, 3…), separate from mission numbers. */
  allocateExplorationNumber(projectId: string): Promise<number>;
  createExploration(exploration: Exploration): Promise<void>;
  getExploration(id: string): Promise<Exploration | undefined>;
  getExplorationByNumber(projectId: string, number: number): Promise<Exploration | undefined>;
  /** Newest first. */
  listExplorations(projectId: string): Promise<Exploration[]>;
  /** The open ones, newest first, light enough to read on every project screen. */
  listOpenExplorations(projectId: string): Promise<ExplorationListing[]>;
  /** How many open explorations not yet turned into a mission each of the given projects has (the Explore tab's counter); projects with none are left out. */
  countOpenExplorations(projectIds: readonly string[]): Promise<ProjectCount[]>;
  /** Every exploration of the given projects, whatever its status, most recently updated first, as a list shows them. */
  listExplorationListings(projectIds: readonly string[]): Promise<ExplorationListing[]>;
  /** Optimistic: throws `RevisionConflictError` when someone else wrote first. */
  updateExploration(exploration: Exploration): Promise<Exploration>;
  /**
   * Permanent, with its analysis's progress: only while the exploration has
   * not become a mission (`status` converted, `mission`, or a mission naming
   * it as its `exploration`) and no idea points back to it, checked in the
   * same step as the delete. False when it is gone or one of those holds.
   */
  deleteExploration(id: string): Promise<boolean>;

  createIdea(idea: Idea): Promise<void>;
  getIdea(id: string): Promise<Idea | undefined>;
  /** Newest first, across the given projects. */
  listIdeas(projectIds: readonly string[]): Promise<Idea[]>;
  /**
   * Replaces the idea only while its stored status is still `expected` (and,
   * when `launch` is given, its launch claim is still that one); returns false
   * when it is gone or someone else changed it first.
   */
  updateIdea(idea: Idea, expected: IdeaStatus, launch?: string): Promise<boolean>;
  /**
   * Atomically takes the right to create the idea's mission: true only when
   * the idea has no mission and no claim younger than `staleBefore`.
   */
  claimIdeaMission(id: string, claim: { id: string; at: string }, staleBefore: string): Promise<boolean>;
  /** Links the mission on the idea and drops the claim, only while `claimId` still holds it. */
  linkIdeaMission(id: string, claimId: string, missionNumber: number, at: string): Promise<boolean>;
  /** Drops the claim `claimId` (the mission could not be created). */
  releaseIdeaMission(id: string, claimId: string): Promise<void>;
  /** Permanent; false if it did not exist. */
  deleteIdea(id: string): Promise<boolean>;

  /** Throws when the id is taken. */
  createIdeaSession(session: IdeaSession): Promise<void>;
  /** Undefined when it does not exist or belongs to another owner. */
  getIdeaSession(ownerId: string, id: string): Promise<IdeaSession | undefined>;
  /** The owner's sessions, most recently updated first. */
  listIdeaSessions(ownerId: string): Promise<IdeaSession[]>;
  /** Appends after the messages already saved, in one step; false when the owner's session does not exist. */
  appendIdeaSessionMessage(ownerId: string, id: string, message: IdeaSessionMessage): Promise<boolean>;
  /** Changes the title and the status (not the messages); false when the owner's session does not exist. */
  updateIdeaSession(ownerId: string, id: string, changes: { title?: string; status?: IdeaSessionStatus }, at: string): Promise<boolean>;
  /** Replaces the session's brief (not its messages); false when the owner's session does not exist. */
  saveIdeaSessionBrief(ownerId: string, id: string, brief: ProjectBrief, at: string): Promise<boolean>;
  /** Replaces the session's project launch progress (not its messages nor brief); false when the owner's session does not exist. */
  saveIdeaSessionLaunch(ownerId: string, id: string, launch: IdeaSessionLaunch, at: string): Promise<boolean>;
  /** Permanent; false when the owner's session did not exist. */
  deleteIdeaSession(ownerId: string, id: string): Promise<boolean>;

  /**
   * Stores a drawing as the next version of its screen in the conversation
   * (`mockupScreenKey`): v1 for a new screen, else the latest version + 1,
   * linked to it through `parentVersionId`. Stored not retained. Two saves at
   * once get distinct numbers.
   */
  saveMockupVersion(draft: MockupVersionDraft): Promise<MockupVersion>;
  /** Undefined when it does not exist or belongs to another owner. */
  getMockupVersion(ownerId: string, id: string): Promise<MockupVersion | undefined>;
  /** The conversation's screens, by first drawing, each with all its versions oldest first. */
  listMockupScreens(ownerId: string, conversationId: string): Promise<MockupScreen[]>;
  /**
   * Retains the version (releasing the screen's previously retained one) or,
   * with `retained` false, releases it if it is the retained one. Applies
   * only when the screen is still at `expectedRevision` (0 before its first
   * retain), else throws `RevisionConflictError`; undefined when the owner
   * has no such version.
   */
  setMockupRetained(ownerId: string, versionId: string, retained: boolean, expectedRevision: number): Promise<MockupScreen | undefined>;

  saveRun(run: AgentRun): Promise<void>;
  /** Newest first. */
  listRuns(projectId: string, options?: ListOptions): Promise<AgentRun[]>;
  /** Every run of the project that recorded usage, whatever its age: what the project's cost adds up. */
  listRunUsage(projectId: string): Promise<RunUsage[]>;
  /** One role's mission runs across the projects, oldest first, each with the owner's articles it was given: what a skill's effect is read from. */
  listArticleRuns(projectIds: readonly string[], role: AgentRole): Promise<ArticleRun[]>;

  appendActivity(activity: Activity): Promise<void>;
  /** Newest first, across the given projects. */
  listActivity(projectIds: readonly string[], options?: ListOptions): Promise<Activity[]>;

  /** Insert or replace by id. */
  saveDecision(decision: Decision): Promise<void>;
  getDecision(id: string): Promise<Decision | undefined>;
  /** Newest first, across the given projects. */
  listDecisions(projectIds: readonly string[], options?: { status?: Decision["status"]; missionId?: string }): Promise<Decision[]>;

  createRelease(release: Release): Promise<void>;
  getRelease(id: string): Promise<Release | undefined>;
  /** Newest first. */
  listReleases(projectId: string): Promise<Release[]>;
  updateRelease(release: Release): Promise<Release>;

  /** The project's deliverables (`deliverables.ts`), by lowest mission number. */
  listDeliverables(projectId: string): Promise<Deliverable[]>;
  /** The project's deliverables become exactly these: the others go, in one step. */
  replaceDeliverables(projectId: string, deliverables: readonly Deliverable[]): Promise<void>;

  /** What Claude Code reported from Kairen's runner on the mission's latest hand-over (`runner-progress.ts`). */
  getRunnerProgress(missionId: string): Promise<RunnerProgress | undefined>;
  /** The mission and its runner progress in one read: what every progress report needs before it folds in. */
  getMissionWithRunnerProgress(missionId: string): Promise<{ mission?: Mission; progress?: RunnerProgress }>;
  /** Insert or replace, one per mission (`progress.missionId`). */
  saveRunnerProgress(progress: RunnerProgress): Promise<void>;
  /** What Claude Code reported from Kairen's runner on the exploration's latest deep analysis. */
  getAnalysisProgress(explorationId: string): Promise<RunnerProgress | undefined>;
  /** The exploration and its analysis's progress in one read: what every progress report needs before it folds in. */
  getExplorationWithAnalysisProgress(explorationId: string): Promise<{ exploration?: Exploration; progress?: RunnerProgress }>;
  /** Insert or replace, one per exploration (`progress.explorationId`), which must exist. */
  saveAnalysisProgress(progress: RunnerProgress): Promise<void>;

  /** Replaces the mission's cost recommendations (recommendations.ts) with these: insert or replace by id, drop the ones no longer found. */
  saveRecommendations(missionId: string, recommendations: readonly Recommendation[]): Promise<void>;
  /** Across the given projects, newest first, then by id. */
  listRecommendations(projectIds: readonly string[], options?: { missionId?: string }): Promise<Recommendation[]>;
  /** The mission's analysis job (recommendations.ts), if one was ever stored. */
  getRecommendationJob(missionId: string): Promise<RecommendationJob | undefined>;
  /** Insert or replace, one per mission. */
  saveRecommendationJob(job: RecommendationJob): Promise<void>;
  /** The project's analysis jobs, whatever their status. */
  listRecommendationJobs(projectId: string): Promise<RecommendationJob[]>;
  /** Across every project: the pending jobs due by `now`, the longest overdue first, at most `limit`. */
  listDueRecommendationJobs(now: string, limit: number): Promise<RecommendationJob[]>;

  /** The release's documentation review job (`DocumentationJob`), if one was ever stored. */
  getDocumentationJob(releaseId: string): Promise<DocumentationJob | undefined>;
  /** Insert or replace, one per release. */
  saveDocumentationJob(job: DocumentationJob): Promise<void>;
  /** The project's documentation jobs, whatever their status, by release id. */
  listDocumentationJobs(projectId: string): Promise<DocumentationJob[]>;
  /** Across every project: the pending jobs due by `now`, the longest overdue first, at most `limit`. */
  listDueDocumentationJobs(now: string, limit: number): Promise<DocumentationJob[]>;

  /** Insert or replace by id. */
  saveBacklogItem(item: BacklogItem): Promise<void>;
  getBacklogItem(id: string): Promise<BacklogItem | undefined>;
  /**
   * Writes a grooming outcome only if the backlog is still as it was read:
   * `expected` lists the existing items being changed (id and `updatedAt` as
   * read), `items` the whole outcome (changed items and new ones). Applied only
   * when each expected item is still active at that `updatedAt` and no new or
   * renamed active title matches another active item's. Otherwise nothing is
   * written and it returns false: a linked or explored item is never overwritten
   * and no active title is duplicated.
   */
  applyBacklogReconciliation(projectId: string, expected: ReadonlyArray<{ id: string; updatedAt: string }>, items: readonly BacklogItem[]): Promise<boolean>;
  /** The project's backlog items, whatever their status, by id. */
  listBacklogItems(projectId: string): Promise<BacklogItem[]>;

  /** Insert or replace by id. A second pending job for a project is refused: start one with `startBacklogJob`. */
  saveBacklogJob(job: BacklogJob): Promise<void>;
  getBacklogJob(id: string): Promise<BacklogJob | undefined>;
  /** The project's backlog jobs, whatever their status, oldest first. */
  listBacklogJobs(projectId: string): Promise<BacklogJob[]>;
  /** Across every project: the pending jobs due by `now`, the longest overdue first, at most `limit`. */
  listDueBacklogJobs(now: string, limit: number): Promise<BacklogJob[]>;
  /**
   * Atomic insert-if-absent per project: stores `job` unless the project
   * already has a pending one, and returns the pending job and whether it is
   * the new one.
   */
  startBacklogJob(job: BacklogJob): Promise<{ job: BacklogJob; created: boolean }>;

  /** Insert or replace by id: a Business Coach run and its actions. */
  saveCoachRun(run: CoachRun): Promise<void>;
  /** The project's Business Coach runs, newest first. */
  listCoachRuns(projectId: string, options?: { limit?: number }): Promise<CoachRun[]>;

  /** Insert or replace by id: a CISO or DPO audit and its outcome. */
  saveAuditRun(run: AuditRun): Promise<void>;
  /** The project's audits, newest first; only the given auditor's with `role`. */
  listAuditRuns(projectId: string, options?: { role?: AuditRole; limit?: number }): Promise<AuditRun[]>;

  /**
   * Stores the `running` marker of an owner's friction review unless the owner
   * already has one whose lease has not expired at `now` (an expired one is
   * dropped first). Atomic; returns whether the marker was stored.
   */
  startFrictionReview(review: FrictionReview, now: string): Promise<boolean>;
  /** Whether the owner has a `running` marker whose lease has not expired at `now`. */
  hasRunningFrictionReview(ownerId: string, now: string): Promise<boolean>;
  /** Insert or replace by id: the marker finished as a stored review. */
  saveFrictionReview(review: FrictionReview): Promise<void>;
  /** Removes a review of the owner (the marker of a run that failed). */
  deleteFrictionReview(ownerId: string, id: string): Promise<void>;
  /** The owner's finished (`done`) friction reviews, newest first. */
  listFrictionReviews(ownerId: string, options?: { limit?: number }): Promise<FrictionReview[]>;

  /**
   * Stores each notification unless its owner already has one for the same
   * `itemKey` (that one is kept as it is). Returns the ones it stored.
   */
  addNotifications(notifications: readonly Notification[]): Promise<Notification[]>;
  /** The owner's notifications, newest first. */
  listNotifications(ownerId: string, options?: { limit?: number }): Promise<Notification[]>;
  /** The owner's unread notifications, newest first: what each advance checks for resolved items, without the read history. */
  listUnreadNotifications(ownerId: string): Promise<Notification[]>;
  countUnreadNotifications(ownerId: string): Promise<number>;
  /** Sets `readAt` on the owner's unread notification; false when it is unknown, theirs no longer, or already read. */
  markNotificationRead(ownerId: string, id: string, readAt: string): Promise<boolean>;
  /** Sets `readAt` on all the owner's unread notifications; returns how many. */
  markAllNotificationsRead(ownerId: string, readAt: string): Promise<number>;

  /** Appends one journal entry; `deleteProject` removes the ones of its project. */
  appendUsageEvent(event: UsageEvent): Promise<void>;
  /** The owner's events created at or after `since` (all when omitted), oldest first. */
  listUsageEvents(ownerId: string, options?: { since?: string }): Promise<UsageEvent[]>;

  /** Appends one model call record; kept when its project is deleted. */
  appendModelCall(call: ModelCall): Promise<void>;
  /** The calls created at or after `since` (all when omitted), of one owner when `ownerId` is set, oldest first. */
  listModelCalls(options?: { ownerId?: string; since?: string }): Promise<ModelCall[]>;
  /** What the model calls made since `since` cost in USD, Kairen's estimate at list prices; only the project's calls when one is given. */
  modelSpendSince(since: string, projectId?: string): Promise<number>;

  /** Appends the events; one whose id is stored already is ignored. `deleteProject` removes a project's. */
  appendBranchEvents(events: BranchEvent[]): Promise<void>;
  /** The projects' events at or after `since` (all when omitted), oldest first; with `limit`, only the latest ones. */
  listBranchEvents(projectIds: string[], options?: { since?: string; limit?: number }): Promise<BranchEvent[]>;
  /** The projects of every owner connected to the repository `owner/name`, compared without case. */
  findProjectsByRepository(owner: string, name: string): Promise<Project[]>;

  /** Stores the subscription; one with the same endpoint is replaced (and becomes the owner's). */
  savePushSubscription(subscription: PushSubscriptionRecord): Promise<void>;
  /** Removes the owner's subscription for the endpoint; false when there was none. */
  deletePushSubscription(ownerId: string, endpoint: string): Promise<boolean>;
  listPushSubscriptions(ownerId: string): Promise<PushSubscriptionRecord[]>;

  /** Stores the verified number; one with the same channel and address is replaced. */
  saveChannelNumber(number: ChannelNumber): Promise<void>;
  /** Undefined when no owner verified the address on that channel. */
  getChannelNumber(channel: MessagingChannel, address: string): Promise<ChannelNumber | undefined>;
  /** The addresses the owner verified on that channel (their linked Telegram accounts), oldest first. */
  listChannelNumbers(ownerId: string, channel: MessagingChannel): Promise<ChannelNumber[]>;
  /** The owners whose Veqi seat has `address` as its Communication number, verified or not. */
  listOwnersWithCommunicationNumber(address: string): Promise<string[]>;
  /** Records a provider's delivery id once: true the first time, false for a repeated delivery. */
  claimChannelDelivery(channel: MessagingChannel, deliveryId: string, at: ISODateTime): Promise<boolean>;

  /** How this deployment reaches its models (`ai-connection.ts`): one record; undefined until its first save. */
  getAiConnection(): Promise<AiConnectionRecord | undefined>;
  saveAiConnection(record: AiConnectionRecord): Promise<void>;
  /** Each account's own, when accounts are separate (`ai-connections.ts`). */
  listAccountAiConnections(): Promise<{ ownerId: string; record: AiConnectionRecord }[]>;
  getAccountAiConnection(ownerId: string): Promise<AiConnectionRecord | undefined>;
  saveAccountAiConnection(ownerId: string, record: AiConnectionRecord): Promise<void>;

  /** The apps people connected to their account, such as Claude (`lib/connector/connections.ts`). */
  createAppConnection(connection: AppConnection): Promise<boolean>;
  getAppConnection(id: string): Promise<AppConnection | undefined>;
  listAppConnections(ownerId: string): Promise<AppConnection[]>;
  updateAppConnection(connection: AppConnection, refreshHash: string): Promise<boolean>;
  deleteAppConnection(ownerId: string, id: string): Promise<boolean>;

  /** Who the account's owner is on GitHub (`github/access.ts`). */
  getGitHubIdentity(ownerId: string): Promise<GitHubIdentity | undefined>;
  saveGitHubIdentity(ownerId: string, identity: GitHubIdentity): Promise<void>;

  /**
   * Erases an account: its projects with everything under them, and every
   * record that names its owner. Its invitation is not one: `removeMember`.
   */
  deleteOwner(ownerId: string): Promise<void>;
  /** Notes that an account is being, or was, erased, for the sweep that comes back for what was written meanwhile. Again: the date moves, Veqi's account is kept when none is given. */
  saveErasure(erasure: Erasure): Promise<void>;
  listErasures(): Promise<Erasure[]>;
  deleteErasure(ownerId: string): Promise<void>;

  /** Stores the task unless its scope already has one; returns the scope's task and whether it is the new one. Atomic. */
  openPlanTask(task: PlanTask): Promise<{ task: PlanTask; created: boolean }>;
  getPlanTask(id: string): Promise<PlanTask | undefined>;
  getPlanTaskByScope(scope: string): Promise<PlanTask | undefined>;
  /** Optimistic: throws `RevisionConflictError` ("plan task") when someone else wrote first, or the task is closed. */
  updatePlanTask(task: PlanTask): Promise<PlanTask>;
  /** Closes the task; false when someone else already had. */
  deletePlanTask(id: string): Promise<boolean>;
  /** Every open task, oldest first; only the owner's when one is given. */
  listPlanTasks(ownerId?: string): Promise<PlanTask[]>;

  /** Where the extensions (`src/extensions/`) keep their own records: this store never reads them. */
  extensionStorage(): ExtensionStorage;
}

/** Which version of a screen is retained, and the revision `setMockupRetained` checks. */
export interface MockupScreenState {
  ownerId: string;
  conversationId: string;
  screenKey: string;
  revision: number;
  retainedVersionId?: string;
}

export function mockupScreenStateKey(screen: Pick<MockupScreenState, "ownerId" | "conversationId" | "screenKey">): string {
  return JSON.stringify([screen.ownerId, screen.conversationId, screen.screenKey]);
}

/** A conversation's versions (any order) grouped into screens by first drawing, each oldest first, `retained` set from the screens' states. */
export function groupMockupScreens(versions: readonly MockupVersion[], states: readonly Pick<MockupScreenState, "screenKey" | "revision" | "retainedVersionId">[]): MockupScreen[] {
  const sorted = [...versions].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.version - b.version);
  const screens = new Map<string, MockupScreen>();
  for (const version of sorted) {
    let screen = screens.get(version.screenKey);
    if (!screen) {
      const state = states.find((candidate) => candidate.screenKey === version.screenKey);
      screen = { screenKey: version.screenKey, screen: version.screen, revision: state?.revision ?? 0, ...(state?.retainedVersionId ? { retainedVersionId: state.retainedVersionId } : {}), versions: [] };
      screens.set(version.screenKey, screen);
    }
    screen.versions.push({ ...version, retained: version.id === screen.retainedVersionId });
  }
  for (const screen of screens.values()) {
    screen.versions.sort((a, b) => a.version - b.version);
    screen.screen = screen.versions.at(-1)!.screen;
  }
  return [...screens.values()];
}

export interface Snapshot {
  ownerTeams: OwnerTeam[];
  agencyProfiles?: AgencyProfile[];
  projectVisits: ProjectVisit[];
  ownerSettings?: OwnerSettings[];
  expandedProjects?: Array<{ ownerId: string; projectId: string }>;
  projects: Project[];
  missionSeq: Record<string, number>;
  missions: Mission[];
  runs: AgentRun[];
  activities: Activity[];
  decisions: Decision[];
  releases: Release[];
  runnerProgress: RunnerProgress[];
  analysisProgress: RunnerProgress[];
  explorationSeq: Record<string, number>;
  explorations: Exploration[];
  ideas: Idea[];
  ideaSessions?: IdeaSession[];
  mockupVersions?: MockupVersion[];
  mockupScreens?: MockupScreenState[];
  recommendations: Recommendation[];
  recommendationJobs: RecommendationJob[];
  documentationJobs: DocumentationJob[];
  backlogItems: BacklogItem[];
  backlogJobs: BacklogJob[];
  coachRuns: CoachRun[];
  auditRuns?: AuditRun[];
  frictionReviews?: FrictionReview[];
  deliverables?: Deliverable[];
  notifications: Notification[];
  pushSubscriptions: PushSubscriptionRecord[];
  channelNumbers?: ChannelNumber[];
  /** `[key, receivedAt]` pairs. */
  channelDeliveries?: [string, ISODateTime][];
  usageEvents: UsageEvent[];
  modelCalls?: ModelCall[];
  branchEvents?: BranchEvent[];
  aiConnections?: AiConnectionRecord[];
  accountAiConnections?: { ownerId: string; record: AiConnectionRecord }[];
  members?: Member[];
  erasures?: Erasure[];
  githubIdentities?: { ownerId: string; identity: GitHubIdentity }[];
  appConnections?: AppConnection[];
  planTasks?: PlanTask[];
}

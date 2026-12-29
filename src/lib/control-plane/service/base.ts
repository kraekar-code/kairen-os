import type { AccountLimits } from "@/lib/account-limits";
import type { RepositoryAccess } from "../github/access";
import { randomUUID } from "node:crypto";
import { deleteAttachments as deleteAttachmentsFromBlob } from "@/lib/attachments/blob";
import type { CouncilLogger } from "@/lib/council/logger";
import { errorMessage } from "@/lib/error-message";
import { GITHUB_SETUP_HINT } from "../agents/catalog";
import type { AgentRuntime } from "../agents/runtime";
import type { ProactiveSenders } from "../channels/escalation";
import type { TelegramNotificationSender } from "../channels/telegram-notifications";
import type { CustomersConnections } from "../customers/client";
import { CustomersDesk } from "../customers/desk";
import type { AgentRole, Decision, Mission, MissionStatus, Project } from "../domain/types";
import { type DevelopmentObservation, observeDevelopment } from "../github/observe";
import type { GitHubPort } from "../github/port";
import type { RepositoryCreator } from "../github/repository-creation";
import type { Orchestrator } from "../orchestrator";
import type { ProvisioningClients } from "../provisioning";
import type { PushSender } from "../push";
import { foldProgress, parseProgressBatch, PROGRESS_WINDOW_MS, ProgressBatchError, progressTokenMatches } from "../runner-progress";
import type { ControlStore } from "../store/store";
import { NotFoundError, PLAN_COMMANDS, type PlanCommand } from "./shared";

/** The Mission screen refreshes every 20 seconds while an agent works; GitHub is read at most this often per hand-over. */
const OBSERVATION_TTL_MS = 15_000;

/**
 * Missions some agent or Kairen itself can move on without a person: what the
 * scheduled advance looks for. Blocked missions wait on a person, and releases
 * wait on their approval.
 */
export const IN_FLIGHT_STATUSES: readonly MissionStatus[] = ["inbox", "refining", "ready", "in_progress", "testing", "review", "ready_to_merge", "merged"];

/** The service's stores and desks, and the checks that a project belongs to its owner. */
export abstract class ServiceBase {
  // Defined further down the chain.
  protected abstract resumeCommand(name: PlanCommand, args: (string | number | null)[]): Promise<void>;
  abstract advance(projectId: string, options?: { forceSync?: boolean }): Promise<void>;

  protected readonly now: () => string;
  protected readonly newId: () => string;
  protected readonly logger?: CouncilLogger;
  protected readonly push?: { sender: PushSender; publicKey: string };
  protected readonly proactive?: { senders: ProactiveSenders; baseUrl?: string };
  protected readonly telegram?: { sender: TelegramNotificationSender; baseUrl?: string };
  protected readonly deleteAttachments: (urls: readonly string[]) => Promise<void>;
  protected readonly repositoryCreator?: RepositoryCreator;
  /** Set when accounts are separate: which repositories each may work on. */
  protected readonly repositoryAccess?: RepositoryAccess;
  /** Set when accounts are separate: what each may use. */
  protected readonly limits?: AccountLimits;
  protected readonly provisioning?: ProvisioningClients;
  /** The applications' customers routes (KAIREN_CUSTOMERS_TOKENS and each project's URL). */
  readonly customers: CustomersDesk;
  private readonly observations = new Map<string, { at: number; value: Promise<DevelopmentObservation | undefined> }>();
  /** When each project's last heartbeat started on this instance. */
  protected readonly heartbeats = new Map<string, number>();
  /** When the scheduled advance last started each project on this instance. */
  private readonly scheduledAdvances = new Map<string, number>();

  constructor(
    readonly store: ControlStore,
    readonly orchestrator: Orchestrator,
    readonly agents: AgentRuntime,
    options: {
      now?: () => Date;
      newId?: () => string;
      logger?: CouncilLogger;
      deleteAttachments?: (urls: readonly string[]) => Promise<void>;
      /** Browser push for new notifications; absent without VAPID configuration. */
      push?: { sender: PushSender; publicKey: string };
      /** Proactive messages on WhatsApp and SMS (`channels/escalation.ts`); absent while the `ren-multi-channel` flag is off. */
      proactive?: { senders: ProactiveSenders; baseUrl?: string };
      /** Notifications on Telegram (`channels/telegram-notifications.ts`), from Veqi's bot; absent while the `ren-multi-channel` flag is off or without a bot. */
      telegram?: { sender: TelegramNotificationSender; baseUrl?: string };
      /** Creates a project's repository on GitHub; absent without GitHub access. */
      repositoryCreator?: RepositoryCreator;
      /** Which repositories each account may work on, when accounts are separate (`github/access.ts`). */
      repositoryAccess?: RepositoryAccess;
      /** What each account may use, when accounts are separate (`account-limits.ts`). */
      limits?: AccountLimits;
      /** Vercel and Neon, for provisioning a project's hosting; absent without KAIREN_VERCEL_TOKEN. */
      provisioning?: ProvisioningClients;
      /** The applications' customers tokens, from KAIREN_CUSTOMERS_TOKENS; `problem` when it is set but unusable. */
      customers?: { connections?: CustomersConnections; problem?: string };
    } = {},
  ) {
    this.push = options.push;
    this.proactive = options.proactive;
    this.telegram = options.telegram;
    this.repositoryCreator = options.repositoryCreator;
    this.repositoryAccess = options.repositoryAccess;
    this.limits = options.limits;
    this.provisioning = options.provisioning;
    this.now = () => (options.now ?? (() => new Date()))().toISOString();
    const newId = options.newId ?? randomUUID;
    this.newId = () => this.orchestrator.plan.stableId() ?? newId();
    this.orchestrator.plan.on("command", (name, ...args) => (Object.hasOwn(PLAN_COMMANDS, String(name)) ? this.resumeCommand(name as PlanCommand, args) : Promise.resolve()));
    this.logger = options.logger;
    this.deleteAttachments = options.deleteAttachments ?? deleteAttachmentsFromBlob;
    this.customers = new CustomersDesk({ connections: options.customers?.connections, problem: options.customers?.problem, logger: options.logger });
  }

  async project(ownerId: string, slug: string): Promise<Project> {
    const project = await this.store.getProjectBySlug(ownerId, slug);
    if (!project) throw new NotFoundError("Project not found");
    return project;
  }

  /**
   * Read access to the owner's project repository, on its default branch, for Veqi's repository
   * tools; none when the project has no repository or Kairen has no GitHub access to it.
   */
  async repositoryReader(ownerId: string, slug: string): Promise<{ github: GitHubPort; branch: string; repository: string } | undefined> {
    const project = await this.project(ownerId, slug);
    const github = project.repository ? this.orchestrator.github(project) : undefined;
    if (!project.repository || !github) return undefined;
    return { github, branch: project.repository.defaultBranch, repository: `${project.repository.owner}/${project.repository.name}` };
  }

  protected async ownedDecision(ownerId: string, decisionId: string): Promise<{ decision: Decision; project: Project }> {
    const decision = await this.store.getDecision(decisionId);
    const project = decision ? await this.store.getProject(decision.projectId) : undefined;
    if (!decision || !project || project.ownerId !== ownerId) throw new NotFoundError("Decision not found");
    return { decision, project };
  }

  protected async ownedMission(ownerId: string, slug: string, number: number): Promise<{ project: Project; mission: Mission }> {
    const project = await this.project(ownerId, slug);
    const mission = Number.isInteger(number) ? await this.store.getMissionByNumber(project.id, number) : undefined;
    if (!mission) throw new NotFoundError("Mission not found");
    return { project, mission };
  }

  githubStatus(project: Project): { connected: boolean; reason?: string } {
    if (!project.repository) return { connected: false, reason: "No repository connected — agents work in simulation" };
    if (!this.agents.environment.githubAccess) return { connected: false, reason: GITHUB_SETUP_HINT };
    return { connected: true };
  }

  /**
   * While development is handed to an agent on GitHub and its pull request
   * has not arrived, what GitHub shows of its work. Cached briefly: every
   * open Mission screen refreshes on its own.
   */
  protected async observeDevelopment(project: Project, mission: Mission, agentLabel: string): Promise<DevelopmentObservation | undefined> {
    const waiting = mission.status === "in_progress" || (mission.status === "blocked" && mission.blocker?.resumeStatus === "in_progress");
    if (!waiting || mission.dispatch?.mode !== "external") return undefined;
    const github = this.orchestrator.github(project);
    if (!github) return undefined;
    const key = `${mission.id}:${mission.dispatch.round}:${mission.dispatch.at}`;
    const nowMs = Date.parse(this.now());
    const cached = this.observations.get(key);
    if (cached && nowMs - cached.at < OBSERVATION_TTL_MS) return cached.value;
    for (const [other, entry] of this.observations) if (nowMs - entry.at >= OBSERVATION_TTL_MS) this.observations.delete(other);
    const value = observeDevelopment(github, mission, { agentLabel, now: new Date(nowMs), runner: this.orchestrator.runnerGitHub(mission) }).catch(() => undefined);
    this.observations.set(key, { at: nowMs, value });
    return value;
  }

  /**
   * A batch of Claude Code's progress, posted by Kairen's runner while it
   * works (`POST /api/runner/progress`). Not an owner's request: the runner
   * proves the hand-over with the token Kairen made for it. `gone` tells the
   * runner to stop reporting: the mission moved on to another hand-over, or
   * this one is older than any run lasts.
   */
  async recordRunnerProgress(token: string | undefined, body: unknown): Promise<"accepted" | "invalid" | "unauthorized" | "gone"> {
    let batch;
    try {
      batch = parseProgressBatch(body);
    } catch (error) {
      if (error instanceof ProgressBatchError) return "invalid";
      throw error;
    }
    // An exploration's deep analysis reports the same way, to its exploration.
    if (batch.explorationId) return this.orchestrator.explorations.recordAnalysisProgress(token, batch);
    if (!batch.missionId) return "invalid";
    // One read for both: the runner reports every half minute for as long as it works.
    const { mission, progress } = await this.store.getMissionWithRunnerProgress(batch.missionId);
    const dispatch = mission?.dispatch;
    if (!mission || !dispatch?.runner?.progressTokenHash || dispatch.runner.dispatchId !== batch.dispatchId) return "gone";
    if (!token || !progressTokenMatches(token, dispatch.runner.progressTokenHash)) return "unauthorized";
    const now = this.now();
    if (Date.parse(now) - Date.parse(dispatch.at) > PROGRESS_WINDOW_MS) return "gone";
    await this.store.saveRunnerProgress(foldProgress(progress, batch, now));
    return "accepted";
  }

  /**
   * Kairen's runner says a hand-over's run is over, delivered or failed
   * (`POST /api/runner/done`, scripts/runner/notify.sh): the same proof as a
   * progress report. Returns the project to sync and advance at once, so the
   * mission moves on without anyone opening it; the caller runs it after
   * answering. `gone` for a hand-over the mission has moved on from.
   */
  async recordRunnerDone(token: string | undefined, body: unknown): Promise<{ outcome: "accepted" | "invalid" | "unauthorized" | "gone"; projectId?: string }> {
    const raw = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const missionId = typeof raw.mission_id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(raw.mission_id) ? raw.mission_id : undefined;
    const dispatchId = typeof raw.dispatch_id === "string" && /^[A-Za-z0-9-]{8,64}$/.test(raw.dispatch_id) ? raw.dispatch_id : undefined;
    if (!missionId || !dispatchId) return { outcome: "invalid" };
    const mission = await this.store.getMission(missionId);
    const dispatch = mission?.dispatch;
    if (!mission || !dispatch?.runner?.progressTokenHash || dispatch.runner.dispatchId !== dispatchId) return { outcome: "gone" };
    if (!token || !progressTokenMatches(token, dispatch.runner.progressTokenHash)) return { outcome: "unauthorized" };
    if (Date.parse(this.now()) - Date.parse(dispatch.at) > PROGRESS_WINDOW_MS) return { outcome: "gone" };
    return { outcome: "accepted", projectId: mission.projectId };
  }

  /**
   * The scheduled advance (`/api/cron/advance`): syncs and advances every
   * active project that has work in flight, one after the other, so missions
   * move while nobody has Kairen open. A project with nothing in flight costs
   * nothing beyond the one query that finds the others, which keeps an idle
   * database idle. Stops starting projects once `budgetMs` is spent (the
   * route's own time limit comes first); the rest go first next time.
   * First, within the same budget, the documentation reviews of approved
   * releases whose background run was lost (`processDueDocumentationJobs`):
   * a released project may have nothing in flight any more.
   */
  async advanceProjectsInFlight(options: { budgetMs?: number } = {}): Promise<{ advanced: number; failed: number; skipped: number }> {
    const budgetMs = options.budgetMs ?? 240_000;
    const startedAt = Date.parse(this.now());
    try {
      const documented = await this.orchestrator.processDueDocumentationJobs(2);
      if (documented > 0) this.logger?.log("info", "control.documentation_jobs_processed", { processed: documented });
    } catch (error) {
      this.logger?.log("error", "control.documentation_jobs_failed", { message: errorMessage(error) });
    }
    try {
      const groomed = await this.orchestrator.processDueBacklogJobs(2);
      if (groomed > 0) this.logger?.log("info", "control.backlog_jobs_processed", { processed: groomed });
    } catch (error) {
      this.logger?.log("error", "control.backlog_jobs_failed", { message: errorMessage(error) });
    }
    try {
      const moved = await this.orchestrator.plan.sweep();
      if (moved > 0) this.logger?.log("info", "control.plan_tasks_processed", { processed: moved });
    } catch (error) {
      this.logger?.log("error", "control.plan_tasks_failed", { message: errorMessage(error) });
    }
    const projectIds = await this.store.listActiveProjectIdsWithMissionsIn(IN_FLIGHT_STATUSES);
    // Oldest advance first: a project cut off by the budget last time goes first now.
    projectIds.sort((a, b) => (this.scheduledAdvances.get(a) ?? 0) - (this.scheduledAdvances.get(b) ?? 0));
    let advanced = 0;
    let failed = 0;
    for (const [index, projectId] of projectIds.entries()) {
      if (Date.parse(this.now()) - startedAt > budgetMs) return { advanced, failed, skipped: projectIds.length - index };
      this.scheduledAdvances.set(projectId, Date.parse(this.now()));
      try {
        await this.advance(projectId);
        advanced += 1;
      } catch (error) {
        failed += 1;
        this.logger?.log("error", "control.scheduled_advance_failed", { projectId, message: errorMessage(error) });
      }
    }
    return { advanced, failed, skipped: 0 };
  }

  /**
   * The follow-up pass after an automatic merge: the next merge waits for the
   * base branch's CI on it (the watch), which the ten-minute advance would
   * only notice on its next run. Called every few minutes, this advances only
   * the projects holding a watch, so the queue moves as soon as that CI is known.
   */
  async advanceProjectsAfterMerge(): Promise<{ advanced: number; failed: number }> {
    const projectIds = await this.store.listWatchedProjectIdsWithMissionsIn(["ready_to_merge"]);
    let advanced = 0;
    let failed = 0;
    for (const projectId of projectIds) {
      const project = await this.store.getProject(projectId);
      if (!project?.autopilot?.watch || project.autopilot.suspended) continue;
      this.scheduledAdvances.set(projectId, Date.parse(this.now()));
      try {
        await this.advance(projectId);
        advanced += 1;
      } catch (error) {
        failed += 1;
        this.logger?.log("error", "control.merge_follow_up_failed", { projectId, message: errorMessage(error) });
      }
    }
    return { advanced, failed };
  }

  /** Work done for Veqi while it answers: on the owner's own API keys, whoever pays for the missions. */
  live<T>(work: () => Promise<T>): Promise<T> {
    return this.orchestrator.plan.live(work);
  }

  /**
   * Something the owner asked for that takes a model. On their Claude plan it
   * stops with `PlanPendingError` until the answer is there, then the same
   * command runs again by itself (`resumeCommand`) and writes its result.
   */
  protected async command<T>(name: PlanCommand, subject: { project: Project; scope: string; role: AgentRole; args: (string | number | undefined)[] }, work: () => Promise<T>): Promise<T> {
    const { project, scope, role, args } = subject;
    const step = await this.orchestrator.plan.step({ scope, ownerId: project.ownerId, projectId: project.id, role, resume: { operation: "command", args: [name, ...args.map((arg) => arg ?? null)] } });
    return step.run(work);
  }
}

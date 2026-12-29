import { randomUUID } from "node:crypto";
import type { AccountLimits } from "@/lib/account-limits";
import type { CouncilLogger } from "@/lib/council/logger";
import { errorMessage } from "@/lib/error-message";
import type { AgentRuntime, ResolvedAgent } from "../agents/runtime";
import { AuditDesk } from "../audits";
import { isBaseRepair, overCostLimit, SELF_HEALING_CAP } from "../autopilot";
import { classifyCiFailures, failureLabel } from "../base-red";
import { BusinessCoachDesk } from "../business-coach";
import type { MissionMarathon } from "../domain/marathon";
import { applyEvent, canApply, type MissionEvent } from "../domain/mission-machine";
import type { Activity, ActivityActor, ActivityTone, AutopilotState, Decision, DecisionKind, DecisionOption, ExplorationMockup, Mission, MissionAttachment, MissionSpec, MissionTrack, MissionType, Project, PullRequestRef, Release, ReleasePlan, RepositoryRef, TokenUsage } from "../domain/types";
import { ExplorationDesk } from "../explorations";
import { FrictionReviewDesk } from "../friction-review";
import { SkillLearningDesk } from "../skill-learning";
import type { GitHubFailedCheck, GitHubPort } from "../github/port";
import type { AnalysisRunner } from "../github/runner";
import { PlanDesk } from "../plan-tasks";
import { generateRecommendations, type Recommendation } from "../recommendations";
import { type ControlStore, RevisionConflictError } from "../store/store";
import { addUsage, EMPTY_USAGE, missionUsage, type ModelCallUsage, pricesFromEnv, type PriceTable, usageOfCall } from "../usage";
import { decisionCard, postToVeqiThread, type VeqiThreadEvent } from "../veqi-thread";
import { baseBranchOf, CI_FEEDBACK, CommandError, type CommandResult, type IntakeResult } from "./shared";

export interface OrchestratorOptions {
  store: ControlStore;
  agents: AgentRuntime;
  /** GitHub access for a project; undefined when its repository is not reachable. */
  github?: (project: Project) => GitHubPort | undefined;
  /** GitHub access to any repository Kairen reaches, for the runner repository of a hand-over to Kairen's runner. */
  githubFor?: (repository: RepositoryRef) => GitHubPort | undefined;
  /** What each account may use, when accounts are separate (`account-limits.ts`). */
  limits?: AccountLimits;
  logger?: CouncilLogger;
  now?: () => Date;
  newId?: () => string;
  /** How long an agent run holds its mission before another invocation may take over. */
  leaseMs?: number;
  /** Minimum time between two GitHub syncs of a project. */
  syncIntervalMs?: number;
  /** Model prices the runs' costs are estimated with; defaults to the built-in and configured ones (usage.ts). */
  prices?: PriceTable;
  /**
   * Runs work the caller must not wait for (the cost analysis of a merged
   * mission). Defaults to a detached promise on the next turn of the event
   * loop, which `idle()` waits for. The work is stored beforehand, so a task
   * that never runs or never finishes is picked up again by the scheduled
   * processor (`processDueRecommendationJobs`) or when the project next
   * advances (`reconcileRecommendations`).
   */
  background?: (task: () => Promise<void>) => void;
  /** The analysis started when a mission merges; defaults to `generateRecommendations` (recommendations.ts). */
  recommend?: (missionId: string) => Promise<unknown>;
  /** Stores an exploration's mockup as a file its mission carries; without it, missions carry no mockup (ExplorationDeskOptions). */
  publishMockup?: (mockup: ExplorationMockup, ownerId: string) => Promise<MissionAttachment>;
  /** Removes files published for a mission that was then not created. */
  discardAttachments?: (urls: readonly string[]) => Promise<void>;
  /** The missions' model calls on the owner's Claude plan (plan-tasks.ts); without it, they go to the APIs. */
  plan?: PlanDesk;
  /** Kairen's runner for the explorations' deep analyses; without it, none runs (ExplorationDeskOptions). */
  analysisRunner?: AnalysisRunner;
  /**
   * The "patch-release-cadence" feature flag (feature-flags.json): releases
   * follow the project's patch cadence and deliverables ship in the same
   * pass. Off: the previous one-release-per-merge rules. Defaults to off.
   */
  patchReleaseCadence?: boolean;
}

/**
 * The developer's instructions when CI fails: which checks failed and what
 * they reported. The agent has no access to CI (Kairen's runner holds no
 * GitHub credential): without them it runs every check again to find out,
 * and a failure the base branch already fixed looks like nothing to fix.
 */
export function ciFeedback(pr: Pick<PullRequestRef, "number" | "behind">, baseBranch: string, failed: readonly GitHubFailedCheck[], baseShared: readonly GitHubFailedCheck[] = []): string[] {
  const behind = pr.behind ? `, which is behind it,` : "";
  // The checks `baseShared` names are listed in the report only: they are no finding of the round.
  const onBase = baseShared.length
    ? ` Already red on ${baseBranch}, not caused by this pull request, do not touch: ${baseShared.map(failureLabel).join("; ")}.`
    : "";
  const findings = [
    `${CI_FEEDBACK}${pr.number}: make every check pass${baseShared.length ? " except the ones already red on the base branch" : ""}. When a failure does not come from this pull request's changes, merge ${baseBranch} into the branch${behind} first: it may be fixed there already.${onBase}`,
  ];
  for (const check of failed) {
    const title = check.title ? `: ${check.title.slice(0, 200)}` : "";
    const errors = check.annotations.length ? ` — ${check.annotations.join("; ")}` : "";
    // A fence longer than any run of backticks in the log, which cannot close it early.
    const fence = "`".repeat(Math.max(3, ...(check.log?.match(/`+/g) ?? []).map((run) => run.length + 1)));
    const log = check.log ? `\nThe end of its log, up to the error:\n${fence}\n${check.log}\n${fence}` : "";
    findings.push(`Check "${check.name}" ${check.conclusion.replace(/_/g, " ")}${title}${errors}${check.url ? ` (${check.url})` : ""}${log}`);
  }
  return findings;
}

function canApplyBlock(mission: Mission): boolean {
  return canApply(mission, "block");
}

/** The orchestrator's stores, clock and agents, and the helpers every step uses. */
export abstract class OrchestratorBase {
  // Defined further down the chain.
  abstract advanceMission(missionId: string, maxSteps?: number): Promise<void>;
  abstract resumeMission(project: Project, missionId: string): Promise<CommandResult>;
  abstract advanceProject(projectId: string, options?: { forceSync?: boolean }): Promise<void>;
  protected abstract runDocumentationJob(release: Pick<Release, "id" | "projectId">): Promise<void>;
  protected abstract runBacklogJob(jobId: string): Promise<void>;
  protected abstract resumeExploration(projectId: string, number: number): Promise<void>;
  abstract submitRequest(project: Project, text: string, actorId: string, attachments?: MissionAttachment[], origin?: {
      title: string;
      type?: MissionType;
      exploration?: { id: string; number: number };
      idea?: { id: string; launch: string };
      recommendation?: { id: string };
      dependsOn?: readonly string[];
      /** Repairs the base branch, which the open missions wait on: never refused for their number. */
      repair?: boolean;
      /** A marathon launched from its brief: it carries its own specification, so the Product Owner is not asked for one. */
      marathon?: { run: MissionMarathon; spec: MissionSpec };
    }, track?: MissionTrack | null): Promise<IntakeResult>;
  protected abstract stopSelfHealingOnCostLimit(project: Project, suspended: NonNullable<AutopilotState["suspended"]>, spentUsd: number, limitUsd: number): Promise<void>;
  protected abstract baseFailures(project: Project, mission: Mission, pr: PullRequestRef): Promise<GitHubFailedCheck[]>;

  /** Conversations with the Explorer before anything is built. */
  readonly explorations: ExplorationDesk;
  /** The Business Coach, run on demand from the project's Coach page. */
  readonly coach: BusinessCoachDesk;
  /** The CISO's and the DPO's audits, run on demand from the project's Backlog page. */
  readonly audits: AuditDesk;
  /** The Product Owner's friction review, run on demand from the /friction page. */
  readonly friction: FrictionReviewDesk;
  /** The skills suggested for the Developer from what QA and review keep sending back. */
  readonly learning: SkillLearningDesk;
  protected readonly store: ControlStore;
  protected readonly agents: AgentRuntime;
  private readonly githubFactory?: (project: Project) => GitHubPort | undefined;
  private readonly githubForRepository?: (repository: RepositoryRef) => GitHubPort | undefined;
  private readonly logger?: CouncilLogger;
  protected readonly clock: () => Date;
  protected readonly newId: () => string;
  protected readonly leaseMs: number;
  readonly plan: PlanDesk;
  protected readonly syncIntervalMs: number;
  protected readonly prices: PriceTable;
  protected readonly background: (task: () => Promise<void>) => void;
  protected readonly recommend: (missionId: string) => Promise<unknown>;
  protected readonly patchReleaseCadence: boolean;
  protected readonly limits?: AccountLimits;
  /** Kairen's runner, for QA and Code Review on Claude Code as for the deep analyses. */
  protected readonly analysisRunner?: AnalysisRunner;
  private readonly pending = new Set<Promise<void>>();
  /** Missions whose analysis runs in this process right now: the background run and reconciliation never run it twice at once. */
  protected readonly analyzing = new Set<string>();
  /** Releases whose documentation review runs in this process right now, likewise. */
  protected readonly documenting = new Set<string>();
  /** Backlog jobs that run in this process right now, likewise. */
  protected readonly grooming = new Set<string>();
  /** What runs, in the background, once a release is published (an extension's work). */
  protected readonly releaseListeners: Array<(projectId: string, releaseId: string) => Promise<unknown>> = [];

  constructor(options: OrchestratorOptions) {
    this.analysisRunner = options.analysisRunner;
    this.store = options.store;
    this.agents = options.agents;
    this.githubFactory = options.github;
    this.githubForRepository = options.githubFor;
    this.logger = options.logger;
    this.clock = options.now ?? (() => new Date());
    const newId = options.newId ?? randomUUID;
    this.newId = () => this.plan.stableId() ?? newId();
    this.leaseMs = options.leaseMs ?? 10 * 60_000;
    this.plan = options.plan ?? new PlanDesk({ store: this.store, mode: () => "api", now: this.clock, newId });
    this.plan.on("mission", (missionId) => this.advanceMission(String(missionId)));
    this.plan.on("description", async (projectId, missionId) => {
      const project = await this.store.getProject(String(projectId));
      if (project) await this.resumeMission(project, String(missionId));
    });
    this.plan.on("project", (projectId) => this.advanceProject(String(projectId)));
    this.plan.on("documentation", (releaseId, projectId) => this.runDocumentationJob({ id: String(releaseId), projectId: String(projectId) }));
    this.plan.on("backlog", (jobId) => this.runBacklogJob(String(jobId)));
    this.plan.on("exploration", (projectId, number) => this.resumeExploration(String(projectId), Number(number)));
    this.syncIntervalMs = options.syncIntervalMs ?? 30_000;
    this.prices = options.prices ?? pricesFromEnv();
    this.background = options.background ?? ((task) => this.detach(task));
    this.recommend = options.recommend ?? ((missionId) => this.analyzeMission(missionId));
    this.limits = options.limits;
    this.patchReleaseCadence = options.patchReleaseCadence ?? false;
    this.explorations = new ExplorationDesk({
      store: this.store,
      agents: this.agents,
      github: (project) => this.github(project),
      now: () => this.now(),
      newId: this.newId,
      plan: this.plan,
      prices: this.prices,
      leaseMs: this.leaseMs,
      logger: this.logger,
      publishMockup: options.publishMockup,
      discardAttachments: options.discardAttachments,
      analysisRunner: options.analysisRunner,
      submit: async (project, request, actorId, origin, attachments = [], track) => {
        const result = await this.submitRequest(project, request, actorId, attachments, origin, track);
        if (result.kind !== "mission") throw new CommandError("The request was not taken as a mission");
        return result.mission;
      },
    });
    this.coach = new BusinessCoachDesk({
      store: this.store,
      agents: this.agents,
      github: (project) => this.github(project),
      now: () => this.now(),
      newId: this.newId,
      plan: this.plan,
      prices: this.prices,
      logger: this.logger,
    });
    this.audits = new AuditDesk({
      store: this.store,
      agents: this.agents,
      github: (project) => this.github(project),
      now: () => this.now(),
      newId: this.newId,
      plan: this.plan,
      prices: this.prices,
      logger: this.logger,
    });
    this.learning = new SkillLearningDesk({
      store: this.store,
      agents: this.agents,
      now: () => this.now(),
      newId: this.newId,
      plan: this.plan,
      prices: this.prices,
      logger: this.logger,
    });
    this.friction = new FrictionReviewDesk({
      store: this.store,
      agents: this.agents,
      now: () => this.now(),
      newId: this.newId,
      plan: this.plan,
      prices: this.prices,
      logger: this.logger,
      leaseMs: this.leaseMs,
    });
  }

  /** Runs `listener` in the background after every release `approveRelease` publishes. */
  onReleasePublished(listener: (projectId: string, releaseId: string) => Promise<unknown>): void {
    this.releaseListeners.push(listener);
  }

  protected now(): string {
    return this.clock().toISOString();
  }

  /** When an agent's run started: a step resumed with its plan's answers keeps its first start. */
  protected startedAt(): string {
    return this.plan.startedAt() ?? this.now();
  }

  github(project: Project): GitHubPort | undefined {
    return project.repository ? this.githubFactory?.(project) : undefined;
  }

  /** GitHub access to the runner repository the mission's latest hand-over went to, when it went to Kairen's runner. */
  runnerGitHub(mission: Pick<Mission, "dispatch">): GitHubPort | undefined {
    const runner = mission.dispatch?.runner;
    const [owner, name] = runner?.repository.split("/") ?? [];
    return runner && owner && name ? this.githubForRepository?.({ owner, name, defaultBranch: runner.ref }) : undefined;
  }

  protected async record(project: Pick<Project, "id">, mission: Pick<Mission, "id" | "number"> | undefined, actor: ActivityActor, message: string, tone: ActivityTone, link?: Activity["link"]): Promise<void> {
    const activity: Activity = { id: this.newId(), projectId: project.id, missionId: mission?.id, missionNumber: mission?.number, actor, message, tone, at: this.now(), ...(link ? { link } : {}) };
    await this.store.appendActivity(activity);
  }

  protected log(level: "info" | "warn" | "error", event: string, fields: Record<string, string | number | boolean | undefined>): void {
    this.logger?.log(level, `control.${event}`, fields);
  }

  /** Collects what a run's model calls spend; `usage()` is undefined while none was reported. */
  protected usageMeter(): { onUsage: (call: ModelCallUsage) => void; usage: () => TokenUsage | undefined } {
    let total: TokenUsage | undefined;
    return {
      onUsage: (call) => {
        total = addUsage(total ?? EMPTY_USAGE, usageOfCall(call, this.prices));
      },
      usage: () => total,
    };
  }

  private detach(task: () => Promise<void>): void {
    const running = new Promise<void>((resolve) => setImmediate(resolve))
      .then(task)
      .catch((error: unknown) => this.log("warn", "background_failed", { message: errorMessage(error) }));
    this.pending.add(running);
    void running.finally(() => this.pending.delete(running));
  }

  /** Resolves once the background work started so far, and what it started in turn, has finished. */
  async idle(): Promise<void> {
    while (this.pending.size > 0) await Promise.allSettled([...this.pending]);
  }

  /** Analyzes the mission's cost and timeline and replaces its recommendations (recommendations.ts); safe to run again. */
  async analyzeMission(missionId: string): Promise<Recommendation[]> {
    return generateRecommendations(this.store, missionId, { prices: this.prices, now: () => this.now() });
  }

  /** Veqi's message for a build event, in the idea session the project was launched from; a failure never stops the build. */
  protected async postToVeqiThread(project: Pick<Project, "id" | "ownerId">, event: VeqiThreadEvent): Promise<void> {
    try {
      await postToVeqiThread(this.store, project, event, { now: () => this.clock(), newId: this.newId });
    } catch (error) {
      this.log("warn", "veqi_thread_failed", { projectId: project.id, event: event.kind, message: errorMessage(error) });
    }
  }

  /** A blocker waiting for the owner, in Veqi's thread with its attention card. */
  protected async postBlockerToVeqiThread(project: Project, decision: Decision): Promise<void> {
    const card = decisionCard(project, decision, await this.store.listMissions(project.id), this.now());
    if (card) await this.postToVeqiThread(project, { kind: "blocker", card });
  }

  protected event(mission: Mission, event: MissionEvent): Mission {
    return applyEvent(mission, event, this.now());
  }

  /** Re-reads the mission and applies `mutate` until the write wins, or gives up after a few conflicts. */
  protected async mutateMission(missionId: string, mutate: (current: Mission) => Mission | undefined): Promise<Mission | undefined> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const current = await this.store.getMission(missionId);
      if (!current) return undefined;
      const next = mutate(current);
      if (!next) return current;
      try {
        return await this.store.updateMission(next);
      } catch (error) {
        if (!(error instanceof RevisionConflictError)) throw error;
      }
    }
    return undefined;
  }

  protected newDecision(project: Project, mission: Mission | undefined, kind: DecisionKind, question: string, options: DecisionOption[], extra: Partial<Decision> = {}): Decision {
    return {
      id: this.newId(),
      projectId: project.id,
      missionId: mission?.id,
      kind,
      question,
      options,
      allowFreeText: false,
      status: "open",
      createdAt: this.now(),
      ...extra,
    };
  }

  /** Blocks the mission on a new decision (from its current status, whatever it is now). */
  protected async blockOnDecision(project: Project, missionId: string, decision: Decision, message: string, kind: "decision" | "failure" = "decision"): Promise<void> {
    const saved = await this.mutateMission(missionId, (current) =>
      canApplyBlock(current) ? { ...this.event(current, { type: "block", reason: message, blocker: { kind, message, decisionId: decision.id } }), activeRun: undefined, agentRetry: undefined } : undefined,
    );
    if (!saved || saved.blocker?.decisionId !== decision.id) return;
    await this.store.saveDecision(decision);
    await this.record(project, saved, "kairen", `Mission #${saved.number} needs your decision: ${decision.question}`, "attention");
    await this.postBlockerToVeqiThread(project, decision);
  }

  /** The checks the mission's pull request passed, when a suspension makes them matter: the base repair's. */
  protected async passedChecksForRepair(project: Project, mission: Mission): Promise<string[] | undefined> {
    const suspended = project.autopilot?.suspended;
    const pr = mission.pullRequest;
    if (!suspended || !pr?.headSha || pr.simulated || !isBaseRepair(suspended, mission)) return undefined;
    try {
      return await this.github(project)?.listPassingChecks?.(pr.headSha);
    } catch (error) {
      this.log("warn", "passing_checks_unavailable", { pr: pr.number, message: errorMessage(error) });
      return undefined;
    }
  }

  /**
   * The guardrails self-healing passes before it opens a repair mission or a
   * revert PR for a suspension: at most `SELF_HEALING_CAP` of each, and never
   * once the project's cost limit is exceeded (then the suspension says so).
   */
  protected async selfHealingAllowed(project: Project, kind: "repair" | "revert"): Promise<boolean> {
    const suspended = project.autopilot?.suspended;
    if (!suspended) return true;
    if (suspended.costLimitReached) return false;
    if (((kind === "repair" ? suspended.repairMissionCount : suspended.revertPrCount) ?? 0) >= SELF_HEALING_CAP) return false;
    const limit = project.settings.missionCostLimitUsd;
    if (!limit) return true;
    // What the suspension's change cost: the merged mission that broke the base, and the repairs opened since.
    const missions = (await this.store.listMissions(project.id)).filter((mission) => mission.id === suspended.missionId || (isBaseRepair(suspended, mission) && mission.createdAt >= suspended.since));
    if (!missions.length) return true;
    const runs = await this.store.listRunUsage(project.id);
    const spentUsd = missions.reduce((sum, mission) => sum + (missionUsage(mission, runs.filter((run) => run.missionId === mission.id)).total.costUsd ?? 0), 0);
    const allowance = missions.find((mission) => mission.id === suspended.missionId)?.costAllowanceUsd ?? 0;
    if (!overCostLimit(project, spentUsd, allowance)) return true;
    await this.stopSelfHealingOnCostLimit(project, suspended, spentUsd, limit + allowance);
    return false;
  }

  /** What GitHub says of the checks that failed on the PR's head; none when it cannot tell. */
  protected async failedChecks(project: Project, pr: PullRequestRef): Promise<GitHubFailedCheck[]> {
    const github = this.github(project);
    if (pr.simulated || !pr.headSha || !github?.listFailedChecks) return [];
    try {
      return await github.listFailedChecks(pr.headSha);
    } catch (error) {
      this.log("warn", "failed_checks_unavailable", { pr: pr.number, message: errorMessage(error) });
      return [];
    }
  }

  /** The correction findings for red CI: only the pull request's own failures, the ones the base branch shares listed as already red there. */
  protected async ciFindings(project: Project, mission: Mission, pr: PullRequestRef, failed: readonly GitHubFailedCheck[]): Promise<string[]> {
    const { shared, specific } = classifyCiFailures(failed, await this.baseFailures(project, mission, pr));
    return ciFeedback(pr, baseBranchOf(project, mission), specific, shared);
  }

  /** The project's Coordinator when it is a real (model or simulated) agent; undefined in rules-only mode. */
  protected activeCoordinator(project: Project): ResolvedAgent | undefined {
    const resolution = this.agents.resolve(project, "coordinator");
    return resolution.ok && resolution.provider.coordinate ? resolution : undefined;
  }

  /** A release plan counts only while the agent that wrote it is still the Coordinator. */
  protected planIsCurrent(project: Project, plan: ReleasePlan | undefined): boolean {
    return Boolean(plan && this.activeCoordinator(project)?.agent.id === plan.agentId);
  }

  protected async mutateProject(projectId: string, mutate: (current: Project) => Project | undefined): Promise<Project | undefined> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = await this.store.getProject(projectId);
      if (!current) return undefined;
      const next = mutate(current);
      if (!next) return current;
      try {
        return await this.store.updateProject(next);
      } catch (error) {
        if (!(error instanceof RevisionConflictError)) throw error;
      }
    }
    return undefined;
  }
}

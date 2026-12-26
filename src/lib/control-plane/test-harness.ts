import type { RepositoryCreator } from "./github/repository-creation";
import type { ProvisioningClients } from "./provisioning";
import type { CouncilLogger } from "@/lib/council/logger";
import type { ModelOption } from "./agents/catalog";
import type { AgentProvider } from "./agents/contracts";
import { createGitHubCodingAgent } from "./agents/github-coding-agent";
import { AgentRuntime } from "./agents/runtime";
import { createRulesProvider, createSimulationProvider } from "./agents/simulation";
import type { AgentProviderId, AgentRole, ExplorationMockup, MissionAttachment, Project, TeamAssignment } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import { ANALYSIS_WORKFLOW, RUNNER_REF, RUNNER_WORKFLOW, type RunnerLimits } from "./github/runner";
import { Orchestrator } from "./orchestrator";
import type { PlanDesk } from "./plan-tasks";
import type { PushSender } from "./push";
import type { ProactiveSenders } from "./channels/escalation";
import type { TelegramNotificationSender } from "./channels/telegram-notifications";
import { ControlService, type ProjectInput } from "./service";
import { MemoryControlStore, type ControlStore } from "./store/store";

/** The whole control plane in memory, for end-to-end tests. Only test files import this module. */

export const OWNER = "google_owner";

export function simulationTeam(overrides: Partial<Record<AgentRole, string>> = {}): TeamAssignment[] {
  const roles: AgentRole[] = ["coordinator", "product_owner", "product_design", "developer", "qa", "code_review", "merge", "release_manager", "explorer"];
  const rules: AgentRole[] = ["coordinator", "merge", "release_manager"];
  return roles.map((role) => ({ role, agentId: overrides[role] ?? (rules.includes(role) ? "kairen" : "simulation") }));
}

export interface Harness {
  store: MemoryControlStore;
  agents: AgentRuntime;
  orchestrator: Orchestrator;
  service: ControlService;
  github?: FakeGitHub;
  /** Saves `team` as the owner's team first. */
  createProject(input?: Partial<ProjectInput>, team?: TeamAssignment[]): Promise<Project>;
  /** Submit a request and advance the project until it settles. */
  request(project: Project, text: string): Promise<number>;
  settle(project: Project): Promise<void>;
}

export interface HarnessOptions {
  github?: FakeGitHub;
  /** Kairen's runner repository: Claude Code then works through the runner (its kairen-developer.yml on main). */
  runner?: FakeGitHub;
  /** Where the runner reports Claude Code's progress: its dispatches then carry a token. */
  progressUrl?: string;
  /** Where the runner fetches a deep analysis's task and posts its report: with `runner`, the explorations' analyses run (its kairen-analysis.yml on main). */
  analysisUrl?: string;
  /** How many runs the runner takes at once (`runnerLimitsFromEnv`), its developer and analysis runs counted together. */
  runnerLimits?: Omit<RunnerLimits, "workflows">;
  /** The missions' model calls on the owner's Claude plan (plan-tasks.ts). */
  plan?: PlanDesk;
  models?: ModelOption[];
  providers?: Partial<Record<AgentProviderId, AgentProvider>>;
  simulationDelayMs?: number;
  leaseMs?: number;
  /** Kairen's clock, for tests that let time pass. */
  now?: () => Date;
  /** Creates repositories on GitHub for projects that ask for it (`ProjectInput.createRepository`). */
  repositoryCreator?: RepositoryCreator;
  /** Vercel and Neon clients (fakes in tests) for provisioning a project's hosting. */
  provisioning?: ProvisioningClients;
  /** Overrides the Vercel Blob cleanup `deleteProject` runs, so tests can assert on it without a real store. */
  deleteAttachments?: (urls: readonly string[]) => Promise<void>;
  /** Stores an exploration's mockup for its mission; without it, missions carry no mockup (as without a Blob store). */
  publishMockup?: (mockup: ExplorationMockup) => Promise<MissionAttachment>;
  /** Removes files published for a mission that was then not created. */
  discardAttachments?: (urls: readonly string[]) => Promise<void>;
  /** Turns the "patch-release-cadence" feature flag on (OrchestratorOptions). */
  patchReleaseCadence?: boolean;
  /** What the orchestrator (and the Explorer's desk) logs. */
  logger?: CouncilLogger;
  /** Replaces the cost analysis a merge starts in the background. */
  recommend?: (missionId: string) => Promise<unknown>;
  /** Replaces how that analysis is started in the background (dropping it plays the process ending first). */
  background?: (task: () => Promise<void>) => void;
  /** Browser push for new notifications (a fake sender in tests). */
  push?: { sender: PushSender; publicKey: string };
  /** Proactive WhatsApp and SMS messages (fake senders in tests). */
  proactive?: { senders: ProactiveSenders; baseUrl?: string };
  /** Notifications on Telegram (a fake sender in tests). */
  telegram?: { sender: TelegramNotificationSender; baseUrl?: string };
  /** Runs the control plane on another store (the Postgres store on PGlite). `harness.store` is then that store: use only `ControlStore` methods on it. */
  store?: ControlStore;
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const store = (options.store ?? new MemoryControlStore()) as MemoryControlStore;
  const runner = options.runner;
  const limits = options.runnerLimits && { limits: { workflows: [RUNNER_WORKFLOW, ANALYSIS_WORKFLOW], ...options.runnerLimits } };
  const agents = new AgentRuntime(
    {
      claude_code: createGitHubCodingAgent("@claude", "Claude Code", {
        runner: runner && { config: { repository: runner.repository, workflow: RUNNER_WORKFLOW, ref: RUNNER_REF }, github: runner, progressUrl: options.progressUrl, ...limits },
      }),
      codex: createGitHubCodingAgent("@codex", "Codex"),
      kairen: createRulesProvider(),
      simulation: createSimulationProvider({ delayMs: options.simulationDelayMs ?? 0 }),
      ...options.providers,
    },
    { models: options.models ?? [], plan: options.plan?.active, githubAccess: options.github ? "token" : undefined },
  );
  const orchestrator = new Orchestrator({
    store,
    agents,
    github: () => options.github,
    githubFor: (repository) => (runner && repository.owner === runner.repository.owner && repository.name === runner.repository.name ? runner : undefined),
    syncIntervalMs: 0,
    leaseMs: options.leaseMs,
    now: options.now,
    logger: options.logger,
    recommend: options.recommend,
    background: options.background,
    publishMockup: options.publishMockup,
    discardAttachments: options.discardAttachments,
    patchReleaseCadence: options.patchReleaseCadence,
    plan: options.plan,
    analysisRunner:
      runner && options.analysisUrl
        ? { config: { repository: runner.repository, workflow: ANALYSIS_WORKFLOW, ref: RUNNER_REF }, github: runner, progressUrl: options.progressUrl, analysisUrl: options.analysisUrl, ...limits }
        : undefined,
  });
  const service = new ControlService(store, orchestrator, agents, { now: options.now, logger: options.logger, deleteAttachments: options.deleteAttachments, push: options.push, proactive: options.proactive, telegram: options.telegram, repositoryCreator: options.repositoryCreator, provisioning: options.provisioning });

  const harness: Harness = {
    store,
    agents,
    orchestrator,
    service,
    github: options.github,
    async createProject(input = {}, team = simulationTeam()) {
      // The team is the owner's: every project of the harness runs with the last one given.
      await service.updateTeam(OWNER, team);
      return service.createProject(
        OWNER,
        { name: "Snapnotes", description: "Screenshots to notes", brief: "Snapnotes turns screenshots into searchable notes.", repository: options.github ? "acme/snapnotes" : "", defaultBranch: options.github ? "main" : "", ...input },
      );
    },
    async request(project, text) {
      const { result } = await service.submitRequest(OWNER, project.slug, text);
      if (result.kind !== "mission") throw new Error(`Expected a mission, got: ${result.message}`);
      await harness.settle(project);
      return result.mission.number;
    },
    async settle(project) {
      // Advancing twice lets missions that waited on each other in the first pass move.
      await orchestrator.advanceProject(project.id, { forceSync: true });
      await orchestrator.advanceProject(project.id, { forceSync: true });
    },
  };
  return harness;
}

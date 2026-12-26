import { oldNamesInUse, readRenamed } from "@/lib/env";
import { readFileSync } from "node:fs";
import path from "node:path";
import { attachmentsEnabled, deleteAttachments, publishMockup } from "@/lib/attachments/blob";
import { ConsoleCouncilLogger, type CouncilLogger } from "@/lib/council/logger";
import { createNeonSqlClient } from "@/lib/council/neon-sql";
import { readDeclaredModels } from "@/lib/council/provider-config";
import { createModelGatewayFromEnv, type GatewayAccount, modelAdaptersFromEnv, type ModelGateway, ModelRegistry } from "@/lib/council/providers";
import { deploymentEnvironment, separateAccounts } from "@/lib/accounts";
import type { AiConnection } from "./ai-connection";
import { AiConnections } from "./ai-connections";
import { PlanDesk } from "./plan-tasks";
import type { AgentEnvironment } from "./agents/catalog";
import { createBudgetGuard, modelBudgetsFromEnv } from "./model-budget";
import { modelCallFromRecord } from "./model-calls";
import { pricesFromEnv } from "./usage";
import { createGitHubCodingAgent } from "./agents/github-coding-agent";
import { createLanguageModelProvider, EXPLORER_WEB_SEARCHES } from "./agents/language-model";
import { agentModelRegistry, modelOptions } from "./agents/models";
import { AgentRuntime } from "./agents/runtime";
import { createRulesProvider, createSimulationProvider } from "./agents/simulation";
import type { RepositoryRef } from "./domain/types";
import { FEATURE_FLAGS_FILE } from "./feature-flag-check";
import { prepareClaudeCode, type DeveloperSetupOptions } from "./github/developer-setup";
import { inspectClaudeCode, startSetupCheck } from "./github/setup-check";
import { GitHubAppCredentials, StaticTokenCredentials, type GitHubCredentials } from "./github/credentials";
import { RepositoryAccess } from "./github/access";
import { githubConnectConfig, type GitHubConnectConfig } from "./github/connect";
import { RestGitHubClient } from "./github/rest-client";
import { createRepositoryCreator } from "./github/repository-creation";
import { provisioningClientsFromEnv } from "./provisioning";
import { SERVER_EXTENSIONS } from "@/extensions/server-enabled";
import { customersConnectionsFromEnv } from "./customers/client";
import { ANALYSIS_WORKFLOW, ANSWER_WORKFLOW, type AnswerRunner, RUNNER_REF, RUNNER_WORKFLOW, type AnalysisRunner, type Runner, type RunnerConfig, type RunnerLimits } from "./github/runner";
import { Orchestrator } from "./orchestrator";
import { createWebPushSender, vapidFromEnv } from "./push";
import type { ProactiveSenders } from "./channels/escalation";
import { DEFAULT_TELEGRAM_BOT, TelegramBotProvider, telegramBots } from "./channels/telegram";
import type { TelegramNotificationSender } from "./channels/telegram-notifications";
import { twilioConfig, TwilioSmsSender, TwilioWhatsAppProvider } from "./channels/twilio";
import { twilioVoiceConfig, TwilioVoiceCaller } from "./channels/voice";
import { veqiMultiChannelEnabled } from "@/lib/feature-flags";
import { ControlService, parseRepository } from "./service";
import { PostgresControlStore } from "./store/postgres-store";
import { FileControlStore, MemoryControlStore, type ControlStore } from "./store/store";
import { flagEnabledIn } from "./domain/flag-value";
import { errorMessage } from "@/lib/error-message";

/**
 * Wires the control plane from server-side configuration, once per process
 * (`getControlPlane`). See docs/control-center/configuration.md.
 */

export type ControlStoreKind = "memory" | "file" | "postgres";

export interface ControlPlane {
  store: ControlStore;
  storeKind: ControlStoreKind;
  agents: AgentRuntime;
  gateway: ModelGateway;
  /** Who pays for the missions, and the API keys (Settings, AI connection), of each account. */
  connections: AiConnections;
  /** The deployment's connection: everyone's, unless accounts are separate (accounts.ts). */
  connection: AiConnection;
  /** The missions' model calls on the owner's Claude plan. */
  plan: PlanDesk;
  orchestrator: Orchestrator;
  service: ControlService;
  /** What each extension of this build started, by its id (`ServerExtension.start`). */
  extensions: ReadonlyMap<string, unknown>;
  logger: CouncilLogger;
  /** With separate accounts: which repositories each may work on, and how a person connects their GitHub account. */
  githubAccess?: RepositoryAccess;
  githubConnect?: GitHubConnectConfig;
}

export function controlDatabaseUrl(env: NodeJS.ProcessEnv): string | undefined {
  return readRenamed(env, "KAIREN_DATABASE_URL") || env.DATABASE_URL || env.POSTGRES_URL || undefined;
}

export function resolveControlStoreKind(env: NodeJS.ProcessEnv): ControlStoreKind {
  const explicit = env.KAIREN_STORE?.trim().toLowerCase();
  if (explicit === "memory" || explicit === "file" || explicit === "postgres") return explicit;
  if (explicit) throw new Error(`Unknown KAIREN_STORE '${env.KAIREN_STORE}' (expected file, memory or postgres)`);
  return controlDatabaseUrl(env) ? "postgres" : "file";
}

function createStore(kind: ControlStoreKind, env: NodeJS.ProcessEnv): ControlStore {
  if (kind === "memory") return new MemoryControlStore();
  if (kind === "postgres") {
    const url = controlDatabaseUrl(env);
    if (!url) throw new Error("KAIREN_STORE=postgres requires KAIREN_DATABASE_URL (or DATABASE_URL / POSTGRES_URL)");
    return new PostgresControlStore({ client: createNeonSqlClient(url) });
  }
  return new FileControlStore(path.resolve(env.KAIREN_DATA_DIR || ".kairen", "control.json"));
}

export function githubTokenFromEnv(env: NodeJS.ProcessEnv): string | undefined {
  return env.KAIREN_GITHUB_TOKEN?.trim() || env.GITHUB_TOKEN?.trim() || undefined;
}

/**
 * The GitHub App when it is configured, else a personal access token, else
 * nothing (every project then works in simulation). A half-configured app is
 * an error in the log, never a silent fallback to someone's personal token.
 */
export function githubCredentialsFromEnv(env: NodeJS.ProcessEnv, options: { fetchImpl?: typeof fetch; logger?: CouncilLogger; perRepository?: boolean } = {}): GitHubCredentials | undefined {
  const appId = env.KAIREN_GITHUB_APP_ID?.trim();
  const privateKey = env.KAIREN_GITHUB_APP_PRIVATE_KEY?.trim();
  if (appId || privateKey) {
    if (!appId || !privateKey) {
      options.logger?.log("error", "control.github_app_config", { message: `Set both KAIREN_GITHUB_APP_ID and KAIREN_GITHUB_APP_PRIVATE_KEY (missing ${appId ? "the private key" : "the App ID"})` });
      return undefined;
    }
    try {
      return new GitHubAppCredentials({ appId, privateKey, slug: env.KAIREN_GITHUB_APP_SLUG, fetchImpl: options.fetchImpl, perRepository: options.perRepository });
    } catch (error) {
      options.logger?.log("error", "control.github_app_config", { message: errorMessage(error) });
      return undefined;
    }
  }
  const token = githubTokenFromEnv(env);
  return token ? new StaticTokenCredentials(token) : undefined;
}

/**
 * Kairen's runner (`github/runner.ts`): the repository whose workflow runs
 * Claude Code for every project. `KAIREN_RUNNER_REPOSITORY` names it (`off`
 * keeps the mention mode); else Kairen's own repository, as Vercel names it
 * to every deployment built from GitHub. Undefined without either, or when a
 * value is unusable (logged): Claude Code is then handed missions by mention.
 */
export function runnerFromEnv(env: NodeJS.ProcessEnv, logger?: CouncilLogger): RunnerConfig | undefined {
  const explicit = env.KAIREN_RUNNER_REPOSITORY?.trim();
  if (explicit?.toLowerCase() === "off") return undefined;
  // Vercel builds from GitLab and Bitbucket too; those repositories cannot run the workflow.
  const onGitHub = !env.VERCEL_GIT_PROVIDER || env.VERCEL_GIT_PROVIDER === "github";
  const owner = env.VERCEL_GIT_REPO_OWNER?.trim();
  const slug = env.VERCEL_GIT_REPO_SLUG?.trim();
  const named = explicit || (onGitHub && owner && slug ? `${owner}/${slug}` : undefined);
  if (!named) return undefined;
  const repository = parseRepository(named);
  const workflow = env.KAIREN_RUNNER_WORKFLOW?.trim() || RUNNER_WORKFLOW;
  const ref = (env.KAIREN_RUNNER_REF?.trim() || RUNNER_REF).replace(/^refs\/heads\//, "");
  const problem = !repository
    ? `KAIREN_RUNNER_REPOSITORY '${named}' is not owner/name`
    : !/^[A-Za-z0-9._-]+\.ya?ml$/.test(workflow)
      ? `KAIREN_RUNNER_WORKFLOW '${workflow}' is not a workflow file name (kairen-developer.yml)`
      : !/^[A-Za-z0-9._/-]{1,100}$/.test(ref)
        ? `KAIREN_RUNNER_REF '${ref}' is not a branch name`
        : undefined;
  if (problem || !repository) {
    logger?.log("error", "control.runner_config", { message: `${problem}; Claude Code is handed missions by mention instead` });
    return undefined;
  }
  return { repository: { ...repository, defaultBranch: ref }, workflow, ref };
}

/**
 * How many runs the runner's machines take at once, for every project:
 * `KAIREN_RUNNER_MAX_RUNS` holds new hand-overs in Kairen past that many runs
 * in flight, and `KAIREN_RUNNER_PRIMARY_RUNS` sends the runs past that many on
 * the primary runner (vars.KAIREN_RUNS_ON) to the overflow one
 * (vars.KAIREN_OVERFLOW_RUNS_ON). Undefined without either; a value that is
 * not a whole number from 1 to 1000 is left out (logged).
 */
export function runnerLimitsFromEnv(env: NodeJS.ProcessEnv, workflows: string[], logger?: CouncilLogger): RunnerLimits | undefined {
  const read = (name: "KAIREN_RUNNER_MAX_RUNS" | "KAIREN_RUNNER_PRIMARY_RUNS", consequence: string): number | undefined => {
    const value = env[name]?.trim();
    if (!value) return undefined;
    const runs = /^\d{1,4}$/.test(value) ? Number(value) : Number.NaN;
    if (runs >= 1 && runs <= 1000) return runs;
    logger?.log("error", "control.runner_limits", { message: `${name} '${value}' is not a whole number from 1 to 1000; ${consequence}` });
    return undefined;
  };
  const maxRuns = read("KAIREN_RUNNER_MAX_RUNS", "hand-overs start however many runs are in flight");
  const primaryRuns = read("KAIREN_RUNNER_PRIMARY_RUNS", "every run goes to the primary runner");
  if (!maxRuns && !primaryRuns) return undefined;
  return { workflows, ...(maxRuns ? { maxRuns } : {}), ...(primaryRuns ? { primaryRuns } : {}) };
}

/**
 * `path` on Kairen's public address — `KAIREN_PUBLIC_URL`, else the
 * production domain Vercel names to every deployment — where Kairen's runner
 * reaches Kairen from GitHub's machines, over the internet. Undefined
 * without either, or when the value is not an https URL (logged, saying
 * `without`: what goes missing then).
 */
function publicUrlFromEnv(env: NodeJS.ProcessEnv, path: string, without: string, logger?: CouncilLogger): string | undefined {
  const explicit = env.KAIREN_PUBLIC_URL?.trim();
  const production = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  const base = explicit || (production ? `https://${production}` : undefined);
  if (!base) return undefined;
  try {
    const url = new URL(base);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) throw new Error();
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}${path}`;
  } catch {
    logger?.log("error", "control.public_url", { message: `KAIREN_PUBLIC_URL '${base}' is not an https URL; ${without}` });
    return undefined;
  }
}

/**
 * Veqi's proactive WhatsApp and SMS messages (Mission #362): undefined while
 * the `ren-multi-channel` flag is off, as before it, or without Twilio's
 * configuration. SMS needs TWILIO_SMS_FROM as well; Veqi's calls for a
 * critical event (Mission #363) TWILIO_VOICE_FROM and TWILIO_VOICE_STREAM_URL.
 */
export function proactiveFromEnv(env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch, logger?: CouncilLogger): { senders: ProactiveSenders; baseUrl?: string } | undefined {
  if (!veqiMultiChannelEnabled(env)) return undefined;
  const config = twilioConfig(env);
  if (!config) return undefined;
  const senders: ProactiveSenders = { whatsapp: new TwilioWhatsAppProvider(config, fetchImpl) };
  if (config.smsFrom) senders.sms = new TwilioSmsSender({ ...config, smsFrom: config.smsFrom }, fetchImpl);
  const voice = twilioVoiceConfig(env);
  if (voice?.from) senders.phone = new TwilioVoiceCaller({ ...voice, from: voice.from }, fetchImpl);
  const baseUrl = publicUrlFromEnv(env, "", "proactive messages carry relative links", logger);
  return { senders, ...(baseUrl ? { baseUrl } : {}) };
}

/**
 * Kairen's notifications on Telegram (Mission #477), sent by Veqi's bot
 * (TELEGRAM_BOT_TOKEN): undefined while the `ren-multi-channel` flag is off,
 * since the owner chooses the types in its Communication settings, or
 * without the bot.
 */
export function telegramNotificationsFromEnv(env: NodeJS.ProcessEnv, fetchImpl?: typeof fetch, logger?: CouncilLogger): { sender: TelegramNotificationSender; baseUrl?: string } | undefined {
  if (!veqiMultiChannelEnabled(env)) return undefined;
  const bot = telegramBots(env).find((candidate) => candidate.id === DEFAULT_TELEGRAM_BOT);
  if (!bot) return undefined;
  const baseUrl = publicUrlFromEnv(env, "", "Telegram notifications carry relative links", logger);
  return { sender: new TelegramBotProvider(bot, fetchImpl), ...(baseUrl ? { baseUrl } : {}) };
}

/** A mission's screen on Kairen's public address, for the prompt that hands it to Claude Code; undefined without one. */
export function missionPageUrlFromEnv(env: NodeJS.ProcessEnv, slug: string, number: number): string | undefined {
  return publicUrlFromEnv(env, `/projects/${encodeURIComponent(slug)}/missions/${number}`, "the Claude Code hand-over has no mission link");
}

/** The Idea Lab's Concepts screen on Kairen's public address, for the Monday digest's link. */
export function ideaLabConceptsUrlFromEnv(env: NodeJS.ProcessEnv, logger?: CouncilLogger): string | undefined {
  return publicUrlFromEnv(env, "/idea-lab/concepts", "the Monday digest links to the bare path", logger);
}

/** Where Kairen's runner posts Claude Code's progress: without it, the runner reports nothing while it works. */
export function progressUrlFromEnv(env: NodeJS.ProcessEnv, logger?: CouncilLogger): string | undefined {
  return publicUrlFromEnv(env, "/api/runner/progress", "the runner reports no progress while Claude Code works", logger);
}

/**
 * Kairen's runner for deep analyses: the developer runner's repository and
 * ref, its analysis workflow (`KAIREN_ANALYSIS_WORKFLOW`, else
 * kairen-analysis.yml), and Kairen's public address for the task and the
 * report. Undefined without the runner, without that address (the runner
 * could not report back), or with an unusable workflow name (logged): the
 * Explorer then proposes no analysis.
 */
export function analysisRunnerFromEnv(env: NodeJS.ProcessEnv, runner: Runner, logger?: CouncilLogger): AnalysisRunner | undefined {
  const analysisUrl = publicUrlFromEnv(env, "/api/runner/analysis", "the Explorer runs no deep analysis", logger);
  if (!analysisUrl) return undefined;
  const workflow = env.KAIREN_ANALYSIS_WORKFLOW?.trim() || ANALYSIS_WORKFLOW;
  if (!/^[A-Za-z0-9._-]+\.ya?ml$/.test(workflow)) {
    logger?.log("error", "control.analysis_config", { message: `KAIREN_ANALYSIS_WORKFLOW '${workflow}' is not a workflow file name (kairen-analysis.yml); the Explorer runs no deep analysis` });
    return undefined;
  }
  return { ...runner, config: { ...runner.config, workflow }, analysisUrl };
}

/** Kairen's runner for the Claude plan's answers (plan-tasks.ts): undefined without the runner, or without the public address it answers at. */
export function answerRunnerFromEnv(env: NodeJS.ProcessEnv, runner: Runner, logger?: CouncilLogger): AnswerRunner | undefined {
  const taskUrl = publicUrlFromEnv(env, "/api/runner/task", "the missions cannot run on a Claude plan", logger);
  return taskUrl ? { ...runner, config: { ...runner.config, workflow: ANSWER_WORKFLOW }, taskUrl } : undefined;
}

/**
 * The store, with the AI connection read again (at most every few seconds)
 * before anything else is: every pass reads its project first, so that a mode
 * or a key changed on another instance is known before a model is called.
 */
function withFreshConnection(store: ControlStore, connections: AiConnections): ControlStore {
  const direct = new Set<string | symbol>(["extensionStorage", "getAiConnection", "saveAiConnection", "listAccountAiConnections", "getAccountAiConnection", "saveAccountAiConnection", "ensureSchema"]);
  return new Proxy(store, {
    get(target, name) {
      const value = Reflect.get(target, name, target) as unknown;
      if (typeof value !== "function") return value;
      if (direct.has(name)) return value.bind(target);
      return async (...args: unknown[]) => {
        await connections.refresh();
        return (value as (...args: unknown[]) => unknown).apply(target, args);
      };
    },
  });
}

/**
 * How many web searches the Explorer may run for one answer:
 * `KAIREN_EXPLORER_WEB_SEARCH` is `off` (or 0) to keep it off the web, or a
 * number up to 20; the default otherwise. An unusable value is logged and
 * the default applies.
 */
export function explorerWebSearchesFromEnv(env: NodeJS.ProcessEnv, logger?: CouncilLogger): number {
  const raw = env.KAIREN_EXPLORER_WEB_SEARCH?.trim().toLowerCase();
  if (!raw) return EXPLORER_WEB_SEARCHES;
  if (raw === "off" || raw === "false") return 0;
  const value = Number(raw);
  if (Number.isInteger(value) && value >= 0 && value <= 20) return value;
  logger?.log("error", "control.explorer_web_search_config", { message: `KAIREN_EXPLORER_WEB_SEARCH '${env.KAIREN_EXPLORER_WEB_SEARCH}' is not off or a number of searches from 0 to 20; the Explorer may run ${EXPLORER_WEB_SEARCHES}` });
  return EXPLORER_WEB_SEARCHES;
}

/**
 * Whether `name` is on: the environment override `FEATURE_FLAG_<NAME>` (the
 * name upper-cased, `-` as `_`) when it is `true` or `false`, otherwise
 * the value of its `enabled` in Kairen's own feature-flags.json for the
 * environment Kairen runs in (`runtimeFlagEnvironment`); false when the file
 * is missing or unreadable. The build is told not to follow the path, or it
 * would pack the whole repository with every page; `next.config.ts` names
 * the file instead.
 */
export function featureFlagEnabled(name: string, file = path.join(/*turbopackIgnore: true*/ process.cwd(), FEATURE_FLAGS_FILE), env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const override = env[`FEATURE_FLAG_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`]?.trim().toLowerCase();
  if (override === "true") return true;
  if (override === "false") return false;
  try {
    const flags = JSON.parse(readFileSync(file, "utf8")) as Record<string, { enabled?: unknown } | undefined>;
    return flagEnabledIn(flags[name]?.enabled, env);
  } catch {
    return false;
  }
}

export function createControlPlane(options: { env?: NodeJS.ProcessEnv; store?: ControlStore; fetchImpl?: typeof fetch; logger?: CouncilLogger } = {}): ControlPlane {
  const separate = separateAccounts(options.env ?? process.env);
  const env = deploymentEnvironment(options.env ?? process.env);
  const logger = options.logger ?? new ConsoleCouncilLogger();
  const storeKind = options.store ? "memory" : resolveControlStoreKind(env);
  for (const { old, current } of oldNamesInUse(env)) logger.log("warn", "control.renamed_variable", { message: `${old} is now ${current}: rename it. The old name still works` });
  for (const note of readDeclaredModels(env).notes) logger.log("warn", "control.models_config", { message: note });
  const baseStore = options.store ?? createStore(storeKind, env);
  const connections = new AiConnections(baseStore, env, separate);
  const connection = connections.shared;
  const store = withFreshConnection(baseStore, connections);

  const gateway = createModelGatewayFromEnv({ env, fetchImpl: options.fetchImpl, registry: agentModelRegistry(env) });
  // Every model call, one record per attempt: what it was for, how it was made, what it cost.
  const callPrices = pricesFromEnv(env);
  gateway.recordCall = (record) => store.appendModelCall(modelCallFromRecord(record, callPrices, crypto.randomUUID(), new Date().toISOString()));
  // Monthly ceilings on that cost, when the deployment sets any (model-budget.ts).
  // With separate accounts each person pays their own provider: one's spending must not stop the others.
  if (!separate) gateway.beforeCall = createBudgetGuard({
    budgets: modelBudgetsFromEnv(env, logger),
    spend: (since, projectId) => store.modelSpendSince(since, projectId),
    projectSlug: async (projectId) => (await store.getProject(projectId))?.slug,
    logger,
  });
  const credentials = githubCredentialsFromEnv(env, { fetchImpl: options.fetchImpl, logger, perRepository: separate });
  const githubAccess = separate ? new RepositoryAccess({ store, credentials, fetchImpl: options.fetchImpl }) : undefined;
  const githubConnect = separate ? githubConnectConfig(env) : undefined;
  if (separate && !githubConnect) logger.log("error", "control.github_connect_config", { message: "KAIREN_ACCOUNTS=separate needs KAIREN_GITHUB_APP_CLIENT_ID, KAIREN_GITHUB_APP_CLIENT_SECRET and AUTH_SECRET: without them nobody can connect a repository" });
  const languageModels = createLanguageModelProvider(gateway, { explorerWebSearches: explorerWebSearchesFromEnv(env, logger) });
  const delay = Number.parseInt(env.KAIREN_SIMULATION_DELAY_MS ?? "", 10);
  const githubFor = (repository: RepositoryRef) => (credentials ? new RestGitHubClient(repository, credentials, options.fetchImpl) : undefined);
  // The runner reaches the projects with Kairen's own GitHub access: none, no runner.
  const runner = credentials ? runnerFromEnv(env, logger) : undefined;
  const runnerGitHub = runner && githubFor(runner.repository);
  const progressUrl = runner && runnerGitHub ? progressUrlFromEnv(env, logger) : undefined;
  // The analyses run on the same machines: their runs count against the same limits.
  const limits = runner && runnerGitHub ? runnerLimitsFromEnv(env, [runner.workflow, env.KAIREN_ANALYSIS_WORKFLOW?.trim() || ANALYSIS_WORKFLOW], logger) : undefined;
  const runnerPort: Runner | undefined = runner && runnerGitHub ? { config: runner, github: runnerGitHub, progressUrl, ...(limits ? { limits } : {}) } : undefined;
  // On the owner's Claude plan, no run falls back on a key: set before the analysis and answer runners are copied from it.
  if (runnerPort) runnerPort.billing = () => (connection.mode === "plan" ? "plan" : undefined);
  const analysisRunner = runnerPort ? analysisRunnerFromEnv(env, runnerPort, logger) : undefined;
  const answerRunner = runnerPort ? answerRunnerFromEnv(env, runnerPort, logger) : undefined;
  const plan = new PlanDesk({ store, mode: () => connection.mode, runner: answerRunner, now: () => new Date(), newId: () => crypto.randomUUID(), logger });
  gateway.defer = async (configured, request) => {
    // Who pays is read before every call: a new instance starts without knowing it.
    await connections.refresh();
    return plan.defer(configured, request);
  };

  const github = { githubAccess: credentials?.kind, githubInstallUrl: credentials?.installUrl, ...(separate ? { developerOnly: true } : {}) };
  const agentEnvironment: AgentEnvironment = { models: modelOptions(gateway.registry), ...github };
  // Each account's own models and keys, once accounts are separate: one without a key has none.
  const accounts = new Map<string, GatewayAccount & { environment: AgentEnvironment }>();
  const withoutKey: AgentEnvironment = { models: [], ...github };
  if (separate) gateway.account = (ownerId) => (ownerId ? accounts.get(ownerId) : undefined);
  connections.onChange((ownerId) => {
    if (!ownerId) return;
    const current = connections.of(ownerId).env();
    const adapters = new Map(modelAdaptersFromEnv(current, options.fetchImpl).map((adapter) => [adapter.provider, adapter]));
    const registry = new ModelRegistry(agentModelRegistry(current).list().filter((model) => adapters.has(model.provider)));
    accounts.set(ownerId, { registry, adapters, environment: { models: modelOptions(registry), ...github } });
  });
  // A key or the mode changed in Settings, here or on another instance: the next calls take it.
  connection.onChange(() => {
    const current = connection.env();
    const adapters = modelAdaptersFromEnv(current, options.fetchImpl);
    const onPlan = connection.mode === "plan";
    gateway.configure(agentModelRegistry(current, onPlan), adapters);
    const all = modelOptions(gateway.registry);
    agentEnvironment.plan = onPlan;
    agentEnvironment.models = onPlan ? all.filter((model) => model.provider === "anthropic") : all;
    agentEnvironment.liveModels = all.filter((model) => adapters.some((adapter) => adapter.provider === model.provider));
  });

  // Without a runner, every repository Kairen hands Claude Code a mission on gets its workflow, accepting Kairen's bot.
  const developerOptions = async (): Promise<DeveloperSetupOptions> => {
    const bot = credentials?.kind === "app" ? await credentials.appSlug?.() : undefined;
    return { bot, botUnknown: credentials?.kind === "app" && !bot, apiKeyOnly: separate };
  };
  const agents = new AgentRuntime(
    {
      anthropic: languageModels,
      openai: languageModels,
      compatible: languageModels,
      claude_code: createGitHubCodingAgent("@claude", "Claude Code", {
        prepare: async (github) => prepareClaudeCode(github, await developerOptions()),
        setup: {
          inspect: async (github) => inspectClaudeCode(github, await developerOptions()),
          check: async (github) => startSetupCheck(github, await developerOptions()),
        },
        runner: runnerPort,
      }),
      codex: createGitHubCodingAgent("@codex", "Codex"),
      kairen: createRulesProvider(),
      simulation: createSimulationProvider({ delayMs: Number.isFinite(delay) && delay >= 0 ? delay : 1200 }),
    },
    agentEnvironment,
    separate ? (ownerId) => (ownerId ? accounts.get(ownerId)?.environment : undefined) ?? withoutKey : undefined,
  );
  const orchestrator = new Orchestrator({
    store,
    agents,
    logger,
    github: (project) => {
      if (!project.repository) return undefined;
      if (!githubAccess) return githubFor(project.repository);
      const own = githubAccess.credentialsFor(project.ownerId);
      return own && new RestGitHubClient(project.repository, own, options.fetchImpl);
    },
    // By repository alone, whoever asks: for the runner's, which separate accounts do not have.
    ...(separate ? {} : { githubFor }),
    // Missions carry the exploration's mockups through the same Blob store as the images, when one is connected.
    ...(attachmentsEnabled(env) ? { publishMockup, discardAttachments: deleteAttachments } : {}),
    analysisRunner,
    plan,
    patchReleaseCadence: featureFlagEnabled("patch-release-cadence"),
  });
  // The applications' customers tokens: the names a project may choose; the tokens stay in the environment.
  const customers = customersConnectionsFromEnv(env, options.fetchImpl);
  if (customers.problem) logger.log("warn", "control.customers_misconfigured", { message: customers.problem });
  const pushSender = createWebPushSender(env);
  const vapid = pushSender ? vapidFromEnv(env) : undefined;
  const service = new ControlService(store, orchestrator, agents, {
    logger,
    push: pushSender && vapid ? { sender: pushSender, publicKey: vapid.publicKey } : undefined,
    proactive: proactiveFromEnv(env, options.fetchImpl, logger),
    telegram: telegramNotificationsFromEnv(env, options.fetchImpl, logger),
    ...(githubAccess ? { repositoryAccess: githubAccess } : credentials ? { repositoryCreator: createRepositoryCreator(credentials, options.fetchImpl) } : {}),
    provisioning: provisioningClientsFromEnv(env, options.fetchImpl),
    customers,
  });
  const host = { store, orchestrator, service, env, fetchImpl: options.fetchImpl, logger, now: () => new Date().toISOString(), newId: () => crypto.randomUUID() };
  // An extension joins a product of the host's: not the clients'.
  const extensions = new Map((separate ? [] : SERVER_EXTENSIONS).map((extension) => [extension.id, extension.start(host)]));

  if (storeKind === "file" && (env.VERCEL || env.VERCEL_ENV)) {
    logger.log("warn", "control.ephemeral_store", { message: "The file store does not survive Vercel invocations; configure a Postgres database URL" });
  }
  logger.log("info", "control.runtime_created", {
    store: storeKind,
    accounts: separate ? "separate" : "shared",
    models: agentEnvironment.models.length,
    github: credentials?.kind ?? "none",
    runner: runner ? `${runner.repository.owner}/${runner.repository.name} ${runner.workflow} on ${runner.ref}` : "none",
  });
  return { store, storeKind, agents, gateway, connections, connection, plan, orchestrator, service, extensions, logger, ...(githubAccess ? { githubAccess } : {}), ...(githubConnect ? { githubConnect } : {}) };
}

const KEY = "__kairenControlPlane";

export function getControlPlane(): ControlPlane {
  const holder = globalThis as typeof globalThis & { [KEY]?: ControlPlane };
  if (!holder[KEY]) holder[KEY] = createControlPlane();
  return holder[KEY];
}

/** The environment with the API keys this account's calls use, for what calls a provider itself (Veqi's voice, dictation). Undefined: for nobody in particular, which has no key once accounts are separate. */
export async function aiEnvironment(ownerId: string | undefined): Promise<NodeJS.ProcessEnv> {
  const { connections } = getControlPlane();
  await connections.refresh();
  return connections.of(ownerId).env();
}

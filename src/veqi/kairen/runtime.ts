import { providerKey } from "@/lib/ai-providers";
import { createNeonSqlClient } from "@/lib/council/neon-sql";
import type { ConfiguredModel, ModelGateway, ModelRegistry, ReasoningEffort, StreamToolDefinition } from "@/lib/council/providers";
import { migrateSchema } from "@/lib/council/schema-migration";
import type { CouncilLogger } from "@/lib/council/logger";
import type { AgentRuntime } from "@/lib/control-plane/agents/runtime";
import { VEQI_AGENT } from "@/lib/control-plane/domain/types";
import { pricesFromEnv, usageOfResponse, type PriceTable } from "@/lib/control-plane/usage";
import type { LaterTask } from "@/lib/control-plane/assistant";
import { controlDatabaseUrl, getControlPlane, type ControlPlane } from "@/lib/control-plane/runtime";
import { NotFoundError, type ControlService } from "@/lib/control-plane/service";
import { createVeqiCore, type VeqiCore } from "@/veqi/core";
import type { ModelSelector, VeqiSearchRequest, VeqiSearchResult } from "@/veqi/core/engine";
import type { VeqiEffort, VeqiUsageRecorder } from "@/veqi/core/types";
import { PostgresVeqiStore } from "@/veqi/core/postgres-store";
import { MemoryVeqiStore, type VeqiStore } from "@/veqi/core/store";
import { VeqiAssistant } from "./assistant-adapter";
import { DEFAULT_VEQI_MODEL } from "@/veqi/core/anthropic-model";
import { anthropicDocumentReader, type DocumentReader } from "./documents";
import { recordServiceCall } from "@/lib/control-plane/service-calls";
import { VeqiFocus } from "./focus";
import { createKairenConnector, createTurnRegistry, KAIREN_CONNECTOR_ID, KAIREN_IDENTITY_PROVIDER, kairenAdmits, type KairenTurnRegistry, type KairenUser } from "./connector";

/**
 * Veqi Core hosted inside Kairen's deployment, its first host. Veqi keeps
 * its own tables (`veqi_*`, in `VEQI_DATABASE_URL`, else Kairen's database)
 * and its own accounts; Kairen is wired in only as the identity provider
 * users sign in with and as the first connector. Moving Veqi to its own
 * service replaces this file, not Veqi Core (docs/veqi/architecture.md).
 */

export type VeqiStoreKind = "memory" | "postgres";

export function resolveVeqiStoreKind(env: NodeJS.ProcessEnv): VeqiStoreKind {
  const explicit = env.VEQI_STORE?.trim().toLowerCase();
  if (explicit === "memory" || explicit === "postgres") return explicit;
  if (explicit) throw new Error(`Unknown VEQI_STORE '${env.VEQI_STORE}' (expected memory or postgres)`);
  return veqiDatabaseUrl(env) ? "postgres" : "memory";
}

export function veqiDatabaseUrl(env: NodeJS.ProcessEnv): string | undefined {
  return env.VEQI_DATABASE_URL?.trim() || controlDatabaseUrl(env);
}

/** Kairen's own origins, whose pages the Kairen connector recognises; the API adds each request's origin. */
export function kairenOriginsFromEnv(env: NodeJS.ProcessEnv): Set<string> {
  const origins = new Set<string>();
  for (const value of [env.KAIREN_PUBLIC_URL, env.AUTH_URL, env.NEXTAUTH_URL, env.VERCEL_PROJECT_PRODUCTION_URL && `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`, env.VERCEL_URL && `https://${env.VERCEL_URL}`]) {
    if (!value?.trim()) continue;
    try {
      origins.add(new URL(value.trim()).origin);
    } catch {
      // Not a URL: not an origin of Kairen's.
    }
  }
  return origins;
}

/**
 * The models behind each effort level, strongest last, by provider: the
 * provider of the user's Assistant seat comes first, so a deployment on
 * OpenAI stays on OpenAI. `VEQI_MODEL_SIMPLE`, `VEQI_MODEL_BALANCED` and
 * `VEQI_MODEL_COMPLEX` (a model id of the registry) take precedence.
 */
export const EFFORT_TIERS: Record<VeqiEffort, { anthropic: readonly string[]; openai: readonly string[]; reasoning: ReasoningEffort }> = {
  simple: { anthropic: ["claude-haiku-5-5", "claude-haiku-4-5", "claude-sonnet-5-5", "claude-sonnet-5"], openai: ["gpt-6-luna", "gpt-6-sol"], reasoning: "low" },
  balanced: { anthropic: ["claude-sonnet-5-5", "claude-sonnet-5", "claude-opus-5-5"], openai: ["gpt-6-sol", "gpt-6-astra"], reasoning: "medium" },
  complex: { anthropic: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-sonnet-5"], openai: ["gpt-6-astra", "gpt-6-sol"], reasoning: "high" },
};

/** The registry's model for an effort level: the override, else the first tier model configured, the preferred provider first. */
export function effortModel(registry: Pick<ModelRegistry, "get" | "list">, effort: VeqiEffort, preferred: string | undefined, env: NodeJS.ProcessEnv): ConfiguredModel | undefined {
  const override = env[`VEQI_MODEL_${effort.toUpperCase()}`]?.trim();
  if (override) return registry.get(override);
  // A seat on an OpenAI-compatible service stays on its model: Kairen cannot rank the service's models, and must not move Veqi to another provider.
  if (preferred === "compatible") return undefined;
  const tier = EFFORT_TIERS[effort];
  const providers = preferred === "openai" ? (["openai", "anthropic"] as const) : (["anthropic", "openai"] as const);
  const models = registry.list();
  for (const provider of providers) {
    for (const name of tier[provider]) {
      const found = models.find((model) => model.provider === provider && model.model === name);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * How a turn's model is chosen: for a turn with an effort level, that
 * level's model (`effortModel`) when the registry has one; `VEQI_MODEL` when set (Veqi's own choice, no
 * Kairen involved); else the model on the user's Kairen Assistant seat (the
 * project's when the turn is in one), as Kairen's assistant chose it before.
 */
export function createKairenModelSelector(deps: {
  gateway: Pick<ModelGateway, "registryFor" | "stream" | "invoke">;
  agents: Pick<AgentRuntime, "resolve">;
  service: Pick<ControlService, "workspace" | "ownerTeam">;
  turns: KairenTurnRegistry;
  env?: NodeJS.ProcessEnv;
  /** Reads the keys entered in Kairen again: with `VEQI_MODEL`, nothing else does before the model is looked up. */
  refresh?: () => Promise<unknown>;
}): ModelSelector {
  const env = deps.env ?? process.env;
  return {
    async select({ account, connections, context, conversationId, effort: level }) {
      await deps.refresh?.();
      const kairen = connections.find((connection) => connection.connector === KAIREN_CONNECTOR_ID && connection.status === "active" && kairenAdmits(account, connection.subject, env.KAIREN_ALLOWED_EMAILS));
      const registry = deps.gateway.registryFor(kairen?.subject);
      let modelId = env.VEQI_MODEL?.trim();
      let label = "Veqi";
      let effort: string | undefined;
      let projectId: string | undefined;
      if (!modelId) {
        if (!kairen) return { ok: false, reason: "Veqi has no model to answer with: set VEQI_MODEL, or connect Kairen" };
        const slug = context.app?.connector === KAIREN_CONNECTOR_ID ? context.app.workspace : undefined;
        const project = slug
          ? await deps.service.workspace(kairen.subject, slug).then(
              (view) => view.project,
              (error: unknown) => {
                if (error instanceof NotFoundError) return undefined;
                throw error;
              },
            )
          : undefined;
        projectId = project?.id;
        const team = project ?? { ownerId: kairen.subject, team: (await deps.service.ownerTeam(kairen.subject)).team };
        const resolution = deps.agents.resolve(team, "assistant");
        if (!resolution.ok) return { ok: false, reason: `Veqi cannot answer: ${resolution.reason}` };
        modelId = resolution.model;
        label = resolution.agent.label;
        const configured = modelId ? registry.get(modelId) : undefined;
        if (!modelId || !configured) return { ok: false, reason: `Veqi cannot answer: ${label} has no configured model` };
        effort = resolution.assignment.effort && configured.capabilities.reasoningEffort ? resolution.assignment.effort : undefined;
      }
      // An effort level picks its own model, on the provider the seat (or VEQI_MODEL) runs on.
      const tiered = level ? effortModel(registry, level, modelId ? registry.get(modelId)?.provider : undefined, env) : undefined;
      if (level && tiered) {
        modelId = tiered.id;
        label = `Veqi · ${level[0].toUpperCase()}${level.slice(1)}`;
        effort = tiered.capabilities.reasoningEffort ? EFFORT_TIERS[level].reasoning : undefined;
      }
      if (!modelId) return { ok: false, reason: "Veqi has no model to answer with" };
      const configured = registry.get(modelId);
      if (!configured) return { ok: false, reason: `Veqi cannot answer: the model '${modelId}' is not configured` };
      const id = modelId;
      // The Kairen run of the turn, once its connector opened one: the call records point to it, tagged as Veqi's in every surface.
      const trace = () => {
        const turn = deps.turns.get(conversationId);
        const project = turn?.projectId ?? projectId;
        return { ...(kairen ? { ownerId: kairen.subject } : {}), ...(project ? { projectId: project } : {}), ...(turn?.runId ? { runId: turn.runId } : {}), role: "assistant", agent: VEQI_AGENT, purpose: turn?.purpose ?? "assistant_turn" };
      };
      const search = async (request: VeqiSearchRequest): Promise<VeqiSearchResult> => {
        const response = await deps.gateway.invoke<string>(id, {
          system: request.system,
          user: request.query,
          webSearch: { maxSearches: request.maxSearches },
          maxOutputTokens: request.maxOutputTokens,
          deadlineAt: request.deadlineAt,
          signal: request.signal,
          trace: { ...trace(), purpose: "veqi_web_search" },
        });
        const { usage } = response;
        return {
          notes: response.output.trim(),
          sources: response.sources ?? [],
          usage: { inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0, cacheReadTokens: usage.cachedInputTokens ?? 0, cacheWriteTokens: usage.cacheWriteInputTokens ?? 0, webSearches: usage.webSearches ?? 0 },
        };
      };
      return {
        ok: true,
        model: {
          id,
          provider: configured.provider,
          model: configured.model,
          label,
          stream(request) {
            return deps.gateway.stream(id, {
              system: request.system,
              messages: request.messages,
              ...(request.tools ? { tools: request.tools as StreamToolDefinition[] } : {}),
              ...(effort ? { reasoningEffort: effort as never } : {}),
              maxOutputTokens: request.maxOutputTokens,
              deadlineAt: request.deadlineAt,
              signal: request.signal,
              cacheStablePrefix: true,
              trace: trace(),
            });
          },
          // An OpenAI-compatible service has no search tool of its own: Veqi does without.
          ...(configured.provider === "compatible" ? {} : { search }),
        },
      };
    },
  };
}

/**
 * Logs what each Veqi answer consumed (`veqi.response_usage`), in a chat,
 * Focus or a voice call alike: its input and output tokens and its cost,
 * priced with the model that answered, with the project of the turn. What
 * is stored is each model call of the answer, tagged `VEQI_AGENT` by the
 * model selector's trace.
 */
export function createVeqiUsageRecorder(deps: { logger: CouncilLogger; turns: KairenTurnRegistry; prices: PriceTable }): VeqiUsageRecorder {
  return {
    record(response) {
      const usage = usageOfResponse(response.calls, deps.prices);
      const turn = deps.turns.get(response.conversationId);
      deps.logger.log(response.error === undefined ? "info" : "warn", "veqi.response_usage", {
        agent: VEQI_AGENT,
        accountId: response.accountId,
        conversationId: response.conversationId,
        surface: response.surface,
        projectId: turn?.projectId,
        runId: turn?.runId,
        purpose: turn?.purpose,
        modelId: response.modelId,
        provider: response.provider,
        model: response.model,
        calls: usage.calls,
        inputTokens: response.inputTokens,
        outputTokens: response.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        costUsd: usage.costUsd,
        unpricedCalls: usage.unpricedCalls,
        failed: response.error !== undefined,
      });
    },
  };
}

export interface VeqiRuntime extends VeqiCore {
  /** Kairen's origins; the API adds the origin each request reaches it on. */
  origins: Set<string>;
}

export function createVeqiRuntime(options: { control: ControlPlane; env?: NodeJS.ProcessEnv; store?: VeqiStore; later?: LaterTask; refresh?: () => Promise<unknown> }): VeqiRuntime {
  const env = options.env ?? process.env;
  const { control } = options;
  let store = options.store;
  if (!store) {
    const kind = resolveVeqiStoreKind(env);
    const url = veqiDatabaseUrl(env);
    if (kind === "postgres" && !url) throw new Error("VEQI_STORE=postgres requires VEQI_DATABASE_URL (or Kairen's database URL)");
    store = kind === "postgres" && url ? new PostgresVeqiStore({ client: createNeonSqlClient(url), migrate: migrateSchema }) : new MemoryVeqiStore();
    if (kind === "memory" && (env.VERCEL || env.VERCEL_ENV)) control.logger.log("warn", "veqi.ephemeral_store", { message: "Veqi's memory store does not survive Vercel invocations; configure a database URL" });
  }
  const origins = kairenOriginsFromEnv(env);
  const turns = createTurnRegistry();
  const kairen = createKairenConnector({
    service: control.service,
    store: control.store,
    agents: control.agents,
    gateway: control.gateway,
    origins,
    turns,
    admits: (account, subject) => kairenAdmits(account, subject, env.KAIREN_ALLOWED_EMAILS),
    ...(options.later ? { later: options.later } : {}),
  });
  const core = createVeqiCore({
    store,
    connectors: [kairen],
    models: createKairenModelSelector({ gateway: control.gateway, agents: control.agents, service: control.service, turns, env, refresh: options.refresh }),
    usage: createVeqiUsageRecorder({ logger: control.logger, turns, prices: pricesFromEnv(env) }),
    connectorForProvider: { [KAIREN_IDENTITY_PROVIDER]: KAIREN_CONNECTOR_ID },
  });
  return { ...core, origins };
}

const KEY = "__veqiRuntime";

export function getVeqi(): VeqiRuntime {
  const holder = globalThis as typeof globalThis & { [KEY]?: VeqiRuntime };
  if (!holder[KEY]) {
    const control = getControlPlane();
    holder[KEY] = createVeqiRuntime({ control, refresh: () => control.connections.refresh() });
  }
  return holder[KEY];
}

/** Kairen's conversations with Veqi: as the signed-in `user` on the web; on a channel, as the owner's existing account. */
export function kairenChat(user?: KairenUser): VeqiAssistant {
  return new VeqiAssistant({ veqi: getVeqi(), ...(user ? { user } : {}) });
}

/**
 * What reads an attached PDF and a presentation's pictures: Anthropic's
 * Messages API with `ANTHROPIC_API_KEY`, on `VEQI_DOCUMENT_MODEL` (Veqi's
 * default model otherwise); none without a key.
 */
export function focusDocumentReader(env: NodeJS.ProcessEnv, ownerId?: string): DocumentReader | undefined {
  const apiKey = providerKey(env, "anthropic");
  return apiKey ? anthropicDocumentReader({ apiKey, model: env.VEQI_DOCUMENT_MODEL?.trim() || DEFAULT_VEQI_MODEL, record: recordServiceCall, ...(ownerId ? { ownerId } : {}) }) : undefined;
}

/** The signed-in user's Veqi Focus conversations. */
export function kairenFocus(user: KairenUser): VeqiFocus {
  const documents = focusDocumentReader(getControlPlane().connections.of(user.id).env(), user.id);
  return new VeqiFocus({ veqi: getVeqi(), user, ...(documents ? { documents } : {}) });
}

import { compatibleEndpoint, MODEL_PROVIDERS, providerKey, providerReady, requiredVariable } from "@/lib/ai-providers";
import { readDeclaredModels } from "../provider-config";
import { AnthropicAdapter } from "./anthropic";
import { CompatibleAdapter } from "./compatible";
import type { ConfiguredModel, FetchLike, ModelAdapter, ModelRequest, ModelResponse, ModelUsage, ProviderId, ReasoningEffort, StreamEvent, StreamRequest, StreamUsage, WebSource } from "./contracts";
import { ModelCallError, type ModelErrorCode, normalizeUnknownError, parseModelOutput } from "./errors";
import { OpenAIAdapter } from "./openai";

/** The configured models and the gateway that calls them, with retries and a record of each call. */

export class ModelRegistry {
  private readonly models = new Map<string, ConfiguredModel>();

  /**
   * Why the registry looks the way it does, in non-secret terms. Populated by
   * `modelRegistryFromEnv` so a missing provider can be explained at the point
   * the council notices it has no model to call.
   */
  readonly configurationNotes: readonly string[];

  constructor(models: ConfiguredModel[] = [], configurationNotes: readonly string[] = []) {
    this.configurationNotes = configurationNotes;
    for (const model of models) this.register(model);
  }

  register(model: ConfiguredModel): void {
    if (this.models.has(model.id)) throw new Error(`Model registry already contains '${model.id}'`);
    this.models.set(model.id, model);
  }

  get(id: string): ConfiguredModel | undefined {
    return this.models.get(id);
  }

  list(): ConfiguredModel[] {
    return [...this.models.values()];
  }
}

/**
 * The registry of the models the environment declares (`readDeclaredModels`).
 * A model whose provider cannot be called is left out; `configurationNotes` says
 * so, along with every problem in the declaration, and nothing throws.
 */
export function modelRegistryFromEnv(env: NodeJS.ProcessEnv = process.env): ModelRegistry {
  const { models, notes } = readDeclaredModels(env);
  const uncallable = models.filter((model) => !providerReady(env, model.provider));
  return new ModelRegistry(
    models.filter((model) => !uncallable.includes(model)),
    [...notes, ...uncallable.map((model) => `${model.id}: ignored because ${requiredVariable(model.provider)} is not set`)],
  );
}

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

/**
 * What is worth attempting again, decided by cost rather than by error class.
 *
 * A stream cannot be resumed: a retry restarts generation from nothing and is
 * billed again, out of the same invocation budget the remaining members are
 * sharing. So the line is drawn at the first token (#77):
 *
 * - A stream that breaks **before any text arrives** cost nothing and is
 *   retried — the request may not even have reached the model.
 * - A stream that breaks **mid-answer** is not retried (`retryable: false` in
 *   `streamFailure`). The tokens are already paid for, the budget is likely
 *   half spent, and a second full generation is more likely to lose the
 *   member outright than to save it. The call is reported with the partial
 *   length so the trace says what happened.
 * - `timeout` — an idle stream, or one that ran past the invocation's
 *   deadline — stays non-retryable for the same reason it always was: the
 *   retry has no more time than the attempt that just ran out of it.
 *
 * Rate limits and 5xx responses arrive before generation starts, so they keep
 * the bounded, backed-off retries below.
 */
const DEFAULT_RETRY_POLICY: RetryPolicy = { maxAttempts: 3, baseDelayMs: 250, maxDelayMs: 2_000 };

/**
 * One attempt of a gateway call, reported as it finishes so a retried call
 * leaves one usage record per attempt (#49). `retried` means the attempt
 * failed and the gateway is about to try again.
 */
export interface GatewayAttempt<T = unknown> {
  attempt: number;
  outcome: "succeeded" | "retried" | "failed";
  latencyMs: number;
  response?: ModelResponse<T>;
  error?: ModelCallError;
}

/** Who a model call is made for, carried into its call record; every field is optional. */
export interface CallTrace {
  ownerId?: string;
  projectId?: string;
  runId?: string;
  role?: string;
  /** Who made the call when it is not one of the team's agents: `veqi` for Veqi's answers. */
  agent?: string;
  /** What the call does; defaults to the structured response's name, else `web_research` or `text`. */
  purpose?: string;
  /** The configured model whose unusable answer this call asks again, on a stronger one. */
  escalatedFrom?: string;
}

/**
 * One attempt of one model call, as the gateway saw it: the settings it was
 * made with, how it ended and the tokens the provider reported. A retried
 * call leaves one record per attempt; a streamed turn leaves one.
 */
export interface ModelCallRecord {
  ownerId?: string;
  projectId?: string;
  runId?: string;
  role?: string;
  agent?: string;
  purpose: string;
  escalatedFrom?: string;
  provider: ProviderId;
  configuredModelId: string;
  /** The model the provider says served the call, else the one requested. */
  model: string;
  reasoningEffort?: ReasoningEffort;
  maxOutputTokens?: number;
  webSearch: boolean;
  streamed: boolean;
  attempt: number;
  outcome: GatewayAttempt["outcome"];
  /** The provider's stop reason (`max_tokens` means the answer was cut off). */
  stopReason?: string;
  errorCode?: ModelErrorCode;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  webSearches?: number;
}

export type GatewayRequest<T> = Omit<ModelRequest<T>, "model"> & {
  /** Called after every attempt, successful or not, before the gateway retries or throws. */
  onAttempt?: (attempt: GatewayAttempt<T>) => void | Promise<void>;
  trace?: CallTrace;
};

export type GatewayStreamRequest = Omit<StreamRequest, "model"> & { trace?: CallTrace };

export interface GatewayModelResponse<T> extends ModelResponse<T> {
  configuredModelId: string;
  family: string;
  attempts: number;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onDone = () => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    };
    const timer = setTimeout(onDone, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(new ModelCallError("Model call cancelled", { code: "cancelled" }));
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** What `ModelGateway.defer` hands back: the model's text (JSON for a structured response) and what it used. */
export interface DeferredAnswer {
  text: string;
  usage: ModelUsage;
  sources?: WebSource[];
}

/** The models an account can call, and what calls them. */
export interface GatewayAccount {
  registry: ModelRegistry;
  adapters: ReadonlyMap<ProviderId, ModelAdapter>;
}

const NO_ACCOUNT: GatewayAccount = { registry: new ModelRegistry(), adapters: new Map() };

export class ModelGateway {
  private readonly adapters = new Map<ProviderId, ModelAdapter>();
  /**
   * Set when each account has its own models and keys: those of the owner a
   * call names (`trace.ownerId`). A call that names none, or one without a
   * key, finds no model: it never falls back on another account's.
   */
  account?: (ownerId: string | undefined) => GatewayAccount | undefined;
  /**
   * Receives one record per attempt (see ModelCallRecord). A recorder that
   * fails never fails the call: the record is lost, the answer is not.
   */
  recordCall?: (record: ModelCallRecord) => void | Promise<void>;
  /**
   * Runs before every call, invoke and stream alike, with what the call is
   * for: a ModelCallError it throws (`budget_exceeded`) refuses the call
   * before anything is sent or billed (model-budget.ts).
   */
  beforeCall?: (call: { provider: ProviderId; purpose: string; ownerId?: string; projectId?: string }) => Promise<void>;
  /**
   * Answers a call some other way than its provider's API, before the budget
   * check and without a key: Kairen's Claude plan mode, where the answer comes
   * from Claude Code on the runner (control-plane/plan-tasks.ts). Undefined:
   * the call goes to the API. Never settles while the answer is awaited; throws
   * to refuse the call. Its answers are not recorded as API calls: none is billed.
   */
  defer?: (configured: ConfiguredModel, request: GatewayRequest<unknown>) => Promise<DeferredAnswer | undefined>;

  constructor(
    private models: ModelRegistry,
    adapters: ModelAdapter[],
    private readonly retryPolicy: RetryPolicy = DEFAULT_RETRY_POLICY,
  ) {
    for (const adapter of adapters) this.adapters.set(adapter.provider, adapter);
  }

  get registry(): ModelRegistry {
    return this.models;
  }

  private accountFor(ownerId: string | undefined): GatewayAccount {
    return this.account ? (this.account(ownerId) ?? NO_ACCOUNT) : { registry: this.models, adapters: this.adapters };
  }

  /** The models this owner's calls can use: every owner's are the same unless each account has its own. */
  registryFor(ownerId: string | undefined): ModelRegistry {
    return this.accountFor(ownerId).registry;
  }

  /** Takes other models and API keys from the next call on; a call in progress ends with those it started with. */
  configure(registry: ModelRegistry, adapters: readonly ModelAdapter[]): void {
    this.models = registry;
    this.adapters.clear();
    for (const adapter of adapters) this.adapters.set(adapter.provider, adapter);
  }

  /** Streams one turn on the model `modelId` names: no retry, since text may already have been shown. */
  stream(modelId: string, gatewayRequest: GatewayStreamRequest): AsyncGenerator<StreamEvent> {
    const { trace, ...request } = gatewayRequest;
    const account = this.accountFor(trace?.ownerId);
    const configured = account.registry.get(modelId);
    if (!configured) throw new ModelCallError(`Model '${modelId}' is not configured`, { code: "model_not_configured" });
    const adapter = account.adapters.get(configured.provider);
    if (!adapter?.stream) {
      throw new ModelCallError(`No streaming adapter configured for provider '${configured.provider}'`, {
        code: "model_not_configured",
        provider: configured.provider,
        model: configured.model,
      });
    }
    const beforeCall = this.beforeCall;
    const events = beforeCall
      ? (async function* () {
          await beforeCall({ provider: configured.provider, purpose: trace?.purpose ?? "text", ownerId: trace?.ownerId, projectId: trace?.projectId });
          yield* adapter.stream!({ ...request, model: configured.model });
        })()
      : adapter.stream({ ...request, model: configured.model });
    if (!this.recordCall) return events;
    return this.recordStream(events, {
      ...trace,
      purpose: trace?.purpose ?? "text",
      provider: configured.provider,
      configuredModelId: configured.id,
      model: configured.model,
      ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}),
      ...(request.maxOutputTokens !== undefined ? { maxOutputTokens: request.maxOutputTokens } : {}),
      webSearch: false,
      streamed: true,
      attempt: 1,
    });
  }

  private async emit(record: ModelCallRecord): Promise<void> {
    try {
      await this.recordCall?.(record);
    } catch {
      // Losing a record must not lose the answer.
    }
  }

  /** Passes the events through, then records the turn: its usage, its stop reason, or how it failed. */
  private async *recordStream(events: AsyncGenerator<StreamEvent>, base: Omit<ModelCallRecord, "outcome" | "latencyMs">): AsyncGenerator<StreamEvent> {
    const startedAt = Date.now();
    let usage: StreamUsage | undefined;
    let stopReason: string | undefined;
    let model = base.model;
    let errorCode: ModelErrorCode | undefined;
    try {
      for await (const event of events) {
        if (event.type === "usage") usage = event.usage;
        if (event.type === "end_turn") {
          stopReason = event.stopReason;
          model = event.model || model;
        }
        yield event;
      }
    } catch (error) {
      errorCode = error instanceof ModelCallError ? error.code : "provider_error";
      throw error;
    } finally {
      // A turn the caller stopped reading before its end counts as cancelled.
      const failed = errorCode !== undefined || stopReason === undefined;
      await this.emit({
        ...base,
        model,
        outcome: failed ? "failed" : "succeeded",
        ...(failed ? { errorCode: errorCode ?? "cancelled" } : {}),
        ...(stopReason ? { stopReason } : {}),
        latencyMs: Date.now() - startedAt,
        ...(usage
          ? { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, cachedInputTokens: usage.cacheReadTokens, cacheWriteInputTokens: usage.cacheWriteTokens }
          : {}),
      });
    }
  }

  /** An answer from `defer`, checked as an adapter checks its own. */
  private async settleDeferred<T>(configured: ConfiguredModel, request: GatewayRequest<T>, answer: DeferredAnswer): Promise<GatewayModelResponse<T>> {
    const { provider, model } = configured;
    try {
      const output = parseModelOutput<T>({ text: answer.text, response: request.response, provider, model });
      const response: ModelResponse<T> = { output, rawText: answer.text, provider, requestedModel: model, model, latencyMs: 0, usage: answer.usage, ...(answer.sources ? { sources: answer.sources } : {}) };
      await request.onAttempt?.({ attempt: 1, outcome: "succeeded", latencyMs: 0, response });
      return { ...response, configuredModelId: configured.id, family: configured.family, attempts: 1 };
    } catch (error) {
      const failure = normalizeUnknownError(error, provider, model);
      failure.usage ??= answer.usage;
      await request.onAttempt?.({ attempt: 1, outcome: "failed", latencyMs: 0, error: failure });
      throw failure;
    }
  }

  async invoke<T>(modelId: string, request: GatewayRequest<T>): Promise<GatewayModelResponse<T>> {
    const account = this.accountFor(request.trace?.ownerId);
    const configured = account.registry.get(modelId);
    if (!configured) {
      throw new ModelCallError(`Model '${modelId}' is not configured`, { code: "model_not_configured" });
    }
    const deferred = await this.defer?.(configured, request as GatewayRequest<unknown>);
    if (deferred) return this.settleDeferred(configured, request, deferred);
    const adapter = account.adapters.get(configured.provider);
    if (!adapter) {
      throw new ModelCallError(`No adapter configured for provider '${configured.provider}'`, {
        code: "model_not_configured",
        provider: configured.provider,
        model: configured.model,
      });
    }
    if (request.webSearch && request.response) {
      throw new ModelCallError("A web search answers in free text; it cannot be combined with a structured response", {
        code: "invalid_request",
        provider: configured.provider,
        model: configured.model,
      });
    }

    const maxAttempts = Math.max(1, this.retryPolicy.maxAttempts);
    const { onAttempt, trace, ...adapterRequest } = request;
    await this.beforeCall?.({ provider: configured.provider, purpose: trace?.purpose ?? request.response?.name ?? (request.webSearch ? "web_research" : "text"), ownerId: trace?.ownerId, projectId: trace?.projectId });
    let lastError: ModelCallError | undefined;
    const base = {
      ...trace,
      purpose: trace?.purpose ?? request.response?.name ?? (request.webSearch ? "web_research" : "text"),
      provider: configured.provider,
      configuredModelId: configured.id,
      ...(request.reasoningEffort ? { reasoningEffort: request.reasoningEffort } : {}),
      ...(request.maxOutputTokens !== undefined ? { maxOutputTokens: request.maxOutputTokens } : {}),
      webSearch: Boolean(request.webSearch),
      streamed: false,
    };

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const startedAt = Date.now();
      try {
        const response = await adapter.invoke({ ...adapterRequest, model: configured.model });
        await this.emit({
          ...base,
          model: response.model || configured.model,
          attempt,
          outcome: "succeeded",
          ...(response.finishReason ? { stopReason: response.finishReason } : {}),
          latencyMs: response.latencyMs,
          inputTokens: response.usage.inputTokens,
          outputTokens: response.usage.outputTokens,
          cachedInputTokens: response.usage.cachedInputTokens,
          cacheWriteInputTokens: response.usage.cacheWriteInputTokens,
          ...(response.usage.webSearches !== undefined ? { webSearches: response.usage.webSearches } : {}),
        });
        await onAttempt?.({ attempt, outcome: "succeeded", latencyMs: response.latencyMs, response });
        return {
          ...response,
          configuredModelId: configured.id,
          family: configured.family,
          attempts: attempt,
        };
      } catch (error) {
        lastError = normalizeUnknownError(error, configured.provider, configured.model);
        const final = !lastError.retryable || attempt === maxAttempts;
        const latencyMs = Date.now() - startedAt;
        const billed = lastError.usage;
        await this.emit({
          ...base,
          model: configured.model,
          attempt,
          outcome: final ? "failed" : "retried",
          errorCode: lastError.code,
          latencyMs,
          ...(billed ? { inputTokens: billed.inputTokens, outputTokens: billed.outputTokens, cachedInputTokens: billed.cachedInputTokens, cacheWriteInputTokens: billed.cacheWriteInputTokens } : {}),
        });
        await onAttempt?.({ attempt, outcome: final ? "failed" : "retried", latencyMs, error: lastError });
        if (final) throw lastError;
        const backoff = Math.min(
          this.retryPolicy.baseDelayMs * 2 ** (attempt - 1),
          this.retryPolicy.maxDelayMs,
        );
        await delay(backoff, request.signal);
      }
    }

    throw lastError ?? new ModelCallError("Model invocation failed", { code: "provider_error" });
  }
}

export function createModelGatewayFromEnv(options: {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: FetchLike;
  retryPolicy?: RetryPolicy;
  /** Replaces the registry read from the environment; the adapters still come from the API keys. */
  registry?: ModelRegistry;
} = {}): ModelGateway {
  const env = options.env ?? process.env;
  return new ModelGateway(options.registry ?? modelRegistryFromEnv(env), modelAdaptersFromEnv(env, options.fetchImpl), options.retryPolicy);
}

const ADAPTERS: Record<Exclude<ProviderId, "compatible">, new (apiKey: string, fetchImpl: FetchLike) => ModelAdapter> = { anthropic: AnthropicAdapter, openai: OpenAIAdapter };

/** One adapter for each provider the environment can call. */
export function modelAdaptersFromEnv(env: NodeJS.ProcessEnv, fetchImpl: FetchLike = fetch): ModelAdapter[] {
  return MODEL_PROVIDERS.flatMap((provider): ModelAdapter[] => {
    if (provider === "compatible") {
      const endpoint = compatibleEndpoint(env);
      return endpoint ? [new CompatibleAdapter(endpoint, fetchImpl)] : [];
    }
    const apiKey = providerKey(env, provider);
    return apiKey ? [new ADAPTERS[provider](apiKey, fetchImpl)] : [];
  });
}

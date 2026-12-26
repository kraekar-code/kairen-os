import type { ModelProviderId } from "@/lib/ai-providers";

/** What a model call asks and answers, whoever the provider is. */

export type ProviderId = ModelProviderId;

export type ReasoningEffort = "low" | "medium" | "high";

export type JsonSchema = Record<string, unknown>;

export type FetchLike = typeof fetch;

export interface StructuredOutputSpec<T> {
  name: string;
  schema: JsonSchema;
  strict?: boolean;
  validate?: (value: unknown) => T;
}

export interface ModelRequest<T> {
  model: string;
  system: string;
  user: string;
  context?: string;
  response?: StructuredOutputSpec<T>;
  temperature?: number;
  reasoningEffort?: ReasoningEffort;
  maxOutputTokens?: number;
  /**
   * Longest silence between stream events before the call is abandoned. This
   * is what replaced the wall-clock bet: a model thinking for minutes keeps
   * the stream alive, a dead connection does not.
   */
  idleTimeoutMs?: number;
  /**
   * Epoch milliseconds after which the platform may kill the invocation. The
   * call's overall ceiling is derived from it, so the one remaining
   * wall-clock limit is a fact rather than a guess.
   */
  deadlineAt?: number;
  /** Backstop ceiling for the whole call, used when no `deadlineAt` is known. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * Lets the model search the web with its provider's own search tool while
   * it answers, at most `maxSearches` times; the pages come back as
   * `ModelResponse.sources`. Free text only: an answer drawn from the web
   * carries citations, which Anthropic does not combine with `response`.
   */
  webSearch?: { maxSearches: number };
  /**
   * Images the model looks at along with the text, by URL (the provider
   * fetches them), sent after the text in the order given.
   */
  images?: readonly string[];
  /**
   * Anthropic only: marks `context` for prompt caching on every call, not
   * only when the same prefix went out recently in this process. For calls
   * that come in bursts with a long shared prefix, where a serverless
   * instance rarely sees the previous call.
   */
  cacheContext?: boolean;
}

/** A web page a model found through its provider's web search. */
export interface WebSource {
  url: string;
  title?: string;
}

export interface ModelUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  /** Tokens written to the provider's prompt cache (Anthropic reports it; OpenAI does not). */
  cacheWriteInputTokens?: number;
  /** Reasoning tokens when the provider itemises them (OpenAI does; Anthropic folds them into output). */
  reasoningTokens?: number;
  /** Web searches the provider ran, and bills on top of the tokens, for a `webSearch` call. */
  webSearches?: number;
  /** The provider's own usage object, verbatim, for audit (#49). */
  raw?: unknown;
}

export interface ModelResponse<T> {
  output: T;
  rawText: string;
  provider: ProviderId;
  requestedModel: string;
  model: string;
  latencyMs: number;
  usage: ModelUsage;
  finishReason?: string;
  responseId?: string;
  /** For a `webSearch` call: the pages found, those the answer cites first. */
  sources?: WebSource[];
}

/** An application tool the model may call, its arguments described by a JSON schema. */
export interface StreamToolDefinition {
  name: string;
  description: string;
  parameters: JsonSchema;
}

/** A tool call the model made, as it is replayed in the conversation. */
export interface StreamToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

/** A file the model reads with a user message, by URL (the provider fetches it): an image it looks at, or a PDF it reads. */
export interface StreamFile {
  kind: "image" | "pdf";
  name: string;
  url: string;
}

/** One turn of a multi-turn conversation; a `tool` message answers the assistant call `toolCallId`. */
export type StreamMessage =
  | { role: "user"; content: string; files?: readonly StreamFile[] }
  | { role: "assistant"; text?: string; toolCalls?: StreamToolCall[] }
  | { role: "tool"; toolCallId: string; content: string; isError?: boolean };

export interface StreamRequest {
  model: string;
  system?: string;
  messages: StreamMessage[];
  tools?: StreamToolDefinition[];
  temperature?: number;
  reasoningEffort?: ReasoningEffort;
  maxOutputTokens?: number;
  /** As on `ModelRequest`: longest silence between stream events. */
  idleTimeoutMs?: number;
  /** As on `ModelRequest`: epoch milliseconds the invocation may be killed after. */
  deadlineAt?: number;
  /** As on `ModelRequest`: backstop ceiling when there is no `deadlineAt`. */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Anthropic only: marks the system prompt and the tool definitions, the prefix every turn repeats, for prompt caching. */
  cacheStablePrefix?: boolean;
}

/** Token counts of one turn, as the provider reports them (OpenAI's input count includes cached tokens, Anthropic's does not). */
export interface StreamUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export type StreamStopReason = "end_turn" | "tool_use" | "max_tokens" | "refusal";

/**
 * What `stream()` yields, in order: `text_delta`s and whole `tool_call`s as the
 * model produces them, then one `usage`, then `end_turn`. Failures are thrown
 * as `ModelCallError`.
 */
export type StreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_call"; id: string; name: string; arguments: unknown }
  | { type: "usage"; usage: StreamUsage }
  | { type: "end_turn"; stopReason: StreamStopReason; model: string };

export interface ModelAdapter {
  readonly provider: ProviderId;
  invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>>;
  /** Streams one turn of a conversation with tools; optional so test doubles of `invoke()` stay valid. */
  stream?(request: StreamRequest): AsyncGenerator<StreamEvent>;
}

export interface ModelCapabilities {
  structuredOutput: boolean;
  reasoningEffort: boolean;
  temperature: boolean;
}

export interface ConfiguredModel {
  id: string;
  label: string;
  provider: ProviderId;
  model: string;
  family: string;
  capabilities: ModelCapabilities;
}

import { createHash } from "node:crypto";
import type { FetchLike, ModelAdapter, ModelRequest, ModelResponse, StreamEvent, StreamFile, StreamRequest } from "./contracts";
import { assertCompleteResponse, billedOnFailure, type BilledUsage, type ModelErrorCode, parseModelOutput } from "./errors";
import { parseStreamEvent, parseToolArguments, streamEventError, streamSse, truncatedStreamError, webSourceCollector } from "./streaming";

/** Anthropic's Messages API. */

/** A file as an Anthropic content block, after the message's text; a PDF is titled with its name. */
export function anthropicFileBlock(file: StreamFile): Record<string, unknown> {
  return file.kind === "image" ? { type: "image", source: { type: "url", url: file.url } } : { type: "document", source: { type: "url", url: file.url }, title: file.name };
}

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  server_tool_use?: { web_search_requests?: number };
}

interface AnthropicMessagePayload {
  id?: string;
  model?: string;
  stop_reason?: string;
  usage?: AnthropicUsage;
}

/**
 * The Messages API stream events this adapter acts on. Unlike the Responses
 * API there is no terminal payload carrying everything: identity and input
 * usage arrive on `message_start`, the answer as `text_delta`s, and the stop
 * reason with the final output usage on `message_delta`. A web search adds
 * its results as a `web_search_tool_result` block, whole on its
 * `content_block_start`, and the answer's citations as `citations_delta`s.
 */
interface AnthropicStreamEvent {
  type?: string;
  message?: AnthropicMessagePayload;
  content_block?: { type?: string; content?: unknown };
  delta?: { type?: string; text?: string; stop_reason?: string; citation?: { url?: string; title?: string } };
  usage?: AnthropicUsage;
  error?: { type?: string; message?: string };
}

/** The extra Messages API stream events `stream()` reads: tool_use blocks and their JSON deltas. */
interface AnthropicToolStreamEvent extends Omit<AnthropicStreamEvent, "content_block" | "delta"> {
  index?: number;
  content_block?: { type?: string; id?: string; name?: string };
  delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string };
}

function anthropicStreamErrorCode(type: string | undefined): ModelErrorCode {
  switch (type) {
    case "authentication_error":
    case "permission_error":
      return "authentication";
    case "rate_limit_error":
      return "rate_limited";
    case "overloaded_error":
    case "api_error":
      return "transient_provider_error";
    case "invalid_request_error":
      return "invalid_request";
    default:
      return "provider_error";
  }
}

/** How long Anthropic keeps an `ephemeral` cache entry after its last use. */
const PROMPT_CACHE_TTL_MS = 5 * 60_000;

/**
 * When each project context prefix (model, system prompt, context) was last
 * sent by this process. Writing a prefix to the cache costs 1.25 times the
 * input price and pays off only when it is read back within five minutes;
 * most seat calls never are, so a context is marked only when the same
 * prefix went out less than five minutes ago and is likely to again.
 */
const recentContextPrefixes = new Map<string, number>();

function contextPrefixSeenRecently(model: string, system: string | undefined, context: string, now: number): boolean {
  for (const [key, at] of recentContextPrefixes) {
    if (now - at >= PROMPT_CACHE_TTL_MS) recentContextPrefixes.delete(key);
  }
  const key = createHash("sha256").update(`${model}\0${system ?? ""}\0${context}`).digest("hex");
  const seen = recentContextPrefixes.has(key);
  recentContextPrefixes.set(key, now);
  return seen;
}

export class AnthropicAdapter implements ModelAdapter {
  readonly provider = "anthropic" as const;

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    const startedAt = Date.now();
    const outputConfig: Record<string, unknown> = {};
    if (request.reasoningEffort) outputConfig.effort = request.reasoningEffort;
    if (request.response) {
      outputConfig.format = { type: "json_schema", schema: request.response.schema };
    }

    // Prompt caching: the system prompt (one per role) opens every call a
    // seat makes and is always marked. The project context (one per project)
    // is marked only when the same prefix went out within the cache's five
    // minutes (see contextPrefixSeenRecently): a write nobody reads costs
    // more than no cache at all. The request itself comes after the last
    // mark. A prefix shorter than the model's minimum is simply not cached.
    const cache = { cache_control: { type: "ephemeral" } };
    const images = (request.images ?? []).map((url) => ({ type: "image", source: { type: "url", url } }));
    const contextCache = request.context && (contextPrefixSeenRecently(request.model, request.system, request.context, startedAt) || request.cacheContext) ? cache : {};
    const content = request.context
      ? [{ type: "text", text: request.context, ...contextCache }, { type: "text", text: request.user }, ...images]
      : images.length
        ? [{ type: "text", text: request.user }, ...images]
        : request.user;
    const body: Record<string, unknown> = {
      model: request.model,
      max_tokens: request.maxOutputTokens ?? 4096,
      ...(request.system ? { system: [{ type: "text", text: request.system, ...cache }] } : {}),
      messages: [{ role: "user", content }],
      stream: true,
    };
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (request.reasoningEffort) body.thinking = { type: "adaptive" };
    if (Object.keys(outputConfig).length > 0) body.output_config = outputConfig;
    // The basic search, which every Claude model takes: dynamic filtering
    // (`web_search_20260209`) runs code, and Haiku 4.5 cannot.
    if (request.webSearch) body.tools = [{ type: "web_search_20250305", name: "web_search", max_uses: request.webSearch.maxSearches }];

    let rawText = "";
    let responseId: string | undefined;
    let actualModel: string | undefined;
    let stopReason: string | undefined;
    let complete = false;
    const usage: AnthropicUsage = {};
    let webSearches: number | undefined;
    const sources = webSourceCollector();
    // The text blocks around a search are separate paragraphs; those split by citations are one.
    let lastBlock: string | undefined;
    const mergeUsage = (patch: AnthropicUsage | undefined) => {
      if (!patch) return;
      for (const [key, value] of Object.entries(patch)) {
        if (typeof value === "number") usage[key as Exclude<keyof AnthropicUsage, "server_tool_use">] = value;
      }
      if (typeof patch.server_tool_use?.web_search_requests === "number") {
        webSearches = patch.server_tool_use.web_search_requests;
        usage.server_tool_use = patch.server_tool_use;
      }
    };

    for await (const frame of streamSse({
      fetchImpl: this.fetchImpl,
      url: "https://api.anthropic.com/v1/messages",
      headers: {
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body,
      provider: this.provider,
      model: request.model,
      idleTimeoutMs: request.idleTimeoutMs,
      timeoutMs: request.timeoutMs,
      deadlineAt: request.deadlineAt,
      signal: request.signal,
      hasPartialOutput: () => rawText.length > 0,
    })) {
      const event = parseStreamEvent<AnthropicStreamEvent>(frame, this.provider, request.model);
      const type = event.type ?? frame.event;

      if (type === "message_start") {
        responseId = event.message?.id ?? responseId;
        actualModel = event.message?.model ?? actualModel;
        mergeUsage(event.message?.usage);
        continue;
      }
      if (type === "content_block_start") {
        const block = event.content_block;
        if (block?.type === "web_search_tool_result" && Array.isArray(block.content)) {
          // An error arrives as a single object instead of a list, and is not billed.
          for (const result of block.content) sources.add(result as { url?: unknown; title?: unknown }, false);
        }
        if (request.webSearch && block?.type === "text" && lastBlock !== "text" && rawText && !/\s$/.test(rawText)) rawText += "\n\n";
        lastBlock = block?.type ?? lastBlock;
        continue;
      }
      if (type === "content_block_delta") {
        // Thinking deltas are not the answer and are deliberately dropped.
        if (event.delta?.type === "text_delta" && typeof event.delta.text === "string") rawText += event.delta.text;
        if (event.delta?.type === "citations_delta") sources.add(event.delta.citation, true);
        continue;
      }
      if (type === "message_delta") {
        stopReason = event.delta?.stop_reason ?? stopReason;
        mergeUsage(event.usage);
        continue;
      }
      if (type === "error") {
        throw streamEventError({
          message: event.error?.message ?? "Anthropic ended the stream with an error",
          code: anthropicStreamErrorCode(event.error?.type),
          provider: this.provider,
          model: actualModel ?? request.model,
        });
      }
      if (type === "message_stop") {
        complete = true;
        break;
      }
    }

    if (!complete) {
      throw truncatedStreamError({ provider: this.provider, model: actualModel ?? request.model, received: rawText.length });
    }
    const model = actualModel ?? request.model;
    // A turn the server paused between searches (`pause_turn`) is returned as
    // it stands: resuming it would mean replaying every block of the stream.
    const inputTokens = usage.input_tokens;
    const outputTokens = usage.output_tokens;
    const billed: BilledUsage = { inputTokens, outputTokens, cachedInputTokens: usage.cache_read_input_tokens, cacheWriteInputTokens: usage.cache_creation_input_tokens };
    billedOnFailure(billed, () =>
      assertCompleteResponse({
        incomplete: stopReason === "max_tokens" || stopReason === "refusal",
        reason: stopReason === "refusal" ? "refusal" : undefined,
        provider: this.provider,
        model,
        maxOutputTokens: request.maxOutputTokens,
      }),
    );

    return {
      output: billedOnFailure(billed, () => parseModelOutput({ text: rawText, response: request.response, provider: this.provider, model })),
      rawText,
      provider: this.provider,
      requestedModel: request.model,
      model,
      latencyMs: Date.now() - startedAt,
      responseId,
      finishReason: stopReason,
      ...(request.webSearch ? { sources: sources.list() } : {}),
      usage: {
        inputTokens,
        outputTokens,
        totalTokens:
          inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined,
        cachedInputTokens: usage.cache_read_input_tokens,
        cacheWriteInputTokens: usage.cache_creation_input_tokens,
        ...(request.webSearch ? { webSearches: webSearches ?? 0 } : {}),
        raw: usage,
      },
    };
  }

  async *stream(request: StreamRequest): AsyncGenerator<StreamEvent> {
    const messages: Array<{ role: "user" | "assistant"; content: unknown }> = [];
    for (const message of request.messages) {
      if (message.role === "user") {
        messages.push({ role: "user", content: message.files?.length ? [{ type: "text", text: message.content }, ...message.files.map(anthropicFileBlock)] : message.content });
      } else if (message.role === "assistant") {
        const content: unknown[] = [];
        if (message.text) content.push({ type: "text", text: message.text });
        for (const call of message.toolCalls ?? []) {
          content.push({ type: "tool_use", id: call.id, name: call.name, input: call.arguments });
        }
        if (content.length > 0) messages.push({ role: "assistant", content });
      } else {
        // Results of one assistant turn travel together in a single user message.
        const block = {
          type: "tool_result",
          tool_use_id: message.toolCallId,
          content: message.content,
          ...(message.isError ? { is_error: true } : {}),
        };
        const last = messages[messages.length - 1];
        if (last?.role === "user" && Array.isArray(last.content) && last.content.every((part) => (part as { type?: string }).type === "tool_result")) {
          last.content.push(block);
        } else {
          messages.push({ role: "user", content: [block] });
        }
      }
    }

    const cache = request.cacheStablePrefix ? { cache_control: { type: "ephemeral" } } : {};
    // The conversation grows by a turn or two per call: a mark on its last
    // block caches it whole, so the next turn reads it back at a tenth of the
    // input price instead of sending it again in full.
    const last = messages[messages.length - 1];
    if (request.cacheStablePrefix && last) {
      const blocks = typeof last.content === "string" ? [{ type: "text", text: last.content }] : [...(last.content as Array<Record<string, unknown>>)];
      if (blocks.length > 0) {
        blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], ...cache };
        messages[messages.length - 1] = { ...last, content: blocks };
      }
    }

    const body: Record<string, unknown> = {
      model: request.model,
      max_tokens: request.maxOutputTokens ?? 4096,
      messages,
      stream: true,
    };
    if (request.system) body.system = request.cacheStablePrefix ? [{ type: "text", text: request.system, ...cache }] : request.system;
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (request.reasoningEffort) {
      body.thinking = { type: "adaptive" };
      body.output_config = { effort: request.reasoningEffort };
    }
    if (request.tools?.length) {
      const last = request.tools.length - 1;
      body.tools = request.tools.map((tool, index) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters, ...(index === last ? cache : {}) }));
    }

    let received = 0;
    let actualModel: string | undefined;
    let stopReason: string | undefined;
    let complete = false;
    const usage: AnthropicUsage = {};
    const mergeUsage = (patch: AnthropicUsage | undefined) => {
      if (!patch) return;
      for (const key of ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"] as const) {
        if (typeof patch[key] === "number") usage[key] = patch[key];
      }
    };
    const toolBlocks = new Map<number, { id: string; name: string; json: string }>();

    for await (const frame of streamSse({
      fetchImpl: this.fetchImpl,
      url: "https://api.anthropic.com/v1/messages",
      headers: {
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body,
      provider: this.provider,
      model: request.model,
      idleTimeoutMs: request.idleTimeoutMs,
      timeoutMs: request.timeoutMs,
      deadlineAt: request.deadlineAt,
      signal: request.signal,
      hasPartialOutput: () => received > 0,
    })) {
      const event = parseStreamEvent<AnthropicToolStreamEvent>(frame, this.provider, request.model);
      const type = event.type ?? frame.event;

      if (type === "message_start") {
        actualModel = event.message?.model ?? actualModel;
        mergeUsage(event.message?.usage);
      } else if (type === "content_block_start") {
        const block = event.content_block;
        if (block?.type === "tool_use" && typeof event.index === "number") {
          toolBlocks.set(event.index, { id: block.id ?? "", name: block.name ?? "", json: "" });
        }
      } else if (type === "content_block_delta") {
        if (event.delta?.type === "text_delta" && typeof event.delta.text === "string" && event.delta.text) {
          received += event.delta.text.length;
          yield { type: "text_delta", text: event.delta.text };
        } else if (event.delta?.type === "input_json_delta" && typeof event.index === "number") {
          const block = toolBlocks.get(event.index);
          if (block && typeof event.delta.partial_json === "string") {
            block.json += event.delta.partial_json;
            received += event.delta.partial_json.length;
          }
        }
      } else if (type === "content_block_stop") {
        const block = typeof event.index === "number" ? toolBlocks.get(event.index) : undefined;
        if (block && typeof event.index === "number") {
          toolBlocks.delete(event.index);
          yield {
            type: "tool_call",
            id: block.id,
            name: block.name,
            arguments: parseToolArguments(block.json, block.name, this.provider, actualModel ?? request.model),
          };
        }
      } else if (type === "message_delta") {
        stopReason = event.delta?.stop_reason ?? stopReason;
        mergeUsage(event.usage);
      } else if (type === "error") {
        throw streamEventError({
          message: event.error?.message ?? "Anthropic ended the stream with an error",
          code: anthropicStreamErrorCode(event.error?.type),
          provider: this.provider,
          model: actualModel ?? request.model,
        });
      } else if (type === "message_stop") {
        complete = true;
        break;
      }
    }

    if (!complete) {
      throw truncatedStreamError({ provider: this.provider, model: actualModel ?? request.model, received });
    }
    yield {
      type: "usage",
      usage: {
        inputTokens: usage.input_tokens ?? 0,
        outputTokens: usage.output_tokens ?? 0,
        cacheReadTokens: usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
      },
    };
    yield {
      type: "end_turn",
      stopReason: stopReason === "tool_use" ? "tool_use" : stopReason === "max_tokens" ? "max_tokens" : stopReason === "refusal" ? "refusal" : "end_turn",
      model: actualModel ?? request.model,
    };
  }
}

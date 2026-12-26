import type { FetchLike, ModelAdapter, ModelRequest, ModelResponse, StreamEvent, StreamFile, StreamRequest, WebSource } from "./contracts";
import { assertCompleteResponse, billedOnFailure, type BilledUsage, type ModelErrorCode, parseModelOutput } from "./errors";
import { parseStreamEvent, parseToolArguments, streamEventError, streamSse, truncatedStreamError, webSourceCollector } from "./streaming";

/** OpenAI's Responses API. */

/** A file as an OpenAI Responses input part, after the message's text. */
export function openaiFilePart(file: StreamFile): Record<string, unknown> {
  return file.kind === "image" ? { type: "input_image", image_url: file.url } : { type: "input_file", file_url: file.url };
}

interface OpenAIResponsePayload {
  id?: string;
  model?: string;
  status?: string;
  incomplete_details?: { reason?: string };
  output_text?: string;
  output?: Array<{
    type?: string;
    content?: Array<{ type?: string; text?: string; annotations?: Array<{ type?: string; url?: string; title?: string }> }>;
    /** A `web_search_call`'s action; `sources` only when the request includes them. */
    action?: { type?: string; sources?: Array<{ url?: string }> };
  }>;
  error?: { code?: string; message?: string };
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    total_tokens?: number;
    input_tokens_details?: { cached_tokens?: number };
    output_tokens_details?: { reasoning_tokens?: number };
  };
}

/**
 * The Responses API stream events this adapter acts on. Text arrives as
 * `response.output_text.delta`; the terminal event carries the same response
 * object the non-streaming call used to return, so every piece of metadata
 * the trace depends on — actual model, usage, status, response id — is still
 * read from one place.
 */
interface OpenAIStreamEvent {
  type?: string;
  delta?: string;
  response?: OpenAIResponsePayload;
  code?: string;
  message?: string;
}

/** The extra Responses API stream events `stream()` reads: function_call items and their argument deltas. */
interface OpenAIToolStreamEvent extends OpenAIStreamEvent {
  item_id?: string;
  arguments?: string;
  item?: { type?: string; id?: string; call_id?: string; name?: string };
}

function openAIStreamErrorCode(code: string | undefined): ModelErrorCode {
  switch (code) {
    case "rate_limit_exceeded":
      return "rate_limited";
    case "invalid_api_key":
    case "authentication_error":
      return "authentication";
    case "server_error":
      return "transient_provider_error";
    default:
      return "provider_error";
  }
}

function openAIPayloadText(payload: OpenAIResponsePayload): string {
  return (
    payload.output_text ??
    (payload.output ?? [])
      .flatMap((item) => item.content ?? [])
      .filter((part) => part.type === "output_text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("")
  );
}

/** A web search's pages and number of calls, from the terminal response: citations are annotations on the text, the rest the calls' sources. */
function openAIWebResults(payload: OpenAIResponsePayload): { sources: WebSource[]; searches: number } {
  const sources = webSourceCollector();
  const calls = (payload.output ?? []).filter((item) => item.type === "web_search_call");
  for (const item of payload.output ?? []) {
    for (const part of item.content ?? []) {
      for (const annotation of part.annotations ?? []) if (annotation.type === "url_citation") sources.add(annotation, true);
    }
  }
  for (const call of calls) for (const source of call.action?.sources ?? []) sources.add(source, false);
  return { sources: sources.list(), searches: calls.length };
}

export class OpenAIAdapter implements ModelAdapter {
  readonly provider = "openai" as const;

  constructor(
    private readonly apiKey: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    const startedAt = Date.now();
    const input = request.context ? `${request.context}\n\n${request.user}` : request.user;
    const body: Record<string, unknown> = {
      model: request.model,
      instructions: request.system,
      input: request.images?.length
        ? [{ role: "user", content: [{ type: "input_text", text: input }, ...request.images.map((url) => ({ type: "input_image", image_url: url }))] }]
        : input,
      store: false,
      stream: true,
    };

    if (request.maxOutputTokens !== undefined) body.max_output_tokens = request.maxOutputTokens;
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (request.reasoningEffort) body.reasoning = { effort: request.reasoningEffort };
    if (request.webSearch) {
      body.tools = [{ type: "web_search" }];
      // Every page a search returned, not only those the answer ends up citing.
      body.include = ["web_search_call.action.sources"];
      body.max_tool_calls = request.webSearch.maxSearches;
    }
    if (request.response) {
      body.text = {
        format: {
          type: "json_schema",
          name: request.response.name,
          schema: request.response.schema,
          strict: request.response.strict ?? true,
        },
      };
    }

    let rawText = "";
    let payload: OpenAIResponsePayload | undefined;
    let incomplete = false;

    for await (const frame of streamSse({
      fetchImpl: this.fetchImpl,
      url: "https://api.openai.com/v1/responses",
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
      body,
      provider: this.provider,
      model: request.model,
      idleTimeoutMs: request.idleTimeoutMs,
      timeoutMs: request.timeoutMs,
      deadlineAt: request.deadlineAt,
      signal: request.signal,
      hasPartialOutput: () => rawText.length > 0,
    })) {
      if (frame.data === "[DONE]") continue;
      const event = parseStreamEvent<OpenAIStreamEvent>(frame, this.provider, request.model);
      const type = event.type ?? frame.event;

      if (type === "response.output_text.delta") {
        if (typeof event.delta === "string") rawText += event.delta;
        continue;
      }
      if (type === "error") {
        throw streamEventError({
          message: event.message ?? "OpenAI ended the stream with an error",
          code: openAIStreamErrorCode(event.code),
          provider: this.provider,
          model: request.model,
        });
      }
      if (type === "response.failed") {
        throw streamEventError({
          message: event.response?.error?.message ?? "OpenAI failed the response",
          code: openAIStreamErrorCode(event.response?.error?.code),
          provider: this.provider,
          model: event.response?.model ?? request.model,
        });
      }
      // `response.incomplete` is a terminal event too: it is how truncation
      // arrives. The event type settles it, whatever the payload says.
      if (type === "response.completed" || type === "response.incomplete") {
        payload = event.response ?? {};
        incomplete = type === "response.incomplete" || payload.status === "incomplete";
        break;
      }
    }

    if (!payload) {
      throw truncatedStreamError({ provider: this.provider, model: request.model, received: rawText.length });
    }
    // The deltas are the answer; the terminal payload is only consulted when
    // the provider sent the text some other way.
    if (!rawText) rawText = openAIPayloadText(payload);
    const actualModel = payload.model ?? request.model;
    const billed: BilledUsage = { inputTokens: payload.usage?.input_tokens, outputTokens: payload.usage?.output_tokens, cachedInputTokens: payload.usage?.input_tokens_details?.cached_tokens };
    billedOnFailure(billed, () =>
      assertCompleteResponse({
        incomplete,
        reason: payload.incomplete_details?.reason,
        provider: this.provider,
        model: actualModel,
        maxOutputTokens: request.maxOutputTokens,
      }),
    );

    const web = request.webSearch ? openAIWebResults(payload) : undefined;

    return {
      output: billedOnFailure(billed, () => parseModelOutput({ text: rawText, response: request.response, provider: this.provider, model: actualModel })),
      rawText,
      provider: this.provider,
      requestedModel: request.model,
      model: actualModel,
      latencyMs: Date.now() - startedAt,
      responseId: payload.id,
      finishReason: payload.status,
      ...(web ? { sources: web.sources } : {}),
      usage: {
        inputTokens: payload.usage?.input_tokens,
        outputTokens: payload.usage?.output_tokens,
        totalTokens: payload.usage?.total_tokens,
        cachedInputTokens: payload.usage?.input_tokens_details?.cached_tokens,
        reasoningTokens: payload.usage?.output_tokens_details?.reasoning_tokens,
        ...(web ? { webSearches: web.searches } : {}),
        raw: payload.usage,
      },
    };
  }

  async *stream(request: StreamRequest): AsyncGenerator<StreamEvent> {
    const input: unknown[] = [];
    for (const message of request.messages) {
      if (message.role === "user") {
        input.push({ role: "user", content: message.files?.length ? [{ type: "input_text", text: message.content }, ...message.files.map(openaiFilePart)] : message.content });
      } else if (message.role === "assistant") {
        if (message.text) input.push({ role: "assistant", content: message.text });
        for (const call of message.toolCalls ?? []) {
          input.push({ type: "function_call", call_id: call.id, name: call.name, arguments: JSON.stringify(call.arguments ?? {}) });
        }
      } else {
        input.push({
          type: "function_call_output",
          call_id: message.toolCallId,
          output: message.isError ? `Error: ${message.content}` : message.content,
        });
      }
    }

    const body: Record<string, unknown> = { model: request.model, input, store: false, stream: true };
    if (request.system) body.instructions = request.system;
    if (request.maxOutputTokens !== undefined) body.max_output_tokens = request.maxOutputTokens;
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (request.reasoningEffort) body.reasoning = { effort: request.reasoningEffort };
    if (request.tools?.length) {
      body.tools = request.tools.map((tool) => ({
        type: "function",
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        strict: false,
      }));
    }

    let received = 0;
    let payload: OpenAIResponsePayload | undefined;
    let incomplete = false;
    let toolCalls = 0;
    const items = new Map<string, { callId: string; name: string; args: string; done: boolean }>();

    for await (const frame of streamSse({
      fetchImpl: this.fetchImpl,
      url: "https://api.openai.com/v1/responses",
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
      body,
      provider: this.provider,
      model: request.model,
      idleTimeoutMs: request.idleTimeoutMs,
      timeoutMs: request.timeoutMs,
      deadlineAt: request.deadlineAt,
      signal: request.signal,
      hasPartialOutput: () => received > 0,
    })) {
      if (frame.data === "[DONE]") continue;
      const event = parseStreamEvent<OpenAIToolStreamEvent>(frame, this.provider, request.model);
      const type = event.type ?? frame.event;

      if (type === "response.output_text.delta") {
        if (typeof event.delta === "string" && event.delta) {
          received += event.delta.length;
          yield { type: "text_delta", text: event.delta };
        }
      } else if (type === "response.output_item.added") {
        if (event.item?.type === "function_call" && event.item.id) {
          items.set(event.item.id, {
            callId: event.item.call_id ?? event.item.id,
            name: event.item.name ?? "",
            args: "",
            done: false,
          });
        }
      } else if (type === "response.function_call_arguments.delta") {
        const item = event.item_id ? items.get(event.item_id) : undefined;
        if (item && typeof event.delta === "string") {
          item.args += event.delta;
          received += event.delta.length;
        }
      } else if (type === "response.function_call_arguments.done") {
        const item = event.item_id ? items.get(event.item_id) : undefined;
        if (item && !item.done) {
          item.done = true;
          toolCalls += 1;
          yield {
            type: "tool_call",
            id: item.callId,
            name: item.name,
            arguments: parseToolArguments(event.arguments ?? item.args, item.name, this.provider, request.model),
          };
        }
      } else if (type === "error") {
        throw streamEventError({
          message: event.message ?? "OpenAI ended the stream with an error",
          code: openAIStreamErrorCode(event.code),
          provider: this.provider,
          model: request.model,
        });
      } else if (type === "response.failed") {
        throw streamEventError({
          message: event.response?.error?.message ?? "OpenAI failed the response",
          code: openAIStreamErrorCode(event.response?.error?.code),
          provider: this.provider,
          model: event.response?.model ?? request.model,
        });
      } else if (type === "response.completed" || type === "response.incomplete") {
        payload = event.response ?? {};
        incomplete = type === "response.incomplete" || payload.status === "incomplete";
        break;
      }
    }

    if (!payload) {
      throw truncatedStreamError({ provider: this.provider, model: request.model, received });
    }
    const model = payload.model ?? request.model;
    yield {
      type: "usage",
      usage: {
        inputTokens: payload.usage?.input_tokens ?? 0,
        outputTokens: payload.usage?.output_tokens ?? 0,
        cacheReadTokens: payload.usage?.input_tokens_details?.cached_tokens ?? 0,
        // OpenAI caches automatically and does not bill or report writes.
        cacheWriteTokens: 0,
      },
    };
    yield {
      type: "end_turn",
      stopReason: incomplete
        ? payload.incomplete_details?.reason === "content_filter"
          ? "refusal"
          : "max_tokens"
        : toolCalls > 0
          ? "tool_use"
          : "end_turn",
      model,
    };
  }
}

import type { CompatibleEndpoint } from "@/lib/ai-providers";
import type { FetchLike, JsonSchema, ModelAdapter, ModelRequest, ModelResponse, StreamEvent, StreamMessage, StreamRequest } from "./contracts";
import { assertCompleteResponse, billedOnFailure, briefly, ModelCallError, type ModelErrorCode, parseModelOutput } from "./errors";
import { parseStreamEvent, parseToolArguments, streamEventError, streamSse, truncatedStreamError } from "./streaming";

/**
 * Any service that speaks OpenAI's chat completions: OpenRouter, Mistral,
 * Groq, DeepSeek, Ollama… They agree on the messages and the tools, not on
 * the rest: Mistral refuses `stream_options`, DeepSeek has no JSON schema,
 * Groq has none while streaming. A field a service refuses is dropped, the
 * request sent again, and the field left out of that model's next calls. A
 * refusal comes before the answer starts, so it costs nothing.
 */

/** How a structured answer is asked for, from the strictest to what every model takes; the two last ones put the schema in the prompt. */
const STRUCTURED_MODES = ["json_schema", "json_object", "prompt"] as const;
type StructuredMode = (typeof STRUCTURED_MODES)[number];

interface Dialect {
  /** Ask for the usage in the stream: without it most services send none. */
  usageOption: boolean;
  structured: StructuredMode;
  /**
   * What turns thinking off in a conversation with tools, for the models that
   * refuse both together: DeepSeek wants its past thoughts back, which Kairen
   * does not keep, and OpenAI's recent models ask for no effort at all.
   */
  withTools?: { thinking: { type: "disabled" } } | { reasoning_effort: "none" };
  /** OpenAI's own recent models take the output ceiling under this name only. */
  ceiling: "max_tokens" | "max_completion_tokens";
}

/** The least output room a call gets: many of these models think inside it, and room that is not used is not billed. */
const MIN_OUTPUT_TOKENS = 8_192;

interface TextPart {
  type?: string;
  text?: string;
}

interface ToolCallDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: unknown };
}

interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
  completion_tokens_details?: { reasoning_tokens?: number } | null;
}

interface ChatChunk {
  id?: string;
  choices?: Array<{ delta?: { content?: string | TextPart[] | null; tool_calls?: ToolCallDelta[] | null }; finish_reason?: string | null }>;
  usage?: ChatUsage | null;
  error?: { code?: number | string; message?: string } | string;
}

/** What one streamed answer adds up to, filled as it arrives. */
interface Answer {
  id?: string;
  finish?: string;
  usage?: ChatUsage;
  calls: { id?: string; name: string; args: string }[];
}

function errorCode(code: unknown): ModelErrorCode {
  const status = Number(code);
  if (status === 429) return "rate_limited";
  if (status === 401 || status === 403) return "authentication";
  if (status >= 400 && status < 500) return "invalid_request";
  return status >= 500 ? "transient_provider_error" : "provider_error";
}

/** The visible text of a delta; the parts that are the model's thoughts (Mistral) are left out. */
function deltaText(content: string | TextPart[] | null | undefined): string {
  if (typeof content === "string") return content;
  return (content ?? []).map((part) => (part.type === "text" && typeof part.text === "string" ? part.text : "")).join("");
}

/** Leaves out the `<think>…</think>` an open model may write before its answer. */
export function thoughtFilter(): { push(text: string): string; end(): string } {
  const [open, close] = ["<think>", "</think>"];
  let held = "";
  let state: "start" | "thinking" | "answer" = "start";
  return {
    push(text) {
      if (state === "answer") return text;
      held += text;
      if (state === "start") {
        const begun = held.trimStart();
        if (begun.length < open.length && open.startsWith(begun)) return "";
        state = begun.startsWith(open) ? "thinking" : "answer";
      }
      if (state === "thinking") {
        const at = held.indexOf(close);
        if (at === -1) return "";
        held = held.slice(at + close.length).trimStart();
        state = "answer";
      }
      const ready = held;
      held = "";
      return ready;
    },
    /** What was held back and turned out to be the answer; a thought that never ended is not one. */
    end: () => (state === "start" ? held : ""),
  };
}

/** The JSON of an answer that may come in a code fence or with a sentence around it. */
export function jsonIn(text: string): string {
  const trimmed = text.trim();
  if (/^[{[]/.test(trimmed)) return trimmed;
  const [first, last] = [trimmed.indexOf("{"), trimmed.lastIndexOf("}")];
  return first >= 0 && last > first ? trimmed.slice(first, last + 1) : trimmed;
}

function withSchema(system: string, schema: JsonSchema): string {
  return `${system}\n\nAnswer with one JSON object and nothing else: no code fence, no comment. It must match this JSON schema:\n${JSON.stringify(schema)}`;
}

function chatMessages(messages: readonly StreamMessage[]): unknown[] {
  return messages.map((message) => {
    if (message.role === "tool") return { role: "tool", tool_call_id: message.toolCallId, content: message.isError ? `Error: ${message.content}` : message.content };
    if (message.role === "assistant") {
      const calls = message.toolCalls ?? [];
      return {
        role: "assistant",
        content: message.text ?? "",
        ...(calls.length ? { tool_calls: calls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) } })) } : {}),
      };
    }
    const files = message.files ?? [];
    if (!files.length) return { role: "user", content: message.content };
    // Chat completions have no common way to send a PDF: the model is told, rather than left to guess what it holds.
    const unread = files.filter((file) => file.kind !== "image").map((file) => `\n\n[Attached: ${file.name}. This model cannot open PDF files: say so if the answer depends on it.]`);
    return { role: "user", content: [{ type: "text", text: `${message.content}${unread.join("")}` }, ...files.filter((file) => file.kind === "image").map((file) => ({ type: "image_url", image_url: { url: file.url } }))] };
  });
}

export class CompatibleAdapter implements ModelAdapter {
  readonly provider = "compatible" as const;
  private readonly dialects = new Map<string, Dialect>();

  constructor(
    private readonly endpoint: Pick<CompatibleEndpoint, "url" | "apiKey">,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  private dialect(model: string): Dialect {
    return this.dialects.get(model) ?? { usageOption: true, structured: "json_schema", ceiling: "max_tokens" };
  }

  /** What to leave out after a refusal, read from its message; undefined when it is about something else. */
  private without(used: Dialect, refusal: string, structured: boolean): Dialect | undefined {
    if (used.usageOption && /stream_options|include_usage/i.test(refusal)) return { ...used, usageOption: false };
    if (!used.withTools && /reasoning_content/i.test(refusal)) return { ...used, withTools: { thinking: { type: "disabled" } } };
    if (!used.withTools && /reasoning_effort/i.test(refusal) && /tool/i.test(refusal)) return { ...used, withTools: { reasoning_effort: "none" } };
    if (used.ceiling === "max_tokens" && /max_completion_tokens/i.test(refusal)) return { ...used, ceiling: "max_completion_tokens" };
    const next = STRUCTURED_MODES[STRUCTURED_MODES.indexOf(used.structured) + 1];
    if (structured && next && /response.?format|json|schema|structured/i.test(refusal)) return { ...used, structured: next };
    return undefined;
  }

  /** One answer's visible text, piece by piece; `answer` is filled along the way and whole once this ends. */
  private async *answer(
    request: Pick<StreamRequest, "model" | "maxOutputTokens" | "temperature" | "idleTimeoutMs" | "timeoutMs" | "deadlineAt" | "signal">,
    body: (dialect: Dialect) => Record<string, unknown>,
    structured: boolean,
    answer: Answer,
  ): AsyncGenerator<string> {
    const { model } = request;
    for (;;) {
      const dialect = this.dialect(model);
      let received = 0;
      let done = false;
      const thoughts = thoughtFilter();
      try {
        for await (const frame of streamSse({
          fetchImpl: this.fetchImpl,
          url: `${this.endpoint.url}/chat/completions`,
          headers: { "content-type": "application/json", ...(this.endpoint.apiKey ? { authorization: `Bearer ${this.endpoint.apiKey}` } : {}) },
          body: {
            model,
            stream: true,
            ...(dialect.usageOption ? { stream_options: { include_usage: true } } : {}),
            ...(request.maxOutputTokens !== undefined ? { [dialect.ceiling]: Math.max(request.maxOutputTokens, MIN_OUTPUT_TOKENS) } : {}),
            ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
            ...body(dialect),
          },
          provider: this.provider,
          model,
          idleTimeoutMs: request.idleTimeoutMs,
          timeoutMs: request.timeoutMs,
          deadlineAt: request.deadlineAt,
          signal: request.signal,
          hasPartialOutput: () => received > 0,
        })) {
          if (frame.data.trim() === "[DONE]") {
            done = true;
            break;
          }
          const chunk = parseStreamEvent<ChatChunk>(frame, this.provider, model);
          if (chunk.error) {
            const error = typeof chunk.error === "string" ? { message: chunk.error } : chunk.error;
            throw streamEventError({ message: error.message ?? "The service ended the stream with an error", code: errorCode(error.code), provider: this.provider, model });
          }
          answer.id ??= chunk.id;
          // On its own chunk after the last piece of text, or on that piece: whichever comes last is the total.
          if (chunk.usage) answer.usage = chunk.usage;
          const choice = chunk.choices?.[0];
          if (!choice) continue;
          if (choice.finish_reason) answer.finish = choice.finish_reason;
          for (const delta of choice.delta?.tool_calls ?? []) received += addToolCall(answer.calls, delta);
          const text = deltaText(choice.delta?.content);
          received += text.length;
          const visible = text && thoughts.push(text);
          if (visible) yield visible;
        }
      } catch (error) {
        const next = error instanceof ModelCallError && error.code === "invalid_request" && received === 0 ? this.without(dialect, error.message, structured) : undefined;
        if (!next) throw error;
        this.dialects.set(model, next);
        continue;
      }
      if (!done && !answer.finish) throw truncatedStreamError({ provider: this.provider, model, received });
      const rest = thoughts.end();
      if (rest) yield rest;
      return;
    }
  }

  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    const { model, response } = request;
    if (request.webSearch) throw new ModelCallError("This model's service has no web search Kairen can use", { code: "invalid_request", provider: this.provider, model });
    const startedAt = Date.now();
    const user = request.context ? `${request.context}\n\n${request.user}` : request.user;
    const answer: Answer = { calls: [] };
    let rawText = "";
    const pieces = this.answer(
      request,
      ({ structured }) => ({
        messages: [
          { role: "system", content: response && structured !== "json_schema" ? withSchema(request.system, response.schema) : request.system },
          { role: "user", content: request.images?.length ? [{ type: "text", text: user }, ...request.images.map((url) => ({ type: "image_url", image_url: { url } }))] : user },
        ],
        ...(response && structured === "json_schema" ? { response_format: { type: "json_schema", json_schema: { name: response.name, schema: response.schema, strict: response.strict ?? true } } } : {}),
        ...(response && structured === "json_object" ? { response_format: { type: "json_object" } } : {}),
      }),
      response !== undefined,
      answer,
    );
    for await (const text of pieces) rawText += text;

    const usage = answer.usage;
    const billed = { inputTokens: usage?.prompt_tokens, outputTokens: usage?.completion_tokens, cachedInputTokens: usage?.prompt_tokens_details?.cached_tokens };
    const output = billedOnFailure(billed, () => {
      const stop = stopReason(answer);
      assertCompleteResponse({
        incomplete: stop === "max_tokens" || stop === "refusal",
        reason: stop === "refusal" ? "refusal" : undefined,
        provider: this.provider,
        model,
        maxOutputTokens: request.maxOutputTokens === undefined ? undefined : Math.max(request.maxOutputTokens, MIN_OUTPUT_TOKENS),
      });
      return parseModelOutput({ text: response ? jsonIn(rawText) : rawText, response, provider: this.provider, model });
    });
    return {
      output,
      rawText,
      provider: this.provider,
      requestedModel: model,
      // As the owner named it, which its price is set under: a service may answer with a name of its own.
      model,
      latencyMs: Date.now() - startedAt,
      responseId: answer.id,
      finishReason: answer.finish,
      usage: { ...billed, totalTokens: usage?.total_tokens, reasoningTokens: usage?.completion_tokens_details?.reasoning_tokens, raw: usage },
    };
  }

  async *stream(request: StreamRequest): AsyncGenerator<StreamEvent> {
    const { model } = request;
    const answer: Answer = { calls: [] };
    const pieces = this.answer(
      request,
      ({ withTools }) => ({
        messages: [...(request.system ? [{ role: "system", content: request.system }] : []), ...chatMessages(request.messages)],
        ...(request.tools?.length ? { tools: request.tools.map(({ name, description, parameters }) => ({ type: "function", function: { name, description, parameters } })), ...withTools } : {}),
      }),
      false,
      answer,
    );
    for await (const text of pieces) yield { type: "text_delta", text };
    const stop = stopReason(answer);
    // A call cut at the output ceiling has half its arguments: the stop reason says why there is none.
    const calls = stop === "max_tokens" ? [] : answer.calls.filter(Boolean);
    for (const [index, call] of calls.entries()) {
      yield { type: "tool_call", id: call.id ?? `call_${answer.id ?? "turn"}_${index}`, name: call.name, arguments: parseToolArguments(call.args, briefly(call.name, 80), this.provider, model) };
    }
    yield {
      type: "usage",
      usage: { inputTokens: answer.usage?.prompt_tokens ?? 0, outputTokens: answer.usage?.completion_tokens ?? 0, cacheReadTokens: answer.usage?.prompt_tokens_details?.cached_tokens ?? 0, cacheWriteTokens: 0 },
    };
    yield { type: "end_turn", stopReason: stop, model };
  }
}

/** Adds a piece of a tool call to the call it belongs to: its index says which, or without one a new id starts a new call. Returns the characters added. */
function addToolCall(calls: Answer["calls"], delta: ToolCallDelta): number {
  const last = calls.length - 1;
  const index = delta.index ?? (last < 0 || (delta.id !== undefined && delta.id !== calls[last]?.id) ? last + 1 : last);
  const call = (calls[index] ??= { name: "", args: "" });
  const args = delta.function?.arguments;
  const text = typeof args === "string" ? args : args ? JSON.stringify(args) : "";
  if (delta.id) call.id ??= delta.id;
  if (delta.function?.name) call.name ||= delta.function.name;
  call.args += text;
  return text.length + (delta.function?.name?.length ?? 0);
}

function stopReason(answer: Answer): "end_turn" | "tool_use" | "max_tokens" | "refusal" {
  if (answer.finish === "length" || answer.finish === "model_length") return "max_tokens";
  if (answer.finish === "content_filter") return "refusal";
  // Some services end a turn that calls a tool with "stop".
  return answer.calls.length ? "tool_use" : "end_turn";
}

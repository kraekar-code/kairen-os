import type { ModelSelector, VeqiModel, VeqiModelEvent, VeqiModelRequest, VeqiSearchResult } from "./engine";

/**
 * Veqi's own model client: Anthropic's Messages API, streamed, with tools.
 * Hosted inside Kairen, Veqi borrows Kairen's model gateway; on its own
 * service it calls the provider directly with `ANTHROPIC_API_KEY`, so it
 * needs nothing from Kairen to answer.
 */

export const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
export const DEFAULT_VEQI_MODEL = "claude-haiku-5-5";

export class AnthropicStreamError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "AnthropicStreamError";
  }
}

type Block = Record<string, unknown>;

/** Veqi's conversation as Anthropic's messages: one turn's tool results travel together in one user message. */
export function anthropicMessages(messages: VeqiModelRequest["messages"]): Array<{ role: "user" | "assistant"; content: string | Block[] }> {
  const out: Array<{ role: "user" | "assistant"; content: string | Block[] }> = [];
  for (const message of messages) {
    if (message.role === "user") {
      const files: Block[] = (message.files ?? []).map((file) => (file.kind === "image" ? { type: "image", source: { type: "url", url: file.url } } : { type: "document", source: { type: "url", url: file.url }, title: file.name }));
      out.push({ role: "user", content: files.length ? [{ type: "text", text: message.content }, ...files] : message.content });
    } else if (message.role === "assistant") {
      const content: Block[] = [];
      if (message.text) content.push({ type: "text", text: message.text });
      for (const call of message.toolCalls ?? []) content.push({ type: "tool_use", id: call.id, name: call.name, input: call.arguments ?? {} });
      if (content.length > 0) out.push({ role: "assistant", content });
    } else {
      const block: Block = { type: "tool_result", tool_use_id: message.toolCallId, content: message.content, ...(message.isError ? { is_error: true } : {}) };
      const last = out[out.length - 1];
      if (last?.role === "user" && Array.isArray(last.content) && last.content.every((part) => part.type === "tool_result")) last.content.push(block);
      else out.push({ role: "user", content: [block] });
    }
  }
  return out;
}

/** The `event:`/`data:` frames of a text/event-stream body, as they arrive. */
async function* sseFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event?: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const parse = (chunk: string) => {
    let event: string | undefined;
    const data: string[] = [];
    for (const line of chunk.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    return data.length ? { event, data: data.join("\n") } : undefined;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let at: number;
      while ((at = buffer.indexOf("\n\n")) >= 0) {
        const frame = parse(buffer.slice(0, at));
        buffer = buffer.slice(at + 2);
        if (frame) yield frame;
      }
    }
    const last = parse(buffer);
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}

/** A web search's notes, pages and cost, from a Messages API response that used the web search tool. */
export function anthropicSearchResult(payload: { content?: Block[]; usage?: Record<string, unknown> }): VeqiSearchResult {
  const notes: string[] = [];
  const sources = new Map<string, { url: string; title?: string }>();
  const add = (source: unknown) => {
    const { url, title } = (source ?? {}) as { url?: unknown; title?: unknown };
    if (typeof url === "string" && url && !sources.has(url)) sources.set(url, { url, ...(typeof title === "string" && title ? { title } : {}) });
  };
  // The pages the notes cite come first, then the rest of what the searches found.
  for (const block of payload.content ?? []) if (block.type === "text") for (const citation of (block.citations as unknown[] | undefined) ?? []) add(citation);
  for (const block of payload.content ?? []) {
    if (block.type === "text" && typeof block.text === "string") notes.push(block.text);
    else if (block.type === "web_search_tool_result" && Array.isArray(block.content)) for (const result of block.content) add(result);
  }
  const usage = payload.usage ?? {};
  const count = (value: unknown) => (typeof value === "number" ? value : 0);
  return {
    notes: notes.join("").trim(),
    sources: [...sources.values()],
    usage: {
      inputTokens: count(usage.input_tokens),
      outputTokens: count(usage.output_tokens),
      cacheReadTokens: count(usage.cache_read_input_tokens),
      cacheWriteTokens: count(usage.cache_creation_input_tokens),
      webSearches: count((usage.server_tool_use as Record<string, unknown> | undefined)?.web_search_requests),
    },
  };
}

export function anthropicModel(options: { apiKey: string; model: string; label?: string; fetch?: typeof fetch }): VeqiModel {
  const headers = { "x-api-key": options.apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" };
  return {
    id: `anthropic:${options.model}`,
    provider: "anthropic",
    model: options.model,
    label: options.label ?? "Veqi",
    async *stream(request): AsyncGenerator<VeqiModelEvent> {
      const cache = { cache_control: { type: "ephemeral" } };
      const body: Record<string, unknown> = {
        model: options.model,
        max_tokens: request.maxOutputTokens,
        stream: true,
        // The system prompt and the tools repeat on every turn of the loop: cached, they cost a tenth.
        system: [{ type: "text", text: request.system, ...cache }],
        messages: anthropicMessages(request.messages),
      };
      if (request.tools?.length) {
        const last = request.tools.length - 1;
        body.tools = request.tools.map((tool, index) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters, ...(index === last ? cache : {}) }));
      }
      const timeout = AbortSignal.timeout(Math.max(1, request.deadlineAt - Date.now()));
      const response = await (options.fetch ?? fetch)(ANTHROPIC_MESSAGES_URL, {
        method: "POST",
        headers: { ...headers, accept: "text/event-stream" },
        body: JSON.stringify(body),
        signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout,
      });
      if (!response.ok || !response.body) {
        const detail = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new AnthropicStreamError(`The model answered ${response.status}${detail?.error?.message ? `: ${detail.error.message}` : ""}`, response.status);
      }
      const tools = new Map<number, { id: string; name: string; json: string }>();
      const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
      const merge = (patch: Record<string, unknown> | undefined) => {
        if (!patch) return;
        if (typeof patch.input_tokens === "number") usage.inputTokens = patch.input_tokens;
        if (typeof patch.output_tokens === "number") usage.outputTokens = patch.output_tokens;
        if (typeof patch.cache_read_input_tokens === "number") usage.cacheReadTokens = patch.cache_read_input_tokens;
        if (typeof patch.cache_creation_input_tokens === "number") usage.cacheWriteTokens = patch.cache_creation_input_tokens;
      };
      let stopReason = "end_turn";
      let complete = false;
      for await (const frame of sseFrames(response.body)) {
        let event: Record<string, unknown>;
        try {
          event = JSON.parse(frame.data) as Record<string, unknown>;
        } catch {
          continue;
        }
        const type = (event.type as string | undefined) ?? frame.event;
        const index = typeof event.index === "number" ? event.index : undefined;
        if (type === "message_start") merge((event.message as { usage?: Record<string, unknown> } | undefined)?.usage);
        else if (type === "content_block_start") {
          const block = event.content_block as { type?: string; id?: string; name?: string } | undefined;
          if (block?.type === "tool_use" && index !== undefined) tools.set(index, { id: block.id ?? "", name: block.name ?? "", json: "" });
        } else if (type === "content_block_delta") {
          const delta = event.delta as { type?: string; text?: string; partial_json?: string } | undefined;
          if (delta?.type === "text_delta" && delta.text) yield { type: "text_delta", text: delta.text };
          else if (delta?.type === "input_json_delta" && index !== undefined && typeof delta.partial_json === "string") {
            const block = tools.get(index);
            if (block) block.json += delta.partial_json;
          }
        } else if (type === "content_block_stop" && index !== undefined) {
          const block = tools.get(index);
          if (block) {
            tools.delete(index);
            let args: unknown = {};
            try {
              args = block.json.trim() ? JSON.parse(block.json) : {};
            } catch {
              throw new AnthropicStreamError(`The model sent invalid arguments for '${block.name}'`);
            }
            yield { type: "tool_call", id: block.id, name: block.name, arguments: args };
          }
        } else if (type === "message_delta") {
          stopReason = ((event.delta as { stop_reason?: string } | undefined)?.stop_reason ?? stopReason) as string;
          merge(event.usage as Record<string, unknown> | undefined);
        } else if (type === "error") {
          throw new AnthropicStreamError((event.error as { message?: string } | undefined)?.message ?? "The model ended the stream with an error");
        } else if (type === "message_stop") {
          complete = true;
          break;
        }
      }
      if (!complete) throw new AnthropicStreamError("The model's answer was cut off");
      yield { type: "usage", usage };
      yield { type: "end_turn", stopReason };
    },
    async search(request) {
      const timeout = AbortSignal.timeout(Math.max(1, request.deadlineAt - Date.now()));
      const response = await (options.fetch ?? fetch)(ANTHROPIC_MESSAGES_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: options.model,
          max_tokens: request.maxOutputTokens,
          system: request.system,
          messages: [{ role: "user", content: request.query }],
          tools: [{ type: "web_search_20250305", name: "web_search", max_uses: request.maxSearches }],
        }),
        signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout,
      });
      const payload = (await response.json().catch(() => null)) as { content?: Block[]; usage?: Record<string, unknown>; error?: { message?: string } } | null;
      if (!response.ok || !payload) throw new AnthropicStreamError(`The web search answered ${response.status}${payload?.error?.message ? `: ${payload.error.message}` : ""}`, response.status);
      return anthropicSearchResult(payload);
    },
  };
}

/** One model for every turn: Veqi's own choice, configured on its service. */
export function fixedModelSelector(model: VeqiModel | undefined, missing = "Veqi has no model configured: set ANTHROPIC_API_KEY (and VEQI_MODEL)"): ModelSelector {
  return { select: async () => (model ? { ok: true, model } : { ok: false, reason: missing }) };
}

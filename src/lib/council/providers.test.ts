import assert from "node:assert/strict";
import test from "node:test";
import {
  AnthropicAdapter,
  ModelCallError,
  ModelGateway,
  ModelRegistry,
  OpenAIAdapter,
  STREAM_DEADLINE_RESERVE_MS,
  streamCeilingMs,
  type ModelAdapter,
  type ModelRequest,
  type ModelResponse,
} from "./providers";
import { anthropicStreamFrames, openAiStreamFrames, sseResponse, type SseFrameInput } from "./test-support";

/**
 * A stream the provider starts and the connection then drops. The frames are
 * delivered one read at a time, so the reader really sees them before the
 * socket dies — erroring a stream with chunks still queued would discard them.
 */
function brokenStream(frames: SseFrameInput[]): Response {
  const encoder = new TextEncoder();
  let next = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (next >= frames.length) {
        controller.error(new Error("socket hang up"));
        return;
      }
      const frame = frames[next++];
      controller.enqueue(encoder.encode(`event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`));
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const schema = {
  type: "object",
  properties: { recommendation: { type: "string" } },
  required: ["recommendation"],
  additionalProperties: false,
};

test("OpenAI adapter accumulates streamed deltas and keeps the metadata the trace depends on", async () => {
  let body: Record<string, unknown> = {};
  const fetchImpl: typeof fetch = async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return sseResponse(
      openAiStreamFrames({
        // Split across frames the way a real stream arrives: the JSON is only
        // valid once every delta has been accumulated.
        chunks: ['{"recommend', 'ation":"', 'ship"}'],
        response: {
          id: "resp_1",
          model: "gpt-resolved-version",
          status: "completed",
          usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 },
        },
      }),
    );
  };

  const response = await new OpenAIAdapter("test-key", fetchImpl).invoke<{ recommendation: string }>({
    model: "gpt-alias",
    system: "system",
    user: "user",
    response: { name: "analysis", schema },
  });

  assert.equal(body.stream, true);
  assert.deepEqual(response.output, { recommendation: "ship" });
  assert.equal(response.rawText, '{"recommendation":"ship"}');
  assert.equal(response.requestedModel, "gpt-alias");
  assert.equal(response.model, "gpt-resolved-version");
  assert.equal(response.provider, "openai");
  assert.equal(response.responseId, "resp_1");
  assert.equal(response.finishReason, "completed");
  assert.equal(response.usage.totalTokens, 14);
});

test("Anthropic adapter accumulates text deltas and merges usage across stream events", async () => {
  let body: Record<string, unknown> = {};
  const fetchImpl: typeof fetch = async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return sseResponse(
      anthropicStreamFrames({
        chunks: ['{"recommend', 'ation":"wait"}'],
        message: { id: "msg_1", model: "claude-resolved-version", usage: { input_tokens: 12, cache_read_input_tokens: 3 } },
        // Output tokens are only final on `message_delta`; input usage came with `message_start`.
        usage: { output_tokens: 5 },
      }),
    );
  };

  const response = await new AnthropicAdapter("test-key", fetchImpl).invoke<{ recommendation: string }>({
    model: "claude-alias",
    system: "system",
    user: "user",
    response: { name: "analysis", schema },
  });

  assert.equal(body.stream, true);
  assert.deepEqual(response.output, { recommendation: "wait" });
  assert.equal(response.requestedModel, "claude-alias");
  assert.equal(response.model, "claude-resolved-version");
  assert.equal(response.responseId, "msg_1");
  assert.equal(response.finishReason, "end_turn");
  assert.equal(response.usage.totalTokens, 17);
  assert.equal(response.usage.cachedInputTokens, 3);
});

test("images go after the text: input_image parts for OpenAI, image blocks with a url source for Anthropic", async () => {
  const images = ["https://blob.example/login.png", "https://blob.example/board.jpg"];
  let openAiBody: Record<string, unknown> = {};
  const openAiFetch: typeof fetch = async (_url, init) => {
    openAiBody = JSON.parse(String(init?.body));
    return sseResponse(openAiStreamFrames({ chunks: ['{"recommendation":"ship"}'], response: { id: "resp_1", status: "completed" } }));
  };
  await new OpenAIAdapter("test-key", openAiFetch).invoke({ model: "gpt", system: "system", context: "ctx", user: "user", response: { name: "analysis", schema }, images });
  assert.deepEqual(openAiBody.input, [
    {
      role: "user",
      content: [
        { type: "input_text", text: "ctx\n\nuser" },
        { type: "input_image", image_url: images[0] },
        { type: "input_image", image_url: images[1] },
      ],
    },
  ]);

  let anthropicBody: Record<string, unknown> = {};
  const anthropicFetch: typeof fetch = async (_url, init) => {
    anthropicBody = JSON.parse(String(init?.body));
    return sseResponse(anthropicStreamFrames({ chunks: ['{"recommendation":"wait"}'], message: { id: "msg_1" }, usage: { output_tokens: 5 } }));
  };
  await new AnthropicAdapter("test-key", anthropicFetch).invoke({ model: "claude", system: "system", context: "ctx", user: "user", response: { name: "analysis", schema }, images });
  assert.deepEqual(anthropicBody.messages, [
    {
      role: "user",
      content: [
        // A first call with this prefix: the context is not marked for caching.
        { type: "text", text: "ctx" },
        { type: "text", text: "user" },
        { type: "image", source: { type: "url", url: images[0] } },
        { type: "image", source: { type: "url", url: images[1] } },
      ],
    },
  ]);

  // Without images, the text is sent as it always was.
  await new OpenAIAdapter("test-key", openAiFetch).invoke({ model: "gpt", system: "system", user: "user", response: { name: "analysis", schema }, images: [] });
  assert.equal(openAiBody.input, "user");
  await new AnthropicAdapter("test-key", anthropicFetch).invoke({ model: "claude", system: "system", user: "user", response: { name: "analysis", schema } });
  assert.deepEqual(anthropicBody.messages, [{ role: "user", content: "user" }]);
});

test("Anthropic prompt caching: the system prompt is marked, the project context only once its prefix is reused, the request never", async () => {
  let body: Record<string, unknown> = {};
  const fetchImpl: typeof fetch = async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return sseResponse(anthropicStreamFrames({ chunks: ['{"recommendation":"wait"}'], message: { id: "msg_1" }, usage: { output_tokens: 5 } }));
  };
  const adapter = new AnthropicAdapter("test-key", fetchImpl);
  // First call with this prefix: writing it to the cache would likely be wasted.
  await adapter.invoke({ model: "claude", system: "role prompt", context: "project context", user: "first request", response: { name: "analysis", schema } });
  assert.deepEqual(body.system, [{ type: "text", text: "role prompt", cache_control: { type: "ephemeral" } }]);
  assert.deepEqual(body.messages, [{ role: "user", content: [{ type: "text", text: "project context" }, { type: "text", text: "first request" }] }]);

  // A different context is a different prefix: still not marked.
  await adapter.invoke({ model: "claude", system: "role prompt", context: "other project", user: "a request", response: { name: "analysis", schema } });
  assert.deepEqual(body.messages, [{ role: "user", content: [{ type: "text", text: "other project" }, { type: "text", text: "a request" }] }]);

  // The same prefix again within five minutes: the context is marked.
  await adapter.invoke({ model: "claude", system: "role prompt", context: "project context", user: "this request", response: { name: "analysis", schema } });
  assert.deepEqual(body.system, [{ type: "text", text: "role prompt", cache_control: { type: "ephemeral" } }]);
  assert.deepEqual(body.messages, [
    {
      role: "user",
      content: [
        { type: "text", text: "project context", cache_control: { type: "ephemeral" } },
        { type: "text", text: "this request" },
      ],
    },
  ]);

  // cacheContext marks a context on its first call too.
  await adapter.invoke({ model: "claude", system: "role prompt", context: "a third project", user: "a request", response: { name: "analysis", schema }, cacheContext: true });
  assert.deepEqual(body.messages, [{ role: "user", content: [{ type: "text", text: "a third project", cache_control: { type: "ephemeral" } }, { type: "text", text: "a request" }] }]);

  // No context: the system prompt alone is marked; an empty one is left out, since the API rejects an empty text block.
  await adapter.invoke({ model: "claude", system: "", user: "this request", response: { name: "analysis", schema } });
  assert.equal("system" in body, false);
  assert.deepEqual(body.messages, [{ role: "user", content: "this request" }]);
});

test("a thinking model's reasoning deltas are not mistaken for the answer", async () => {
  const frames = anthropicStreamFrames({ chunks: ['{"recommendation":"wait"}'], usage: { output_tokens: 5 } });
  frames.splice(1, 0, {
    event: "content_block_delta",
    data: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "weighing the options" } },
  });
  const response = await new AnthropicAdapter("test-key", async () => sseResponse(frames)).invoke<{ recommendation: string }>({
    model: "claude-alias",
    system: "system",
    user: "user",
    response: { name: "analysis", schema },
  });

  assert.equal(response.rawText, '{"recommendation":"wait"}');
});

test("Anthropic web search: the tool is offered, the pages found come back cited first, and the searches are counted", async () => {
  let body: Record<string, unknown> = {};
  const frames: SseFrameInput[] = [
    { event: "message_start", data: { type: "message_start", message: { id: "msg_web", model: "claude-resolved", usage: { input_tokens: 40 } } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Let me look." } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 1, content_block: { type: "server_tool_use", id: "srvtoolu_1", name: "web_search" } } },
    {
      event: "content_block_start",
      data: {
        type: "content_block_start",
        index: 2,
        content_block: {
          type: "web_search_tool_result",
          tool_use_id: "srvtoolu_1",
          content: [
            { type: "web_search_result", url: "https://example.com/pricing", title: "Pricing", encrypted_content: "x" },
            { type: "web_search_result", url: "https://docs.example.com/limits", title: "Limits", encrypted_content: "y" },
            { type: "web_search_result", url: "javascript:alert(1)", title: "Not a page" },
          ],
        },
      },
    },
    { event: "content_block_start", data: { type: "content_block_start", index: 3, content_block: { type: "text", text: "" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 3, delta: { type: "text_delta", text: "The limit is 100 requests." } } },
    {
      event: "content_block_delta",
      data: { type: "content_block_delta", index: 3, delta: { type: "citations_delta", citation: { type: "web_search_result_location", url: "https://docs.example.com/limits", title: "Limits", cited_text: "100" } } },
    },
    // A search that failed: an error object instead of a list of results.
    { event: "content_block_start", data: { type: "content_block_start", index: 4, content_block: { type: "web_search_tool_result", tool_use_id: "srvtoolu_2", content: { type: "web_search_tool_result_error", error_code: "unavailable" } } } },
    { event: "message_delta", data: { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 20, server_tool_use: { web_search_requests: 2 } } } },
    { event: "message_stop", data: { type: "message_stop" } },
  ];
  const response = await new AnthropicAdapter("test-key", async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return sseResponse(frames);
  }).invoke<string>({ model: "claude-alias", system: "system", user: "user", webSearch: { maxSearches: 3 } });

  assert.deepEqual(body.tools, [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }]);
  assert.equal(body.output_config, undefined);
  assert.equal(response.output, "Let me look.\n\nThe limit is 100 requests.");
  assert.deepEqual(response.sources, [
    { url: "https://docs.example.com/limits", title: "Limits" },
    { url: "https://example.com/pricing", title: "Pricing" },
  ]);
  assert.equal(response.usage.webSearches, 2);
  assert.equal(response.usage.outputTokens, 20);
});

test("OpenAI web search: the tool is offered with its sources, cited pages come first, and each call is counted", async () => {
  let body: Record<string, unknown> = {};
  const response = await new OpenAIAdapter("test-key", async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return sseResponse(
      openAiStreamFrames({
        chunks: ["The limit is 100 requests."],
        response: {
          id: "resp_web",
          model: "gpt-resolved",
          status: "completed",
          output: [
            { type: "web_search_call", status: "completed", action: { type: "search", queries: ["example limits"], sources: [{ type: "url", url: "https://example.com/pricing" }, { type: "url", url: "https://docs.example.com/limits" }] } },
            { type: "web_search_call", status: "completed", action: { type: "open_page", url: "https://docs.example.com/limits" } },
            {
              type: "message",
              content: [{ type: "output_text", text: "The limit is 100 requests.", annotations: [{ type: "url_citation", url: "https://docs.example.com/limits", title: "Limits", start_index: 0, end_index: 10 }] }],
            },
          ],
          usage: { input_tokens: 30, output_tokens: 8, total_tokens: 38 },
        },
      }),
    );
  }).invoke<string>({ model: "gpt-alias", system: "system", user: "user", webSearch: { maxSearches: 4 } });

  assert.deepEqual(body.tools, [{ type: "web_search" }]);
  assert.deepEqual(body.include, ["web_search_call.action.sources"]);
  assert.equal(body.max_tool_calls, 4);
  assert.equal(response.output, "The limit is 100 requests.");
  assert.deepEqual(response.sources, [{ url: "https://docs.example.com/limits", title: "Limits" }, { url: "https://example.com/pricing" }]);
  assert.equal(response.usage.webSearches, 2);
});

test("a call without web search offers no tool and reports no sources", async () => {
  let body: Record<string, unknown> = {};
  const response = await new AnthropicAdapter("test-key", async (_url, init) => {
    body = JSON.parse(String(init?.body));
    return sseResponse(anthropicStreamFrames({ chunks: ['{"recommendation":"wait"}'] }));
  }).invoke<{ recommendation: string }>({ model: "claude-alias", system: "system", user: "user", response: { name: "analysis", schema } });
  assert.equal(body.tools, undefined);
  assert.equal(response.sources, undefined);
  assert.equal(response.usage.webSearches, undefined);
});

test("the gateway refuses a web search with a structured response before calling the provider", async () => {
  let calls = 0;
  const adapter: ModelAdapter = {
    provider: "anthropic",
    async invoke() {
      calls += 1;
      throw new Error("not reached");
    },
  };
  const registry = new ModelRegistry([{ id: "claude", label: "Claude", provider: "anthropic", model: "claude-alias", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }]);
  await assert.rejects(
    () => new ModelGateway(registry, [adapter]).invoke("claude", { system: "system", user: "user", response: { name: "analysis", schema }, webSearch: { maxSearches: 2 } }),
    (error: unknown) => error instanceof ModelCallError && error.code === "invalid_request",
  );
  assert.equal(calls, 0);
});

test("structured output parsing failures are normalized", async () => {
  const fetchImpl: typeof fetch = async () =>
    sseResponse(
      openAiStreamFrames({
        chunks: ["not-json"],
        response: { model: "gpt-resolved-version", status: "completed" },
      }),
    );
  const adapter = new OpenAIAdapter("test-key", fetchImpl);

  await assert.rejects(
    () => adapter.invoke({ model: "gpt-alias", system: "system", user: "user", response: { name: "analysis", schema } }),
    (error: unknown) => error instanceof ModelCallError && error.code === "structured_output_invalid",
  );
});

test("transient HTTP errors are normalized as retryable", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(JSON.stringify({ error: { message: "temporarily unavailable" } }), { status: 503 });
  const adapter = new OpenAIAdapter("test-key", fetchImpl);

  await assert.rejects(
    () => adapter.invoke({ model: "gpt", system: "system", user: "user" }),
    (error: unknown) =>
      error instanceof ModelCallError && error.code === "transient_provider_error" && error.retryable,
  );
});

class FlakyAdapter implements ModelAdapter {
  readonly provider = "openai" as const;
  attempts = 0;

  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    this.attempts += 1;
    if (this.attempts < 3) {
      throw new ModelCallError("retry me", {
        code: "transient_provider_error",
        provider: this.provider,
        model: request.model,
        retryable: true,
      });
    }
    return {
      output: "ok" as T,
      rawText: "ok",
      provider: this.provider,
      requestedModel: request.model,
      model: request.model,
      latencyMs: 1,
      usage: {},
    };
  }
}

test("gateway retries only bounded retryable errors without changing model identity", async () => {
  const registry = new ModelRegistry([
    {
      id: "openai.primary",
      label: "OpenAI",
      provider: "openai",
      model: "gpt-fixed",
      family: "openai:gpt-fixed",
      capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true },
    },
  ]);
  const adapter = new FlakyAdapter();
  const gateway = new ModelGateway(registry, [adapter], { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0 });
  const response = await gateway.invoke<string>("openai.primary", { system: "system", user: "user" });

  assert.equal(response.requestedModel, "gpt-fixed");
  assert.equal(response.model, "gpt-fixed");
  assert.equal(response.configuredModelId, "openai.primary");
  assert.equal(response.family, "openai:gpt-fixed");
  assert.equal(response.attempts, 3);
  assert.equal(adapter.attempts, 3);
});

test("gateway does not retry permanent errors", async () => {
  let attempts = 0;
  const adapter: ModelAdapter = {
    provider: "openai",
    async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
      attempts += 1;
      throw new ModelCallError("bad request", {
        code: "invalid_request",
        provider: "openai",
        model: request.model,
      });
    },
  };
  const registry = new ModelRegistry([
    {
      id: "openai.primary",
      label: "OpenAI",
      provider: "openai",
      model: "gpt-fixed",
      family: "openai:gpt-fixed",
      capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true },
    },
  ]);
  const gateway = new ModelGateway(registry, [adapter]);

  await assert.rejects(() => gateway.invoke("openai.primary", { system: "s", user: "u" }));
  assert.equal(attempts, 1);
});

test("OpenAI adapter reports a response cut at the output ceiling as a truncation", async () => {
  const fetchImpl: typeof fetch = async () =>
    sseResponse(
      openAiStreamFrames({
        chunks: ['{"recommendation":"shi'],
        response: {
          id: "resp_2",
          model: "gpt-resolved-version",
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          usage: { input_tokens: 10, output_tokens: 16000, total_tokens: 16010 },
        },
      }),
    );

  await assert.rejects(
    () =>
      new OpenAIAdapter("test-key", fetchImpl).invoke<{ recommendation: string }>({
        model: "gpt-alias",
        system: "system",
        user: "user",
        maxOutputTokens: 16000,
        response: { name: "analysis", schema },
      }),
    (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "output_truncated");
      assert.equal(error.model, "gpt-resolved-version");
      assert.match(error.message, /output ceiling of 16000 tokens/);
      return true;
    },
  );
});

test("Anthropic adapter reports max_tokens as a truncation, not a schema failure", async () => {
  const fetchImpl: typeof fetch = async () =>
    sseResponse(
      anthropicStreamFrames({
        chunks: ['{"recommendation":"wai'],
        message: { id: "msg_2", model: "claude-resolved-version", usage: { input_tokens: 12 } },
        stopReason: "max_tokens",
        usage: { output_tokens: 4096 },
      }),
    );

  await assert.rejects(
    () =>
      new AnthropicAdapter("test-key", fetchImpl).invoke<{ recommendation: string }>({
        model: "claude-alias",
        system: "system",
        user: "user",
        maxOutputTokens: 4096,
        response: { name: "analysis", schema },
      }),
    (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "output_truncated");
      assert.equal(error.retryable, false);
      assert.match(error.message, /output ceiling of 4096 tokens/);
      assert.match(error.message, /COUNCIL_MAX_OUTPUT_TOKENS/);
      return true;
    },
  );
});

test("an invalid structured output carries the reason it was rejected", async () => {
  const fetchImpl: typeof fetch = async () =>
    sseResponse(
      openAiStreamFrames({
        chunks: ['{"recommendation": 42}'],
        response: { id: "resp_3", model: "gpt-resolved-version", status: "completed" },
      }),
    );

  await assert.rejects(
    () =>
      new OpenAIAdapter("test-key", fetchImpl).invoke<{ recommendation: string }>({
        model: "gpt-alias",
        system: "system",
        user: "user",
        response: {
          name: "analysis",
          schema,
          validate: (value) => {
            const record = value as { recommendation?: unknown };
            if (typeof record.recommendation !== "string") throw new Error("analysis: recommendation must be a string");
            return { recommendation: record.recommendation };
          },
        },
      }),
    (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "structured_output_invalid");
      assert.match(error.message, /analysis: recommendation must be a string/);
      return true;
    },
  );
});

// ---------------------------------------------------------------------------
// Streaming (#77)
// ---------------------------------------------------------------------------

test("a stream that stops mid-JSON is reported as a broken stream, not as a schema failure", async () => {
  // The distinction matters to whoever reads the trace: `structured_output_invalid`
  // means the model answered badly, and sends an operator hunting a schema bug.
  const fetchImpl: typeof fetch = async () =>
    sseResponse(openAiStreamFrames({ chunks: ['{"recommendation":"sh'] }));

  await assert.rejects(
    () =>
      new OpenAIAdapter("test-key", fetchImpl).invoke({
        model: "gpt-alias",
        system: "system",
        user: "user",
        response: { name: "analysis", schema },
      }),
    (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "network_error");
      assert.equal(error.retryable, false);
      assert.match(error.message, /ended after 21 characters without completing/);
      return true;
    },
  );
});

test("an Anthropic stream that never reaches message_stop is reported the same way", async () => {
  const fetchImpl: typeof fetch = async () =>
    sseResponse(anthropicStreamFrames({ chunks: ['{"recommendation":"wa'], complete: false }));

  await assert.rejects(
    () =>
      new AnthropicAdapter("test-key", fetchImpl).invoke({
        model: "claude-alias",
        system: "system",
        user: "user",
        response: { name: "analysis", schema },
      }),
    (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "network_error");
      assert.match(error.message, /without completing the response/);
      return true;
    },
  );
});

test("a stream that goes idle is abandoned, and says which knob governs it", async () => {
  // The model is thinking, or the connection is dead; from here the two look
  // the same, and silence is the only signal there is.
  const fetchImpl: typeof fetch = async (_url, init) =>
    sseResponse(openAiStreamFrames({ chunks: ['{"recommend'] }), { keepOpen: true, signal: init?.signal });

  await assert.rejects(
    () =>
      new OpenAIAdapter("test-key", fetchImpl).invoke({
        model: "gpt-alias",
        system: "system",
        user: "user",
        idleTimeoutMs: 1_000,
        response: { name: "analysis", schema },
      }),
    (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "timeout");
      assert.equal(error.retryable, false);
      assert.match(error.message, /sent nothing for 1000ms/);
      assert.match(error.message, /COUNCIL_CALL_IDLE_TIMEOUT_MS/);
      return true;
    },
  );
});

test("a stream that keeps talking past the invocation's deadline is cut at the deadline, not at a guess", async () => {
  // Deltas keep arriving, so the idle timer never fires; what ends the call is
  // the only hard limit left — what this invocation has to give.
  const fetchImpl: typeof fetch = async (_url, init) => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const timer = setInterval(() => {
          controller.enqueue(
            encoder.encode(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "." })}\n\n`),
          );
        }, 50);
        timer.unref?.();
        const stop = () => {
          clearInterval(timer);
          controller.error(init?.signal?.reason ?? new Error("aborted"));
        };
        init?.signal?.addEventListener("abort", stop, { once: true });
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  };

  await assert.rejects(
    () =>
      new OpenAIAdapter("test-key", fetchImpl).invoke({
        model: "gpt-alias",
        system: "system",
        user: "user",
        idleTimeoutMs: 60_000,
        timeoutMs: 180_000,
        deadlineAt: Date.now() + 1_500,
        response: { name: "analysis", schema },
      }),
    (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "timeout");
      assert.match(error.message, /this invocation had left/);
      return true;
    },
  );
});

test("the call ceiling is what the invocation has left, and the backstop when there is no deadline", () => {
  const now = 1_000_000;
  assert.equal(streamCeilingMs({ timeoutMs: 180_000 }, now), 180_000);
  // With a deadline the backstop steps aside entirely, in both directions:
  // the invocation's own budget is the ceiling, shorter or longer.
  assert.equal(streamCeilingMs({ timeoutMs: 180_000, deadlineAt: now + 60_000 }, now), 60_000 - STREAM_DEADLINE_RESERVE_MS);
  assert.equal(streamCeilingMs({ timeoutMs: 30_000, deadlineAt: now + 240_000 }, now), 240_000 - STREAM_DEADLINE_RESERVE_MS);
  // Nor does a deadline already gone leave a negative ceiling.
  assert.equal(streamCeilingMs({ timeoutMs: 180_000, deadlineAt: now - 5_000 }, now), 1_000);
});

test("a connection that dies before the first token is retried; one that dies mid-answer is not", async () => {
  const beforeAnyOutput: typeof fetch = async () => brokenStream(openAiStreamFrames({}));
  await assert.rejects(
    () => new OpenAIAdapter("test-key", beforeAnyOutput).invoke({ model: "gpt", system: "s", user: "u" }),
    (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "network_error");
      // Nothing was generated, so a second attempt costs nothing but latency.
      assert.equal(error.retryable, true);
      return true;
    },
  );

  const midAnswer: typeof fetch = async () => brokenStream(openAiStreamFrames({ chunks: ['{"recommendation":"sh'] }));
  await assert.rejects(
    () => new OpenAIAdapter("test-key", midAnswer).invoke({ model: "gpt", system: "s", user: "u" }),
    (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "network_error");
      // Those tokens are already billed and a stream cannot be resumed.
      assert.equal(error.retryable, false);
      return true;
    },
  );
});

test("an error delivered as a stream event is normalized like an HTTP one", async () => {
  const overloaded: typeof fetch = async () =>
    sseResponse([{ event: "error", data: { type: "error", error: { type: "overloaded_error", message: "Overloaded" } } }]);

  await assert.rejects(
    () => new AnthropicAdapter("test-key", overloaded).invoke({ model: "claude", system: "s", user: "u" }),
    (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "transient_provider_error");
      assert.equal(error.retryable, true);
      assert.equal(error.message, "Overloaded");
      return true;
    },
  );

  const failed: typeof fetch = async () =>
    sseResponse([
      { event: "response.failed", data: { type: "response.failed", response: { error: { code: "rate_limit_exceeded", message: "slow down" } } } },
    ]);

  await assert.rejects(
    () => new OpenAIAdapter("test-key", failed).invoke({ model: "gpt", system: "s", user: "u" }),
    (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "rate_limited");
      assert.equal(error.retryable, true);
      return true;
    },
  );
});

test("a cancelled call reports cancellation rather than a timeout", async () => {
  const controller = new AbortController();
  const fetchImpl: typeof fetch = async (_url, init) => {
    setTimeout(() => controller.abort(), 10).unref?.();
    return sseResponse(openAiStreamFrames({ chunks: ["{"] }), { keepOpen: true, signal: init?.signal });
  };

  await assert.rejects(
    () =>
      new OpenAIAdapter("test-key", fetchImpl).invoke({
        model: "gpt",
        system: "s",
        user: "u",
        idleTimeoutMs: 30_000,
        signal: controller.signal,
      }),
    (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "cancelled");
      return true;
    },
  );
});

test("a member that reasons for longer than its idle limit completes, because silence is what is measured", async () => {
  // The regression for #34: three members lost at once to one wall-clock
  // number. Here the call runs well past the limit that used to end it, and
  // survives because the stream never goes quiet for long.
  // Gaps of half the limit leave a wide margin for timers delayed on a busy
  // CI runner, where a 100 ms margin can be overrun.
  const idleTimeoutMs = 1_000;
  const fetchImpl: typeof fetch = async (_url, init) => {
    const encoder = new TextEncoder();
    const chunks = ['{"recommend', 'ation":"', 'ship"}'];
    const terminal = { type: "response.completed", response: { id: "resp_slow", model: "gpt-slow", status: "completed" } };
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        // Each gap is under the idle limit; their sum is several times it.
        await new Promise((resolve) => setTimeout(resolve, idleTimeoutMs / 2));
        if (init?.signal?.aborted) {
          controller.error(init.signal.reason);
          return;
        }
        if (sent < chunks.length) {
          const event = { type: "response.output_text.delta", delta: chunks[sent] };
          sent += 1;
          controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
          return;
        }
        controller.enqueue(encoder.encode(`event: ${terminal.type}\ndata: ${JSON.stringify(terminal)}\n\n`));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  };

  const startedAt = Date.now();
  const response = await new OpenAIAdapter("test-key", fetchImpl).invoke<{ recommendation: string }>({
    model: "gpt-alias",
    system: "system",
    user: "user",
    idleTimeoutMs,
    response: { name: "analysis", schema },
  });

  assert.deepEqual(response.output, { recommendation: "ship" });
  assert.ok(
    Date.now() - startedAt > idleTimeoutMs,
    "the call should have outlived the limit that used to end it",
  );
});

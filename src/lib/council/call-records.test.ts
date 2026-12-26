import assert from "node:assert/strict";
import test from "node:test";
import {
  ModelCallError,
  ModelGateway,
  ModelRegistry,
  type ModelAdapter,
  type ModelCallRecord,
  type ModelRequest,
  type ModelResponse,
  type StreamEvent,
  type StreamRequest,
} from "./providers";

const registry = new ModelRegistry([
  { id: "claude", label: "Claude", provider: "anthropic", model: "claude-sonnet", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } },
]);

function answering(seen: unknown[] = []): ModelAdapter {
  return {
    provider: "anthropic",
    async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
      seen.push(request);
      return {
        output: "ok" as T,
        rawText: "ok",
        provider: "anthropic",
        requestedModel: request.model,
        model: "claude-sonnet-20260901",
        latencyMs: 12,
        finishReason: "end_turn",
        usage: { inputTokens: 100, outputTokens: 50, cachedInputTokens: 400, cacheWriteInputTokens: 20 },
      };
    },
  };
}

test("the gateway records a successful call once, with its trace, settings, stop reason and tokens", async () => {
  const seen: unknown[] = [];
  const gateway = new ModelGateway(registry, [answering(seen)]);
  const records: ModelCallRecord[] = [];
  gateway.recordCall = (record) => {
    records.push(record);
  };

  await gateway.invoke("claude", {
    system: "s",
    user: "u",
    response: { name: "product_owner_spec", schema: { type: "object" } },
    reasoningEffort: "medium",
    maxOutputTokens: 8000,
    trace: { ownerId: "owner-1", projectId: "project-1", role: "product_owner" },
  });

  assert.deepEqual(records, [
    {
      ownerId: "owner-1",
      projectId: "project-1",
      role: "product_owner",
      purpose: "product_owner_spec",
      provider: "anthropic",
      configuredModelId: "claude",
      reasoningEffort: "medium",
      maxOutputTokens: 8000,
      webSearch: false,
      streamed: false,
      model: "claude-sonnet-20260901",
      attempt: 1,
      outcome: "succeeded",
      stopReason: "end_turn",
      latencyMs: 12,
      inputTokens: 100,
      outputTokens: 50,
      cachedInputTokens: 400,
      cacheWriteInputTokens: 20,
    },
  ]);
  // The trace stays in Kairen: the provider never receives it.
  assert.equal("trace" in (seen[0] as object), false);
});

test("the purpose defaults to web_research for a search and to text otherwise", async () => {
  const gateway = new ModelGateway(registry, [answering()]);
  const purposes: string[] = [];
  gateway.recordCall = (record) => {
    purposes.push(record.purpose);
  };
  await gateway.invoke("claude", { system: "s", user: "u", webSearch: { maxSearches: 2 } });
  await gateway.invoke("claude", { system: "s", user: "u" });
  await gateway.invoke("claude", { system: "s", user: "u", trace: { purpose: "named" } });
  assert.deepEqual(purposes, ["web_research", "text", "named"]);
});

test("a retried call leaves one record per attempt, each failure with its error code", async () => {
  let attempts = 0;
  const adapter: ModelAdapter = {
    provider: "anthropic",
    async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
      attempts += 1;
      if (attempts === 1) throw new ModelCallError("busy", { code: "rate_limited", provider: "anthropic", model: request.model, retryable: true });
      throw new ModelCallError("cut", { code: "output_truncated", provider: "anthropic", model: request.model });
    },
  };
  const gateway = new ModelGateway(registry, [adapter], { maxAttempts: 3, baseDelayMs: 0, maxDelayMs: 0 });
  const records: ModelCallRecord[] = [];
  gateway.recordCall = (record) => {
    records.push(record);
  };

  await assert.rejects(() => gateway.invoke("claude", { system: "s", user: "u" }));
  assert.deepEqual(
    records.map(({ attempt, outcome, errorCode, inputTokens }) => ({ attempt, outcome, errorCode, inputTokens })),
    [
      { attempt: 1, outcome: "retried", errorCode: "rate_limited", inputTokens: undefined },
      { attempt: 2, outcome: "failed", errorCode: "output_truncated", inputTokens: undefined },
    ],
  );
});

test("a recorder that fails does not fail the call", async () => {
  const gateway = new ModelGateway(registry, [answering()]);
  gateway.recordCall = async () => {
    throw new Error("database down");
  };
  const response = await gateway.invoke<string>("claude", { system: "s", user: "u" });
  assert.equal(response.output, "ok");
});

function streaming(events: StreamEvent[], seen: StreamRequest[] = []): ModelAdapter {
  return {
    ...answering(),
    async *stream(request: StreamRequest) {
      seen.push(request);
      for (const event of events) yield event;
    },
  };
}

const turn: StreamEvent[] = [
  { type: "text_delta", text: "hello" },
  { type: "usage", usage: { inputTokens: 30, outputTokens: 7, cacheReadTokens: 900, cacheWriteTokens: 60 } },
  { type: "end_turn", stopReason: "tool_use", model: "claude-sonnet-20260901" },
];

test("a streamed turn is passed through whole and recorded once, with its usage and stop reason", async () => {
  const seen: StreamRequest[] = [];
  const gateway = new ModelGateway(registry, [streaming(turn, seen)]);
  const records: ModelCallRecord[] = [];
  gateway.recordCall = (record) => {
    records.push(record);
  };

  const received: StreamEvent[] = [];
  for await (const event of gateway.stream("claude", { system: "s", messages: [{ role: "user", content: "q" }], maxOutputTokens: 1500, trace: { ownerId: "owner-1", runId: "run-1", role: "assistant", purpose: "assistant_turn" } })) {
    received.push(event);
  }

  assert.deepEqual(received, turn);
  assert.equal("trace" in seen[0], false);
  assert.equal(records.length, 1);
  const { latencyMs, ...record } = records[0];
  assert.ok(latencyMs >= 0);
  assert.deepEqual(record, {
    ownerId: "owner-1",
    runId: "run-1",
    role: "assistant",
    purpose: "assistant_turn",
    provider: "anthropic",
    configuredModelId: "claude",
    model: "claude-sonnet-20260901",
    maxOutputTokens: 1500,
    webSearch: false,
    streamed: true,
    attempt: 1,
    outcome: "succeeded",
    stopReason: "tool_use",
    inputTokens: 30,
    outputTokens: 7,
    cachedInputTokens: 900,
    cacheWriteInputTokens: 60,
  });
});

test("a streamed turn the caller stops reading is recorded as cancelled", async () => {
  const gateway = new ModelGateway(registry, [streaming(turn)]);
  const records: ModelCallRecord[] = [];
  gateway.recordCall = (record) => {
    records.push(record);
  };
  for await (const event of gateway.stream("claude", { system: "s", messages: [{ role: "user", content: "q" }] })) {
    if (event.type === "text_delta") break;
  }
  assert.equal(records.length, 1);
  assert.equal(records[0].outcome, "failed");
  assert.equal(records[0].errorCode, "cancelled");
});

test("an answer that fails its schema is recorded as failed with the tokens the provider billed", async () => {
  const { AnthropicAdapter } = await import("./providers");
  const { anthropicStreamFrames, sseResponse } = await import("./test-support");
  const fetchImpl: typeof fetch = async () =>
    sseResponse(anthropicStreamFrames({ chunks: ['{"unexpected":'], usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 50 } }));
  const gateway = new ModelGateway(registry, [new AnthropicAdapter("test-key", fetchImpl)], { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 });
  const records: ModelCallRecord[] = [];
  gateway.recordCall = (record) => {
    records.push(record);
  };
  await assert.rejects(
    () => gateway.invoke("claude", { system: "s", user: "u", response: { name: "documentation_review", schema: { type: "object" } } }),
    (error: unknown) => error instanceof ModelCallError && error.code === "structured_output_invalid",
  );
  assert.equal(records.length, 1);
  assert.equal(records[0].outcome, "failed");
  assert.equal(records[0].purpose, "documentation_review");
  assert.equal(records[0].inputTokens, 1200);
  assert.equal(records[0].outputTokens, 300);
  assert.equal(records[0].cachedInputTokens, 50);
});

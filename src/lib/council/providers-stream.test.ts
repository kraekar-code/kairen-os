import assert from "node:assert/strict";
import test from "node:test";
import { AnthropicAdapter, ModelCallError, OpenAIAdapter, type StreamEvent, type StreamMessage, type StreamRequest } from "./providers";
import { sseResponse, type SseFrameInput } from "./test-support";

// The request body a provider receives, read loosely: the tests assert on its shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SentBody = Record<string, any>;

const tools = [
  { name: "get_weather", description: "Weather", parameters: { type: "object", properties: { city: { type: "string" } } } },
];

const request: StreamRequest = {
  model: "m",
  system: "system",
  messages: [
    { role: "user", content: "weather in Paris?" },
    { role: "assistant", text: "Checking.", toolCalls: [{ id: "call_1", name: "get_weather", arguments: { city: "Paris" } }] },
    { role: "tool", toolCallId: "call_1", content: "sunny" },
  ],
  tools,
};

async function collect(stream: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function anthropicFrames(options: { tool?: boolean; complete?: boolean } = {}): SseFrameInput[] {
  const frames: SseFrameInput[] = [
    {
      event: "message_start",
      data: {
        type: "message_start",
        message: { id: "msg_1", model: "claude-x", usage: { input_tokens: 10, cache_read_input_tokens: 4, cache_creation_input_tokens: 2, output_tokens: 1 } },
      },
    },
    { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } } },
    { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } } },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
  ];
  if (options.tool) {
    frames.push(
      { event: "content_block_start", data: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "get_weather", input: {} } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"ci' } } },
      { event: "content_block_delta", data: { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: 'ty":"Paris"}' } } },
      { event: "content_block_stop", data: { type: "content_block_stop", index: 1 } },
    );
  }
  frames.push({
    event: "message_delta",
    data: { type: "message_delta", delta: { stop_reason: options.tool ? "tool_use" : "end_turn" }, usage: { output_tokens: 20 } },
  });
  if (options.complete !== false) frames.push({ event: "message_stop", data: { type: "message_stop" } });
  return frames;
}

function openAiFrames(options: { tool?: boolean; complete?: boolean } = {}): SseFrameInput[] {
  const frames: SseFrameInput[] = [
    { event: "response.created", data: { type: "response.created", response: { id: "resp_1" } } },
    { event: "response.output_text.delta", data: { type: "response.output_text.delta", delta: "Hel" } },
    { event: "response.output_text.delta", data: { type: "response.output_text.delta", delta: "lo" } },
  ];
  if (options.tool) {
    frames.push(
      { event: "response.output_item.added", data: { type: "response.output_item.added", item: { type: "function_call", id: "fc_1", call_id: "call_9", name: "get_weather" } } },
      { event: "response.function_call_arguments.delta", data: { type: "response.function_call_arguments.delta", item_id: "fc_1", delta: '{"ci' } },
      { event: "response.function_call_arguments.delta", data: { type: "response.function_call_arguments.delta", item_id: "fc_1", delta: 'ty":"Paris"}' } },
      { event: "response.function_call_arguments.done", data: { type: "response.function_call_arguments.done", item_id: "fc_1", arguments: '{"city":"Paris"}' } },
    );
  }
  if (options.complete !== false) {
    frames.push({
      event: "response.completed",
      data: {
        type: "response.completed",
        response: {
          id: "resp_1",
          model: "gpt-x",
          status: "completed",
          usage: { input_tokens: 30, output_tokens: 12, input_tokens_details: { cached_tokens: 8 } },
        },
      },
    });
  }
  return frames;
}

test("Anthropic stream(): text deltas, a tool call assembled from input_json_delta, then usage and end of turn", async () => {
  let sent: SentBody = {};
  const adapter = new AnthropicAdapter("key", async (_url, init) => {
    sent = JSON.parse(String(init?.body));
    return sseResponse(anthropicFrames({ tool: true }));
  });
  const events = await collect(adapter.stream(request));

  assert.deepEqual(events, [
    { type: "text_delta", text: "Hel" },
    { type: "text_delta", text: "lo" },
    { type: "tool_call", id: "toolu_1", name: "get_weather", arguments: { city: "Paris" } },
    { type: "usage", usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 4, cacheWriteTokens: 2 } },
    { type: "end_turn", stopReason: "tool_use", model: "claude-x" },
  ]);
  assert.equal(sent.stream, true);
  assert.equal(sent.system, "system");
  assert.deepEqual(sent.tools, [{ name: "get_weather", description: "Weather", input_schema: tools[0].parameters }]);
  assert.deepEqual(sent.messages[1].content, [
    { type: "text", text: "Checking." },
    { type: "tool_use", id: "call_1", name: "get_weather", input: { city: "Paris" } },
  ]);
  assert.deepEqual(sent.messages[2], { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "sunny" }] });
});

test("Anthropic stream(): tool results of one turn share one user message", async () => {
  let sent: SentBody = {};
  const adapter = new AnthropicAdapter("key", async (_url, init) => {
    sent = JSON.parse(String(init?.body));
    return sseResponse(anthropicFrames());
  });
  await collect(
    adapter.stream({
      model: "m",
      messages: [
        { role: "user", content: "go" },
        { role: "assistant", toolCalls: [{ id: "a", name: "t", arguments: {} }, { id: "b", name: "t", arguments: {} }] },
        { role: "tool", toolCallId: "a", content: "one" },
        { role: "tool", toolCallId: "b", content: "boom", isError: true },
      ],
    }),
  );
  assert.equal(sent.messages.length, 3);
  assert.equal(sent.messages[2].content.length, 2);
  assert.equal(sent.messages[2].content[1].is_error, true);
});

const withFiles: StreamMessage[] = [
  { role: "user", content: "[Attached file: shot.png]", files: [{ kind: "image", name: "shot.png", url: "https://files.example/shot.png" }, { kind: "pdf", name: "Spec.pdf", url: "https://files.example/spec.pdf" }] },
  { role: "user", content: "What is this?" },
];

test("Anthropic stream(): a user message's files follow its text as image and document blocks; a message without files stays a string", async () => {
  let sent: SentBody = {};
  const adapter = new AnthropicAdapter("key", async (_url, init) => {
    sent = JSON.parse(String(init?.body));
    return sseResponse(anthropicFrames());
  });
  await collect(adapter.stream({ model: "m", messages: withFiles }));
  assert.deepEqual(sent.messages, [
    {
      role: "user",
      content: [
        { type: "text", text: "[Attached file: shot.png]" },
        { type: "image", source: { type: "url", url: "https://files.example/shot.png" } },
        { type: "document", source: { type: "url", url: "https://files.example/spec.pdf" }, title: "Spec.pdf" },
      ],
    },
    { role: "user", content: "What is this?" },
  ]);
});

test("OpenAI stream(): a user message's files follow its text as input_image and input_file parts", async () => {
  let sent: SentBody = {};
  const adapter = new OpenAIAdapter("key", async (_url, init) => {
    sent = JSON.parse(String(init?.body));
    return sseResponse(openAiFrames());
  });
  await collect(adapter.stream({ model: "m", messages: withFiles }));
  assert.deepEqual(sent.input, [
    {
      role: "user",
      content: [
        { type: "input_text", text: "[Attached file: shot.png]" },
        { type: "input_image", image_url: "https://files.example/shot.png" },
        { type: "input_file", file_url: "https://files.example/spec.pdf" },
      ],
    },
    { role: "user", content: "What is this?" },
  ]);
});

test("Anthropic stream(): cacheStablePrefix marks the system prompt and the last tool with cache_control, and only then", async () => {
  const bodies: SentBody[] = [];
  const adapter = new AnthropicAdapter("key", async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return sseResponse(anthropicFrames());
  });
  const two = [...tools, { name: "other", description: "Other", parameters: { type: "object" as const, properties: {} } }];
  await collect(adapter.stream({ ...request, tools: two, cacheStablePrefix: true }));
  await collect(adapter.stream({ ...request, tools: two }));

  assert.deepEqual(bodies[0].system, [{ type: "text", text: "system", cache_control: { type: "ephemeral" } }]);
  assert.equal(bodies[0].tools[0].cache_control, undefined);
  assert.deepEqual(bodies[0].tools[1].cache_control, { type: "ephemeral" });
  assert.equal(bodies[1].system, "system");
  assert.equal(bodies[1].tools[1].cache_control, undefined);
  const lastBlock = (body: SentBody) => {
    const content = body.messages[body.messages.length - 1].content;
    return Array.isArray(content) ? content[content.length - 1] : content;
  };
  assert.deepEqual(lastBlock(bodies[0]).cache_control, { type: "ephemeral" });
  assert.equal(typeof lastBlock(bodies[1]) === "string" ? undefined : lastBlock(bodies[1]).cache_control, undefined);
});

test("Anthropic stream(): with cacheStablePrefix, only the last block of the conversation carries the moving cache mark", async () => {
  const bodies: SentBody[] = [];
  const adapter = new AnthropicAdapter("key", async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return sseResponse(anthropicFrames());
  });
  const messages: StreamMessage[] = [
    { role: "user", content: "question" },
    { role: "assistant", text: "", toolCalls: [{ id: "t1", name: "lookup", arguments: {} }, { id: "t2", name: "lookup", arguments: {} }] },
    { role: "tool", toolCallId: "t1", content: "one" },
    { role: "tool", toolCallId: "t2", content: "two" },
  ];
  await collect(adapter.stream({ ...request, messages, tools, cacheStablePrefix: true }));

  const sent = bodies[0].messages;
  assert.equal(sent[0].content, "question");
  assert.deepEqual(sent[2].content, [
    { type: "tool_result", tool_use_id: "t1", content: "one" },
    { type: "tool_result", tool_use_id: "t2", content: "two", cache_control: { type: "ephemeral" } },
  ]);
  // The caller's messages are left untouched.
  assert.deepEqual(messages[0], { role: "user", content: "question" });
});

test("Anthropic stream(): a text-only turn ends with end_turn and no tool call", async () => {
  const events = await collect(new AnthropicAdapter("key", async () => sseResponse(anthropicFrames())).stream(request));
  assert.deepEqual(events.map((event) => event.type), ["text_delta", "text_delta", "usage", "end_turn"]);
  assert.equal(events[3].type === "end_turn" && events[3].stopReason, "end_turn");
});

test("OpenAI stream(): text deltas, a function call from the argument events, then usage and end of turn", async () => {
  let sent: SentBody = {};
  const adapter = new OpenAIAdapter("key", async (_url, init) => {
    sent = JSON.parse(String(init?.body));
    return sseResponse(openAiFrames({ tool: true }));
  });
  const events = await collect(adapter.stream(request));

  assert.deepEqual(events, [
    { type: "text_delta", text: "Hel" },
    { type: "text_delta", text: "lo" },
    { type: "tool_call", id: "call_9", name: "get_weather", arguments: { city: "Paris" } },
    { type: "usage", usage: { inputTokens: 30, outputTokens: 12, cacheReadTokens: 8, cacheWriteTokens: 0 } },
    { type: "end_turn", stopReason: "tool_use", model: "gpt-x" },
  ]);
  assert.equal(sent.instructions, "system");
  assert.equal(sent.tools[0].type, "function");
  assert.deepEqual(sent.input.slice(1), [
    { role: "assistant", content: "Checking." },
    { type: "function_call", call_id: "call_1", name: "get_weather", arguments: '{"city":"Paris"}' },
    { type: "function_call_output", call_id: "call_1", output: "sunny" },
  ]);
});

test("OpenAI stream(): a text-only turn has no tool call and a truncated one reports max_tokens", async () => {
  const text = await collect(new OpenAIAdapter("key", async () => sseResponse(openAiFrames())).stream(request));
  assert.deepEqual(text.map((event) => event.type), ["text_delta", "text_delta", "usage", "end_turn"]);

  const cut = openAiFrames().slice(0, -1);
  cut.push({
    event: "response.incomplete",
    data: { type: "response.incomplete", response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } } },
  });
  const events = await collect(new OpenAIAdapter("key", async () => sseResponse(cut)).stream(request));
  const last = events[events.length - 1];
  assert.equal(last.type === "end_turn" && last.stopReason, "max_tokens");
});

for (const [name, make] of [
  ["Anthropic", (fetchImpl: typeof fetch) => new AnthropicAdapter("key", fetchImpl)],
  ["OpenAI", (fetchImpl: typeof fetch) => new OpenAIAdapter("key", fetchImpl)],
] as const) {
  test(`${name} stream(): an HTTP error is a ModelCallError`, async () => {
    const adapter = make(async () =>
      new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401, headers: { "content-type": "application/json" } }),
    );
    await assert.rejects(collect(adapter.stream(request)), (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "authentication");
      assert.equal(error.status, 401);
      return true;
    });
  });

  test(`${name} stream(): a network failure is a ModelCallError`, async () => {
    const adapter = make(async () => {
      throw new TypeError("fetch failed");
    });
    await assert.rejects(collect(adapter.stream(request)), (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "network_error");
      return true;
    });
  });

  test(`${name} stream(): a stream cut before its terminal event is a ModelCallError`, async () => {
    const frames = name === "Anthropic" ? anthropicFrames({ complete: false }) : openAiFrames({ complete: false });
    const adapter = make(async () => sseResponse(frames));
    await assert.rejects(collect(adapter.stream(request)), (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "network_error");
      return true;
    });
  });

  test(`${name} stream(): silence past idleTimeoutMs stops the stream`, async () => {
    const adapter = make(async (_url, init) => sseResponse([], { keepOpen: true, signal: init?.signal }));
    await assert.rejects(collect(adapter.stream({ ...request, idleTimeoutMs: 1_000 })), (error: unknown) => {
      assert.ok(error instanceof ModelCallError);
      assert.equal(error.code, "timeout");
      assert.match(error.message, /sent nothing for 1000ms/);
      return true;
    });
  });

  test(`${name} stream(): deadlineAt stops a stream that keeps talking`, async () => {
    const adapter = make(async (_url, init) => {
      const encoder = new TextEncoder();
      const frame =
        name === "Anthropic"
          ? `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "." } })}\n\n`
          : `event: response.output_text.delta\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "." })}\n\n`;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const timer = setInterval(() => controller.enqueue(encoder.encode(frame)), 50);
          timer.unref?.();
          init?.signal?.addEventListener(
            "abort",
            () => {
              clearInterval(timer);
              controller.error(init.signal?.reason ?? new Error("aborted"));
            },
            { once: true },
          );
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    });
    await assert.rejects(
      collect(adapter.stream({ ...request, idleTimeoutMs: 60_000, deadlineAt: Date.now() + 1_500 })),
      (error: unknown) => {
        assert.ok(error instanceof ModelCallError);
        assert.equal(error.code, "timeout");
        assert.match(error.message, /this invocation had left/);
        return true;
      },
    );
  });
}

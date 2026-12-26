import assert from "node:assert/strict";
import test from "node:test";
import { anthropicMessages, anthropicModel, ANTHROPIC_MESSAGES_URL, AnthropicStreamError } from "./anthropic-model";
import type { VeqiModelEvent } from "./engine";
import { collect } from "./test-support";

function sse(events: Array<Record<string, unknown>>, split = 7): ReadableStream<Uint8Array> {
  const text = events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join("");
  return new ReadableStream({
    start(controller) {
      // Frames cut at odd places, as a network delivers them.
      for (let at = 0; at < text.length; at += split) controller.enqueue(new TextEncoder().encode(text.slice(at, at + split)));
      controller.close();
    },
  });
}

const TOOL_TURN = [
  { type: "message_start", message: { usage: { input_tokens: 120, cache_read_input_tokens: 80 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Let me check." } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "list_missions" } },
  { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"sta' } },
  { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: 'tus":"open"}' } },
  { type: "content_block_stop", index: 1 },
  { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 30 } },
  { type: "message_stop" },
];

test("a streamed turn yields its text, its assembled tool call, its usage and its stop reason", async () => {
  const sent: Array<{ url: string; init: RequestInit }> = [];
  const model = anthropicModel({
    apiKey: "sk-test",
    model: "claude-sonnet-5-5",
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return new Response(sse(TOOL_TURN), { headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch,
  });
  const events = await collect<VeqiModelEvent>(
    model.stream({ system: "You are Veqi.", messages: [{ role: "user", content: "Open missions?" }], tools: [{ name: "list_missions", description: "Lists", parameters: { type: "object" } }], maxOutputTokens: 1500, deadlineAt: Date.now() + 10_000 }),
  );
  assert.deepEqual(events, [
    { type: "text_delta", text: "Let me check." },
    { type: "tool_call", id: "toolu_1", name: "list_missions", arguments: { status: "open" } },
    { type: "usage", usage: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 80, cacheWriteTokens: 0 } },
    { type: "end_turn", stopReason: "tool_use" },
  ]);
  assert.equal(sent[0].url, ANTHROPIC_MESSAGES_URL);
  const headers = sent[0].init.headers as Record<string, string>;
  assert.equal(headers["x-api-key"], "sk-test");
  const body = JSON.parse(String(sent[0].init.body)) as { model: string; stream: boolean; tools: Array<{ input_schema: unknown; cache_control?: unknown }>; system: Array<{ cache_control?: unknown }> };
  assert.equal(body.model, "claude-sonnet-5-5");
  assert.equal(body.stream, true);
  assert.deepEqual(body.tools[0].input_schema, { type: "object" });
  assert.ok(body.tools[0].cache_control && body.system[0].cache_control);
});

test("tool results of one turn travel in one user message, after the assistant's text and calls", () => {
  assert.deepEqual(
    anthropicMessages([
      { role: "user", content: "hi" },
      { role: "assistant", text: "Checking", toolCalls: [{ id: "a", name: "x", arguments: {} }, { id: "b", name: "y", arguments: { q: 1 } }] },
      { role: "tool", toolCallId: "a", content: "1" },
      { role: "tool", toolCallId: "b", content: "boom", isError: true },
    ]),
    [
      { role: "user", content: "hi" },
      { role: "assistant", content: [{ type: "text", text: "Checking" }, { type: "tool_use", id: "a", name: "x", input: {} }, { type: "tool_use", id: "b", name: "y", input: { q: 1 } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "1" }, { type: "tool_result", tool_use_id: "b", content: "boom", is_error: true }] },
    ],
  );
});

test("a user message's files follow its text as image and document blocks", () => {
  assert.deepEqual(anthropicMessages([{ role: "user", content: "[Attached file: a.png]", files: [{ kind: "image", name: "a.png", url: "https://f/a.png" }, { kind: "pdf", name: "b.pdf", url: "https://f/b.pdf" }] }]), [
    {
      role: "user",
      content: [
        { type: "text", text: "[Attached file: a.png]" },
        { type: "image", source: { type: "url", url: "https://f/a.png" } },
        { type: "document", source: { type: "url", url: "https://f/b.pdf" }, title: "b.pdf" },
      ],
    },
  ]);
});

test("an error status, an error event or a cut-off stream fails the turn", async () => {
  const run = (response: Response) =>
    collect(anthropicModel({ apiKey: "k", model: "m", fetch: (async () => response) as typeof fetch }).stream({ system: "s", messages: [{ role: "user", content: "hi" }], maxOutputTokens: 10, deadlineAt: Date.now() + 5000 }));
  await assert.rejects(run(Response.json({ error: { message: "overloaded" } }, { status: 529 })), (error: unknown) => error instanceof AnthropicStreamError && error.status === 529 && /overloaded/.test(error.message));
  await assert.rejects(run(new Response(sse([{ type: "error", error: { message: "bad" } }]))), /bad/);
  await assert.rejects(run(new Response(sse([TOOL_TURN[0], TOOL_TURN[2]]))), /cut off/);
});

test("a web search sends the web search tool and returns the notes, the cited pages first, and the searches it billed", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const model = anthropicModel({
    apiKey: "sk-test",
    model: "claude-sonnet-5-5",
    fetch: (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return Response.json({
        content: [
          { type: "server_tool_use", id: "srv_1", name: "web_search", input: { query: "acme" } },
          { type: "web_search_tool_result", tool_use_id: "srv_1", content: [{ type: "web_search_result", url: "https://b.test", title: "B" }, { type: "web_search_result", url: "https://a.test", title: "A" }] },
          { type: "text", text: "Acme sells widgets.", citations: [{ type: "web_search_result_location", url: "https://a.test", title: "A" }] },
        ],
        usage: { input_tokens: 400, output_tokens: 60, server_tool_use: { web_search_requests: 2 } },
      });
    }) as typeof fetch,
  });
  const found = await model.search!({ system: "Notes only.", query: "acme", maxSearches: 3, maxOutputTokens: 1500, deadlineAt: Date.now() + 10_000 });
  assert.deepEqual(sent[0].tools, [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }]);
  assert.equal(found.notes, "Acme sells widgets.");
  assert.deepEqual(found.sources, [{ url: "https://a.test", title: "A" }, { url: "https://b.test", title: "B" }]);
  assert.deepEqual(found.usage, { inputTokens: 400, outputTokens: 60, cacheReadTokens: 0, cacheWriteTokens: 0, webSearches: 2 });
});

test("a refused web search throws with the provider's message", async () => {
  const model = anthropicModel({ apiKey: "sk-test", model: "claude-sonnet-5-5", fetch: (async () => Response.json({ error: { message: "overloaded" } }, { status: 529 })) as unknown as typeof fetch });
  await assert.rejects(model.search!({ system: "s", query: "q", maxSearches: 1, maxOutputTokens: 100, deadlineAt: Date.now() + 10_000 }), (error: unknown) => error instanceof AnthropicStreamError && error.status === 529 && /overloaded/.test(error.message));
});

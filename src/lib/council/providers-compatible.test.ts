import assert from "node:assert/strict";
import test from "node:test";
import { CompatibleAdapter, ModelCallError, type StreamEvent, type StreamRequest } from "./providers";
import { jsonIn, thoughtFilter } from "./providers/compatible";
import { sseResponse } from "./test-support";

// The request body a provider receives, read loosely: the tests assert on its shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SentBody = Record<string, any>;

const chunk = (delta: unknown, finish: string | null = null, extra: object = {}) => ({ data: { id: "c1", model: "their-name", choices: [{ index: 0, delta, finish_reason: finish }], ...extra } });
const USAGE = { data: { id: "c1", choices: [], usage: { prompt_tokens: 30, completion_tokens: 7, total_tokens: 37, prompt_tokens_details: { cached_tokens: 10 } } } };
const DONE = { data: "[DONE]" };
const refuse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

/** A service that answers each request with what `reply` says of its body. */
function service(reply: (body: SentBody) => Response, apiKey?: string) {
  const sent: SentBody[] = [];
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as SentBody;
    sent.push(body);
    calls.push({ url, headers: init.headers as Record<string, string> });
    return reply(body);
  }) as unknown as typeof fetch;
  return { adapter: new CompatibleAdapter({ url: "https://api.example.com/v1", ...(apiKey ? { apiKey } : {}) }, fetchImpl), sent, calls };
}

async function collect(stream: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

const structured = { model: "m", system: "S", user: "U", response: { name: "answer", schema: { type: "object", properties: { ok: { type: "boolean" } } } } };

test("a structured answer is asked for by JSON schema, its usage counted, under the name the owner gave the model", async () => {
  const { adapter, sent, calls } = service(() => sseResponse([chunk({ content: '{"ok":' }), chunk({ content: "true}" }, "stop"), USAGE, DONE]), "key-1");
  const response = await adapter.invoke({ ...structured, context: "C", maxOutputTokens: 100 });
  assert.deepEqual(response.output, { ok: true });
  assert.deepEqual([response.provider, response.model, response.usage.inputTokens, response.usage.outputTokens, response.usage.cachedInputTokens], ["compatible", "m", 30, 7, 10]);
  assert.equal(calls[0].url, "https://api.example.com/v1/chat/completions");
  assert.equal(calls[0].headers.authorization, "Bearer key-1");
  assert.deepEqual(sent[0].messages, [{ role: "system", content: "S" }, { role: "user", content: "C\n\nU" }]);
  assert.equal(sent[0].response_format.type, "json_schema");
  assert.equal(sent[0].max_tokens, 8192);
});

test("a service without a key gets no authorization header", async () => {
  const { adapter, calls } = service(() => sseResponse([chunk({ content: "hi" }, "stop")]));
  assert.equal((await adapter.invoke({ model: "m", system: "S", user: "U" })).output, "hi");
  assert.equal("authorization" in calls[0].headers, false);
});

test("a field the service refuses is left out, then never sent again to that model", async () => {
  const { adapter, sent } = service((body) => {
    // Mistral's validation error, then DeepSeek's.
    if (body.stream_options) return refuse(422, { object: "error", message: { detail: [{ type: "extra_forbidden", loc: ["body", "stream_options"] }] } });
    if (body.response_format?.type === "json_schema") return refuse(400, { error: { message: "This response_format type is unavailable now" } });
    return sseResponse([chunk({ content: '```json\n{"ok":true}\n```' }, "stop"), DONE]);
  });
  assert.deepEqual((await adapter.invoke(structured)).output, { ok: true });
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[2].response_format, { type: "json_object" });
  assert.match(sent[2].messages[0].content, /JSON schema:\n\{"type":"object"/);
  await adapter.invoke(structured);
  assert.equal(sent.length, 4);
});

test("calls refused side by side each step down once", async () => {
  const { adapter, sent } = service((body) => (body.response_format?.type === "json_schema" ? refuse(400, { error: { message: "json_schema is not supported" } }) : sseResponse([chunk({ content: '{"ok":true}' }, "stop")])));
  await Promise.all([adapter.invoke(structured), adapter.invoke(structured)]);
  assert.deepEqual(sent.slice(2).map((body) => body.response_format), [{ type: "json_object" }, { type: "json_object" }]);
});

test("a refusal about something else is reported as it is, once", async () => {
  const { adapter, sent } = service(() => refuse(400, { error: { message: "context length exceeded" } }));
  await assert.rejects(adapter.invoke(structured), (error: ModelCallError) => error.code === "invalid_request" && /context length/.test(error.message));
  assert.equal(sent.length, 1);
});

const request: StreamRequest = {
  model: "m",
  system: "S",
  messages: [
    { role: "user", content: "weather?" },
    { role: "assistant", text: "Checking.", toolCalls: [{ id: "a", name: "get_weather", arguments: { city: "Paris" } }] },
    { role: "tool", toolCallId: "a", content: "boom", isError: true },
  ],
  tools: [{ name: "get_weather", description: "Weather", parameters: { type: "object" } }],
};

test("stream(): text, tool calls put together from their pieces, usage, end of turn", async () => {
  const { adapter, sent } = service(() =>
    sseResponse([
      chunk({ content: "Let me " }),
      chunk({ content: [{ type: "thinking", thinking: [] }, { type: "text", text: "see" }] }),
      chunk({ tool_calls: [{ index: 0, id: "t1", function: { name: "get_weather", arguments: '{"ci' } }] }),
      chunk({ tool_calls: [{ index: 0, function: { arguments: 'ty":"Rome"}' } }, { index: 1, id: "t2", function: { name: "get_weather", arguments: { city: "Oslo" } } }] }),
      chunk({}, "stop"),
      USAGE,
      DONE,
    ]),
  );
  assert.deepEqual(await collect(adapter.stream(request)), [
    { type: "text_delta", text: "Let me " },
    { type: "text_delta", text: "see" },
    { type: "tool_call", id: "t1", name: "get_weather", arguments: { city: "Rome" } },
    { type: "tool_call", id: "t2", name: "get_weather", arguments: { city: "Oslo" } },
    { type: "usage", usage: { inputTokens: 30, outputTokens: 7, cacheReadTokens: 10, cacheWriteTokens: 0 } },
    { type: "end_turn", stopReason: "tool_use", model: "m" },
  ]);
  assert.deepEqual(sent[0].messages.slice(2), [
    { role: "assistant", content: "Checking.", tool_calls: [{ id: "a", type: "function", function: { name: "get_weather", arguments: '{"city":"Paris"}' } }] },
    { role: "tool", tool_call_id: "a", content: "Error: boom" },
  ]);
});

test("stream(): a model that wants its past thoughts back is asked not to think", async () => {
  const { adapter, sent } = service((body) => (body.thinking ? sseResponse([chunk({ content: "ok" }, "stop")]) : refuse(400, { error: { message: "The reasoning_content in the thinking mode must be passed back" } })));
  await collect(adapter.stream(request));
  assert.deepEqual(sent.map((body) => body.thinking), [undefined, { type: "disabled" }]);
});

test("stream(): a model that takes tools only without effort gets none, and thinks again without tools", async () => {
  const { adapter, sent } = service((body) => (body.tools && body.reasoning_effort !== "none" ? refuse(400, { error: { message: "On this model, function tools conflict with the default 'reasoning_effort' in Chat Completions." } }) : sseResponse([chunk({ content: "ok" }, "stop")])));
  await collect(adapter.stream(request));
  await adapter.invoke({ model: "m", system: "S", user: "U" });
  assert.deepEqual(sent.map((body) => body.reasoning_effort), [undefined, "none", undefined]);
});

test("stream(): an image goes by its address, a PDF is named as unread", async () => {
  const { adapter, sent } = service(() => sseResponse([chunk({ content: "ok" }, "stop")]));
  await collect(adapter.stream({ model: "m", messages: [{ role: "user", content: "Look", files: [{ kind: "image", name: "a.png", url: "https://x/a.png" }, { kind: "pdf", name: "b.pdf", url: "https://x/b.pdf" }] }] }));
  const [text, image, ...rest] = sent[0].messages[0].content;
  assert.match(text.text, /^Look\n\n\[Attached: b\.pdf\. This model cannot open PDF files/);
  assert.deepEqual([image, rest], [{ type: "image_url", image_url: { url: "https://x/a.png" } }, []]);
});

test("an answer cut at its ceiling, a stream cut off and an error inside it are failures", async () => {
  const code = (frames: Parameters<typeof sseResponse>[0]) => service(() => sseResponse(frames)).adapter.invoke(structured).then(() => "none", (error: ModelCallError) => [error.code, error.retryable].join());
  assert.equal(await code([chunk({ content: '{"ok"' }, "length"), DONE]), "output_truncated,false");
  assert.equal(await code([chunk({ content: '{"ok"' })]), "network_error,false");
  assert.equal(await code([chunk({ content: "" }, null, { error: { code: 502, message: "Provider disconnected" } })]), "transient_provider_error,true");
  assert.equal(await code([chunk({ content: "no JSON here" }, "stop")]), "structured_output_invalid,false");
});

test("web search is refused without calling the service", async () => {
  const { adapter, sent } = service(() => sseResponse([DONE]));
  await assert.rejects(adapter.invoke({ model: "m", system: "S", user: "U", webSearch: { maxSearches: 1 } }), /no web search/);
  assert.equal(sent.length, 0);
});

test("the thoughts written before an answer are left out, wherever the stream cuts them", () => {
  const through = (...pieces: string[]) => {
    const filter = thoughtFilter();
    return pieces.map((piece) => filter.push(piece)).join("") + filter.end();
  };
  assert.equal(through("<th", "ink>hm", "m</thi", "nk>\n\nHello", " you"), "Hello you");
  assert.equal(through("<b>", "bold"), "<b>bold");
  assert.equal(through("<th"), "<th");
  assert.equal(through("<think>never ends"), "");
  assert.equal(jsonIn('Sure: {"a":{"b":1}} there'), '{"a":{"b":1}}');
});

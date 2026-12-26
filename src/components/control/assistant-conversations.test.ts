import assert from "node:assert/strict";
import test from "node:test";
import {
  assistantReducer,
  AssistantStreams,
  initialAssistantState,
  latestConversation,
  MAX_ACTIVE_STREAMS,
  pageItemFromPath,
  STREAM_LIMIT_MESSAGE,
  THREAD_NOT_LOADED,
  type AssistantAction,
  type AssistantState,
} from "./assistant-conversations";

function store() {
  const box = { state: initialAssistantState as AssistantState };
  const dispatch = (action: AssistantAction) => {
    box.state = assistantReducer(box.state, action);
    streams.observe(box.state);
  };
  const streams: AssistantStreams = new AssistantStreams(dispatch);
  return { box, dispatch, streams };
}

const encoder = new TextEncoder();
const frame = (data: object) => encoder.encode(`event: x\ndata: ${JSON.stringify(data)}\n\n`);

interface Call {
  body: { project: string; message: string; pageItem?: unknown };
  signal: AbortSignal;
  push: (chunk: Uint8Array) => void;
  end: () => void;
}

/** A fetch whose streams stay open until the test pushes into them. */
function mockFetch() {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start: (c) => (controller = c) });
    const signal = init.signal as AbortSignal;
    signal.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
    calls.push({ body: JSON.parse(init.body as string), signal, push: (chunk) => controller.enqueue(chunk), end: () => controller.close() });
    return new Response(body, { status: 200 });
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original) };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test("open keeps one conversation per id, activates it and reopens a minimized one", () => {
  let state = assistantReducer(initialAssistantState, { type: "open", id: "a", slug: "snapnotes", title: "Snapnotes" });
  state = assistantReducer(state, { type: "minimize", id: "a", minimized: true });
  state = assistantReducer(state, { type: "open", id: "a", slug: "snapnotes", title: "Snapnotes" });
  assert.equal(state.conversations.length, 1);
  assert.equal(state.activeId, "a");
  assert.equal(state.conversations[0].minimized, false);
});

test("latestConversation picks the conversation whose last question is most recent, or the latest created before any", () => {
  assert.equal(latestConversation([]), undefined);
  let state = assistantReducer(initialAssistantState, { type: "open", id: "a", slug: "one", title: "One" });
  state = assistantReducer(state, { type: "open", id: "b", slug: "one", title: "One" });
  state = assistantReducer(state, { type: "open", id: "c", slug: "two", title: "Two" });
  assert.equal(latestConversation(state.conversations)?.id, "c");
  assert.equal(latestConversation(state.conversations, "one")?.id, "b");
  state = assistantReducer(state, { type: "ask", id: "a", userId: "u", assistantId: "x", text: "Hi" });
  assert.equal(latestConversation(state.conversations)?.id, "a");
  assert.equal(latestConversation(state.conversations, "one")?.id, "a");
  assert.equal(latestConversation(state.conversations, "two")?.id, "c");
  assert.equal(latestConversation(state.conversations, "three"), undefined);
  // Activating or reopening is not activity.
  state = assistantReducer(state, { type: "activate", id: "b" });
  state = assistantReducer(state, { type: "open", id: "c", slug: "two", title: "Two" });
  assert.equal(latestConversation(state.conversations)?.id, "a");
});

test("the chat reducer is applied to its own conversation only", () => {
  let state = assistantReducer(initialAssistantState, { type: "open", id: "a", slug: "one", title: "One" });
  state = assistantReducer(state, { type: "open", id: "b", slug: "two", title: "Two" });
  state = assistantReducer(state, { type: "ask", id: "a", userId: "u", assistantId: "x", text: "Hi" });
  state = assistantReducer(state, { type: "chat", id: "a", action: { type: "text", text: "Hello" } });
  assert.equal(state.conversations[0].messages[1].content, "Hello");
  assert.equal(state.conversations[0].status, "streaming");
  assert.deepEqual(state.conversations[1].messages, []);
});

test("closing the active conversation activates another", () => {
  let state = assistantReducer(initialAssistantState, { type: "open", id: "a", slug: "one", title: "One" });
  state = assistantReducer(state, { type: "open", id: "b", slug: "two", title: "Two" });
  state = assistantReducer(state, { type: "close", id: "b" });
  assert.equal(state.activeId, "a");
});

test("each conversation sends its own slug and a stream finishes without a page", async () => {
  const fetchMock = mockFetch();
  try {
    const { box, dispatch, streams } = store();
    dispatch({ type: "open", id: "a", slug: "one", title: "One" });
    dispatch({ type: "open", id: "b", slug: "two", title: "Two" });
    const first = streams.send("a", "Q1");
    const second = streams.send("b", "Q2");
    await tick();
    assert.deepEqual(fetchMock.calls.map((call) => call.body.project), ["one", "two"]);
    // The owner navigates elsewhere: nothing aborts.
    assert.equal(fetchMock.calls[0].signal.aborted, false);
    fetchMock.calls[0].push(frame({ type: "text", text: "Answer" }));
    fetchMock.calls[0].push(frame({ type: "done" }));
    fetchMock.calls[0].end();
    await first;
    const a = box.state.conversations[0];
    assert.equal(a.messages[1].content, "Answer");
    assert.equal(a.messages[1].status, "done");
    assert.equal(a.status, "idle");
    assert.equal(box.state.conversations[1].status, "streaming");
    fetchMock.calls[1].end();
    await second;
  } finally {
    fetchMock.restore();
  }
});

test("a typed message sends no effort field; a question asked out loud sends its effort", async () => {
  const fetchMock = mockFetch();
  try {
    const { dispatch, streams } = store();
    dispatch({ type: "open", id: "a", slug: "one", title: "One" });
    dispatch({ type: "open", id: "b", slug: "two", title: "Two" });
    const typed = streams.send("a", "Typed");
    const spoken = streams.send("b", "Spoken", null, "simple");
    await tick();
    assert.deepEqual(fetchMock.calls[0].body, { project: "one", message: "Typed" });
    assert.deepEqual(fetchMock.calls[1].body, { project: "two", message: "Spoken", effort: "simple" });
    fetchMock.calls.forEach((call) => call.end());
    await Promise.all([typed, spoken]);
  } finally {
    fetchMock.restore();
  }
});

test("closing a conversation aborts its fetch and leaves the others running", async () => {
  const fetchMock = mockFetch();
  try {
    const { box, dispatch, streams } = store();
    dispatch({ type: "open", id: "a", slug: "one", title: "One" });
    dispatch({ type: "open", id: "b", slug: "two", title: "Two" });
    const first = streams.send("a", "Q1");
    const second = streams.send("b", "Q2");
    await tick();
    streams.close("a");
    await first;
    assert.equal(fetchMock.calls[0].signal.aborted, true);
    assert.equal(fetchMock.calls[1].signal.aborted, false);
    assert.deepEqual(box.state.conversations.map((conversation) => conversation.id), ["b"]);
    assert.equal(streams.activeCount, 1);
    fetchMock.calls[1].end();
    await second;
  } finally {
    fetchMock.restore();
  }
});

test("a long conversation sends the owner's message alone while the thread keeps every message: Veqi keeps the project's thread", async () => {
  const fetchMock = mockFetch();
  try {
    const { box, dispatch, streams } = store();
    dispatch({ type: "open", id: "a", slug: "one", title: "One" });
    for (let index = 0; index < 25; index++) {
      dispatch({ type: "ask", id: "a", userId: `u${index}`, assistantId: `a${index}`, text: `Q${index}` });
      dispatch({ type: "chat", id: "a", action: { type: "text", text: `A${index}` } });
      dispatch({ type: "chat", id: "a", action: { type: "done" } });
      dispatch({ type: "streamEnded", id: "a" });
    }
    const sending = streams.send("a", "Latest");
    await tick();
    assert.deepEqual(fetchMock.calls[0].body, { project: "one", message: "Latest" });
    assert.equal(box.state.conversations[0].messages.length, 52);
    fetchMock.calls[0].end();
    await sending;
  } finally {
    fetchMock.restore();
  }
});

test("a message over the limit is refused with a notice and no request or new message", async () => {
  const fetchMock = mockFetch();
  try {
    const { box, dispatch, streams } = store();
    dispatch({ type: "open", id: "a", slug: "one", title: "One" });
    await streams.send("a", "x".repeat(8001));
    assert.equal(fetchMock.calls.length, 0);
    assert.match(box.state.conversations[0].notice ?? "", /8000 characters/);
    assert.deepEqual(box.state.conversations[0].messages, []);
  } finally {
    fetchMock.restore();
  }
});

test("at the stream limit, sending is refused with a message and no request", async () => {
  const fetchMock = mockFetch();
  try {
    const { box, dispatch, streams } = store();
    const running: Promise<void>[] = [];
    for (let index = 0; index < MAX_ACTIVE_STREAMS + 1; index++) dispatch({ type: "open", id: `c${index}`, slug: `p${index}`, title: `P${index}` });
    for (let index = 0; index < MAX_ACTIVE_STREAMS; index++) running.push(streams.send(`c${index}`, "Q"));
    await tick();
    assert.equal(fetchMock.calls.length, MAX_ACTIVE_STREAMS);
    await streams.send(`c${MAX_ACTIVE_STREAMS}`, "One too many");
    assert.equal(fetchMock.calls.length, MAX_ACTIVE_STREAMS);
    const refused = box.state.conversations[MAX_ACTIVE_STREAMS];
    assert.equal(refused.notice, STREAM_LIMIT_MESSAGE);
    assert.deepEqual(refused.messages, []);
    streams.closeAll();
    await Promise.all(running);
  } finally {
    fetchMock.restore();
  }
});

test("pageItemFromPath maps mission, exploration and idea detail pages, and nothing else", () => {
  assert.deepEqual(pageItemFromPath("/projects/kairen/missions/5"), { kind: "mission", number: 5 });
  assert.deepEqual(pageItemFromPath("/projects/kairen/explore/12"), { kind: "exploration", number: 12 });
  assert.deepEqual(pageItemFromPath("/ideas/abc"), { kind: "idea", id: "abc" });
  assert.deepEqual(pageItemFromPath("/projects/kairen/missions/5/"), { kind: "mission", number: 5 });
  for (const path of [
    "/projects/kairen",
    "/projects/kairen/missions",
    "/projects/kairen/explore",
    "/projects/kairen/missions/0",
    "/projects/kairen/missions/abc",
    "/projects/kairen/missions/5/edit",
    "/projects/kairen/backlog/5",
    "/ideas",
    "/missions",
    "/",
    "",
  ]) {
    assert.equal(pageItemFromPath(path), null, path);
  }
});

test("each message carries the page item read when it is sent, and no pageItem field from another page", async () => {
  const fetchMock = mockFetch();
  try {
    const { dispatch, streams } = store();
    dispatch({ type: "open", id: "a", slug: "kairen", title: "Kairen" });
    const finish = async (sending: Promise<void>, index: number) => {
      await tick();
      fetchMock.calls[index].push(frame({ type: "text", text: "Answer" }));
      fetchMock.calls[index].push(frame({ type: "done" }));
      fetchMock.calls[index].end();
      await sending;
    };
    // The owner sends from Mission #5, navigates to Exploration #3, then to the project's Overview.
    await finish(streams.send("a", "help me", pageItemFromPath("/projects/kairen/missions/5")), 0);
    await finish(streams.send("a", "and this?", pageItemFromPath("/projects/kairen/explore/3")), 1);
    await finish(streams.send("a", "and now?", pageItemFromPath("/projects/kairen")), 2);
    assert.deepEqual(fetchMock.calls[0].body.pageItem, { kind: "mission", number: 5 });
    assert.deepEqual(fetchMock.calls[1].body.pageItem, { kind: "exploration", number: 3 });
    assert.ok(!("pageItem" in fetchMock.calls[2].body));
    assert.deepEqual(Object.keys(fetchMock.calls[2].body).sort(), ["message", "project"]);
  } finally {
    fetchMock.restore();
  }
});

test("opening a project loads its thread from the server before what the conversation holds; a thread that cannot be loaded says so", async () => {
  const original = globalThis.fetch;
  const urls: string[] = [];
  try {
    globalThis.fetch = (async (url: string) => {
      urls.push(url);
      return Response.json({ messages: [{ role: "user", content: "From WhatsApp" }, { role: "assistant", content: "Noted." }] });
    }) as typeof fetch;
    const { box, dispatch, streams } = store();
    dispatch({ type: "open", id: "a", slug: "snapnotes pro", title: "Snapnotes" });
    await streams.load("a", "snapnotes pro");
    assert.deepEqual(urls, ["/api/assistant?project=snapnotes%20pro"]);
    assert.deepEqual(box.state.conversations[0].messages.map((message) => [message.role, message.content, message.status]), [["user", "From WhatsApp", "done"], ["assistant", "Noted.", "done"]]);

    globalThis.fetch = (async () => Response.json({ error: "Project not found" }, { status: 404 })) as typeof fetch;
    dispatch({ type: "open", id: "b", slug: "gone", title: "Gone" });
    await streams.load("b", "gone");
    const failed = box.state.conversations.find((conversation) => conversation.id === "b");
    assert.deepEqual(failed?.messages, []);
    assert.equal(failed?.notice, THREAD_NOT_LOADED);
  } finally {
    globalThis.fetch = original;
  }
});

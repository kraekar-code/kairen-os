import assert from "node:assert/strict";
import test from "node:test";
import type { FocusConversationSummary } from "@/lib/control-plane/veqi-focus-wire";
import { applyFrame, focusReducer, focusTime, FocusStreams, groupConversations, NEW_CONVERSATION_TITLE, newConversationId, titleOf, type FocusAction, type FocusChatMessage, type FocusState } from "./veqi-focus-state";

const summary = (id: string, updatedAt: string, extra: Partial<FocusConversationSummary> = {}): FocusConversationSummary => ({ id, title: id, updatedAt, createdAt: updatedAt, pinned: false, projects: [], answering: false, unread: false, awaiting: false, failed: false, ...extra });

function run(actions: FocusAction[], state: FocusState = { conversations: [], activeId: null }): FocusState {
  return actions.reduce(focusReducer, state);
}

test("closing the session aborts the pending answer, frees it and refuses new sends", async () => {
  let signal: AbortSignal | undefined;
  const actions: FocusAction[] = [];
  const pending = (_url: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      signal = init?.signal ?? undefined;
      signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  const streams = new FocusStreams((action) => actions.push(action), { isBackground: () => false, fetch: pending as typeof fetch });
  const sending = streams.send("focus:a", { text: "hello", effort: "balanced", projects: [] });
  assert.equal(streams.activeCount, 1);
  streams.closeSession();
  await sending;
  assert.equal(signal?.aborted, true);
  assert.equal(streams.activeCount, 0);
  assert.equal(actions.some((action) => action.type === "frame" || action.type === "streamEnded"), false);
  const before = actions.length;
  await streams.send("focus:b", { text: "again", effort: "balanced", projects: [] });
  assert.equal(actions.length, before);
});

test("a new conversation is a draft until its first message, which names it", () => {
  const id = newConversationId("0f3c2a4e-1b2c-4d5e-8f90-123456789abc");
  let state = run([{ type: "new", id, at: "2026-10-23T10:00:00.000Z", projects: ["snapnotes"] }]);
  assert.deepEqual([state.activeId, state.conversations[0].title, state.conversations[0].draft, state.conversations[0].projects], [id, NEW_CONVERSATION_TITLE, true, ["snapnotes"]]);
  state = run([{ type: "ask", id, userId: "u", assistantId: "a", text: "Plan the v4.6.0 batch\nwith details", at: "2026-10-23T10:01:00.000Z" }], state);
  assert.equal(state.conversations[0].title, "Plan the v4.6.0 batch");
  assert.deepEqual(state.conversations[0].messages?.map((message) => [message.role, message.status]), [["user", "done"], ["assistant", "streaming"]]);
  // A second untouched draft replaces the first only when the first is empty.
  const other = newConversationId("1f3c2a4e-1b2c-4d5e-8f90-123456789abc");
  state = run([{ type: "new", id: other, at: "2026-10-23T10:02:00.000Z", projects: [] }], state);
  assert.equal(state.conversations.length, 2);
});

test("a deleted conversation leaves the list, and the open one frees the thread", () => {
  const listed = run([{ type: "listed", conversations: [summary("focus:a", "2026-10-23T10:00:00.000Z"), summary("focus:b", "2026-10-23T09:00:00.000Z")] }, { type: "activate", id: "focus:a" }]);
  const other = run([{ type: "deleted", id: "focus:b" }], listed);
  assert.deepEqual([other.conversations.map((c) => c.id), other.activeId], [["focus:a"], "focus:a"]);
  const open = run([{ type: "deleted", id: "focus:a" }], listed);
  assert.deepEqual([open.conversations.map((c) => c.id), open.activeId], [["focus:b"], null]);
});

test("frames build the answer: steps until text, cards with their project, then done", () => {
  let messages: FocusChatMessage[] = [{ id: "a", role: "assistant", content: "", createdAt: "", proposals: [], status: "streaming" }];
  messages = applyFrame(messages, { type: "step", label: "Reading src/app/page.tsx" });
  assert.equal(messages[0].step, "Reading src/app/page.tsx");
  messages = applyFrame(messages, { type: "text", text: "Here." });
  assert.equal(messages[0].step, undefined);
  messages = applyFrame(messages, { type: "proposal", project: "snapnotes", proposal: { kind: "mission", title: "T", request: "R" } });
  messages = applyFrame(messages, { type: "done" });
  assert.deepEqual([messages[0].content, messages[0].proposals[0].project, messages[0].status], ["Here.", "snapnotes", "done"]);
});

test("an answer that ends out of sight leaves its conversation unread, and awaiting when it holds a card", () => {
  const id = newConversationId("2f3c2a4e-1b2c-4d5e-8f90-123456789abc");
  let state = run([
    { type: "new", id, at: "2026-10-23T10:00:00.000Z", projects: [] },
    { type: "ask", id, userId: "u", assistantId: "a", text: "Go", at: "2026-10-23T10:00:00.000Z" },
    { type: "frame", id, frame: { type: "proposal", project: "snapnotes", proposal: { kind: "mission", title: "T", request: "R" } } },
    { type: "frame", id, frame: { type: "done" } },
  ]);
  state = run([{ type: "streamEnded", id, background: true }], state);
  assert.deepEqual([state.conversations[0].unread, state.conversations[0].awaiting, state.conversations[0].streaming, state.conversations[0].draft], [true, true, false, false]);
  state = run([{ type: "activate", id }], state);
  assert.equal(state.conversations[0].unread, false);
  // The server's list does not undo a stream still running here.
  const streaming = run([{ type: "ask", id, userId: "u2", assistantId: "a2", text: "Again", at: "2026-10-23T10:05:00.000Z" }, { type: "listed", conversations: [summary(id, "2026-10-23T10:05:00.000Z")] }], state);
  assert.equal(streaming.conversations[0].answering, true);
  assert.equal(streaming.conversations[0].messages?.length, 4);
});

test("the sidebar groups by day, pinned first, and filters by search and tab", () => {
  const now = new Date(2026, 9, 23, 12, 0);
  const at = (days: number) => new Date(2026, 9, 23 - days, 9, 0).toISOString();
  const list = [summary("today", at(0)), summary("yesterday", at(1), { preview: "TTS voices" }), summary("week", at(3)), summary("old", at(20)), summary("pinned", at(10), { pinned: true })];
  assert.deepEqual(groupConversations(list, now).map((group) => [group.label, group.conversations.map((conversation) => conversation.id)]), [["Pinned", ["pinned"]], ["Today", ["today"]], ["Yesterday", ["yesterday"]], ["This week", ["week"]], ["Older", ["old"]]]);
  assert.deepEqual(groupConversations(list, now, "pinned").flatMap((group) => group.conversations.map((conversation) => conversation.id)), ["pinned"]);
  assert.deepEqual(groupConversations(list, now, "week").flatMap((group) => group.conversations.map((conversation) => conversation.id)), ["today", "yesterday", "week"]);
  assert.deepEqual(groupConversations(list, now, "all", "tts").flatMap((group) => group.conversations.map((conversation) => conversation.id)), ["yesterday"]);
  assert.equal(focusTime(at(20), now), new Date(at(20)).toLocaleDateString("en-US", { month: "short", day: "numeric" }));
  assert.equal(titleOf("   "), NEW_CONVERSATION_TITLE);
});

test("the streams send the message with its effort and projects, and refuse one stream too many", async () => {
  const actions: FocusAction[] = [];
  const bodies: unknown[] = [];
  const answered: string[] = [];
  const encoder = new TextEncoder();
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('event: text\ndata: {"type":"text","text":"Hi"}\n\nevent: done\ndata: {"type":"done"}\n\n'));
        controller.close();
      },
    });
    return new Response(body, { status: 200 });
  }) as unknown as typeof fetch;
  const streams = new FocusStreams((action) => actions.push(action), { isBackground: () => false, onAnswered: (id) => answered.push(id), fetch: fakeFetch });
  const id = newConversationId("3f3c2a4e-1b2c-4d5e-8f90-123456789abc");
  await streams.send(id, { text: "Hello", effort: "complex", projects: ["snapnotes"] });
  assert.deepEqual(bodies, [{ conversation: id, message: "Hello", effort: "complex", projects: ["snapnotes"] }]);
  assert.deepEqual(actions.map((action) => action.type), ["ask", "frame", "frame", "streamEnded"]);
  assert.deepEqual(answered, [id]);

  await streams.send(id, { text: "x".repeat(20_001), effort: "simple", projects: [] });
  assert.equal(actions.at(-1)?.type, "notice");
});

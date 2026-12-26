import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { FocusConversationSummary } from "@/lib/control-plane/veqi-focus-wire";
import { IncognitoBadge, IncognitoToggle, VeqiFocus } from "./veqi-focus";
import { focusReducer, FocusStreams, groupConversations, incognitoFiles, incognitoHistory, listedConversations, notStarted, type FocusAction, type FocusChatMessage, type FocusState } from "./veqi-focus-state";

/** Mission #424: an incognito Veqi Focus conversation, live while it runs, kept and listed nowhere. */

const AT = "2026-10-27T10:00:00.000Z";
const BLOB = "https://store.public.blob.vercel-storage.com/missions/spec-abc123.pdf";
const summary = (id: string, extra: Partial<FocusConversationSummary> = {}): FocusConversationSummary => ({ id, title: id, updatedAt: AT, createdAt: AT, pinned: false, projects: [], answering: false, unread: false, awaiting: false, failed: false, ...extra });
const run = (actions: FocusAction[], state: FocusState = { conversations: [], activeId: null }) => actions.reduce(focusReducer, state);
const attached: FocusChatMessage = { id: "f-1", role: "user", content: "[Attached file: Spec.pdf]", createdAt: AT, proposals: [], attachments: [{ url: BLOB, name: "Spec.pdf", contentType: "application/pdf", size: 2048 }], status: "done" };

test("the incognito switch is offered on a new conversation before its first message, and only then", () => {
  const draft = run([{ type: "new", id: "focus:new", at: AT, projects: [] }]);
  assert.equal(notStarted(draft.conversations[0]), true);
  const on = run([{ type: "incognito", id: "focus:new", on: true }], draft);
  assert.equal(on.conversations[0].incognito, true, "the choice shows at once, nothing asked of the server");
  assert.equal(run([{ type: "incognito", id: "focus:new", on: false }], on).conversations[0].incognito, undefined);

  // Started: the switch is gone, and turning it now changes nothing.
  const started = run([{ type: "ask", id: "focus:new", userId: "u", assistantId: "a", text: "hi", at: AT }], on);
  assert.equal(notStarted(started.conversations[0]), false);
  assert.equal(run([{ type: "incognito", id: "focus:new", on: false }], started).conversations[0].incognito, true);
  const existing = run([{ type: "listed", conversations: [summary("focus:old")] }, { type: "activate", id: "focus:old" }]);
  assert.equal(notStarted(existing.conversations[0]), false);
  assert.equal(run([{ type: "incognito", id: "focus:old", on: true }], existing).conversations[0].incognito, undefined);
});

test("an incognito conversation is listed nowhere, during or after its session, and the list's refresh does not drop it while it runs", () => {
  let state = run([{ type: "listed", conversations: [summary("focus:old")] }, { type: "new", id: "focus:secret", at: AT, projects: [] }, { type: "incognito", id: "focus:secret", on: true }]);
  state = run([{ type: "ask", id: "focus:secret", userId: "u", assistantId: "a", text: "a secret", at: AT }, { type: "frame", id: "focus:secret", frame: { type: "text", text: "kept quiet" } }, { type: "frame", id: "focus:secret", frame: { type: "done" } }, { type: "streamEnded", id: "focus:secret", background: false }], state);
  assert.deepEqual(listedConversations(state.conversations).map((conversation) => conversation.id), ["focus:old"]);
  assert.deepEqual(groupConversations(listedConversations(state.conversations), new Date(AT)).flatMap((group) => group.conversations.map((conversation) => conversation.id)), ["focus:old"]);

  state = run([{ type: "listed", conversations: [summary("focus:old")] }], state);
  assert.ok(state.conversations.some((conversation) => conversation.id === "focus:secret"), "still open here while the session runs");
  assert.equal(state.activeId, "focus:secret");

  // Opening another conversation ends the session: nothing of it stays, not even a placeholder.
  const ended = run([{ type: "activate", id: "focus:old" }], state);
  assert.deepEqual(ended.conversations.map((conversation) => conversation.id), ["focus:old"]);
  const renewed = run([{ type: "new", id: "focus:next", at: AT, projects: [] }], state);
  assert.deepEqual(renewed.conversations.map((conversation) => conversation.id).sort(), ["focus:next", "focus:old"]);
});

test("an incognito turn sends the thread held here, with its files; the session's files are the ones it deletes", async () => {
  let state = run([{ type: "new", id: "focus:secret", at: AT, projects: [] }, { type: "incognito", id: "focus:secret", on: true }, { type: "attachedHere", id: "focus:secret", message: attached }]);
  assert.equal(state.conversations[0].draft, false);
  state = run([{ type: "ask", id: "focus:secret", userId: "u", assistantId: "a", text: "What is it?", at: AT }, { type: "frame", id: "focus:secret", frame: { type: "failure", message: "down" } }], state);
  const messages = state.conversations[0].messages ?? [];
  assert.deepEqual(incognitoHistory(messages), [
    { role: "user", content: "[Attached file: Spec.pdf]", attachments: attached.attachments },
    { role: "user", content: "What is it?" },
  ]);
  assert.deepEqual(incognitoFiles(state.conversations[0]), [BLOB]);

  const bodies: unknown[] = [];
  const fetchStub = (async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response("event: done\ndata: {}\n\n", { headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  const streams = new FocusStreams(() => undefined, { isBackground: () => false, fetch: fetchStub });
  await streams.send("focus:secret", { text: "Again", effort: "simple", projects: [], incognito: { history: incognitoHistory(messages) } });
  await streams.send("focus:plain", { text: "Hi", effort: "simple", projects: [] });
  assert.deepEqual(bodies[0], { conversation: "focus:secret", message: "Again", effort: "simple", projects: [], incognito: true, history: incognitoHistory(messages) });
  assert.equal((bodies[1] as { incognito?: boolean }).incognito, undefined);
});

test("the switch is a labelled header switch, off by default; the badge says Incognito in words", () => {
  const off = renderToStaticMarkup(<IncognitoToggle on={false} onChange={() => undefined} />);
  assert.match(off, /role="switch"/);
  assert.match(off, /aria-checked="false"/);
  assert.match(off, /aria-label="Incognito mode"/);
  assert.match(off, />Incognito<\/button>/);
  assert.match(off, /focus-visible:outline-accent/);
  assert.match(renderToStaticMarkup(<IncognitoToggle on onChange={() => undefined} />), /aria-checked="true"/);
  const badge = renderToStaticMarkup(<IncognitoBadge />);
  assert.match(badge, />Incognito<\/span>/);
  assert.match(badge, /rounded-full/);
  assert.doesNotMatch(badge, /(success|warning|danger)/, "informational, not a status color");
});

test("an existing conversation opened in Focus offers no incognito switch and shows no badge", () => {
  const html = renderToStaticMarkup(
    <VeqiFocus projects={[]} initial="O" initialConversations={[summary("focus:old", { title: "Roadmap" })]} initialId="focus:old" serverNow={AT} confirmAction={async () => ({ ok: true })} />,
  );
  assert.match(html, /Roadmap/);
  assert.doesNotMatch(html, /Incognito mode/);
  assert.doesNotMatch(html, /data-veqi-incognito/);
});

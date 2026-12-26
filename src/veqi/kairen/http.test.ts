import assert from "node:assert/strict";
import test from "node:test";
import { fakeConnector, scriptedModel, testCore } from "@/veqi/core/test-support";
import { signAssertion } from "@/veqi/core/assertion";
import { handleVeqiRequest, parseContext, type VeqiHttpDeps } from "@/veqi/core/api";
import { kairenIdentity } from "./connector";

const BASE = "https://kairen.example.com/api/veqi/v1";

function setup(options: { signedIn?: boolean; enabled?: boolean; turns?: Parameters<typeof scriptedModel>[0] } = {}) {
  const model = scriptedModel(options.turns ?? [{ text: "Hello from Veqi" }]);
  const connector = fakeConnector("kairen", (turn) => ({ instructions: `in ${turn.context.app?.workspace ?? "nowhere"}`, tools: [], invoke: async () => ({ kind: "result", content: null }) }), {
    recognize: (url) => (url.origin === "https://kairen.example.com" ? { workspace: url.pathname.split("/")[2] } : undefined),
  });
  const core = testCore({ model, connectors: [connector], connectorForProvider: { kairen: "kairen" } });
  let signedIn = options.signedIn ?? true;
  const deps: VeqiHttpDeps = { veqi: { ...core, origins: new Set() }, session: async () => (signedIn ? kairenIdentity({ id: "google_1", email: "o@example.com", name: "Owner" }) : null) };
  const call = (method: string, path: string, init: { body?: unknown; headers?: Record<string, string> } = {}) =>
    handleVeqiRequest(deps, new Request(`${BASE}/${path}`, { method, headers: { "content-type": "application/json", ...init.headers }, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) }), path.split("?")[0].split("/"));
  return { core, model, connector, deps, call, signOut: () => (signedIn = false) };
}

test("without a session or a token the API answers 401, and a forged token is refused", async () => {
  const { call } = setup({ signedIn: false });
  assert.equal((await call("GET", "me")).status, 401);
  assert.equal((await call("GET", "me", { headers: { authorization: "Bearer veqi_forged" } })).status, 401);
});

test("a signed-in Kairen user gets a device token; the token then works alone, cannot mint another, and stops once revoked", async () => {
  const { call, signOut } = setup();
  const issued = await call("POST", "auth/token", { body: { label: "Chrome" }, headers: { origin: "chrome-extension://abc" } });
  assert.equal(issued.status, 201);
  const { token, id } = (await issued.json()) as { token: string; id: string };
  signOut();
  const auth = { authorization: `Bearer ${token}` };
  const me = (await (await call("GET", "me", { headers: auth })).json()) as { account: { identities: Array<{ provider: string; subject: string }> }; connections: Array<{ connector: string; name: string }> };
  assert.deepEqual(me.account.identities.map((identity) => [identity.provider, identity.subject]), [["kairen", "google_1"], ["google", "1"]]);
  assert.deepEqual(me.connections.map((connection) => [connection.connector, connection.name]), [["kairen", "Kairen"]]);
  assert.equal((await call("POST", "auth/token", { body: {}, headers: auth })).status, 403);
  const tokens = (await (await call("GET", "tokens", { headers: auth })).json()) as { tokens: Array<Record<string, unknown>> };
  assert.equal(tokens.tokens.length, 1);
  assert.ok(!("hash" in tokens.tokens[0]));
  assert.equal((await call("DELETE", `tokens/${id}`, { headers: auth })).status, 200);
  assert.equal((await call("GET", "me", { headers: auth })).status, 401);
});

test("a cookie-authenticated write from another site is refused", async () => {
  const { call } = setup();
  assert.equal((await call("POST", "memory", { body: { content: "x" }, headers: { origin: "https://evil.example.com" } })).status, 403);
  assert.equal((await call("POST", "memory", { body: { content: "x" }, headers: { origin: "https://kairen.example.com" } })).status, 201);
});

test("chat streams Veqi's events, recognises a shared Kairen page and keeps the conversation for the next turn", async () => {
  const { call, connector } = setup({ turns: [{ text: "Hello from Veqi" }, { text: "Again" }] });
  const response = await call("POST", "chat", { body: { message: "What is this page?", context: { page: { url: "https://kairen.example.com/projects/filmlab", title: "Filmlab" } } } });
  assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
  const frames = (await response.text())
    .split("\n\n")
    .filter(Boolean)
    .map((frame) => JSON.parse(frame.split("\ndata: ")[1]) as { type: string; id?: string });
  assert.deepEqual(frames.map((frame) => frame.type), ["conversation", "text", "done"]);
  assert.deepEqual(connector.turns[0].context.app, { connector: "kairen", workspace: "filmlab" });
  assert.equal(connector.turns[0].context.surface, "api");

  const conversations = (await (await call("GET", "conversations")).json()) as { conversations: Array<{ id: string; title: string }> };
  assert.deepEqual(conversations.conversations.map((conversation) => conversation.title), ["What is this page?"]);
  const thread = (await (await call("GET", `conversations/${frames[0].id}`)).json()) as { messages: Array<{ content: string }> };
  assert.deepEqual(thread.messages.map((message) => message.content), ["What is this page?", "Hello from Veqi"]);
});

test("chat refuses an empty message, a non-http page and an oversized selection", async () => {
  const { call } = setup();
  assert.equal((await call("POST", "chat", { body: { message: " " } })).status, 400);
  assert.equal((await call("POST", "chat", { body: { message: "hi", context: { page: { url: "javascript:alert(1)" } } } })).status, 400);
  assert.equal((await call("POST", "chat", { body: { message: "hi", context: { page: { url: "https://a.example", selection: "x".repeat(8001) } } } })).status, 400);
  assert.deepEqual(parseContext({ app: { connector: "kairen", workspace: "filmlab" } }, "extension"), { surface: "extension", app: { connector: "kairen", workspace: "filmlab" } });
});

test("the user reviews and deletes memories, edits the profile and narrows a connection's grants", async () => {
  const { call } = setup();
  const created = (await (await call("POST", "memory", { body: { content: "Prefers French" } })).json()) as { memory: { id: string; scope: unknown } };
  assert.deepEqual(created.memory.scope, { kind: "personal" });
  assert.equal(((await (await call("GET", "memory")).json()) as { memory: unknown[] }).memory.length, 1);
  assert.equal((await call("DELETE", `memory/${created.memory.id}`)).status, 204);
  assert.equal((await call("DELETE", `memory/${created.memory.id}`)).status, 404);

  const profile = (await (await call("PATCH", "me/profile", { body: { memoryEnabled: false } })).json()) as { profile: { memoryEnabled: boolean } };
  assert.equal(profile.profile.memoryEnabled, false);
  assert.equal((await call("PATCH", "me/profile", { body: { personality: { preset: "nope" } } })).status, 400);

  const narrowed = (await (await call("PATCH", "connections/kairen", { body: { grants: { execute: false } } })).json()) as { connection: { grants: Record<string, boolean> } };
  assert.equal(narrowed.connection.grants.execute, false);
  assert.equal((await call("PATCH", "connections/github", { body: { status: "revoked" } })).status, 404);
  assert.equal((await call("GET", "nowhere")).status, 404);
});

test("only Kairen, the browser and Veqi's own tokens reach the API: another application's assertion is refused, and a connection to an application Veqi no longer serves is not shown", async () => {
  const { core, call } = setup();
  await call("GET", "me");
  const account = (await core.accounts.find("kairen", "google_1"))!;
  const at = "2026-12-01T00:00:00.000Z";
  await core.store.linkIdentity(account.id, { provider: "gone", subject: "o@example.com", linkedAt: at });
  await core.store.saveConnection({ accountId: account.id, connector: "gone", subject: "o@example.com", status: "active", grants: { read: true, propose: true, write: true, execute: true }, createdAt: at, updatedAt: at });

  const me = (await (await call("GET", "me")).json()) as { connections: Array<{ connector: string }> };
  assert.deepEqual(me.connections.map((connection) => connection.connector), ["kairen"]);
  const assertion = signAssertion("s".repeat(40), { aud: "veqi", sub: "o@example.com", email: "o@example.com" });
  assert.equal((await call("POST", "chat", { body: { message: "hi" }, headers: { authorization: `Bearer ${assertion}` } })).status, 401);
  assert.equal((await call("POST", "connections/kairen", { body: {} })).status, 404);
  const answer = await call("POST", "chat", { body: { message: "hi" } });
  assert.match(await answer.text(), /Hello from Veqi/, "the leftover connection does not break a turn");
});

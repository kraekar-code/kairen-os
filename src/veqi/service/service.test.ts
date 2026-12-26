import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import type { AgentRole } from "@/lib/control-plane/domain/types";
import { createHarness, OWNER } from "@/lib/control-plane/test-harness";
import { makeMission } from "@/lib/control-plane/testing";
import { ANTHROPIC_MESSAGES_URL } from "@/veqi/core/anthropic-model";
import { signAssertion } from "@/veqi/core/assertion";
import { GOOGLE_TOKEN_URL } from "@/veqi/core/google-signin";
import { MemoryVeqiStore } from "@/veqi/core/store";
import { createKairenConnector, createTurnRegistry } from "@/veqi/kairen/connector";
import { handleKairenMcp } from "@/veqi/kairen/mcp-server";
import { createVeqiService } from "./app";
import { serve } from "./node";

const SECRET = "c".repeat(40);
const KAIREN = "https://kairen.example.com";
const VEQI = "https://veqi.example.com";
const REDIRECT = "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/veqi";
const VERIFIER = "v".repeat(43);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const GOOGLE_SUB = OWNER.replace(/^google_/, "");

/** Kairen with one project and one mission, its MCP endpoint answering in process. */
async function kairen() {
  const harness = createHarness({});
  const project = await harness.createProject();
  const team = (await harness.store.getOwnerTeam(OWNER))!;
  await harness.store.saveOwnerTeam({ ...team, team: [...team.team, { role: "assistant" as AgentRole, agentId: "claude" }] });
  await harness.store.createMission(makeMission(1, { projectId: project.id, title: "Share notes", status: "in_progress" }));
  const connector = createKairenConnector({ service: harness.service, store: harness.store, agents: harness.agents, gateway: { registry: { get: () => undefined } } as never, origins: new Set(), turns: createTurnRegistry(), admits: () => true, recordRuns: false });
  return { harness, project, mcp: (request: Request) => handleKairenMcp({ connector, secret: SECRET, allowedEmails: "owner@example.com" }, request) };
}

function sse(events: Array<Record<string, unknown>>): Response {
  return new Response(events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

function modelTurn(text: string, call?: { id: string; name: string; input: unknown }): Response {
  return sse([
    { type: "message_start", message: { usage: { input_tokens: 10 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    ...(call
      ? [
          { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: call.id, name: call.name } },
          { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) } },
          { type: "content_block_stop", index: 1 },
        ]
      : []),
    { type: "message_delta", delta: { stop_reason: call ? "tool_use" : "end_turn" }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ]);
}

test("Veqi's own service: a Google sign-in with no Kairen session, then a turn that lists a Kairen project's missions over MCP", async () => {
  const { mcp, project } = await kairen();
  const modelRequests: Array<{ system: string; tools?: Array<{ name: string }>; messages: unknown[] }> = [];
  const turns = [modelTurn("Let me look. ", { id: "toolu_1", name: "list_missions", input: {} }), modelTurn("Mission #1, Share notes, is in progress.")];
  let nonce = "";
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === ANTHROPIC_MESSAGES_URL) {
      modelRequests.push(JSON.parse(String(init?.body)));
      return turns.shift() ?? modelTurn("done");
    }
    if (url === GOOGLE_TOKEN_URL) {
      const claims = { iss: "https://accounts.google.com", aud: "veqi-client", sub: GOOGLE_SUB, email: "owner@example.com", email_verified: true, nonce, exp: Math.floor(Date.now() / 1000) + 600 };
      return Response.json({ id_token: `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y` });
    }
    if (url === `${KAIREN}/api/veqi/connectors/kairen/mcp`) return mcp(new Request(url, init));
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;

  const service = createVeqiService(
    { ANTHROPIC_API_KEY: "sk-test", VEQI_GOOGLE_CLIENT_ID: "veqi-client", VEQI_GOOGLE_CLIENT_SECRET: "g", VEQI_SECRET: "s".repeat(40), KAIREN_URL: KAIREN, VEQI_CONNECTOR_SECRET: SECRET, VEQI_PUBLIC_URL: VEQI },
    { store: new MemoryVeqiStore(), fetch: fetchImpl },
  );
  const call = (pathAndQuery: string, init: RequestInit = {}) => service.handle(new Request(`${VEQI}${pathAndQuery}`, init));

  const health = (await (await call("/healthz")).json()) as Record<string, boolean>;
  assert.deepEqual(health, { ok: true, kairen: true, model: true, google: true });

  // The extension's Google sign-in, against the service alone.
  const start = await call(`/api/veqi/v1/auth/google/start?challenge=${CHALLENGE}&redirect_uri=${encodeURIComponent(REDIRECT)}`);
  const authorize = new URL(start.headers.get("location") ?? "");
  assert.equal(authorize.searchParams.get("redirect_uri"), `${VEQI}/api/veqi/v1/auth/google/callback`);
  nonce = authorize.searchParams.get("nonce") ?? "";
  const back = new URL((await call(`/api/veqi/v1/auth/google/callback?code=g&state=${encodeURIComponent(authorize.searchParams.get("state") ?? "")}`)).headers.get("location") ?? "");
  const issued = (await (await call("/api/veqi/v1/auth/google/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: back.searchParams.get("code"), verifier: VERIFIER }) })).json()) as { token: string; account: { id: string } };
  const auth = { authorization: `Bearer ${issued.token}` };

  const me = (await (await call("/api/veqi/v1/me", { headers: auth })).json()) as { account: { id: string; identities: Array<{ provider: string; subject: string }> }; connections: Array<{ connector: string }> };
  assert.equal(me.account.id, issued.account.id);
  assert.deepEqual(me.account.identities.map((identity) => `${identity.provider}:${identity.subject}`), [`google:${GOOGLE_SUB}`, `kairen:${OWNER}`]);
  assert.deepEqual(me.connections.map((connection) => connection.connector), ["kairen"]);

  // A turn from a Kairen project's page: Kairen's tools come over MCP, under their own names.
  const chat = await call("/api/veqi/v1/chat", { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ message: "How is this project going?", context: { page: { url: `${KAIREN}/projects/${project.slug}/missions/1` } } }) });
  const frames = (await chat.text()).split("\n\n").filter(Boolean).map((frame) => JSON.parse(frame.split("\ndata: ")[1]) as { type: string; text?: string });
  assert.deepEqual(frames.map((frame) => frame.type), ["conversation", "text", "text", "done"]);
  assert.ok(modelRequests[0].tools?.some((tool) => tool.name === "list_missions"));
  assert.match(JSON.stringify(modelRequests[0].system), /Current page: the owner is viewing Mission #1/);
  assert.match(JSON.stringify(modelRequests[1].messages), /Share notes/);
});

test("Kairen's MCP endpoint refuses a forged or stale assertion and an email Kairen no longer admits, and grades its tools", async () => {
  const { mcp, project } = await kairen();
  const rpc = (token: string, body: unknown, headers: Record<string, string> = {}) =>
    mcp(new Request(`${KAIREN}/api/veqi/connectors/kairen/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
  const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  assert.equal((await rpc("veqi1.forged.sig", list)).status, 401);
  assert.equal((await rpc(signAssertion("d".repeat(40), { aud: "kairen", sub: OWNER, email: "owner@example.com" }), list)).status, 401);
  assert.equal((await rpc(signAssertion(SECRET, { aud: "kairen", sub: OWNER, email: "owner@example.com" }, Date.now() - 10 * 60_000), list)).status, 401);
  assert.equal((await rpc(signAssertion(SECRET, { aud: "kairen", sub: OWNER, email: "gone@example.com" }), list)).status, 403);

  const token = signAssertion(SECRET, { aud: "kairen", sub: OWNER, email: "owner@example.com" });
  const tools = ((await (await rpc(token, list, { "x-veqi-workspace": project.slug })).json()) as { result: { tools: Array<{ name: string; _meta: Record<string, string> }> } }).result.tools;
  const access = Object.fromEntries(tools.map((tool) => [tool.name, tool._meta["veqi/access"]]));
  assert.equal(access.list_missions, "read");
  assert.equal(access.prepare_mission, "propose");
  assert.equal(access.execute_merge, "execute");

  const card = (await (await rpc(token, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "prepare_mission", arguments: { title: "Dark mode", request: "Add a dark mode" } } }, { "x-veqi-workspace": project.slug })).json()) as { result: { _meta: Record<string, unknown> } };
  assert.deepEqual(card.result._meta["veqi/card"], { type: "assistant_proposal", payload: { kind: "mission", title: "Dark mode", request: "Add a dark mode" } });
  // Outside a project, only the project list.
  const outside = ((await (await rpc(token, list)).json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((tool) => tool.name);
  assert.deepEqual(outside, ["list_projects"]);
  assert.equal((await rpc(token, { jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
});

test("the service answers over a real Node server, its event stream included", async () => {
  const service = createVeqiService({ ANTHROPIC_API_KEY: "k" }, { store: new MemoryVeqiStore() });
  const server = serve(service, { port: 0, log: () => undefined });
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    assert.deepEqual(await (await fetch(`${base}/healthz`)).json(), { ok: true, kairen: false, model: true, google: false });
    assert.equal((await fetch(`${base}/api/veqi/v1/me`)).status, 401);
    assert.equal((await fetch(`${base}/elsewhere`)).status, 404);
  } finally {
    server.close();
  }
  assert.throws(() => createVeqiService({}), /VEQI_DATABASE_URL is required/);
});

test("Veqi's service imports nothing from Kairen", () => {
  const dir = path.join(process.cwd(), "src", "veqi", "service");
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))) {
    for (const [, specifier] of readFileSync(path.join(dir, file), "utf8").matchAll(/\bfrom\s+"([^"]+)"/g)) {
      assert.ok(specifier.startsWith("./") || specifier.startsWith("../core/") || specifier.startsWith("node:") || specifier === "@neondatabase/serverless", `${file} imports ${specifier}`);
    }
  }
});

test("Veqi's tables move to its own database, and a second run refreshes rather than duplicates", async () => {
  const { createPgliteSqlClient } = await import("@/lib/council/pglite-support");
  const { PostgresVeqiStore } = await import("@/veqi/core/postgres-store");
  const { copyVeqiDatabase } = await import("./copy-database");
  const { testCore } = await import("@/veqi/core/test-support");
  const [from, to] = await Promise.all([createPgliteSqlClient(), createPgliteSqlClient()]);
  try {
    const source = testCore({ store: new PostgresVeqiStore({ client: from.client }), connectorForProvider: { kairen: "kairen" } });
    const account = await source.accounts.resolve({ provider: "kairen", subject: OWNER, email: "owner@example.com", aliases: [{ provider: "google", subject: GOOGLE_SUB }] });
    await source.memory.remember(account.id, { content: "Prefers French", scope: { kind: "personal" }, source: { kind: "user" } });
    const { token } = await source.accounts.issueToken(account.id, "Chrome");
    await source.store.saveConversation({ id: "c1", accountId: account.id, surface: "extension", title: "Hi", createdAt: "2026-10-21T10:00:00.000Z", updatedAt: "2026-10-21T10:00:00.000Z" });
    await source.store.appendMessage(account.id, { conversationId: "c1", role: "user", content: "Hello", createdAt: "2026-10-21T10:00:00.000Z" });

    const copied = await copyVeqiDatabase(from.client, to.client);
    assert.equal(copied.veqi_accounts, 1);
    await source.memory.remember(account.id, { content: "Deploys on Fridays", scope: { kind: "personal" }, source: { kind: "user" } });
    await copyVeqiDatabase(from.client, to.client);

    // On Veqi's own database: the same account, by either identity, its device token still valid.
    const target = testCore({ store: new PostgresVeqiStore({ client: to.client }) });
    assert.equal((await target.accounts.resolve({ provider: "google", subject: GOOGLE_SUB })).id, account.id);
    assert.equal((await target.accounts.authenticate(token))?.account.id, account.id);
    assert.deepEqual((await target.memory.list(account.id)).map((item) => item.content), ["Prefers French", "Deploys on Fridays"]);
    assert.deepEqual((await target.conversations.messages(account.id, "c1")).map((message) => message.content), ["Hello"]);
    assert.equal((await target.accounts.connection(account.id, "kairen")).subject, OWNER);
  } finally {
    await Promise.all([from.close(), to.close()]);
  }
});

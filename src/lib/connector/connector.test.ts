import assert from "node:assert/strict";
import { test } from "node:test";
import { createHarness, OWNER } from "@/lib/control-plane/test-harness";
import type { Decision } from "@/lib/control-plane/domain/types";
import { MemoryControlStore } from "@/lib/control-plane/store/store";
import { ACCESS_TTL_MS, connectedOwner, IDLE_TTL_MS, REFRESH_GRACE_MS, type TokenAnswer } from "./connections";
import { connectionDeps, decisionResponse, foreignOrigin, registerResponse, signInFirst, tokenResponse } from "./http";
import { mcpResponse } from "./mcp";
import { authorizationServerMetadata, CODE_TTL_MS, readAuthorizationRequest, resourceMetadata, sha256 } from "./oauth";
import { TOOLS, type ToolContext } from "./tools";

const ORIGIN = "https://kairen.example";
const SECRET = "auth-secret";
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(64);
const ADA = { id: "google_ada", email: "ada@example.com" };

const register = (body: unknown) => registerResponse(new Request(`${ORIGIN}/api/connect/register`, { method: "POST", body: JSON.stringify(body) }), SECRET);

/** An app that registered, and everything its person goes through. */
async function setup(redirect = CLAUDE, env: Record<string, string> = { KAIREN_ALLOWED_EMAILS: ADA.email }) {
  const store = new MemoryControlStore();
  const clock = { now: Date.parse("2026-12-28T10:00:00.000Z") };
  const deps = connectionDeps(store, SECRET, env, () => new Date(clock.now));
  const { client_id: clientId } = (await (await register({ client_name: "Claude", redirect_uris: [redirect] })).json()) as { client_id: string };
  const query: Record<string, string> = { client_id: clientId, redirect_uri: redirect, response_type: "code", code_challenge: sha256(VERIFIER), code_challenge_method: "S256", state: "s&1", resource: `${ORIGIN}/api/mcp` };
  let codes = 0;
  const decide = (changes: Record<string, string | undefined> = {}, from: string | null = ORIGIN) => {
    const form: Record<string, string | undefined> = { ...query, decision: "allow", ...changes };
    codes += 1;
    return decisionResponse({ from, origin: ORIGIN, param: (name) => form[name], owner: ADA, secret: SECRET, id: `00000000-0000-4000-8000-${String(codes).padStart(12, "0")}`, now: clock.now });
  };
  const token = async (fields: Record<string, string>) => {
    const response = await tokenResponse(new Request(`${ORIGIN}/api/connect/token`, { method: "POST", body: new URLSearchParams({ client_id: clientId, ...fields }) }), ORIGIN, deps);
    return { status: response.status, body: (await response.json()) as TokenAnswer & { error?: string } };
  };
  const code = () => new URL(decide().headers.get("location")!).searchParams.get("code")!;
  const exchange = (value: string, changes: Record<string, string> = {}) => token({ grant_type: "authorization_code", code: value, redirect_uri: redirect, code_verifier: VERIFIER, ...changes });
  const renew = (value: string) => token({ grant_type: "refresh_token", refresh_token: value });
  const owner = (access: string) => connectedOwner(`Bearer ${access}`, deps);
  return { store, clock, query, decide, token, code, exchange, renew, owner };
}

test("Claude finds where to sign in from the refused call", () => {
  const refused = signInFirst(ORIGIN);
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("www-authenticate"), `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`);
  assert.equal(resourceMetadata(ORIGIN).resource, `${ORIGIN}/api/mcp`);
  const server = authorizationServerMetadata(ORIGIN);
  assert.deepEqual([server.issuer, resourceMetadata(ORIGIN).authorization_servers, server.code_challenge_methods_supported, server.token_endpoint_auth_methods_supported], [ORIGIN, [ORIGIN], ["S256"], ["none"]]);
});

test("only Claude's address and this computer's can register", async () => {
  for (const uri of [CLAUDE, "http://localhost:3118/callback", "http://127.0.0.1/callback"]) assert.equal((await register({ redirect_uris: [uri] })).status, 201, uri);
  for (const uri of ["https://evil.example/cb", "https://claude.ai.evil.example/api/mcp/auth_callback", `${CLAUDE}?x=1`, "http://localhost@evil.example/", "http://localhost.evil.example/", "https://localhost/callback", "javascript:alert(1)", "toString"]) {
    const refused = await register({ redirect_uris: [CLAUDE, uri] });
    assert.deepEqual([refused.status, ((await refused.json()) as { error: string }).error], [400, "invalid_redirect_uri"], uri);
  }
  assert.equal((await register({ redirect_uris: [CLAUDE], token_endpoint_auth_method: "client_secret_basic" })).status, 400);
  assert.equal((await register(null)).status, 400);
});

test("an address of this computer may change port, nothing else, and the app's name is shown as its own claim", async () => {
  const { query } = await setup("http://localhost:3118/callback");
  const read = (redirect: string) => readAuthorizationRequest((name) => ({ ...query, redirect_uri: redirect })[name], ORIGIN, SECRET);
  assert.deepEqual(read("http://localhost:4000/callback")?.app, { name: "Claude", local: true });
  assert.equal(read("http://localhost:4000/other"), undefined);
  assert.equal(read("http://127.0.0.1:4000/callback"), undefined);
  assert.equal(read(CLAUDE), undefined);
});

test("nothing is answered to a request that is not whole, or not for this Kairen", async () => {
  const { decide } = await setup();
  for (const change of [{ client_id: "v1.forged" }, { redirect_uri: "https://evil.example/cb" }, { response_type: "token" }, { code_challenge: undefined }, { code_challenge_method: "plain" }, { resource: "https://other.example/api/mcp" }]) assert.equal(decide(change).status, 400, JSON.stringify(change));
  assert.equal(decide({}, "https://evil.example").status, 403);
  assert.equal(decide({}, null).status, 403);
  const denied = new URL(decide({ decision: undefined }).headers.get("location")!);
  assert.deepEqual([denied.searchParams.get("error"), denied.searchParams.get("code"), denied.searchParams.get("state"), denied.searchParams.get("iss")], ["access_denied", null, "s&1", ORIGIN]);
});

test("a code opens one connection, with its verifier, in time; used twice, it closes it", async () => {
  const { code, exchange, owner, clock, store } = await setup();
  assert.equal((await exchange(code(), { code_verifier: "w".repeat(64) })).body.error, "invalid_grant");
  assert.equal((await exchange(code(), { redirect_uri: "http://localhost/callback" })).body.error, "invalid_grant");
  assert.equal((await exchange(code(), { client_id: "other" })).body.error, "invalid_grant");
  assert.equal((await exchange(code(), { resource: "https://other.example" })).body.error, "invalid_target");
  const late = code();
  clock.now += CODE_TTL_MS + 1;
  assert.equal((await exchange(late)).body.error, "invalid_grant");

  const once = code();
  const { status, body } = await exchange(once);
  assert.equal(status, 200);
  assert.equal(await owner(body.access_token), ADA.id);
  const stored = JSON.stringify(await store.listAppConnections(ADA.id));
  assert.ok(!stored.includes(body.access_token) && !stored.includes(body.refresh_token), "tokens are kept hashed");
  assert.equal((await exchange(once)).body.error, "invalid_grant");
  assert.equal(await owner(body.access_token), undefined);
});

test("tokens are renewed, a lost answer is forgiven for a minute, and an old token used later closes the connection", async () => {
  const { code, exchange, renew, owner, clock } = await setup();
  const first = (await exchange(code())).body;
  clock.now += ACCESS_TTL_MS;
  assert.equal(await owner(first.access_token), undefined, "expired");
  const second = (await renew(first.refresh_token)).body;
  assert.equal(await owner(second.access_token), ADA.id);
  const again = (await renew(first.refresh_token)).body;
  assert.equal(await owner(again.access_token), ADA.id);
  clock.now += REFRESH_GRACE_MS + 1;
  assert.deepEqual((await renew(first.refresh_token)).body.error, "invalid_grant");
  assert.equal(await owner(again.access_token), undefined, "the connection is closed");
});

test("a connection ends when it is disconnected, left unused, or when its person is no longer admitted", async () => {
  const env: Record<string, string> = { KAIREN_ALLOWED_EMAILS: ADA.email };
  const { code, exchange, renew, owner, clock, store } = await setup(CLAUDE, env);
  const first = (await exchange(code())).body;
  const [connection] = await store.listAppConnections(ADA.id);
  await store.deleteAppConnection(ADA.id, connection.id);
  assert.equal(await owner(first.access_token), undefined);
  assert.equal((await renew(first.refresh_token)).status, 400);

  const second = (await exchange(code())).body;
  env.KAIREN_ALLOWED_EMAILS = "bob@example.com";
  assert.equal(await owner(second.access_token), undefined);
  env.KAIREN_ALLOWED_EMAILS = ADA.email;
  clock.now += IDLE_TTL_MS + 1;
  assert.equal((await renew(second.refresh_token)).status, 400);
  assert.deepEqual(await store.listAppConnections(ADA.id), []);
});

test("with separate accounts, a removed person's app stops with them", async () => {
  const store = new MemoryControlStore();
  const deps = connectionDeps(store, SECRET, { KAIREN_ACCOUNTS: "separate", KAIREN_HOSTS: "host" });
  await store.inviteMember({ ownerId: "github_7", login: "ada", invitedAt: "2026-12-01T00:00:00.000Z" });
  await store.joinMember("github_7", "ada", "2026-12-02T00:00:00.000Z");
  assert.equal(await deps.isAdmitted({ id: "github_7", login: "ada" }), true);
  await store.setMemberLeaving("github_7", "2026-12-03T00:00:00.000Z");
  assert.equal(await deps.isAdmitted({ id: "github_7", login: "ada" }), false);
});

test("a page of another site cannot call the connector", () => {
  const from = (origin?: string) => foreignOrigin(new Request(`${ORIGIN}/api/mcp`, origin ? { headers: { origin } } : {}), ORIGIN);
  assert.deepEqual([from(), from(ORIGIN), from("https://claude.ai"), from("http://localhost:6274"), from("https://evil.example"), from("null")], [false, false, false, false, true, true]);
});

/** The connector over a Kairen in memory. */
async function connected() {
  const harness = createHarness();
  const project = await harness.createProject();
  const advanced: string[] = [];
  const answering: number[] = [];
  const context: ToolContext = { service: harness.service, ownerId: OWNER, origin: ORIGIN, advance: (id) => void advanced.push(id), answerExploration: (_slug, number) => void answering.push(number) };
  const send = (message: unknown, headers: Record<string, string> = {}) => mcpResponse(new Request(`${ORIGIN}/api/mcp`, { method: "POST", headers, body: typeof message === "string" ? message : JSON.stringify(message) }), context);
  const call = async (name: string, input: object = {}) => {
    const { result } = (await (await send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: input } })).json()) as { result: { isError?: boolean; content: { text: string }[] } };
    return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
  };
  return { harness, project, context, advanced, answering, send, call };
}

test("the protocol: opening, listing, and what it refuses", async () => {
  const { send } = await connected();
  const opened = (await (await send({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json()) as { result: { protocolVersion: string } };
  assert.equal(opened.result.protocolVersion, "2025-06-18");
  assert.equal((await send({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  const listed = (await (await send({ jsonrpc: "2.0", id: "a", method: "tools/list" }, { "mcp-protocol-version": "2025-11-25" })).json()) as { id: string; result: { tools: { name: string; run?: unknown }[] } };
  assert.equal(listed.id, "a");
  assert.deepEqual(listed.result.tools.map(({ name }) => name), TOOLS.map(({ name }) => name));
  assert.ok(listed.result.tools.every((tool) => tool.run === undefined));
  // A client of a newer revision falls back to `initialize` on this answer.
  assert.equal((await send({ jsonrpc: "2.0", id: 1, method: "server/discover" }, { "mcp-protocol-version": "2026-07-28" })).status, 400);
  assert.equal((await send("not json")).status, 400);
  assert.equal((await send([])).status, 400);
  const unknown = (await (await send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "merge_mission" } })).json()) as { error: { code: number } };
  assert.equal(unknown.error.code, -32602);
});

test("a mission created from Claude is the composer's, starts, and reads back", async () => {
  const { call, project, advanced } = await connected();
  const projects = await call("list_projects");
  assert.deepEqual(projects.projects.map((entry: { project: string }) => entry.project), [project.slug]);
  const created = await call("create_mission", { project: project.slug, request: "Show a word count on each note", mode: "guided" });
  assert.equal(created.created, true);
  assert.equal(created.url, `${ORIGIN}/projects/${project.slug}/missions/${created.number}`);
  assert.deepEqual(advanced, [project.id]);
  const read = await call("get_mission", { project: project.slug, mission: created.number });
  assert.equal(read.request, "Show a word count on each note");
  assert.equal((await call("list_missions", { project: project.slug })).total, 1);
});

test("a release is never prepared from Claude, nor Autopilot chosen, nor another's project reached", async () => {
  const { call, project, harness, context } = await connected();
  assert.match((await call("create_mission", { project: project.slug, request: "ship it" })).error, /Releases are made in Kairen/);
  assert.match((await call("create_mission", { project: project.slug, request: "Add a page", mode: "autopilot" })).error, /mode must be one of/);
  assert.match((await call("create_mission", { project: project.slug, request: "" })).error, /request is required/);
  assert.equal((await harness.store.listMissions(project.id)).length, 0);
  context.ownerId = "google_bob";
  assert.deepEqual((await call("list_projects")).projects, []);
  for (const [name, input] of [["list_missions", {}], ["create_mission", { request: "Add a page" }], ["start_exploration", { question: "Why?" }], ["list_waiting", {}]] as const) assert.match((await call(name, { project: project.slug, ...input })).error, /not found|No project/i, name);
});

test("an agent's question is answered from Claude; what accepts, spends or cancels is not", async () => {
  const { call, project, harness } = await connected();
  const { number } = await call("create_mission", { project: project.slug, request: "Show a word count on each note" });
  const mission = (await harness.store.getMissionByNumber(project.id, number))!;
  const decision = (id: string, kind: Decision["kind"], options: string[]): Decision => ({ id, projectId: project.id, missionId: mission.id, kind, question: `${kind}?`, options: options.map((option) => ({ id: option, label: option })), allowFreeText: options.length === 0, status: "open", createdAt: mission.createdAt });
  await harness.store.saveDecision(decision("d1", "clarification", []));
  await harness.store.saveDecision(decision("d2", "correction_limit", ["accept", "retry"]));
  await harness.store.saveDecision(decision("d3", "duplicate", ["cancel", "continue"]));
  const read = await call("get_mission", { project: project.slug, mission: number });
  const byId = Object.fromEntries(read.questions.map((question: { decisionId: string }) => [question.decisionId, question]));
  assert.deepEqual([byId.d1.answerHere, byId.d2.answerHere, byId.d2.options, byId.d3.options.map((option: { id: string }) => option.id)], [true, false, undefined, ["continue"]]);

  const answer = (decisionId: string, input: object) => call("answer_question", { project: project.slug, mission: number, decisionId, ...input });
  assert.match((await answer("d2", { option: "accept" })).error, /taken in Kairen/);
  assert.match((await answer("d3", { option: "cancel" })).error, /option must be one of continue/);
  assert.match((await answer("nope", { answer: "Yes" })).error, /no such question/);
  assert.equal((await answer("d1", { answer: "Words, not characters" })).answered, true);
  assert.deepEqual((await harness.store.getDecision("d1"))?.answer?.text, "Words, not characters");
  assert.match((await answer("d1", { answer: "Again" })).error, /answered already/);
  assert.equal((await harness.store.getDecision("d2"))?.status, "open");
});

test("an exploration is started and read back", async () => {
  const { call, project, harness, answering } = await connected();
  const started = await call("start_exploration", { project: project.slug, question: "Could notes be shared?" });
  assert.deepEqual(answering, [started.number]);
  await harness.service.answerExploration(OWNER, project.slug, started.number);
  const read = await call("get_exploration", { project: project.slug, exploration: started.number });
  assert.deepEqual(read.messages.map((message: { author: string }) => message.author), ["human", "explorer"]);
  assert.equal((await call("list_explorations", { project: project.slug })).total, 1);
  assert.equal((await call("save_idea", { project: project.slug, exploration: started.number })).saved, true);
  assert.equal((await call("list_ideas")).total, 1);
});

test("the tools that only read say so, and none claims to destroy", () => {
  assert.deepEqual(TOOLS.filter((tool) => !tool.annotations.readOnlyHint).map(({ name }) => name).sort(), ["answer_question", "ask_exploration", "create_mission", "save_idea", "start_exploration"]);
  assert.ok(TOOLS.every((tool) => tool.annotations.destructiveHint === false && /^[a-z_]{1,64}$/.test(tool.name)));
});

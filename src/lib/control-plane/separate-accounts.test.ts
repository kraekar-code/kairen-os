import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { uploadFolder } from "@/lib/attachments/folder";
import { macAppReleasesFromEnv } from "@/lib/desktop/mac-app-runtime";
import { canViewSpend } from "@/lib/spend/sources";
import { createKairenModelSelector } from "@/veqi/kairen/runtime";
import { createTurnRegistry, KAIREN_IDENTITY_PROVIDER } from "@/veqi/kairen/connector";
import { AiConnections } from "./ai-connections";
import { attachmentPathname, verifyAttachments } from "./domain/attachments";
import { ACCESS_TTL_MS, RepositoryAccess } from "./github/access";
import { finishGitHubConnect, startGitHubConnect } from "./github/connect";
import { handleGithubWebhook } from "./github/webhook";
import { isPushServiceUrl } from "./push";
import { createControlPlane } from "./runtime";
import { MemoryControlStore } from "./store/store";
import { focusIncognitoDiscardResponse } from "./veqi-focus-api";

const environment = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;
const PEM = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs1", format: "pem" }).toString();
/** A hosted Kairen, with the host's own keys all set: none may ever leave. */
const HOSTED = environment({
  KAIREN_ACCOUNTS: "separate",
  AUTH_SECRET: "a-server-secret",
  ANTHROPIC_API_KEY: "sk-host-anthropic",
  OPENAI_API_KEY: "sk-host-openai",
  KAIREN_GITHUB_TOKEN: "ghp_host",
  KAIREN_RUNNER_REPOSITORY: "host/runner",
  KAIREN_VERCEL_TOKEN: "vercel_host",
  KAIREN_PUBLIC_URL: "https://kairen.example",
  KAIREN_GITHUB_APP_ID: "1",
  KAIREN_GITHUB_APP_PRIVATE_KEY: PEM,
  KAIREN_GITHUB_APP_CLIENT_ID: "Iv1.app",
  KAIREN_GITHUB_APP_CLIENT_SECRET: "app-secret",
});
const ADA = "google_ada";
const BOB = "google_bob";
const quiet = { log() {} };

interface Sent {
  method: string;
  url: string;
  authorization: string;
  body: string;
}

/** The app is installed on ada/notes and bob/shop. `writers`: who can write where, by login, with their id. */
function world(writers: Record<string, { id: number; permission: string }>) {
  const sent: Sent[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    sent.push({ method: init?.method ?? "GET", url, authorization: headers.get("authorization") ?? headers.get("x-api-key") ?? "", body: String(init?.body ?? "") });
    const path = url.replace("https://api.github.com", "");
    const installation = /^\/repos\/(ada\/notes|bob\/shop)\/installation$/.exec(path);
    if (installation) return json({ id: installation[1] === "ada/notes" ? 11 : 22 });
    const issued = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
    if (issued) return json({ token: `ghs_${issued[1]}_${(JSON.parse(String(init?.body)) as { repositories: string[] }).repositories.join()}`, expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201);
    const permission = /^\/repos\/([^/]+\/[^/]+)\/collaborators\/([^/]+)\/permission$/.exec(path);
    if (permission) {
      const found = writers[`${permission[2]}@${permission[1]}`];
      return found ? json({ permission: found.permission, user: { id: found.id, login: permission[2] } }) : json({ message: "Not Found" }, 404);
    }
    if (/^\/repos\/(ada\/notes|bob\/shop)$/.test(path)) return json({ default_branch: "trunk", html_url: "https://github.com/x", private: true, description: null });
    return json({ message: "Not Found" }, 404);
  }) as typeof fetch;
  return { sent, fetchImpl, writers };
}

const project = { name: "Notes", description: "", brief: "" };

test("each account's calls carry its own key; without one, or without an owner, nothing is sent", async () => {
  const { sent, fetchImpl } = world({});
  const plane = createControlPlane({ store: new MemoryControlStore(), env: HOSTED, fetchImpl, logger: quiet });
  await plane.connections.of(ADA).setKey("anthropic", "sk-ada-1234567890");
  await plane.connections.of(BOB).setKey("anthropic", "sk-bob-1234567890");
  const { id } = plane.gateway.registryFor(ADA).list()[0];
  const call = (ownerId?: string) => plane.gateway.invoke(id, { system: "s", user: "u", trace: { ...(ownerId ? { ownerId } : {}) } } as never).then(() => "sent", (error: { code?: string }) => error.code);
  await call(ADA);
  assert.ok(sent.length > 0);
  assert.ok(sent.every(({ authorization }) => authorization.includes("sk-ada-1234567890")));
  sent.length = 0;
  await call(BOB);
  assert.ok(sent.length > 0 && sent.every(({ authorization }) => authorization.includes("sk-bob-1234567890")));
  sent.length = 0;
  assert.deepEqual([await call("google_eve"), await call()], ["model_not_configured", "model_not_configured"]);
  assert.deepEqual(sent, []);

  await plane.connections.of(ADA).removeKey("anthropic");
  assert.equal(await call(ADA), "model_not_configured");
  assert.deepEqual(sent, []);
  assert.equal(plane.agents.liveAgents(ADA).some((agent) => agent.kind === "language_model" && agent.available), false);
  assert.equal(plane.agents.liveAgents(BOB).some((agent) => agent.id === "claude" && agent.available), true);
});

test("the host's keys and tools serve nobody", async () => {
  const plane = createControlPlane({ store: new MemoryControlStore(), env: HOSTED, fetchImpl: world({}).fetchImpl, logger: quiet });
  await plane.connections.refresh();
  for (const env of [plane.connection.env(), plane.connections.of(ADA).env()]) assert.ok(!JSON.stringify(env).includes("host"), "a secret of the host is left");
  assert.equal(plane.plan.active, false);
  assert.equal(plane.orchestrator.runnerGitHub({ dispatch: { runner: { repository: "host/runner", ref: "main" } } } as never), undefined);
  assert.equal(canViewSpend("ada@example.com", HOSTED), false);
  await plane.service.createProject(ADA, project);
  assert.equal((await plane.service.provisioningStatus(ADA, "notes")).configured, false);
});

test("a sealed key moved to another account's record does not open, and the plan and other services are refused", async () => {
  const store = new MemoryControlStore();
  const connections = new AiConnections(store, HOSTED, true);
  await connections.of(ADA).setKey("openai", "sk-ada-1234567890");
  await store.saveAccountAiConnection(BOB, (await store.getAccountAiConnection(ADA))!);
  const elsewhere = new AiConnections(store, environment({ AUTH_SECRET: HOSTED.AUTH_SECRET! }), true);
  await elsewhere.refresh();
  assert.deepEqual([elsewhere.of(ADA).source("openai"), elsewhere.of(BOB).source("openai")], ["stored", "unreadable"]);
  assert.equal(elsewhere.of(BOB).env().OPENAI_API_KEY, undefined);
  await assert.rejects(connections.of(ADA).setMode("plan"), /Claude plan/);
  await assert.rejects(connections.of(ADA).setCompatible({ url: "http://localhost:9000/v1", models: ["m"] }), /cannot be added/);
});

test("another instance takes a key added, then removed, and one account's change leaves the others alone", async () => {
  const store = new MemoryControlStore();
  let now = 0;
  const clock = () => new Date(now);
  const env = environment({ AUTH_SECRET: "s" });
  const [one, two] = [new AiConnections(store, env, true, clock), new AiConnections(store, env, true, clock)];
  const told: (string | undefined)[] = [];
  two.onChange((ownerId) => told.push(ownerId));
  await one.of(ADA).setKey("openai", "sk-ada-1234567890");
  await two.refresh();
  assert.equal(two.of(ADA).env().OPENAI_API_KEY, "sk-ada-1234567890");
  now += 11_000;
  await one.of(BOB).setKey("openai", "sk-bob-1234567890");
  await one.of(ADA).removeKey("openai");
  await two.refresh();
  assert.deepEqual([two.of(ADA).env().OPENAI_API_KEY, two.of(BOB).env().OPENAI_API_KEY], [undefined, "sk-bob-1234567890"]);
  assert.deepEqual(told, [ADA, ADA, BOB].sort((a, b) => told.indexOf(a) - told.indexOf(b)));
});

test("Veqi answers with the models of the account it talks to, never with a model named for the deployment alone", async () => {
  const plane = createControlPlane({ store: new MemoryControlStore(), env: HOSTED, logger: quiet });
  await plane.connections.of(ADA).setKey("anthropic", "sk-ada-1234567890");
  const model = plane.gateway.registryFor(ADA).list()[0].id;
  const selector = createKairenModelSelector({ gateway: plane.gateway, agents: plane.agents, service: plane.service, turns: createTurnRegistry(), env: environment({ VEQI_MODEL: model, KAIREN_ALLOWED_EMAILS: "ada@example.com,bob@example.com" }) });
  const select = (subject: string, email: string) => selector.select({ account: { id: "a", email, emailVerified: true, identities: [{ provider: KAIREN_IDENTITY_PROVIDER, subject, email }] }, connections: [{ connector: "kairen", status: "active", subject }], context: {}, conversationId: "c" } as never);
  const outcomes = [await select(ADA, "ada@example.com"), await select(BOB, "bob@example.com")];
  assert.deepEqual(outcomes.map(({ ok }) => ok), [true, false], JSON.stringify(outcomes));
});

test("a project only opens a repository its owner can write to, with a token of that repository alone", async () => {
  const store = new MemoryControlStore();
  const { sent, fetchImpl } = world({ "ada@ada/notes": { id: 1, permission: "admin" }, "ada@bob/shop": { id: 1, permission: "read" }, "bob@bob/shop": { id: 2, permission: "write" } });
  const { service, orchestrator } = createControlPlane({ store, env: HOSTED, fetchImpl, logger: quiet });
  const create = (ownerId: string, repository: string, slug: string) => service.createProject(ownerId, { ...project, slug, repository });

  await assert.rejects(create(ADA, "ada/notes", "early"), /Connect your GitHub account first/);
  await store.saveGitHubIdentity(ADA, { id: 1, login: "ada", connectedAt: "" });
  await store.saveGitHubIdentity(BOB, { id: 2, login: "bob", connectedAt: "" });
  sent.length = 0;
  // Bob's repository, the app being installed on it, and one that has no app at all: the same words.
  const refusals = await Promise.all(["bob/shop", "eve/none"].map((repository) => create(ADA, repository, "theirs").then(() => "", (error: Error) => error.message.replaceAll(repository, "R"))));
  assert.match(refusals[0], /ada must be able to write to it/);
  assert.equal(refusals[0], refusals[1]);
  assert.deepEqual(await store.listProjects(ADA), []);
  assert.ok(!sent.some(({ url }) => url.endsWith("/repos/bob/shop")), "nothing of the repository was read");

  const created = await create(ADA, "ada/notes", "notes");
  assert.equal(created.repository?.defaultBranch, "trunk");
  assert.ok(sent.filter(({ url }) => url.includes("/repos/ada/notes") && !url.endsWith("/installation")).every(({ authorization }) => authorization === "Bearer ghs_11_notes"));
  assert.ok(!sent.some(({ authorization }) => authorization.includes("ghp_host")));

  await assert.rejects(service.updateProject(ADA, "notes", { ...project, repository: "bob/shop" }), /cannot open bob\/shop/);
  // Even a project that names Bob's repository all the same reads nothing of it.
  await assert.rejects(orchestrator.github({ ...created, repository: { owner: "bob", name: "shop", defaultBranch: "main" } })!.getRepository(), /cannot open bob\/shop/);
});

test("Kairen creates no repository for a client: an existing one is linked, a missing one is explained", async () => {
  const store = new MemoryControlStore();
  const { sent, fetchImpl } = world({ "ada@ada/notes": { id: 1, permission: "write" } });
  const { service } = createControlPlane({ store, env: HOSTED, fetchImpl, logger: quiet });
  await store.saveGitHubIdentity(ADA, { id: 1, login: "ada", connectedAt: "" });
  await service.createProject(ADA, project);
  await assert.rejects(service.createProjectRepository(ADA, "notes", "ada/missing"), /created on GitHub first/);
  assert.equal((await service.createProjectRepository(ADA, "notes", "ada/notes")).repository?.name, "notes");
  assert.ok(!sent.some(({ method, url }) => method === "POST" && /\/(user|orgs\/[^/]+)\/repos$/.test(url)));
});

test("access lost on GitHub ends within minutes, a login taken over by someone else is refused, and disconnecting ends it at once", async () => {
  const store = new MemoryControlStore();
  const { fetchImpl, writers } = world({ "ada@ada/notes": { id: 1, permission: "write" } });
  let now = 0;
  const credentials = { kind: "app" as const, token: async () => "ghs", invalidate() {} };
  const access = new RepositoryAccess({ store, credentials, fetchImpl, now: () => now });
  await store.saveGitHubIdentity(ADA, { id: 1, login: "ada", connectedAt: "" });
  const repository = { owner: "ada", name: "notes" };
  assert.equal(await access.refusal(ADA, repository), undefined);
  writers["ada@ada/notes"].permission = "read";
  now += ACCESS_TTL_MS + 1;
  assert.match((await access.refusal(ADA, repository))!, /must be able to write/);
  writers["ada@ada/notes"] = { id: 99, permission: "admin" };
  assert.match((await access.refusal(ADA, repository, { fresh: true }))!, /must be able to write/);
  writers["ada@ada/notes"].id = 1;
  assert.equal(await access.refusal(ADA, repository, { fresh: true }), undefined);
  await store.deleteGitHubIdentity(ADA);
  await assert.rejects(access.credentialsFor(ADA)!.token(repository), /Connect your GitHub account first/);
  await store.saveGitHubIdentity(ADA, { id: 1, login: "ada", connectedAt: "" });
  for (const name of ["..", "."]) assert.match((await access.refusal(ADA, { owner: "ada", name }, { fresh: true }))!, /cannot open/);
});

test("a repository's deliveries reach only the projects whose owner may read it", async () => {
  const stored: unknown[] = [];
  const body = JSON.stringify({ ref: "mission/1", ref_type: "branch", repository: { name: "notes", default_branch: "main", owner: { login: "ada" } } });
  const named = [{ id: "p-ada", ownerId: ADA }, { id: "p-bob", ownerId: BOB }];
  const response = await handleGithubWebhook(
    new Request("https://kairen.example/api/github/webhook", { method: "POST", body, headers: { "x-github-event": "create", "x-github-delivery": "d", "x-hub-signature-256": `sha256=${createHmac("sha256", "s").update(body).digest("hex")}` } }),
    { secret: "s", store: { findProjectsByRepository: async () => named as never, appendBranchEvents: async (events) => void stored.push(...events.map((event) => event.projectId)) }, allowed: async (project) => project.ownerId === ADA },
  );
  assert.deepEqual([await response.json(), stored], [{ stored: 1 }, ["p-ada"]]);
});

test("connecting GitHub: only the same account in the same browser finishes it, and the token is revoked, never returned", async () => {
  const config = { clientId: "Iv1.app", clientSecret: "app-secret", authSecret: "a-server-secret" };
  const redirectUri = "https://kairen.example/api/github/callback";
  const { url, verifier } = startGitHubConnect(config, ADA, redirectUri, 0);
  const state = new URL(url).searchParams.get("state")!;
  assert.ok(!url.includes(verifier) && !url.includes("app-secret"));
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${String(input)}`);
    if (String(input).endsWith("/access_token")) return Response.json({ access_token: "ghu_ada", refresh_token: "ghr_ada" });
    if (String(input).endsWith("/user")) return Response.json({ id: 1, login: "ada" });
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  const finish = (change: { ownerId?: string; verifier?: string; state?: string; now?: number; error?: string } = {}) =>
    finishGitHubConnect(config, { ownerId: change.ownerId ?? ADA, verifier: "verifier" in change ? change.verifier : verifier, redirectUri, params: new URLSearchParams({ state: change.state ?? state, ...(change.error ? { error: change.error } : { code: "c" }) }) }, { fetchImpl, now: change.now ?? 1 });

  for (const wrong of [{ ownerId: BOB }, { verifier: undefined }, { verifier: "another-browser" }, { state: "v1.forged" }, { now: 11 * 60_000 }]) assert.deepEqual(await finish(wrong), { ok: false, notice: "failed", reason: "state" }, JSON.stringify(wrong));
  assert.deepEqual(await finish({ error: "access_denied" }), { ok: false, notice: "denied", reason: "denied" });
  assert.deepEqual(calls, []);
  const done = await finish();
  assert.deepEqual(done, { ok: true, identity: { id: 1, login: "ada", connectedAt: "1970-01-01T00:00:00.001Z" } });
  assert.equal(calls.at(-1), "DELETE https://api.github.com/applications/Iv1.app/token");
});

test("a file belongs to the account that uploaded it: another one can neither attach it nor delete it", async () => {
  const env = { KAIREN_ACCOUNTS: "separate", AUTH_SECRET: "s" } as unknown as NodeJS.ProcessEnv;
  const [ada, bob] = [uploadFolder(ADA, env)!, uploadFolder(BOB, env)!];
  assert.notEqual(ada, bob);
  assert.equal(uploadFolder(ADA, { AUTH_SECRET: "s" } as unknown as NodeJS.ProcessEnv), undefined);
  const pathname = attachmentPathname("Plan.png", ada);
  const url = `https://store.public.blob.vercel-storage.com/${pathname}`;
  const head = async () => ({ url, pathname, contentType: "image/png", size: 10 });
  assert.equal((await verifyAttachments([{ url, name: "Plan.png" }], head, undefined, ada)).length, 1);
  await assert.rejects(verifyAttachments([{ url, name: "Plan.png" }], head, undefined, bob), /is not a mission attachment/);
  const discard = async (folder: string) => {
    const removed: string[] = [];
    await focusIncognitoDiscardResponse({ remove: async (urls) => void removed.push(...urls), folder }, new Request("https://kairen.example", { method: "DELETE", body: JSON.stringify({ urls: [url] }) }));
    return removed;
  };
  assert.deepEqual([await discard(bob), await discard(ada)], [[], [url]]);
});

test("Kairen's server only pushes to browsers' push services", () => {
  for (const endpoint of ["https://fcm.googleapis.com/fcm/send/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/x", "https://wns2-par02p.notify.windows.com/w/?token=x"]) assert.equal(isPushServiceUrl(endpoint), true, endpoint);
  for (const endpoint of ["https://10.0.0.1/x", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://fcm.googleapis.com.evil.example/x", "https://evil.example/fcm.googleapis.com", "nonsense"]) assert.equal(isPushServiceUrl(endpoint), false, endpoint);
});

test("the host's Mac app, extensions and spending ceiling stay out of the clients' way", () => {
  const env = { KAIREN_ACCOUNTS: "separate", AUTH_SECRET: "s", KAIREN_CONTROL_STORE: "memory", KAIREN_MONTHLY_BUDGET_USD: "1", KAIREN_DESKTOP_REPOSITORY: "host/app", KAIREN_GITHUB_APP_ID: "1", KAIREN_GITHUB_APP_PRIVATE_KEY: "k" } as unknown as NodeJS.ProcessEnv;
  assert.equal(macAppReleasesFromEnv(env), undefined);
  const plane = createControlPlane({ env });
  assert.equal(plane.extensions.size, 0);
  assert.equal(plane.gateway.beforeCall, undefined);
});

test("a read that began before a key was saved does not bring the former state back", async () => {
  const store = new MemoryControlStore();
  const connections = new AiConnections(store, { AUTH_SECRET: "s" } as unknown as NodeJS.ProcessEnv, true);
  const mine = connections.of(ADA);
  await mine.setKey("openai", "sk-old");
  const list = store.listAccountAiConnections.bind(store);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  store.listAccountAiConnections = async () => {
    const before = await list();
    await held;
    return before;
  };
  const reading = connections.refresh(true);
  await mine.removeKey("openai");
  release();
  await reading;
  assert.equal(mine.env().OPENAI_API_KEY, undefined);
});

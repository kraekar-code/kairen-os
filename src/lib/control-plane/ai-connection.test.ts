import assert from "node:assert/strict";
import test from "node:test";
import { AiConnection, checkAiKey } from "./ai-connection";
import { createControlPlane } from "./runtime";
import { MemoryControlStore } from "./store/store";

const SECRET = "a-server-secret";

test("without a stored record the environment is used as it is, on API keys", async () => {
  const env = { ANTHROPIC_API_KEY: "sk-env" } as unknown as NodeJS.ProcessEnv;
  const connection = new AiConnection(new MemoryControlStore(), env);
  await connection.refresh();
  assert.equal(connection.mode, "api");
  assert.equal(connection.env(), env);
  assert.deepEqual([connection.source("anthropic"), connection.source("openai")], ["environment", "none"]);
});

test("a key entered in Kairen is kept sealed, fills the environment, and never wins over a variable", async () => {
  const store = new MemoryControlStore();
  const connection = new AiConnection(store, { AUTH_SECRET: SECRET, OPENAI_API_KEY: "sk-from-env" } as unknown as NodeJS.ProcessEnv);
  await connection.setKey("anthropic", "  sk-ant-api-123456789 ");
  await connection.setKey("openai", "sk-typed-in-kairen");
  assert.equal(connection.env().ANTHROPIC_API_KEY, "sk-ant-api-123456789");
  assert.equal(connection.env().OPENAI_API_KEY, "sk-from-env");
  assert.deepEqual([connection.source("anthropic"), connection.hint("anthropic"), connection.source("openai"), connection.hint("openai")], ["stored", "6789", "environment", undefined]);
  assert.ok(!JSON.stringify(await store.getAiConnection()).includes("sk-ant-api"));

  await connection.removeKey("anthropic");
  assert.deepEqual([connection.source("anthropic"), connection.env().ANTHROPIC_API_KEY], ["none", undefined]);
});

test("a key sealed under another AUTH_SECRET is reported unreadable, not used", async () => {
  const store = new MemoryControlStore();
  await new AiConnection(store, { AUTH_SECRET: SECRET } as unknown as NodeJS.ProcessEnv).setKey("openai", "sk-1234567890");
  const rotated = new AiConnection(store, { AUTH_SECRET: "another" } as unknown as NodeJS.ProcessEnv);
  await rotated.refresh();
  assert.deepEqual([rotated.source("openai"), rotated.env().OPENAI_API_KEY], ["unreadable", undefined]);
});

test("another instance sees a change once its copy is no longer fresh, and tells its listeners", async () => {
  const store = new MemoryControlStore();
  let now = 0;
  const clock = () => new Date(now);
  const [one, two] = [new AiConnection(store, {} as NodeJS.ProcessEnv, clock), new AiConnection(store, {} as NodeJS.ProcessEnv, clock)];
  await two.refresh();
  let told = 0;
  two.onChange(() => (told += 1));
  await one.setMode("plan");
  await two.refresh();
  assert.equal(two.mode, "api");
  now += 11_000;
  await two.refresh();
  assert.deepEqual([two.mode, told], ["plan", 1]);
});

test("no key is kept without AUTH_SECRET", async () => {
  await assert.rejects(new AiConnection(new MemoryControlStore(), {} as NodeJS.ProcessEnv).setKey("openai", "sk-1234567890"), /AUTH_SECRET/);
});

test("a key is tried on its provider first, and a Claude plan token is refused without being sent anywhere", async () => {
  const calls: string[] = [];
  const answer = (status: number) => (async (url: string | URL | Request) => (calls.push(String(url)), new Response("{}", { status }))) as typeof fetch;
  assert.equal(await checkAiKey("anthropic", "sk-ant-api-123", answer(200)), undefined);
  assert.match((await checkAiKey("openai", "sk-wrong-key", answer(401)))!, /OpenAI refused this key/);
  assert.match((await checkAiKey("elevenlabs", "some-eleven-key", answer(500)))!, /could not check/);
  assert.equal(calls.length, 3);
  assert.match((await checkAiKey("anthropic", "sk-ant-oat01-abcdef", answer(200)))!, /Claude plan token.*CLAUDE_CODE_OAUTH_TOKEN/);
  assert.equal(calls.length, 3);
});

test("on a server that just started, the team editor already counts the key kept in Kairen", async () => {
  const store = new MemoryControlStore();
  const env = { AUTH_SECRET: SECRET } as unknown as NodeJS.ProcessEnv;
  await new AiConnection(store, env).setKey("anthropic", "sk-ant-api-123456789");
  // The very first read, as when the app shell loads all of its reads side by side.
  const { service } = createControlPlane({ store, env });
  const first = await service.teamEditor("owner");
  const second = await service.teamEditor("owner");
  assert.ok(second.agents.some((agent) => agent.available), "the stored key makes agents available");
  assert.deepEqual(first, second);
});

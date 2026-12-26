import assert from "node:assert/strict";
import test from "node:test";
import { compatibleEndpoint, parseCompatibleUrl, parseModelNames } from "@/lib/ai-providers";
import { sseResponse } from "@/lib/council/test-support";
import { ModelRegistry } from "@/lib/council/providers";
import { effortModel } from "@/veqi/kairen/runtime";
import { defaultTeam } from "./agents/catalog";
import { AiConnection } from "./ai-connection";
import { checkCompatibleModel } from "./compatible-check";
import { createControlPlane } from "./runtime";
import { MemoryControlStore } from "./store/store";
import { usageOfCall } from "./usage";

const environment = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;
const SECRET = { AUTH_SECRET: "a-server-secret" };

test("an address is encrypted unless it is on the owner's network, and holds no key", () => {
  const read = (value: string) => {
    const parsed = parseCompatibleUrl(value);
    return "url" in parsed ? parsed.url : "refused";
  };
  assert.equal(read(" https://openrouter.ai/api/v1/ "), "https://openrouter.ai/api/v1");
  assert.equal(read("https://api.groq.com/openai/v1/chat/completions"), "https://api.groq.com/openai/v1");
  for (const local of ["http://localhost:11434/v1", "http://192.168.1.20:11434/v1", "http://ollama:11434/v1", "http://mac.local:11434/v1"]) assert.equal(read(local), local);
  for (const bad of ["openrouter", "http://api.example.com/v1", "http://169.254.169.254/latest", "http://8.8.8.8/v1", "https://me:key@api.example.com/v1", "https://api.example.com/v1?key=1", "ftp://localhost/v1"]) assert.equal(read(bad), "refused", bad);
  assert.deepEqual(parseModelNames(" a/b:free \n\nllama3.1:8b, a/b:free"), ["a/b:free", "llama3.1:8b"]);
});

test("a service entered in Kairen gives its models to every language seat, its key sealed", async () => {
  const store = new MemoryControlStore();
  const { connection, agents, gateway } = createControlPlane({ store, env: environment(SECRET) });
  await connection.setCompatible({ url: "https://openrouter.ai/api/v1", models: ["mistralai/mistral-large", "llama3.1:8b"], apiKey: "or-secret-1234" });
  assert.ok(!JSON.stringify(await store.getAiConnection()).includes("or-secret"));
  assert.deepEqual(connection.compatible(), { source: "stored", url: "https://openrouter.ai/api/v1", models: ["mistralai/mistral-large", "llama3.1:8b"], keyed: true, hint: "1234" });
  const agent = agents.liveAgents("owner-1").find((candidate) => candidate.id === "compatible")!;
  assert.equal(agent.available, true);
  assert.deepEqual(agent.models.map(({ id, effort }) => [id, effort]), [["compatible.mistralai/mistral-large", false], ["compatible.llama3.1:8b", false]]);
  const seat = (role: string) => defaultTeam(agents.agents("owner-1")).find((candidate) => candidate.role === role);
  assert.deepEqual(seat("product_owner"), { role: "product_owner", agentId: "compatible", model: "compatible.mistralai/mistral-large" });
  // An effort level keeps Veqi on the service.
  assert.equal(effortModel(new ModelRegistry([...gateway.registry.list()]), "complex", "compatible", environment({})), undefined);

  // Beside a Claude key, the defaults stay on Claude.
  await connection.setKey("anthropic", "sk-ant-api-123456789");
  assert.equal(seat("product_owner")?.agentId, "claude");
  assert.equal(seat("qa")?.agentId, "claude");

  await connection.setKey("openai", "sk-openai-123456");
  assert.equal(connection.compatible().source, "stored");
  await connection.removeCompatible();
  assert.equal(compatibleEndpoint(connection.env()), undefined);
  assert.equal(connection.source("openai"), "stored");
});

test("the environment's address wins with its own key and models: the stored key never goes there, nor to another service", async () => {
  const store = new MemoryControlStore();
  const stored = new AiConnection(store, environment(SECRET));
  await stored.setCompatible({ url: "https://openrouter.ai/api/v1", models: ["a"], apiKey: "or-secret-1234" });
  assert.equal(stored.compatibleKey("https://openrouter.ai/api/v2"), "or-secret-1234");
  assert.equal(stored.compatibleKey("https://elsewhere.example.com/v1"), undefined);

  const set = new AiConnection(store, environment({ ...SECRET, KAIREN_COMPATIBLE_URL: "http://localhost:11434/v1", KAIREN_COMPATIBLE_MODELS: "llama3.1:8b" }));
  await set.refresh();
  assert.deepEqual(compatibleEndpoint(set.env()), { url: "http://localhost:11434/v1", models: ["llama3.1:8b"] });
  assert.equal(set.compatible().source, "environment");

  // The other way round: a key left in the environment without its address does not go to the stored one.
  const keyOnly = new AiConnection(store, environment({ AUTH_SECRET: "another", KAIREN_COMPATIBLE_API_KEY: "env-key" }));
  await keyOnly.refresh();
  assert.equal(keyOnly.compatible().source, "unreadable");
  assert.equal(compatibleEndpoint(keyOnly.env())?.apiKey, undefined);
});

test("a service without a key needs no AUTH_SECRET", async () => {
  const connection = new AiConnection(new MemoryControlStore(), environment({}));
  await connection.setCompatible({ url: "http://localhost:11434/v1", models: ["llama3.1:8b"] });
  assert.deepEqual(compatibleEndpoint(connection.env()), { url: "http://localhost:11434/v1", models: ["llama3.1:8b"] });
  await assert.rejects(connection.setCompatible({ url: "https://openrouter.ai/api/v1", models: ["a"], apiKey: "k" }), /AUTH_SECRET/);
});

test("a cached token is counted once, at the price set for the model", () => {
  const usage = usageOfCall({ provider: "compatible", model: "a/b", inputTokens: 1000, outputTokens: 0, cachedInputTokens: 400 }, { "compatible:a/b": { inputPerMillionUsd: 1, outputPerMillionUsd: 1 } });
  assert.deepEqual([usage.inputTokens, usage.cacheReadTokens, usage.costUsd], [600, 400, 0.001]);
});

test("a model is offered once it answered in JSON, called a tool and used its result", async () => {
  const answer = (delta: unknown) => sseResponse([{ data: { choices: [{ delta, finish_reason: "stop" }] } }]);
  const model = (skills: { json?: boolean; tool?: boolean; status?: number }) =>
    (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { tools?: unknown; messages: { role: string }[] };
      if (skills.status) return new Response(JSON.stringify({ error: { message: "no such model" } }), { status: skills.status });
      if (!body.tools) return answer({ content: skills.json === false ? "Paris!" : '{"capital":"Paris","districts":20}' });
      if (body.messages.at(-1)?.role === "tool") return answer({ content: "It is 21 degrees." });
      return skills.tool === false ? answer({ content: "No idea" }) : answer({ tool_calls: [{ index: 0, id: "1", function: { name: "get_temperature", arguments: '{"city":"Paris"}' } }] });
    }) as unknown as typeof fetch;
  const check = (skills: Parameters<typeof model>[0]) => checkCompatibleModel({ url: "https://api.example.com/v1", apiKey: "k" }, "m", model(skills));
  assert.equal(await check({}), undefined);
  assert.match((await check({ json: false }))!, /did not answer in the JSON/);
  assert.match((await check({ tool: false }))!, /did not call the tool/);
  assert.match((await check({ status: 401 }))!, /api\.example\.com refused the key/);
  assert.match((await check({ status: 404 }))!, /no such model/);
});

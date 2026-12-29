import assert from "node:assert/strict";
import test from "node:test";
import { AI_PROVIDERS, isModelProvider, keyVariable, MODEL_PROVIDERS, providerKey } from "./ai-providers";
import { MemoryCouncilLogger } from "./council/logger";
import { controlDatabaseUrl, createControlPlane } from "./control-plane/runtime";
import { MemoryControlStore } from "./control-plane/store/store";
import { oldNamesInUse, readEnvValue, readRenamed, RENAMED_VARIABLES, type RenamedVariable } from "./env";

test("a value is read trimmed, and one that trims to nothing counts as absent", () => {
  assert.equal(readEnvValue({ A: " value\n" }, "A"), "value");
  assert.equal(readEnvValue({ A: "  " }, "A"), undefined);
  assert.equal(readEnvValue({}, "A"), undefined);
});

test("every renamed variable is read under its current name, else its old one", () => {
  for (const [current, old] of Object.entries(RENAMED_VARIABLES) as [RenamedVariable, string][]) {
    assert.equal(readRenamed({ [old]: "old" }, current), "old", old);
    assert.equal(readRenamed({ [old]: "old", [current]: "new" }, current), "new", current);
    assert.equal(readRenamed({ [old]: "old", [current]: " " }, current), "old", "a blank current name does not hide the old one");
    assert.deepEqual(oldNamesInUse({ [old]: "old" }), [{ old, current }]);
  }
  assert.deepEqual(oldNamesInUse({ KAIREN_DATABASE_URL: "postgres://x" }), []);
});

test("the database is found under each of its names, Kairen's own first", () => {
  const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;
  const all = { KAIREN_DATABASE_URL: "1", COUNCIL_DATABASE_URL: "2", DATABASE_URL: "3", POSTGRES_URL: "4" };
  assert.equal(controlDatabaseUrl(env(all)), "1");
  assert.equal(controlDatabaseUrl(env({ ...all, KAIREN_DATABASE_URL: "" })), "2");
  assert.equal(controlDatabaseUrl(env({ DATABASE_URL: "3", POSTGRES_URL: "4" })), "3");
  assert.equal(controlDatabaseUrl(env({ POSTGRES_URL: "4" })), "4");
  assert.equal(controlDatabaseUrl(env({})), undefined);
});

test("Kairen's log names the old variables and the model entries it leaves out, never a value", () => {
  const logger = new MemoryCouncilLogger();
  createControlPlane({ store: new MemoryControlStore(), logger, env: { COUNCIL_MODELS_JSON: '["a-value"]' } as unknown as NodeJS.ProcessEnv });
  const log = JSON.stringify(logger);
  assert.match(log, /COUNCIL_MODELS_JSON is now KAIREN_MODELS_JSON/);
  assert.match(log, /COUNCIL_MODELS_JSON\[0\]: ignored, an entry must be an object/);
  assert.ok(!log.includes("a-value"));
});

test("each provider's key is read from its own variable; only some have models", () => {
  for (const provider of AI_PROVIDERS) assert.equal(providerKey({ [keyVariable(provider)]: " key " }, provider), "key");
  assert.deepEqual(MODEL_PROVIDERS, ["anthropic", "openai", "compatible"]);
  assert.equal(isModelProvider("elevenlabs"), false);
});

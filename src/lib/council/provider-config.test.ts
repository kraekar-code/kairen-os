import assert from "node:assert/strict";
import test from "node:test";
import { describeProviderConfiguration, configurationNotes, readEnvValue } from "./provider-config";
import { createModelGatewayFromEnv, modelRegistryFromEnv, ModelCallError } from "./providers";

const env = (values: Record<string, string> = {}): NodeJS.ProcessEnv => ({ NODE_ENV: "test", ...values });

const OPENAI = { OPENAI_API_KEY: "sk-openai", COUNCIL_OPENAI_MODEL: "gpt-test" };
const ANTHROPIC = { ANTHROPIC_API_KEY: "sk-anthropic", COUNCIL_ANTHROPIC_MODEL: "claude-test" };

function statusOf(values: NodeJS.ProcessEnv, provider: "openai" | "anthropic") {
  const status = describeProviderConfiguration(values).find((entry) => entry.provider === provider);
  assert.ok(status, `no status reported for ${provider}`);
  return status;
}

// ----- registry construction ------------------------------------------------

test("no provider configuration yields an empty registry", () => {
  assert.deepEqual(modelRegistryFromEnv(env()).list(), []);
  assert.equal(statusOf(env(), "openai").status, "incomplete");
  assert.equal(statusOf(env(), "anthropic").status, "incomplete");
});

test("a complete OpenAI pair registers openai.primary", () => {
  const models = modelRegistryFromEnv(env(OPENAI)).list();
  assert.deepEqual(
    models.map((model) => model.id),
    ["openai.primary"],
  );
  assert.equal(models[0].provider, "openai");
  assert.equal(models[0].model, "gpt-test");
});

test("a complete Anthropic pair registers anthropic.primary", () => {
  const models = modelRegistryFromEnv(env(ANTHROPIC)).list();
  assert.deepEqual(
    models.map((model) => model.id),
    ["anthropic.primary"],
  );
  assert.equal(models[0].provider, "anthropic");
});

test("both pairs give two configured models across two families", () => {
  const registry = modelRegistryFromEnv(env({ ...OPENAI, ...ANTHROPIC }));
  assert.equal(registry.list().length, 2);
  assert.equal(new Set(registry.list().map((model) => model.family)).size, 2);
  assert.deepEqual([...registry.configurationNotes], []);
});

// ----- incomplete configuration stays excluded, and says why ----------------

test("an API key without its model ID excludes the provider and names the missing variable", () => {
  const values = env({ OPENAI_API_KEY: "sk-openai", ...ANTHROPIC });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(
    registry.list().map((model) => model.id),
    ["anthropic.primary"],
  );
  assert.deepEqual(statusOf(values, "openai").missing, ["COUNCIL_OPENAI_MODEL"]);
  assert.match(registry.configurationNotes.join(" "), /COUNCIL_OPENAI_MODEL is missing while OPENAI_API_KEY is set/);
});

test("a model ID without its API key excludes the provider", () => {
  const values = env({ COUNCIL_ANTHROPIC_MODEL: "claude-test", ...OPENAI });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(
    registry.list().map((model) => model.id),
    ["openai.primary"],
  );
  assert.deepEqual(statusOf(values, "anthropic").missing, ["ANTHROPIC_API_KEY"]);
});

test("a variable created with an empty value counts as absent, not as configured", () => {
  const values = env({ ...OPENAI, ANTHROPIC_API_KEY: "sk-anthropic", COUNCIL_ANTHROPIC_MODEL: "   " });
  assert.deepEqual(
    modelRegistryFromEnv(values).list().map((model) => model.id),
    ["openai.primary"],
  );
  assert.equal(statusOf(values, "anthropic").model.state, "blank");
  assert.equal(readEnvValue(values, "COUNCIL_ANTHROPIC_MODEL"), undefined);
});

test("values pasted with surrounding whitespace are used trimmed, not sent verbatim", () => {
  const values = env({ OPENAI_API_KEY: " sk-openai\n", COUNCIL_OPENAI_MODEL: "gpt-test\n" });
  const model = modelRegistryFromEnv(values).list()[0];
  assert.equal(model.model, "gpt-test");
  assert.equal(model.family, "openai:gpt-test");
  assert.match(statusOf(values, "openai").model.warnings.join(" "), /had surrounding whitespace/);
});

test("a value that kept its quotes is flagged rather than silently repaired", () => {
  const values = env({ ...OPENAI, COUNCIL_OPENAI_MODEL: '"gpt-test"' });
  assert.equal(modelRegistryFromEnv(values).list()[0].model, '"gpt-test"');
  assert.match(statusOf(values, "openai").model.warnings.join(" "), /wrapped in quotes/);
});

// ----- diagnostics never leak a secret --------------------------------------

test("diagnostics report the state of an API key without its value", () => {
  const values = env({ ...OPENAI, ...ANTHROPIC });
  const statuses = describeProviderConfiguration(values);
  const serialized = JSON.stringify(statuses);
  assert.ok(!serialized.includes("sk-openai"), "OpenAI key leaked into diagnostics");
  assert.ok(!serialized.includes("sk-anthropic"), "Anthropic key leaked into diagnostics");
  assert.equal(statusOf(values, "openai").apiKey.state, "set");
  assert.equal(statusOf(values, "openai").apiKey.value, undefined);
  // The model ID is not a secret and is echoed so a typo is visible.
  assert.equal(statusOf(values, "openai").model.value, "gpt-test");
  assert.deepEqual(configurationNotes(statuses), []);
});

// ----- a registered provider fails at invocation, not at configuration ------

test("bad credentials on a registered provider surface as an invocation error", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(JSON.stringify({ error: { message: "invalid api key" } }), { status: 401 });
  const gateway = createModelGatewayFromEnv({ env: env(OPENAI), fetchImpl });

  assert.equal(gateway.registry.list().length, 1, "the provider must still be registered");
  const error = await gateway
    .invoke("openai.primary", { system: "s", user: "u" })
    .then(() => undefined, (caught: unknown) => caught);

  assert.ok(error instanceof ModelCallError, "expected a ModelCallError, not a configuration error");
  assert.equal(error.code, "authentication");
});

test("an unknown model ID on a registered provider is an invocation error too", async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(JSON.stringify({ error: { message: "model not found" } }), { status: 404 });
  const gateway = createModelGatewayFromEnv({
    env: env({ ...OPENAI, COUNCIL_OPENAI_MODEL: "gpt-does-not-exist" }),
    fetchImpl,
  });

  const error = await gateway
    .invoke("openai.primary", { system: "s", user: "u" })
    .then(() => undefined, (caught: unknown) => caught);

  assert.ok(error instanceof ModelCallError);
  assert.notEqual(error.code, "model_not_configured");
});

// ----- COUNCIL_MODELS_JSON: a registry of N models ---------------------------

const KEYS = { OPENAI_API_KEY: "sk-openai", ANTHROPIC_API_KEY: "sk-anthropic" };
const FOUR_MODELS = JSON.stringify([
  { id: "openai.fast", provider: "openai", model: "gpt-fast", label: "OpenAI fast" },
  { id: "openai.deep", provider: "openai", model: "gpt-deep", label: "OpenAI deep" },
  { id: "anthropic.opus", provider: "anthropic", model: "claude-opus-5", label: "Claude Opus 5" },
  { id: "anthropic.sonnet", provider: "anthropic", model: "claude-sonnet-5", label: "Claude Sonnet 5" },
]);

test("four models across two providers are all registered from COUNCIL_MODELS_JSON", () => {
  const values = env({ ...KEYS, COUNCIL_MODELS_JSON: FOUR_MODELS });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(
    registry.list().map((model) => model.id),
    ["openai.fast", "openai.deep", "anthropic.opus", "anthropic.sonnet"],
  );
  assert.deepEqual([...registry.configurationNotes], []);
  const opus = registry.get("anthropic.opus");
  assert.equal(opus?.label, "Claude Opus 5");
  assert.equal(opus?.family, "anthropic:claude-opus-5", "family defaults to provider:model");
  assert.equal(new Set(registry.list().map((model) => model.family)).size, 4);

  assert.equal(statusOf(values, "openai").source, "models_json");
  assert.deepEqual(statusOf(values, "openai").declaredModelIds, ["openai.fast", "openai.deep"]);
  assert.equal(statusOf(values, "openai").status, "complete");
});

test("family stays overridable so two entries on one underlying model do not count as two families", () => {
  const values = env({
    ...KEYS,
    COUNCIL_MODELS_JSON: JSON.stringify([
      { id: "a", provider: "anthropic", model: "claude-opus-5", family: "anthropic:opus" },
      { id: "b", provider: "anthropic", model: "claude-opus-5-20260901", family: "anthropic:opus" },
    ]),
  });
  const registry = modelRegistryFromEnv(values);
  assert.equal(registry.list().length, 2);
  assert.equal(new Set(registry.list().map((model) => model.family)).size, 1);
});

test("an entry whose provider has no API key is not registered, and the notes say so", () => {
  const values = env({ OPENAI_API_KEY: "sk-openai", COUNCIL_MODELS_JSON: FOUR_MODELS });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(
    registry.list().map((model) => model.id),
    ["openai.fast", "openai.deep"],
  );
  assert.equal(statusOf(values, "anthropic").status, "incomplete");
  assert.deepEqual(statusOf(values, "anthropic").missing, ["ANTHROPIC_API_KEY"]);
  assert.match(
    registry.configurationNotes.join("\n"),
    /anthropic: 2 COUNCIL_MODELS_JSON entries \(anthropic.opus, anthropic.sonnet\) ignored because ANTHROPIC_API_KEY is missing/,
  );
  assert.ok(!registry.configurationNotes.join("\n").includes("sk-openai"));
});

test("a key with no declared model for its provider is reported as unused rather than incomplete", () => {
  const values = env({
    ...KEYS,
    COUNCIL_MODELS_JSON: JSON.stringify([{ id: "openai.fast", provider: "openai", model: "gpt-fast" }]),
  });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(registry.list().map((model) => model.id), ["openai.fast"]);
  assert.equal(statusOf(values, "anthropic").status, "unused");
  assert.match(registry.configurationNotes.join("\n"), /ANTHROPIC_API_KEY is set but COUNCIL_MODELS_JSON declares no anthropic model/);
  assert.equal(registry.get("openai.fast")?.label, "openai.fast", "label defaults to the id");
});

test("malformed JSON is reported through the configuration notes instead of throwing", () => {
  const values = env({ ...KEYS, COUNCIL_MODELS_JSON: '[{"id": "openai.fast", provider: openai}' });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(registry.list(), []);
  assert.match(registry.configurationNotes.join("\n"), /COUNCIL_MODELS_JSON is not valid JSON/);

  const notArray = modelRegistryFromEnv(env({ ...KEYS, COUNCIL_MODELS_JSON: '{"id":"openai.fast"}' }));
  assert.deepEqual(notArray.list(), []);
  assert.match(notArray.configurationNotes.join("\n"), /must be a JSON array/);
});

test("duplicate ids, unknown providers and incomplete entries are dropped one by one with a note each", () => {
  const values = env({
    ...KEYS,
    COUNCIL_MODELS_JSON: JSON.stringify([
      { id: "openai.fast", provider: "openai", model: "gpt-fast" },
      { id: "openai.fast", provider: "openai", model: "gpt-other" },
      { id: "mistral.large", provider: "mistral", model: "mistral-large" },
      { id: "anthropic.opus", provider: "anthropic" },
      { provider: "anthropic", model: "claude-sonnet-5" },
      "not-an-object",
      { id: "anthropic.sonnet", provider: "anthropic", model: "claude-sonnet-5" },
    ]),
  });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(registry.list().map((model) => model.id), ["openai.fast", "anthropic.sonnet"]);
  assert.equal(registry.get("openai.fast")?.model, "gpt-fast", "the first entry wins");
  const notes = registry.configurationNotes.join("\n");
  assert.match(notes, /COUNCIL_MODELS_JSON\[1\]: ignored, duplicate id 'openai.fast'/);
  assert.match(notes, /COUNCIL_MODELS_JSON\[2\] \(mistral.large\): ignored, unknown provider 'mistral'/);
  assert.match(notes, /COUNCIL_MODELS_JSON\[3\] \(anthropic.opus\): ignored, "model" must be a non-empty string/);
  assert.match(notes, /COUNCIL_MODELS_JSON\[4\]: ignored, "id" must be a non-empty string/);
  assert.match(notes, /COUNCIL_MODELS_JSON\[5\]: ignored, an entry must be an object/);
});

test("the per-provider pairs keep working unchanged when COUNCIL_MODELS_JSON is absent", () => {
  const values = env({ ...OPENAI, ...ANTHROPIC });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(registry.list().map((model) => model.id), ["openai.primary", "anthropic.primary"]);
  assert.deepEqual([...registry.configurationNotes], []);
  assert.equal(statusOf(values, "openai").source, "env_pairs");
});

test("COUNCIL_MODELS_JSON takes precedence over the pairs, and says which variables it ignores", () => {
  const values = env({
    ...OPENAI,
    ...ANTHROPIC,
    COUNCIL_MODELS_JSON: JSON.stringify([{ id: "anthropic.opus", provider: "anthropic", model: "claude-opus-5" }]),
  });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(registry.list().map((model) => model.id), ["anthropic.opus"]);
  const notes = registry.configurationNotes.join("\n");
  assert.match(notes, /COUNCIL_OPENAI_MODEL is ignored because COUNCIL_MODELS_JSON is set/);
  assert.match(notes, /COUNCIL_ANTHROPIC_MODEL is ignored because COUNCIL_MODELS_JSON is set/);
});

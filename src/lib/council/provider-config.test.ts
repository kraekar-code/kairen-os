import assert from "node:assert/strict";
import test from "node:test";
import { createModelGatewayFromEnv, modelRegistryFromEnv, ModelCallError } from "./providers";

const env = (values: Record<string, string> = {}): NodeJS.ProcessEnv => ({ NODE_ENV: "test", ...values });

const OPENAI = { OPENAI_API_KEY: "sk-openai", COUNCIL_OPENAI_MODEL: "gpt-test" };
const ANTHROPIC = { ANTHROPIC_API_KEY: "sk-anthropic", COUNCIL_ANTHROPIC_MODEL: "claude-test" };

// ----- registry construction ------------------------------------------------

test("no provider configuration yields an empty registry", () => {
  assert.deepEqual(modelRegistryFromEnv(env()).list(), []);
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

test("an API key alone declares nothing, and is no problem: the built-in models need no more", () => {
  const registry = modelRegistryFromEnv(env({ OPENAI_API_KEY: "sk-openai", ...ANTHROPIC }));
  assert.deepEqual(registry.list().map((model) => model.id), ["anthropic.primary"]);
  assert.deepEqual([...registry.configurationNotes], []);
});

test("a model ID without its API key excludes the provider", () => {
  const values = env({ COUNCIL_ANTHROPIC_MODEL: "claude-test", ...OPENAI });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(
    registry.list().map((model) => model.id),
    ["openai.primary"],
  );
  assert.deepEqual([...registry.configurationNotes], ["anthropic.primary: ignored because ANTHROPIC_API_KEY is not set"]);
});

test("a variable created with an empty value counts as absent, not as configured", () => {
  const values = env({ ...OPENAI, ANTHROPIC_API_KEY: "sk-anthropic", COUNCIL_ANTHROPIC_MODEL: "   " });
  assert.deepEqual(
    modelRegistryFromEnv(values).list().map((model) => model.id),
    ["openai.primary"],
  );
});

test("values pasted with surrounding whitespace are used trimmed, not sent verbatim", () => {
  const values = env({ OPENAI_API_KEY: " sk-openai\n", COUNCIL_OPENAI_MODEL: "gpt-test\n" });
  const model = modelRegistryFromEnv(values).list()[0];
  assert.equal(model.model, "gpt-test");
  assert.equal(model.family, "openai:gpt-test");
});

test("a value that kept its quotes is flagged rather than silently repaired", () => {
  const values = env({ ...OPENAI, COUNCIL_OPENAI_MODEL: '"gpt-test"' });
  const registry = modelRegistryFromEnv(values);
  assert.equal(registry.list()[0].model, '"gpt-test"');
  assert.match(registry.configurationNotes.join(" "), /COUNCIL_OPENAI_MODEL is wrapped in quotes/);
});

test("a key that kept its quotes is named in the notes, never quoted", () => {
  const notes = modelRegistryFromEnv(env({ ...OPENAI, OPENAI_API_KEY: '"sk-openai"' })).configurationNotes.join(" ");
  assert.match(notes, /OPENAI_API_KEY is wrapped in quotes/);
  assert.ok(!notes.includes("sk-openai"));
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

// ----- KAIREN_MODELS_JSON: a registry of N models ---------------------------

const KEYS = { OPENAI_API_KEY: "sk-openai", ANTHROPIC_API_KEY: "sk-anthropic" };
const FOUR_MODELS = JSON.stringify([
  { id: "openai.fast", provider: "openai", model: "gpt-fast", label: "OpenAI fast" },
  { id: "openai.deep", provider: "openai", model: "gpt-deep", label: "OpenAI deep" },
  { id: "anthropic.opus", provider: "anthropic", model: "claude-opus-5", label: "Claude Opus 5" },
  { id: "anthropic.sonnet", provider: "anthropic", model: "claude-sonnet-5", label: "Claude Sonnet 5" },
]);

test("four models across two providers are all registered from KAIREN_MODELS_JSON", () => {
  const values = env({ ...KEYS, KAIREN_MODELS_JSON: FOUR_MODELS });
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

});

test("family stays overridable so two entries on one underlying model do not count as two families", () => {
  const values = env({
    ...KEYS,
    KAIREN_MODELS_JSON: JSON.stringify([
      { id: "a", provider: "anthropic", model: "claude-opus-5", family: "anthropic:opus" },
      { id: "b", provider: "anthropic", model: "claude-opus-5-20260901", family: "anthropic:opus" },
    ]),
  });
  const registry = modelRegistryFromEnv(values);
  assert.equal(registry.list().length, 2);
  assert.equal(new Set(registry.list().map((model) => model.family)).size, 1);
});

test("an entry whose provider has no API key is not registered, and the notes say so", () => {
  const values = env({ OPENAI_API_KEY: "sk-openai", KAIREN_MODELS_JSON: FOUR_MODELS });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(
    registry.list().map((model) => model.id),
    ["openai.fast", "openai.deep"],
  );
  assert.match(
    registry.configurationNotes.join("\n"),
    /anthropic.opus: ignored because ANTHROPIC_API_KEY is not set\nanthropic.sonnet: ignored because ANTHROPIC_API_KEY is not set/,
  );
  assert.ok(!registry.configurationNotes.join("\n").includes("sk-openai"));
});

test("a list may declare models for one of the two providers only", () => {
  const values = env({
    ...KEYS,
    KAIREN_MODELS_JSON: JSON.stringify([{ id: "openai.fast", provider: "openai", model: "gpt-fast" }]),
  });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(registry.list().map((model) => model.id), ["openai.fast"]);
  assert.deepEqual([...registry.configurationNotes], []);
  assert.equal(registry.get("openai.fast")?.label, "openai.fast", "label defaults to the id");
});

test("malformed JSON is reported through the configuration notes instead of throwing", () => {
  const values = env({ ...KEYS, KAIREN_MODELS_JSON: '[{"id": "openai.fast", provider: openai}' });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(registry.list(), []);
  assert.match(registry.configurationNotes.join("\n"), /KAIREN_MODELS_JSON is not valid JSON/);

  const notArray = modelRegistryFromEnv(env({ ...KEYS, KAIREN_MODELS_JSON: '{"id":"openai.fast"}' }));
  assert.deepEqual(notArray.list(), []);
  assert.match(notArray.configurationNotes.join("\n"), /must be a JSON array/);
});

test("duplicate ids, unknown providers and incomplete entries are dropped one by one with a note each", () => {
  const values = env({
    ...KEYS,
    KAIREN_MODELS_JSON: JSON.stringify([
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
  assert.match(notes, /KAIREN_MODELS_JSON\[1\]: ignored, duplicate id 'openai.fast'/);
  assert.match(notes, /KAIREN_MODELS_JSON\[2\] \(mistral.large\): ignored, unknown provider 'mistral'/);
  assert.match(notes, /KAIREN_MODELS_JSON\[3\] \(anthropic.opus\): ignored, "model" must be a non-empty string/);
  assert.match(notes, /KAIREN_MODELS_JSON\[4\]: ignored, "id" must be a non-empty string/);
  assert.match(notes, /KAIREN_MODELS_JSON\[5\]: ignored, an entry must be an object/);
});

test("the per-provider pairs keep working unchanged when KAIREN_MODELS_JSON is absent", () => {
  const values = env({ ...OPENAI, ...ANTHROPIC });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(registry.list().map((model) => model.id), ["openai.primary", "anthropic.primary"]);
  assert.deepEqual([...registry.configurationNotes], []);
});

test("KAIREN_MODELS_JSON takes precedence over the pairs, and says which variables it ignores", () => {
  const values = env({
    ...OPENAI,
    ...ANTHROPIC,
    KAIREN_MODELS_JSON: JSON.stringify([{ id: "anthropic.opus", provider: "anthropic", model: "claude-opus-5" }]),
  });
  const registry = modelRegistryFromEnv(values);
  assert.deepEqual(registry.list().map((model) => model.id), ["anthropic.opus"]);
  const notes = registry.configurationNotes.join("\n");
  assert.match(notes, /COUNCIL_OPENAI_MODEL is ignored because KAIREN_MODELS_JSON is set/);
  assert.match(notes, /COUNCIL_ANTHROPIC_MODEL is ignored because KAIREN_MODELS_JSON is set/);
});

test("the list is still read under its old name, and the current name wins", () => {
  const list = (model: string) => JSON.stringify([{ id: "openai.mine", provider: "openai", model }]);
  assert.equal(modelRegistryFromEnv(env({ ...KEYS, COUNCIL_MODELS_JSON: list("old") })).get("openai.mine")?.model, "old");
  assert.equal(modelRegistryFromEnv(env({ ...KEYS, COUNCIL_MODELS_JSON: list("old"), KAIREN_MODELS_JSON: list("new") })).get("openai.mine")?.model, "new");
  assert.match(modelRegistryFromEnv(env({ ...KEYS, COUNCIL_MODELS_JSON: "{}" })).configurationNotes.join(" "), /^COUNCIL_MODELS_JSON must be/, "a problem names the variable that is set");
});

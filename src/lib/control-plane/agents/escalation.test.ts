import assert from "node:assert/strict";
import test from "node:test";
import { ModelCallError, ModelGateway, ModelRegistry, type ConfiguredModel, type ModelAdapter, type ModelCallRecord, type ModelRequest, type ModelResponse } from "@/lib/council/providers";
import { makeProject } from "../testing";
import { escalationModel } from "./escalation";
import { createLanguageModelProvider } from "./language-model";

const capabilities = { structuredOutput: true, reasoningEffort: true, temperature: true };
const model = (id: string, provider: "anthropic" | "openai", name: string): ConfiguredModel => ({ id, label: id, provider, model: name, family: provider, capabilities });
const MODELS = [
  model("claude.haiku-5-5", "anthropic", "claude-haiku-5-5"),
  model("claude.sonnet-5-5", "anthropic", "claude-sonnet-5-5"),
  model("claude.opus-5-5", "anthropic", "claude-opus-5-5"),
  model("openai.gpt-6-luna", "openai", "gpt-6-luna"),
  model("openai.gpt-6-sol", "openai", "gpt-6-sol"),
];

test("a light model escalates to its provider's everyday model; any other model does not", () => {
  const registry = new ModelRegistry(MODELS);
  assert.equal(escalationModel(registry, "claude.haiku-5-5"), "claude.sonnet-5-5");
  assert.equal(escalationModel(registry, "openai.gpt-6-luna"), "openai.gpt-6-sol");
  assert.equal(escalationModel(registry, "claude.sonnet-5-5"), undefined);
  assert.equal(escalationModel(registry, "claude.opus-5-5"), undefined);
  assert.equal(escalationModel(new ModelRegistry([MODELS[0]]), "claude.haiku-5-5"), undefined, "nothing stronger registered");
});

/** Answers with `bad` on Haiku and `good` on any other model. */
class ByModelAdapter implements ModelAdapter {
  readonly provider = "anthropic" as const;
  readonly models: string[] = [];
  constructor(private readonly bad: unknown, private readonly good: unknown) {}
  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    this.models.push(request.model);
    const output = request.model === "claude-haiku-5-5" ? this.bad : this.good;
    try {
      const parsed = request.response?.validate ? request.response.validate(output) : (output as T);
      return { provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, output: parsed, rawText: JSON.stringify(output), usage: { inputTokens: 10, outputTokens: 5 } };
    } catch (error) {
      const failure = new ModelCallError("invalid", { code: "structured_output_invalid", provider: "anthropic", model: request.model, cause: error });
      failure.usage = { inputTokens: 10, outputTokens: 5 };
      throw failure;
    }
  }
}

const context = { project: makeProject(), assignment: { role: "product_owner" as const, agentId: "claude" }, model: "claude.haiku-5-5" };
const input = { brief: "A notes app.", knowledge: "", missions: [] };
// An edit of a passage the brief does not contain: the parser rejects the whole answer.
const UNUSABLE = { changed: true, summary: "Updated", briefEdits: [{ find: "Not in the brief", replace: "x" }], knowledgeEdits: [] };
const USABLE = { changed: false, summary: "Nothing to change", briefEdits: [], knowledgeEdits: [] };

test("an unusable answer from Haiku is asked once more on Sonnet, recorded as escalated, and both attempts are counted", async () => {
  const adapter = new ByModelAdapter(UNUSABLE, USABLE);
  const gateway = new ModelGateway(new ModelRegistry(MODELS), [adapter], { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 });
  const records: ModelCallRecord[] = [];
  gateway.recordCall = (record) => {
    records.push(record);
  };
  const usage: string[] = [];
  const output = await createLanguageModelProvider(gateway).reviewProjectDocumentation!({ ...context, onUsage: (entry) => usage.push(entry.model) }, input);
  assert.deepEqual(output, { changed: false, summary: "Nothing to change" });
  assert.deepEqual(adapter.models, ["claude-haiku-5-5", "claude-sonnet-5-5"]);
  assert.deepEqual(records.map((record) => [record.configuredModelId, record.outcome, record.escalatedFrom ?? null]), [
    ["claude.haiku-5-5", "failed", null],
    ["claude.sonnet-5-5", "succeeded", "claude.haiku-5-5"],
  ]);
  assert.deepEqual(usage, ["claude-haiku-5-5", "claude-sonnet-5-5"]);
});

test("an unusable answer from Sonnet is not escalated", async () => {
  const adapter = new ByModelAdapter(USABLE, UNUSABLE);
  const gateway = new ModelGateway(new ModelRegistry(MODELS), [adapter], { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0 });
  await assert.rejects(createLanguageModelProvider(gateway).reviewProjectDocumentation!({ ...context, model: "claude.sonnet-5-5" }, input), (error: unknown) => error instanceof ModelCallError && error.code === "structured_output_invalid");
  assert.deepEqual(adapter.models, ["claude-sonnet-5-5"]);
});

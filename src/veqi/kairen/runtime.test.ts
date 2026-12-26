import assert from "node:assert/strict";
import test from "node:test";
import { ModelRegistry } from "@/lib/council/providers";
import { effortModel } from "./runtime";

function registry(models: string[]) {
  return new ModelRegistry(
    models.map((model) => ({ id: `claude.${model}`, label: model, provider: "anthropic" as const, model, family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: false, temperature: true } })),
  );
}

const noEnv = {} as NodeJS.ProcessEnv;

test("the simple tier prefers Haiku 5.5, then Haiku 4.5", () => {
  assert.equal(effortModel(registry(["claude-haiku-4-5", "claude-haiku-5-5", "claude-sonnet-5-5"]), "simple", "anthropic", noEnv)?.model, "claude-haiku-5-5");
  assert.equal(effortModel(registry(["claude-haiku-4-5", "claude-sonnet-5-5"]), "simple", "anthropic", noEnv)?.model, "claude-haiku-4-5");
});

test("VEQI_MODEL_SIMPLE wins over the simple tier's list", () => {
  const models = registry(["claude-haiku-4-5", "claude-haiku-5-5", "claude-sonnet-5-5"]);
  const env = { VEQI_MODEL_SIMPLE: "claude.claude-sonnet-5-5" } as unknown as NodeJS.ProcessEnv;
  assert.equal(effortModel(models, "simple", "anthropic", env)?.model, "claude-sonnet-5-5");
});

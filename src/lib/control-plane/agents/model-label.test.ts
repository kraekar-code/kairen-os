import assert from "node:assert/strict";
import test from "node:test";
import { describeAgents, type ModelOption } from "./catalog";
import { seatModelLabel } from "./model-label";

const models: ModelOption[] = [
  { id: "claude.sonnet-5", label: "Claude Sonnet 5", provider: "anthropic", model: "claude-sonnet-5", effort: true },
  { id: "claude.haiku-4-5", label: "Claude Haiku 4.5", provider: "anthropic", model: "claude-haiku-4-5", effort: false },
  { id: "openai.primary", label: "gpt-x", provider: "openai", model: "gpt-x", effort: true },
];
const agents = describeAgents({ models, githubAccess: "app" });

test("a registry seat shows its agent, its model and the effort it sets", () => {
  assert.equal(seatModelLabel({ agentId: "claude", model: "claude.sonnet-5", effort: "medium" }, agents), "Claude · Sonnet 5 · effort medium");
  assert.equal(seatModelLabel({ agentId: "openai", model: "openai.primary", effort: "high" }, agents), "OpenAI · gpt-x · effort high");
  assert.equal(seatModelLabel({ agentId: "claude", model: "claude.sonnet-5" }, agents), "Claude · Sonnet 5", "no effort set: none shown, no dangling separator");
});

test("the Business Coach's card shows one seat, on the lightest model by default, with effort only for a model that takes one", () => {
  // Opus registered first: a seat without a model shows the lightest model (Haiku 4.5 here, which takes no effort), never the first.
  const opusFirst = describeAgents({ models: [{ id: "claude.opus-5-5", label: "Claude Opus 5.5", provider: "anthropic", model: "claude-opus-5-5", effort: true }, ...models] });
  assert.equal(seatModelLabel({ role: "business_coach", agentId: "claude", effort: "medium" }, opusFirst), "Claude · Haiku 4.5");
  assert.equal(seatModelLabel({ role: "business_coach", agentId: "claude", model: "claude.sonnet-5" }, opusFirst), "Claude · Sonnet 5");
  assert.equal(seatModelLabel({ role: "business_coach", agentId: "claude", model: "claude.haiku-4-5", effort: "high" }, opusFirst), "Claude · Haiku 4.5");
  assert.equal(seatModelLabel({ role: "business_coach", agentId: "openai", model: "openai.primary", effort: "low" }, opusFirst), "OpenAI · gpt-x · effort low");
  assert.equal(seatModelLabel({ role: "explorer", agentId: "claude" }, opusFirst), "Claude · Haiku 4.5");
});

test("effort is left out for a model that takes none", () => {
  assert.equal(seatModelLabel({ agentId: "claude", model: "claude.haiku-4-5", effort: "high" }, agents), "Claude · Haiku 4.5");
});

test("a coding agent shows its model ID as stored and never an effort", () => {
  assert.equal(seatModelLabel({ agentId: "claude-code", model: "claude-sonnet-5", effort: "high" }, agents), "Claude Code · claude-sonnet-5");
  assert.equal(seatModelLabel({ agentId: "codex", model: "gpt-5-codex", effort: "low" }, agents), "Codex · gpt-5-codex");
  assert.equal(seatModelLabel({ agentId: "codex" }, agents), "Codex · default model");
});

test("a seat without a model shows the model it runs on by default", () => {
  assert.equal(seatModelLabel({ agentId: "claude" }, agents), "Claude · Sonnet 5");
  assert.equal(seatModelLabel({ agentId: "claude", model: "claude.retired" }, agents), "Claude · Sonnet 5", "a model no longer registered falls back as it runs");
  const none = describeAgents({ models: [] });
  assert.equal(seatModelLabel({ agentId: "claude", model: "claude.sonnet-5" }, none), "Claude · claude.sonnet-5");
  assert.equal(seatModelLabel({ agentId: "claude" }, none), "Claude · default model");
});

test("a line names one agent only, and a modelless agent by its name alone", () => {
  assert.equal(seatModelLabel({ agentId: "kairen" }, agents), "Kairen rules");
  assert.equal(seatModelLabel({ agentId: "simulation", effort: "high" }, agents), "Simulation");
  for (const agentId of ["claude", "openai", "claude-code", "codex", "kairen", "simulation"]) {
    const line = seatModelLabel({ agentId }, agents);
    assert.doesNotMatch(line, /OpenAI · Claude|Claude · OpenAI/);
    assert.doesNotMatch(line, / · $|^ · | ·  · /);
  }
});

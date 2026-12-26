import assert from "node:assert/strict";
import test from "node:test";
import type { ModelCallRecord } from "@/lib/council/providers";
import { modelCallFromRecord } from "./model-calls";
import { MemoryControlStore } from "./store/store";

const record: ModelCallRecord = {
  ownerId: "owner-1",
  projectId: "project-1",
  role: "qa",
  purpose: "qa_review",
  provider: "anthropic",
  configuredModelId: "claude",
  model: "claude-test",
  reasoningEffort: "low",
  maxOutputTokens: 8000,
  webSearch: false,
  streamed: false,
  attempt: 1,
  outcome: "succeeded",
  stopReason: "end_turn",
  latencyMs: 900,
  inputTokens: 1_000_000,
  outputTokens: 100_000,
  cachedInputTokens: 1_000_000,
  cacheWriteInputTokens: 0,
};

test("a call record is stored with its tokens counted and its cost estimated from the price table", () => {
  const prices = { "anthropic:claude-test": { inputPerMillionUsd: 3, outputPerMillionUsd: 15, cacheReadPerMillionUsd: 0.3 } };
  const call = modelCallFromRecord(record, prices, "call-1", "2026-10-14T10:00:00.000Z");
  assert.equal(call.id, "call-1");
  assert.equal(call.purpose, "qa_review");
  assert.equal(call.reasoningEffort, "low");
  assert.deepEqual(call.usage, { calls: 1, inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 0, unpricedCalls: 0, costUsd: 4.8 });
  assert.equal("inputTokens" in call, false, "the raw counts live in usage only");

  // A model with no price is recorded all the same, as unpriced.
  assert.equal(modelCallFromRecord(record, {}, "call-2", "2026-10-14T10:00:00.000Z").usage.unpricedCalls, 1);
});

test("the store lists model calls by owner and date, oldest first, and keeps them when their project is deleted", async () => {
  const store = new MemoryControlStore();
  const at = (id: string, ownerId: string, createdAt: string) => modelCallFromRecord({ ...record, ownerId }, {}, id, createdAt);
  await store.appendModelCall(at("b", "owner-1", "2026-10-14T11:00:00.000Z"));
  await store.appendModelCall(at("a", "owner-1", "2026-10-14T10:00:00.000Z"));
  await store.appendModelCall(at("c", "owner-2", "2026-10-14T12:00:00.000Z"));

  assert.deepEqual((await store.listModelCalls()).map((call) => call.id), ["a", "b", "c"]);
  assert.deepEqual((await store.listModelCalls({ ownerId: "owner-1" })).map((call) => call.id), ["a", "b"]);
  assert.deepEqual((await store.listModelCalls({ since: "2026-10-14T11:00:00.000Z" })).map((call) => call.id), ["b", "c"]);

  await store.deleteProject("project-1");
  assert.equal((await store.listModelCalls()).length, 3);
});

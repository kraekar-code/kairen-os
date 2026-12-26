import assert from "node:assert/strict";
import test from "node:test";
import { modelCallFromService, unitPricesFromEnv } from "./service-calls";
import { pricesFromEnv } from "./usage";

const prices = { tokens: pricesFromEnv({}), units: unitPricesFromEnv({}) };

test("a service call with tokens is priced like the gateway's", () => {
  const call = modelCallFromService({ provider: "anthropic", model: "claude-haiku-5-5", purpose: "veqi_document_read", outcome: "succeeded", latencyMs: 5, inputTokens: 10_000, outputTokens: 2_000 }, prices, "id-1", "2026-11-01T00:00:00.000Z");
  assert.equal(call.configuredModelId, "anthropic.claude-haiku-5-5");
  assert.equal(call.usage.costUsd, 0.002);
  assert.equal(call.usage.unpricedCalls, 0);
});

test("Haiku 5.5 bills its long-context rates past 100K input tokens", () => {
  const call = modelCallFromService({ provider: "anthropic", model: "claude-haiku-5-5", purpose: "veqi_document_read", outcome: "succeeded", latencyMs: 5, inputTokens: 120_000, outputTokens: 0 }, prices, "id-2", "2026-11-01T00:00:00.000Z");
  assert.equal(call.usage.costUsd, 0.06);
});

test("a call billed by the minute is priced from its seconds; an unknown rate stays unpriced", () => {
  const minute = modelCallFromService({ provider: "openai", model: "gpt-4o-mini-transcribe", purpose: "dictation", outcome: "succeeded", latencyMs: 5, units: { kind: "audio_seconds", count: 60 } }, prices, "id-3", "2026-11-01T00:00:00.000Z");
  assert.equal(minute.usage.costUsd, 0.003);
  assert.deepEqual(minute.units, { kind: "audio_seconds", count: 60 });
  const session = modelCallFromService({ provider: "elevenlabs", model: "conversational_ai", purpose: "elevenlabs_voice_session", outcome: "succeeded", latencyMs: 0, units: { kind: "sessions", count: 1 } }, prices, "id-4", "2026-11-01T00:00:00.000Z");
  assert.equal(session.usage.costUsd, undefined);
  assert.equal(session.usage.unpricedCalls, 1);
});

test("KAIREN_SERVICE_PRICES adds or replaces unit rates, ignoring what is not a price", () => {
  const units = unitPricesFromEnv({ KAIREN_SERVICE_PRICES: '{"elevenlabs:conversational_ai:sessions": 0.05, "x": "a", "y": -1}' });
  assert.equal(units["elevenlabs:conversational_ai:sessions"], 0.05);
  assert.equal(units.x, undefined);
  assert.equal(units.y, undefined);
  assert.equal(unitPricesFromEnv({ KAIREN_SERVICE_PRICES: "{" })["openai:gpt-4o-transcribe:audio_seconds"], 0.0001);
});

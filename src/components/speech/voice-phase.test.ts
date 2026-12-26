import assert from "node:assert/strict";
import test from "node:test";
import { SPEAKING_HOLD_MS, voicePhase } from "./voice-phase";

test("the call shows connecting until the session is live", () => {
  assert.equal(voicePhase({ live: false, waiting: true, veqiHeardAgoMs: 0 }), "idle");
});

test("Veqi speaks while heard and for the hold after its last sound", () => {
  assert.equal(voicePhase({ live: true, waiting: false, veqiHeardAgoMs: 0 }), "speaking");
  assert.equal(voicePhase({ live: true, waiting: true, veqiHeardAgoMs: SPEAKING_HOLD_MS - 1 }), "speaking");
});

test("a question out to Veqi reads as thinking once Veqi is silent", () => {
  assert.equal(voicePhase({ live: true, waiting: true, veqiHeardAgoMs: SPEAKING_HOLD_MS }), "thinking");
});

test("otherwise Veqi is listening", () => {
  assert.equal(voicePhase({ live: true, waiting: false, veqiHeardAgoMs: Infinity }), "listening");
});

import assert from "node:assert/strict";
import test from "node:test";
import { LIVE_VOICE_INSTRUCTIONS, liveSessionRequest } from "@/lib/speech/live-voice";
import { personalityBlock } from "@/veqi/core/personality";
import { presetDefaults, VEQI_PRESETS, veqiVoiceInstructions, sliderInstruction, validateVeqiPersonality } from "./agents/veqi-personality";
import { VEQI_PERSONALITY_PRESETS, VEQI_PERSONALITY_SLIDERS, type VeqiPersonality } from "./domain/types";

const GENTLE: VeqiPersonality = { preset: "visionary", sliders: { warmth: 10, humor: 90, criticalThinking: 50, creativity: 100, energy: 0 }, customInstructions: "Call me Sam." };

test("four presets are selectable, each with its own defaults and speaking instructions", () => {
  assert.deepEqual(VEQI_PRESETS.map((preset) => preset.id), [...VEQI_PERSONALITY_PRESETS]);
  assert.equal(new Set(VEQI_PRESETS.map((preset) => JSON.stringify(preset.defaults))).size, 4, "no two presets share defaults");
  assert.equal(new Set(VEQI_PRESETS.map((preset) => preset.speaking)).size, 4);
  for (const preset of VEQI_PRESETS) {
    for (const slider of VEQI_PERSONALITY_SLIDERS) assert.ok(preset.defaults[slider] >= 0 && preset.defaults[slider] <= 100);
    assert.ok(preset.speaking.length > 40);
  }
  assert.deepEqual(presetDefaults("challenger"), VEQI_PRESETS.find((preset) => preset.id === "challenger")!.defaults);
});

test("slider values become natural-language instructions, not numbers", () => {
  assert.notEqual(sliderInstruction("humor", 0), sliderInstruction("humor", 100));
  assert.equal(sliderInstruction("humor", 19), sliderInstruction("humor", 0));
  assert.equal(sliderInstruction("humor", 100), sliderInstruction("humor", 80));
  const block = personalityBlock(GENTLE)!;
  assert.match(block, /The Visionary/);
  assert.match(block, /Call me Sam\./);
  assert.doesNotMatch(block, /\b(90|100)\b/, "no raw slider numbers reach the model");
  assert.match(block, /never changes what you do/);
  assert.equal(personalityBlock(undefined), undefined);
});

test("validation refuses an unknown preset, an out-of-range or fractional slider and overlong instructions", () => {
  const ok = { preset: "companion", sliders: presetDefaults("companion") };
  assert.deepEqual(validateVeqiPersonality({ ...ok, customInstructions: "  hi  " }), { ...ok, customInstructions: "hi" });
  assert.equal("customInstructions" in validateVeqiPersonality({ ...ok, customInstructions: "   " }), false);
  assert.throws(() => validateVeqiPersonality({ ...ok, preset: "pirate" }), /four/);
  assert.throws(() => validateVeqiPersonality({ ...ok, sliders: { ...ok.sliders, humor: 101 } }), /Humor/);
  assert.throws(() => validateVeqiPersonality({ ...ok, sliders: { ...ok.sliders, warmth: -1 } }), /Warmth/);
  assert.throws(() => validateVeqiPersonality({ ...ok, sliders: { ...ok.sliders, energy: 5.5 } }), /Energy/);
  assert.throws(() => validateVeqiPersonality({ ...ok, sliders: { ...ok.sliders, energy: Number.NaN } }), /Energy/);
  assert.throws(() => validateVeqiPersonality({ ...ok, customInstructions: "x".repeat(4001) }), /4000/);
  assert.doesNotThrow(() => validateVeqiPersonality({ ...ok, customInstructions: "x".repeat(4000) }));
  assert.throws(() => validateVeqiPersonality(null));
});

test("voice: the session carries the generated instructions and keeps client delegation, voice and model", () => {
  const config = { model: "gpt-live-1", voice: "brise", url: "https://provider.test/live" };
  const unchanged = liveSessionRequest(config, "offer") as { session: Record<string, unknown> };
  assert.equal(unchanged.session.instructions, LIVE_VOICE_INSTRUCTIONS);
  assert.equal(veqiVoiceInstructions(LIVE_VOICE_INSTRUCTIONS, undefined), LIVE_VOICE_INSTRUCTIONS);

  const instructions = veqiVoiceInstructions(LIVE_VOICE_INSTRUCTIONS, GENTLE);
  assert.ok(instructions.startsWith(LIVE_VOICE_INSTRUCTIONS));
  assert.match(instructions, /The Visionary/);
  assert.match(instructions, /n'invente aucune information/);
  const request = liveSessionRequest(config, "offer", instructions) as { session: Record<string, unknown>; transport: unknown };
  assert.equal(request.session.instructions, instructions);
  assert.deepEqual(request.session.delegation, { type: "client" });
  assert.deepEqual(request.session.audio, { output: { voice: "brise" } });
  assert.deepEqual(request.transport, { type: "webrtc", sdp: "offer" });
});

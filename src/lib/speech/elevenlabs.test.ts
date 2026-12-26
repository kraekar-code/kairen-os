import assert from "node:assert/strict";
import test from "node:test";
import { readElevenLabsConfiguration } from "./elevenlabs";

test("the ElevenLabs account comes from the environment, on ElevenLabs' main API by default", () => {
  assert.deepEqual(readElevenLabsConfiguration({} as NodeJS.ProcessEnv), { url: "https://api.elevenlabs.io" });
  assert.deepEqual(readElevenLabsConfiguration({ ELEVENLABS_API_KEY: "k", KAIREN_ELEVENLABS_URL: "https://api.eu.residency.elevenlabs.io/" } as unknown as NodeJS.ProcessEnv), { apiKey: "k", url: "https://api.eu.residency.elevenlabs.io" });
});

import assert from "node:assert/strict";
import test from "node:test";
import { requestTranscription, speechCodeFromResponse } from "./client";
import { TRANSCRIPTION_ENDPOINT } from "./contract";
import { SpeechError } from "./errors";

function recording(type = "audio/webm;codecs=opus"): Blob {
  return new Blob([new Uint8Array([1, 2, 3])], { type });
}

function responder(payload: unknown, status = 200) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
  };
  return { fetchImpl, calls };
}

test("the recording is posted to Kairen, never to a provider", async () => {
  const { fetchImpl, calls } = responder({ text: "Bonjour" });
  const result = await requestTranscription(recording(), { fetchImpl });

  assert.deepEqual(result, { text: "Bonjour", language: undefined });
  assert.equal(calls[0]!.url, TRANSCRIPTION_ENDPOINT);
  assert.equal(calls[0]!.init.method, "POST");
  const file = (calls[0]!.init.body as FormData).get("audio") as File;
  // The provider routes on the extension, so the container decides the name.
  assert.equal(file.name, "dictation.webm");
  assert.equal((calls[0]!.init.body as FormData).get("language"), null);
});

test("an error body is translated into the shared vocabulary", async () => {
  const { fetchImpl } = responder({ error: { code: "NOT_CONFIGURED", message: "Dictation is not configured" } }, 503);
  await assert.rejects(
    () => requestTranscription(recording(), { fetchImpl }),
    (error: unknown) => error instanceof SpeechError && error.code === "not_configured" && error.status === 503,
  );
});

test("a response without a usable body still gets a code from its status", () => {
  assert.equal(speechCodeFromResponse(401, undefined), "authentication");
  assert.equal(speechCodeFromResponse(429, {}), "rate_limited");
  assert.equal(speechCodeFromResponse(413, {}), "audio_too_large");
  assert.equal(speechCodeFromResponse(415, {}), "unsupported_audio");
  assert.equal(speechCodeFromResponse(503, {}), "not_configured");
  assert.equal(speechCodeFromResponse(504, {}), "timeout");
  assert.equal(speechCodeFromResponse(500, "<html>proxy</html>"), "provider_error");
  assert.equal(speechCodeFromResponse(401, { error: { code: "AUTHENTICATION_REQUIRED" } }), "authentication");
  // A code this build does not know must not leak through as a message.
  assert.equal(speechCodeFromResponse(400, { error: { code: "SOMETHING_NEW" } }), "provider_error");
});

test("an unreachable Kairen is a network failure, and an aborted one is a cancellation", async () => {
  const failing: typeof fetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  await assert.rejects(
    () => requestTranscription(recording(), { fetchImpl: failing }),
    (error: unknown) => error instanceof SpeechError && error.code === "network_error",
  );

  const controller = new AbortController();
  const aborting: typeof fetch = async () => {
    controller.abort();
    throw new DOMException("The user aborted a request.", "AbortError");
  };
  await assert.rejects(
    () => requestTranscription(recording(), { fetchImpl: aborting, signal: controller.signal }),
    (error: unknown) => error instanceof SpeechError && error.code === "cancelled",
  );
});

test("a successful response with no text is treated as nothing recognised", async () => {
  const { fetchImpl } = responder({ text: "   " });
  await assert.rejects(
    () => requestTranscription(recording(), { fetchImpl }),
    (error: unknown) => error instanceof SpeechError && error.code === "empty_audio",
  );
});

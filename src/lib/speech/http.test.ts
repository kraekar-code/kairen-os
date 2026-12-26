import assert from "node:assert/strict";
import test from "node:test";
import { AuthenticationRequiredError } from "../auth/access";
import { AUDIO_FIELD, LANGUAGE_FIELD } from "./contract";
import { SpeechError } from "./errors";
import { parseTranscriptionForm, toSpeechHttpError } from "./http";

const LIMITS = { maxAudioBytes: 1_000 };

function form(audio?: Blob, language?: string): FormData {
  const body = new FormData();
  if (audio) body.set(AUDIO_FIELD, audio, "dictation.webm");
  if (language !== undefined) body.set(LANGUAGE_FIELD, language);
  return body;
}

function recording(bytes = 8, type = "audio/webm;codecs=opus"): Blob {
  return new Blob([new Uint8Array(bytes)], { type });
}

test("a well-formed recording is accepted, with detection left on by default", () => {
  const parsed = parseTranscriptionForm(form(recording()), LIMITS);
  assert.equal(parsed.audio.size, 8);
  assert.equal(parsed.language, undefined);
});

test("an explicit language must look like a language tag", () => {
  assert.equal(parseTranscriptionForm(form(recording(), "fr"), LIMITS).language, "fr");
  assert.equal(parseTranscriptionForm(form(recording(), "en-GB"), LIMITS).language, "en-GB");
  assert.throws(
    () => parseTranscriptionForm(form(recording(), "français, s'il vous plaît"), LIMITS),
    (error: unknown) => error instanceof SpeechError && error.code === "invalid_request",
  );
});

test("each bad upload is refused with the reason the user is shown", () => {
  const cases: Array<[FormData, string]> = [
    [form(), "invalid_request"],
    [form(recording(0)), "empty_audio"],
    [form(recording(1_001)), "audio_too_large"],
    [form(recording(8, "application/zip")), "unsupported_audio"],
    [form(recording(8, "")), "unsupported_audio"],
  ];
  for (const [body, code] of cases) {
    assert.throws(
      () => parseTranscriptionForm(body, LIMITS),
      (error: unknown) => error instanceof SpeechError && error.code === code,
      `expected ${code}`,
    );
  }
});

test("a text field posted where the audio belongs is a bad request, not a crash", () => {
  const body = new FormData();
  body.set(AUDIO_FIELD, "not a recording");
  assert.throws(
    () => parseTranscriptionForm(body, LIMITS),
    (error: unknown) => error instanceof SpeechError && error.code === "invalid_request",
  );
});

test("failures map to HTTP statuses the browser can act on", () => {
  const status = (code: Parameters<typeof describeCode>[0]) => describeCode(code).status;
  function describeCode(code: ConstructorParameters<typeof SpeechError>[1]["code"]) {
    return toSpeechHttpError(new SpeechError("internal detail", { code }));
  }
  assert.equal(status("not_configured"), 503);
  assert.equal(status("authentication"), 503);
  assert.equal(status("rate_limited"), 429);
  assert.equal(status("audio_too_large"), 413);
  assert.equal(status("unsupported_audio"), 415);
  assert.equal(status("empty_audio"), 422);
  assert.equal(status("invalid_request"), 400);
  assert.equal(status("timeout"), 504);
  assert.equal(status("network_error"), 502);
  assert.equal(status("provider_error"), 502);
  assert.equal(describeCode("rate_limited").body.error.code, "RATE_LIMITED");
});

test("an unauthenticated request is refused before any audio is read", () => {
  const { status, body } = toSpeechHttpError(new AuthenticationRequiredError());
  assert.equal(status, 401);
  assert.equal(body.error.code, "AUTHENTICATION_REQUIRED");
});

test("nothing internal reaches the browser", () => {
  const provider = toSpeechHttpError(
    new SpeechError("Incorrect API key sk-live-42 provided for org-kairen", { code: "authentication", status: 401 }),
  );
  assert.doesNotMatch(JSON.stringify(provider.body), /sk-live-42|org-kairen/);

  const unexpected = toSpeechHttpError(new Error("connect ECONNREFUSED 10.0.0.7:5432"));
  assert.equal(unexpected.status, 500);
  assert.doesNotMatch(JSON.stringify(unexpected.body), /ECONNREFUSED|10\.0\.0\.7/);
});

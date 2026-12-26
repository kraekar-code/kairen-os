import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_MAX_AUDIO_BYTES,
  DEFAULT_SPEECH_MODEL,
  DEFAULT_SPEECH_TIMEOUT_MS,
  readSpeechConfiguration,
} from "./config";
import { SpeechError } from "./errors";
import { createTranscriptionService, OpenAITranscriptionService, type FetchLike } from "./transcription";

function recording(type = "audio/webm"): Blob {
  return new Blob([new Uint8Array([1, 2, 3, 4])], { type });
}

function respondWith(payload: unknown, status = 200): { fetchImpl: FetchLike; calls: Array<{ url: string; init: RequestInit }> } {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl: FetchLike = async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(typeof payload === "string" ? payload : JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetchImpl, calls };
}

const env = (values: Record<string, string> = {}): NodeJS.ProcessEnv => ({ NODE_ENV: "test", ...values });

function service(fetchImpl: FetchLike, options: { model?: string; timeoutMs?: number } = {}) {
  return new OpenAITranscriptionService({ apiKey: "sk-test", fetchImpl, ...options });
}

test("the recording is uploaded with the configured model and no language, so the model detects it", async () => {
  const { fetchImpl, calls } = respondWith({ text: "Bonjour, je voudrais lancer un conseil." });
  const result = await service(fetchImpl, { model: "transcribe-test" }).transcribe({
    audio: recording(),
    filename: "dictation.webm",
  });

  assert.equal(result.text, "Bonjour, je voudrais lancer un conseil.");
  assert.equal(result.model, "transcribe-test");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://api.openai.com/v1/audio/transcriptions");
  const headers = calls[0]!.init.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer sk-test");

  const body = calls[0]!.init.body as FormData;
  assert.equal(body.get("model"), "transcribe-test");
  assert.equal(body.get("response_format"), "json");
  assert.equal(body.get("language"), null);
  const file = body.get("file") as File;
  assert.equal(file.name, "dictation.webm");
  assert.equal(file.size, 4);
});

test("a language is sent only when a caller insists on one", async () => {
  const { fetchImpl, calls } = respondWith({ text: "Hello" });
  await service(fetchImpl).transcribe({ audio: recording(), filename: "dictation.webm", language: "en" });
  assert.equal((calls[0]!.init.body as FormData).get("language"), "en");
});

test("the transcript is trimmed, and an empty one is a failure the user can act on", async () => {
  const padded = respondWith({ text: "  Bonjour  " });
  assert.equal((await service(padded.fetchImpl).transcribe({ audio: recording(), filename: "a.webm" })).text, "Bonjour");

  const empty = respondWith({ text: "   " });
  await assert.rejects(
    () => service(empty.fetchImpl).transcribe({ audio: recording(), filename: "a.webm" }),
    (error: unknown) => error instanceof SpeechError && error.code === "empty_audio",
  );
});

test("the detected language is reported when the provider gives one", async () => {
  const { fetchImpl } = respondWith({ text: "Bonjour", language: "french" });
  const result = await service(fetchImpl).transcribe({ audio: recording(), filename: "a.webm" });
  assert.equal(result.language, "french");
});

test("provider statuses map to codes the UI already knows", async () => {
  const cases: Array<[number, string, boolean]> = [
    [401, "authentication", false],
    [403, "authentication", false],
    [429, "rate_limited", true],
    [413, "audio_too_large", false],
    [400, "invalid_request", false],
    [500, "provider_error", true],
    [503, "provider_error", true],
  ];
  for (const [status, code, retryable] of cases) {
    const { fetchImpl } = respondWith({ error: { message: "provider said no" } }, status);
    await assert.rejects(
      () => service(fetchImpl).transcribe({ audio: recording(), filename: "a.webm" }),
      (error: unknown) => {
        assert.ok(error instanceof SpeechError);
        assert.equal(error.code, code);
        assert.equal(error.retryable, retryable);
        assert.equal(error.status, status);
        return true;
      },
    );
  }
});

test("a provider answering with something other than JSON is a provider error, not a crash", async () => {
  const { fetchImpl } = respondWith("<html>gateway</html>", 200);
  await assert.rejects(
    () => service(fetchImpl).transcribe({ audio: recording(), filename: "a.webm" }),
    (error: unknown) => error instanceof SpeechError && error.code === "provider_error",
  );
});

test("a network failure is reported as one, and is retryable", async () => {
  const fetchImpl: FetchLike = async () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(
    () => service(fetchImpl).transcribe({ audio: recording(), filename: "a.webm" }),
    (error: unknown) => error instanceof SpeechError && error.code === "network_error" && error.retryable,
  );
});

test("a provider that never answers times out instead of hanging the dictation", async () => {
  const fetchImpl: FetchLike = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  await assert.rejects(
    () => service(fetchImpl, { timeoutMs: 10 }).transcribe({ audio: recording(), filename: "a.webm" }),
    (error: unknown) => error instanceof SpeechError && error.code === "timeout",
  );
});

test("a cancelled dictation reports cancellation rather than a network error", async () => {
  const controller = new AbortController();
  const fetchImpl: FetchLike = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      controller.abort();
    });
  await assert.rejects(
    () => service(fetchImpl).transcribe({ audio: recording(), filename: "a.webm", signal: controller.signal }),
    (error: unknown) => error instanceof SpeechError && error.code === "cancelled",
  );
});

test("without a credential there is no service, so the route can answer 'not configured'", () => {
  const base = readSpeechConfiguration(env({}));
  assert.equal(createTranscriptionService(base), undefined);
  assert.ok(createTranscriptionService({ ...base, apiKey: "sk-test" }));
});

test("configuration defaults are usable, and every value is overridable", () => {
  const defaults = readSpeechConfiguration(env({ OPENAI_API_KEY: " sk-test\n" }));
  assert.equal(defaults.apiKey, "sk-test");
  assert.equal(defaults.model, DEFAULT_SPEECH_MODEL);
  assert.equal(defaults.maxAudioBytes, DEFAULT_MAX_AUDIO_BYTES);
  assert.equal(defaults.timeoutMs, DEFAULT_SPEECH_TIMEOUT_MS);

  const overridden = readSpeechConfiguration(
    env({
      OPENAI_API_KEY: "sk-test",
      KAIREN_SPEECH_MODEL: "next-gen-transcribe",
      KAIREN_SPEECH_MAX_AUDIO_BYTES: "1024",
      KAIREN_SPEECH_TIMEOUT_MS: "5000",
    }),
  );
  assert.equal(overridden.model, "next-gen-transcribe");
  assert.equal(overridden.maxAudioBytes, 1024);
  assert.equal(overridden.timeoutMs, 5000);

  // A blank or nonsensical value falls back instead of disabling dictation.
  const blank = readSpeechConfiguration(env({ OPENAI_API_KEY: "   ", KAIREN_SPEECH_MAX_AUDIO_BYTES: "not-a-number" }));
  assert.equal(blank.apiKey, undefined);
  assert.equal(blank.maxAudioBytes, DEFAULT_MAX_AUDIO_BYTES);
});

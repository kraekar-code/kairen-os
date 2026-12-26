import assert from "node:assert/strict";
import test from "node:test";
import { readSpeechConfiguration, SPEECH_PROMPT } from "./config";
import { SpeechError } from "./errors";
import { createRealtimeSessionService, OpenAIRealtimeSessionService } from "./realtime-session";

function env(values: Record<string, string>): NodeJS.ProcessEnv {
  return values as NodeJS.ProcessEnv;
}

function respond(status: number, body: unknown): typeof fetch {
  return (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as typeof fetch;
}

function service(fetchImpl: typeof fetch, model = "live-model") {
  return new OpenAIRealtimeSessionService({ apiKey: "sk-test", model, fetchImpl });
}

test("the session request names the model and, deliberately, no language", () => {
  const request = service(respond(200, {})).sessionRequest();
  const session = (request as { session: Record<string, unknown> }).session;
  const input = (session.audio as { input: Record<string, unknown> }).input;
  assert.deepEqual(input.transcription, { model: "live-model", prompt: SPEECH_PROMPT });
  assert.equal(JSON.stringify(request).includes("language"), false, "detection is the feature; a hint would defeat it");
  assert.deepEqual(input.format, { type: "audio/pcm", rate: 24_000 });
});

test("a minted credential comes back with where to use it, and nothing else", async () => {
  let seen: { url: string; init: RequestInit } | undefined;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen = { url, init };
    return new Response(JSON.stringify({ value: "ek_live_123", expires_at: 1_800_000_000 }), { status: 200 });
  }) as unknown as typeof fetch;

  const granted = await new OpenAIRealtimeSessionService({
    apiKey: "sk-secret",
    model: "live-model",
    endpoint: "https://provider.test/client_secrets",
    socketUrl: "wss://provider.test/realtime",
    fetchImpl,
  }).create();

  assert.deepEqual(granted, {
    token: "ek_live_123",
    expiresAt: 1_800_000_000,
    model: "live-model",
    url: "wss://provider.test/realtime",
  });
  assert.equal(seen?.url, "https://provider.test/client_secrets");
  assert.equal((seen?.init.headers as Record<string, string>).authorization, "Bearer sk-secret");
  assert.equal(JSON.stringify(granted).includes("sk-secret"), false, "the deployment key never travels");
});

test("the credential is found wherever the provider nests it", async () => {
  for (const body of [
    { value: "ek_1" },
    { client_secret: { value: "ek_1", expires_at: 10 } },
    { client_secret: "ek_1" },
    { session: { client_secret: { value: "ek_1" } } },
  ]) {
    const granted = await service(respond(200, body)).create();
    assert.equal(granted.token, "ek_1", JSON.stringify(body));
  }
});

test("a response with no credential in it is a provider error, not a broken session", async () => {
  await assert.rejects(
    () => service(respond(200, { id: "sess_1" })).create(),
    (error: unknown) => error instanceof SpeechError && error.code === "provider_error",
  );
});

test("every provider status maps to the vocabulary the microphone speaks", async () => {
  const expected: Record<number, string> = { 401: "authentication", 429: "rate_limited", 500: "provider_error", 400: "invalid_request" };
  for (const [status, code] of Object.entries(expected)) {
    await assert.rejects(
      () => service(respond(Number(status), { error: { message: "nope" } })).create(),
      (error: unknown) => error instanceof SpeechError && error.code === code,
      status,
    );
  }
});

test("invalid JSON and an unreachable provider are told apart", async () => {
  await assert.rejects(
    () => service(respond(200, "<html>proxy</html>")).create(),
    (error: unknown) => error instanceof SpeechError && error.code === "provider_error",
  );
  const offline = (async () => {
    throw new Error("connect ECONNREFUSED");
  }) as unknown as typeof fetch;
  await assert.rejects(
    () => service(offline).create(),
    (error: unknown) => error instanceof SpeechError && error.code === "network_error",
  );
});

test("cancelling while the session is being minted is a cancellation, not a failure", async () => {
  const controller = new AbortController();
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    controller.abort();
    throw Object.assign(new Error("aborted"), { name: "AbortError", init });
  }) as unknown as typeof fetch;
  await assert.rejects(
    () => service(fetchImpl).create({ signal: controller.signal }),
    (error: unknown) => error instanceof SpeechError && error.code === "cancelled",
  );
});

test("no credential, or streaming turned off, means no live session — and a working microphone", () => {
  assert.equal(createRealtimeSessionService(readSpeechConfiguration(env({}))), undefined);
  assert.equal(
    createRealtimeSessionService(readSpeechConfiguration(env({ OPENAI_API_KEY: "sk-test", KAIREN_SPEECH_LIVE: "0" }))),
    undefined,
  );
  const live = createRealtimeSessionService(
    readSpeechConfiguration(env({ OPENAI_API_KEY: "sk-test", KAIREN_SPEECH_REALTIME_MODEL: "next-live" })),
  );
  assert.equal(live?.model, "next-live");
});

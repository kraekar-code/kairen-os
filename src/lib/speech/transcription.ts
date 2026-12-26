import type { ServiceCallRecorder } from "@/lib/control-plane/service-calls";
import { SpeechError } from "./errors";
import { DEFAULT_SPEECH_MODEL, SPEECH_PROMPT, readSpeechConfiguration, type SpeechConfiguration } from "./config";

/**
 * The service boundary the whole voice capability sits behind. Everything
 * upstream — the route handler, the hook, the microphone button — knows only
 * this interface, so replacing the provider or moving to a streaming model is
 * a change to this file and its configuration, not to any input component.
 */

export type FetchLike = typeof fetch;

export interface TranscriptionInput {
  /** The recorded audio, exactly as the browser produced it. */
  audio: Blob;
  /** Providers route on the extension, so the name carries the container. */
  filename: string;
  /**
   * BCP-47 language hint. Leave it out — the point of the feature is that the
   * model detects French, English or anything else on its own.
   */
  language?: string;
  signal?: AbortSignal;
  /** Who the transcript is for and why, for the call's cost record. */
  trace?: { ownerId?: string; projectId?: string; purpose?: string };
}

export interface TranscriptionResult {
  text: string;
  /** Present only when the provider reports what it detected. */
  language?: string;
  model: string;
  latencyMs: number;
}

export interface TranscriptionService {
  readonly model: string;
  transcribe(input: TranscriptionInput): Promise<TranscriptionResult>;
}

const OPENAI_TRANSCRIPTIONS_URL = "https://api.openai.com/v1/audio/transcriptions";

interface OpenAITranscriptionPayload {
  text?: string;
  language?: string;
  /** Tokens for the GPT-4o models, seconds of audio for Whisper. */
  usage?: { type?: string; input_tokens?: number; output_tokens?: number; seconds?: number };
  error?: { message?: string } | string;
}

function providerMessage(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== "object") return fallback;
  const error = (payload as OpenAITranscriptionPayload).error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && typeof error.message === "string") return error.message;
  return fallback;
}

/** Provider HTTP status to the vocabulary the UI speaks. */
export function normalizeProviderStatus(status: number, payload: unknown): SpeechError {
  const message = providerMessage(payload, `Transcription failed with HTTP ${status}`);
  if (status === 401 || status === 403) return new SpeechError(message, { code: "authentication", status });
  if (status === 429) return new SpeechError(message, { code: "rate_limited", status, retryable: true });
  if (status === 413) return new SpeechError(message, { code: "audio_too_large", status });
  if (status >= 500) return new SpeechError(message, { code: "provider_error", status, retryable: true });
  if (status >= 400) return new SpeechError(message, { code: "invalid_request", status });
  return new SpeechError(message, { code: "provider_error", status });
}

/**
 * One call to a speech provider, given up after `timeoutMs` or when `signal`
 * aborts: the JSON it answered, or a `SpeechError` saying what went wrong.
 * `name` starts the timeout's message.
 */
export async function callProvider(fetchImpl: FetchLike, url: string, request: RequestInit, options: { name: string; timeoutMs: number; signal?: AbortSignal }): Promise<{ status: number; payload: unknown }> {
  const { name, timeoutMs, signal } = options;
  const controller = new AbortController();
  let timedOut = false;
  const relayAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) relayAbort();
  else signal?.addEventListener("abort", relayAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`${name} request exceeded ${timeoutMs}ms`));
  }, timeoutMs);

  try {
    let response: Response;
    try {
      response = await fetchImpl(url, { ...request, signal: controller.signal });
    } catch (error) {
      if (signal?.aborted) throw new SpeechError("Dictation cancelled", { code: "cancelled", cause: error });
      if (timedOut) throw new SpeechError(`${name} timed out after ${timeoutMs}ms`, { code: "timeout", cause: error });
      throw new SpeechError(error instanceof Error ? error.message : "Network request failed", { code: "network_error", retryable: true, cause: error });
    }

    const raw = await response.text();
    let payload: unknown = {};
    if (raw) {
      try {
        payload = JSON.parse(raw);
      } catch (error) {
        throw new SpeechError("The provider returned invalid JSON", { code: "provider_error", status: response.status, cause: error });
      }
    }
    if (!response.ok) throw normalizeProviderStatus(response.status, payload);
    return { status: response.status, payload };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", relayAbort);
  }
}

export class OpenAITranscriptionService implements TranscriptionService {
  readonly model: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private readonly record?: ServiceCallRecorder;

  constructor(options: { apiKey: string; model?: string; timeoutMs?: number; fetchImpl?: FetchLike; record?: ServiceCallRecorder }) {
    this.record = options.record;
    this.apiKey = options.apiKey;
    this.model = options.model ?? DEFAULT_SPEECH_MODEL;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async transcribe(input: TranscriptionInput): Promise<TranscriptionResult> {
    const startedAt = Date.now();
    const body = new FormData();
    body.set("file", input.audio, input.filename);
    body.set("model", this.model);
    body.set("response_format", "json");
    // No `language` unless the caller insists: omitting it is what makes the
    // model detect French, English or anything else per recording.
    if (input.language) body.set("language", input.language);
    body.set("prompt", SPEECH_PROMPT);

    let payload: OpenAITranscriptionPayload;
    try {
      payload = await this.post(body, input.signal);
    } catch (error) {
      await this.recordCall(input, startedAt, "failed", undefined, error instanceof SpeechError ? error.code : "provider_error");
      throw error;
    }
    await this.recordCall(input, startedAt, "succeeded", payload.usage);
    const text = typeof payload.text === "string" ? payload.text.trim() : "";
    if (!text) {
      throw new SpeechError("The provider returned an empty transcript", { code: "empty_audio" });
    }
    return {
      text,
      language: typeof payload.language === "string" ? payload.language : undefined,
      model: this.model,
      latencyMs: Date.now() - startedAt,
    };
  }

  /** One transcription in the cost journal: its tokens, or its seconds of audio. */
  private async recordCall(input: TranscriptionInput, startedAt: number, outcome: "succeeded" | "failed", usage?: OpenAITranscriptionPayload["usage"], errorCode?: string): Promise<void> {
    if (!this.record) return;
    const tokens = usage && (usage.input_tokens !== undefined || usage.output_tokens !== undefined);
    await this.record({
      provider: "openai",
      model: this.model,
      purpose: input.trace?.purpose ?? "speech_transcription",
      ...(input.trace?.ownerId ? { ownerId: input.trace.ownerId } : {}),
      ...(input.trace?.projectId ? { projectId: input.trace.projectId } : {}),
      outcome,
      ...(errorCode ? { errorCode } : {}),
      latencyMs: Date.now() - startedAt,
      ...(tokens ? { inputTokens: usage.input_tokens ?? 0, outputTokens: usage.output_tokens ?? 0 } : {}),
      ...(!tokens && typeof usage?.seconds === "number" ? { units: { kind: "audio_seconds" as const, count: usage.seconds } } : {}),
    });
  }

  private async post(body: FormData, signal?: AbortSignal): Promise<OpenAITranscriptionPayload> {
    const request = { method: "POST", headers: { authorization: `Bearer ${this.apiKey}` }, body };
    return (await callProvider(this.fetchImpl, OPENAI_TRANSCRIPTIONS_URL, request, { name: "Transcription", timeoutMs: this.timeoutMs, signal })).payload as OpenAITranscriptionPayload;
  }
}

/**
 * The configured service, or `undefined` when this deployment has no
 * transcription credential. Callers turn `undefined` into `not_configured`
 * rather than a 500: dictation missing is a configuration state, not a bug.
 */
export function transcriptionServiceFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: FetchLike,
  record?: ServiceCallRecorder,
): TranscriptionService | undefined {
  return createTranscriptionService(readSpeechConfiguration(env), fetchImpl, record);
}

/** `record`: where each transcription's cost goes (`recordServiceCall` in the app); none in tests. */
export function createTranscriptionService(
  config: SpeechConfiguration,
  fetchImpl?: FetchLike,
  record?: ServiceCallRecorder,
): TranscriptionService | undefined {
  if (!config.apiKey) return undefined;
  return new OpenAITranscriptionService({
    apiKey: config.apiKey,
    model: config.model,
    timeoutMs: config.timeoutMs,
    fetchImpl,
    record,
  });
}

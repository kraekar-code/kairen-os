import {
  DEFAULT_CLIENT_SECRETS_URL,
  DEFAULT_REALTIME_SPEECH_MODEL,
  DEFAULT_REALTIME_URL,
  SPEECH_PROMPT,
  type SpeechConfiguration,
} from "./config";
import { SpeechError } from "./errors";
import { REALTIME_AUDIO_FORMAT, REALTIME_SAMPLE_RATE, type RealtimeSessionResponse } from "./realtime-contract";
import { callProvider, type FetchLike } from "./transcription";

/**
 * Minting the credential the browser streams with (#109).
 *
 * Live transcription needs the audio to reach the provider while it is being
 * spoken, and a Next.js route handler is not a place to hold a socket open for
 * a minute per speaker. So the browser connects to the provider directly — and
 * the thing that makes that safe is what this module hands it: a credential
 * the provider mints for one transcription session and nothing else. The
 * deployment's own `OPENAI_API_KEY` is used here, on the server, to ask for it,
 * and never goes anywhere near a bundle.
 *
 * This sits behind an interface for the same reason `TranscriptionService`
 * does: the session request is the shape most likely to move under us, and
 * when it does, this file is what changes.
 */

export interface RealtimeSessionService {
  readonly model: string;
  /** A single-session credential, plus where to use it. */
  create(options?: { signal?: AbortSignal }): Promise<RealtimeSessionResponse>;
}

interface ClientSecretPayload {
  value?: unknown;
  expires_at?: unknown;
  client_secret?: { value?: unknown; expires_at?: unknown } | string | null;
  session?: { client_secret?: { value?: unknown; expires_at?: unknown } | null } | null;
}

function readToken(payload: ClientSecretPayload): string | undefined {
  const candidates = [
    payload.value,
    typeof payload.client_secret === "string" ? payload.client_secret : payload.client_secret?.value,
    payload.session?.client_secret?.value,
  ];
  for (const candidate of candidates) if (typeof candidate === "string" && candidate) return candidate;
  return undefined;
}

function readExpiry(payload: ClientSecretPayload): number | undefined {
  const candidates = [
    payload.expires_at,
    typeof payload.client_secret === "object" ? payload.client_secret?.expires_at : undefined,
    payload.session?.client_secret?.expires_at,
  ];
  for (const candidate of candidates) if (typeof candidate === "number" && Number.isFinite(candidate)) return candidate;
  return undefined;
}

export class OpenAIRealtimeSessionService implements RealtimeSessionService {
  readonly model: string;
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly socketUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;

  constructor(options: {
    apiKey: string;
    model?: string;
    endpoint?: string;
    socketUrl?: string;
    timeoutMs?: number;
    fetchImpl?: FetchLike;
  }) {
    this.apiKey = options.apiKey;
    this.model = options.model ?? DEFAULT_REALTIME_SPEECH_MODEL;
    this.endpoint = options.endpoint ?? DEFAULT_CLIENT_SECRETS_URL;
    this.socketUrl = options.socketUrl ?? DEFAULT_REALTIME_URL;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /**
   * The session the browser will open. It declares the audio Kairen can
   * actually produce and the transcription model to run — and, exactly as in
   * the batch path, **no language**: leaving it out is what lets a speaker move
   * between French and English mid-sentence without a setting to change.
   */
  sessionRequest(): Record<string, unknown> {
    return {
      session: {
        type: "transcription",
        audio: {
          input: {
            format: { type: REALTIME_AUDIO_FORMAT, rate: REALTIME_SAMPLE_RATE },
            noise_reduction: { type: "near_field" },
            transcription: { model: this.model, prompt: SPEECH_PROMPT },
            // The provider segments on silence, which is what turns a monologue
            // into finalized sentences the user can correct one at a time.
            // Text only reaches the field once a segment closes, so a short
            // pause keeps it close to live; the prompt above, not long
            // segments, is what keeps the model on French and English.
            turn_detection: { type: "server_vad", threshold: 0.5, silence_duration_ms: 400 },
          },
        },
      },
    };
  }

  async create(options: { signal?: AbortSignal } = {}): Promise<RealtimeSessionResponse> {
    const request = {
      method: "POST",
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify(this.sessionRequest()),
    };
    const { status, payload } = await callProvider(this.fetchImpl, this.endpoint, request, { name: "Realtime session", timeoutMs: this.timeoutMs, signal: options.signal });
    const token = readToken(payload as ClientSecretPayload);
    if (!token) throw new SpeechError("The provider returned no session credential", { code: "provider_error", status });
    return {
      token,
      expiresAt: readExpiry(payload as ClientSecretPayload),
      model: this.model,
      url: this.socketUrl,
    };
  }
}

/**
 * The configured service, or `undefined` when this deployment has no
 * credential or has turned streaming off. Either way the microphone still
 * works: the browser records and transcribes on stop instead.
 */
export function createRealtimeSessionService(
  config: SpeechConfiguration,
  fetchImpl?: FetchLike,
): RealtimeSessionService | undefined {
  if (!config.apiKey || !config.live) return undefined;
  return new OpenAIRealtimeSessionService({
    apiKey: config.apiKey,
    model: config.realtimeModel,
    endpoint: config.clientSecretsUrl,
    socketUrl: config.realtimeUrl,
    fetchImpl,
  });
}

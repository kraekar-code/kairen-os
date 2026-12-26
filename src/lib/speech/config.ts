import { readEnvValue } from "../council/provider-config";

/**
 * Environment-driven configuration of the dictation provider. The API key is
 * the one the OpenAI agents already use, so a deployment that runs them can
 * dictate without a second credential; everything else has a default, so the
 * feature needs no configuration at all to work.
 *
 * The model is a variable rather than a constant on purpose: OpenAI ships new
 * transcription models faster than this repository moves, and the whole point
 * of the service boundary is that pointing at a newer one is a deployment
 * change, not a code change. See docs/voice-dictation.md.
 */

export const SPEECH_ENV = {
  apiKey: "OPENAI_API_KEY",
  model: "KAIREN_SPEECH_MODEL",
  maxAudioBytes: "KAIREN_SPEECH_MAX_AUDIO_BYTES",
  timeoutMs: "KAIREN_SPEECH_TIMEOUT_MS",
  live: "KAIREN_SPEECH_LIVE",
  realtimeModel: "KAIREN_SPEECH_REALTIME_MODEL",
  realtimeUrl: "KAIREN_SPEECH_REALTIME_URL",
  clientSecretsUrl: "KAIREN_SPEECH_CLIENT_SECRETS_URL",
} as const;

/**
 * OpenAI's multilingual transcription model: it detects the spoken language
 * itself, so French and English alternate without a setting. Override it with
 * `KAIREN_SPEECH_MODEL` to move to a newer transcription model.
 */
export const DEFAULT_SPEECH_MODEL = "gpt-4o-transcribe";

/** Comfortably under the provider's own upload ceiling, and ~20 minutes of Opus. */
export const DEFAULT_MAX_AUDIO_BYTES = 20 * 1024 * 1024;

export const DEFAULT_SPEECH_TIMEOUT_MS = 60_000;

/**
 * The low-latency streaming transcription model (#109). Like the batch model
 * above it is a variable, not a constant: realtime transcription is the part
 * of the provider's surface that moves fastest, and pointing at whatever is
 * current is meant to be a deployment change. It carries no language either,
 * so French and English keep alternating with nothing to set.
 *
 * The default is a model the realtime transcription session accepts today; a
 * name the provider does not know fails the credential request, and with it
 * every live dictation (mission #40).
 */
export const DEFAULT_REALTIME_SPEECH_MODEL = "gpt-4o-transcribe";

/**
 * Context handed to the transcription model with every dictation. With no
 * hint at all the model guesses the tongue of each short segment on its own,
 * and a few hesitant words come back as Croatian or Ukrainian. Naming the two
 * languages Kairen is dictated in steers that guess without pinning it: French
 * and English still alternate freely, which a fixed language would forbid.
 */
export const SPEECH_PROMPT =
  "Dictée pour Kairen, un outil d'ingénierie logicielle. Le texte est en français ou en anglais, " +
  "parfois les deux dans la même phrase. Software engineering dictation in French or English.";

/** Where the browser streams audio, once it holds a single-session credential. */
export const DEFAULT_REALTIME_URL = "wss://api.openai.com/v1/realtime?intent=transcription";

/** Where the server mints that credential, with the deployment's own key. */
export const DEFAULT_CLIENT_SECRETS_URL = "https://api.openai.com/v1/realtime/client_secrets";

export interface SpeechConfiguration {
  /** Absent when no key is set; the route answers `not_configured` then. */
  apiKey?: string;
  model: string;
  maxAudioBytes: number;
  timeoutMs: number;
  /**
   * Whether dictation streams. Off, the microphone still works: it records and
   * transcribes on stop, exactly as it did before #109. That is also what the
   * browser falls back to when a session cannot be opened.
   */
  live: boolean;
  realtimeModel: string;
  realtimeUrl: string;
  clientSecretsUrl: string;
}

/** Anything but an explicit denial leaves a feature on. */
function readFlag(env: NodeJS.ProcessEnv, name: string, fallback: boolean): boolean {
  const raw = readEnvValue(env, name)?.trim().toLowerCase();
  if (raw === undefined) return fallback;
  if (["0", "false", "off", "no"].includes(raw)) return false;
  if (["1", "true", "on", "yes"].includes(raw)) return true;
  return fallback;
}

function readPositiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = readEnvValue(env, name);
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function readSpeechConfiguration(env: NodeJS.ProcessEnv = process.env): SpeechConfiguration {
  return {
    apiKey: readEnvValue(env, SPEECH_ENV.apiKey),
    model: readEnvValue(env, SPEECH_ENV.model) ?? DEFAULT_SPEECH_MODEL,
    maxAudioBytes: readPositiveInt(env, SPEECH_ENV.maxAudioBytes, DEFAULT_MAX_AUDIO_BYTES),
    timeoutMs: readPositiveInt(env, SPEECH_ENV.timeoutMs, DEFAULT_SPEECH_TIMEOUT_MS),
    live: readFlag(env, SPEECH_ENV.live, true),
    realtimeModel: readEnvValue(env, SPEECH_ENV.realtimeModel) ?? DEFAULT_REALTIME_SPEECH_MODEL,
    realtimeUrl: readEnvValue(env, SPEECH_ENV.realtimeUrl) ?? DEFAULT_REALTIME_URL,
    clientSecretsUrl: readEnvValue(env, SPEECH_ENV.clientSecretsUrl) ?? DEFAULT_CLIENT_SECRETS_URL,
  };
}

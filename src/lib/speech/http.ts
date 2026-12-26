import { AuthenticationRequiredError } from "../auth/access";
import { isSupportedAudioType } from "./audio";
import { AUDIO_FIELD, LANGUAGE_FIELD } from "./contract";
import { SpeechError, type SpeechErrorCode } from "./errors";

/**
 * Transport layer of the dictation API: parse and validate the upload, and
 * turn the shared error vocabulary into HTTP. Everything here is testable
 * without Next.js, like the council's own HTTP layer.
 */

/** BCP-47-ish: two or three letters, optionally a subtag. Anything else is a typo. */
const LANGUAGE_PATTERN = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

export interface ParsedTranscriptionRequest {
  audio: Blob;
  language?: string;
}

function isBlob(value: unknown): value is Blob {
  return typeof value === "object" && value !== null && typeof (value as Blob).arrayBuffer === "function"
    && typeof (value as Blob).size === "number";
}

export function parseTranscriptionForm(
  form: FormData,
  options: { maxAudioBytes: number },
): ParsedTranscriptionRequest {
  const audio = form.get(AUDIO_FIELD);
  if (!isBlob(audio)) {
    throw new SpeechError(`Expected an audio file in the "${AUDIO_FIELD}" field`, { code: "invalid_request" });
  }
  if (audio.size === 0) {
    throw new SpeechError("The recording is empty", { code: "empty_audio" });
  }
  if (audio.size > options.maxAudioBytes) {
    throw new SpeechError(`The recording exceeds ${options.maxAudioBytes} bytes`, { code: "audio_too_large" });
  }
  if (!audio.type || !isSupportedAudioType(audio.type)) {
    throw new SpeechError(`Unsupported audio type "${audio.type || "unknown"}"`, { code: "unsupported_audio" });
  }

  const language = form.get(LANGUAGE_FIELD);
  if (language !== null && (typeof language !== "string" || !LANGUAGE_PATTERN.test(language))) {
    throw new SpeechError("language must be a BCP-47 tag", { code: "invalid_request" });
  }

  // The upload name is never taken from the client: the provider routes on
  // the extension, and that is derived from the recorded MIME type instead.
  return { audio, language: typeof language === "string" ? language : undefined };
}

export interface SpeechHttpError {
  status: number;
  body: { error: { code: string; message: string } };
}

const STATUS_BY_CODE: Record<SpeechErrorCode, number> = {
  not_configured: 503,
  authentication: 503,
  rate_limited: 429,
  permission_denied: 400,
  unsupported: 400,
  no_microphone: 400,
  recording_failed: 400,
  empty_audio: 422,
  audio_too_large: 413,
  unsupported_audio: 415,
  invalid_request: 400,
  timeout: 504,
  network_error: 502,
  cancelled: 400,
  connection_failed: 502,
  session_expired: 401,
  provider_error: 502,
};

/**
 * Messages crossing this boundary are ours, never the provider's: a provider
 * error string can name a model, an organisation or a key prefix, and none of
 * that belongs in a browser. The code is what the UI renders from.
 */
const CLIENT_MESSAGES: Record<SpeechErrorCode, string> = {
  not_configured: "This needs an API key: add it in Settings, AI connection",
  authentication: "Dictation is unavailable",
  rate_limited: "Too many dictation requests",
  permission_denied: "Microphone access was denied",
  unsupported: "Audio recording is not supported",
  no_microphone: "No microphone is available",
  recording_failed: "Recording failed",
  empty_audio: "No speech was recognised in the recording",
  audio_too_large: "The recording is too large",
  unsupported_audio: "Unsupported audio format",
  invalid_request: "Invalid transcription request",
  timeout: "Transcription timed out",
  network_error: "Transcription could not be reached",
  cancelled: "Transcription cancelled",
  connection_failed: "Live transcription could not be reached",
  session_expired: "The transcription session expired",
  provider_error: "Transcription failed",
};

export function toSpeechHttpError(error: unknown): SpeechHttpError {
  if (error instanceof AuthenticationRequiredError) {
    return { status: 401, body: { error: { code: "AUTHENTICATION_REQUIRED", message: "Authentication required" } } };
  }
  if (error instanceof SpeechError) {
    return {
      status: STATUS_BY_CODE[error.code],
      body: { error: { code: error.code.toUpperCase(), message: CLIENT_MESSAGES[error.code] } },
    };
  }
  return { status: 500, body: { error: { code: "INTERNAL_ERROR", message: "Unexpected transcription error" } } };
}

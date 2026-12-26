/**
 * The single error vocabulary of the voice capability, shared by the browser
 * and the server so a failure reads the same wherever it is surfaced. Nothing
 * here imports a provider or a DOM API: the client bundle and the route
 * handler both depend on this module.
 */

export type SpeechErrorCode =
  /** No transcription provider is configured on this deployment. */
  | "not_configured"
  /** The provider rejected our credentials. */
  | "authentication"
  /** The provider is throttling us; retrying later can work. */
  | "rate_limited"
  /** The browser denied microphone access. */
  | "permission_denied"
  /** The browser cannot record audio at all. */
  | "unsupported"
  /** The browser can record, but no capture device is available. */
  | "no_microphone"
  /** The recorder itself failed while capturing. */
  | "recording_failed"
  /** Nothing was captured (the user stopped before speaking). */
  | "empty_audio"
  /** The recording is larger than the deployment allows. */
  | "audio_too_large"
  /** The upload was not an audio file we accept. */
  | "unsupported_audio"
  /** The request itself was malformed. */
  | "invalid_request"
  /** The provider did not answer in time. */
  | "timeout"
  /** The request never reached the provider. */
  | "network_error"
  /** The user cancelled before the transcript came back. */
  | "cancelled"
  /** The live transcription socket could not be opened, or dropped for good. */
  | "connection_failed"
  /** The single-session credential died mid-dictation. */
  | "session_expired"
  /** Anything the provider failed at that we cannot name more precisely. */
  | "provider_error";

export class SpeechError extends Error {
  readonly code: SpeechErrorCode;
  /** HTTP status of the provider (server side) or of our own API (browser side). */
  readonly status?: number;
  readonly retryable: boolean;

  constructor(
    message: string,
    options: { code: SpeechErrorCode; status?: number; retryable?: boolean; cause?: unknown },
  ) {
    super(message, { cause: options.cause });
    this.name = "SpeechError";
    this.code = options.code;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
  }
}

export function isSpeechErrorCode(value: unknown): value is SpeechErrorCode {
  return typeof value === "string" && MESSAGES[value as SpeechErrorCode] !== undefined;
}

/**
 * What the user reads under the microphone. Each message says what happened
 * and what to do about it; none of them exposes a model ID, a provider's own message
 * or anything else the browser has no business knowing.
 */
const MESSAGES: Record<SpeechErrorCode, string> = {
  not_configured: "Dictation needs an OpenAI API key: add it in Settings, AI connection. Until then, type your message.",
  authentication: "Dictation is unavailable right now. Type your message instead.",
  rate_limited: "Dictation is busy right now. Wait a moment and try again.",
  permission_denied: "Kairen needs microphone access to dictate. Allow it in your browser, then try again.",
  unsupported: "This browser cannot record audio. Type your message instead.",
  no_microphone: "No microphone was found. Connect one, then try again.",
  recording_failed: "Recording stopped unexpectedly. Try dictating again.",
  empty_audio: "No speech was picked up. Try again, speaking while the microphone is open.",
  audio_too_large: "That recording is too long. Dictate it in shorter passes.",
  unsupported_audio: "This browser's audio format is not supported for dictation.",
  invalid_request: "The recording could not be sent. Try dictating again.",
  timeout: "Transcription took too long. Try a shorter passage.",
  network_error: "Cannot reach Kairen. Check your connection and try again.",
  cancelled: "Dictation cancelled.",
  connection_failed: "Lost the connection to live transcription. What was already transcribed is kept — try again.",
  session_expired: "The dictation session expired. Start the microphone again to continue.",
  provider_error: "Transcription failed. Try again, or type your message.",
};

export function describeSpeechError(code: SpeechErrorCode): string {
  return MESSAGES[code];
}

/** Any thrown value, as the message and code the UI should show. */
export function toSpeechFailure(error: unknown): { code: SpeechErrorCode; message: string } {
  if (error instanceof SpeechError) return { code: error.code, message: describeSpeechError(error.code) };
  return { code: "provider_error", message: describeSpeechError("provider_error") };
}

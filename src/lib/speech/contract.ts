/**
 * The wire contract of the dictation API, shared by the browser client and
 * the route handler so the two never drift. No provider and no DOM API is
 * named here — this is what crosses the network and nothing else.
 */

export const TRANSCRIPTION_ENDPOINT = "/api/speech/transcriptions";

/** Multipart field carrying the recording. */
export const AUDIO_FIELD = "audio";

/**
 * Optional multipart field forcing a language instead of detecting one. The
 * UI never sets it: automatic detection is the feature.
 */
export const LANGUAGE_FIELD = "language";

export interface TranscriptionResponse {
  text: string;
  /** Only when the provider reports what it detected. */
  language?: string;
}

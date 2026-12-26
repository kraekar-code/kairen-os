/**
 * The wire contract of live dictation (#109), shared by the browser and the
 * route handler so the two never drift.
 *
 * Audio does not pass through Kairen. The browser streams it straight to the
 * transcription provider over a socket the provider itself terminates, which
 * is what makes the words appear while they are still being spoken; what
 * Kairen hands out is a short-lived credential minted server-side for that one
 * session. The long-lived API key stays where it has always been — in the
 * server process, in `OPENAI_API_KEY`, never in a bundle and never in a
 * browser.
 */

export const REALTIME_SESSION_ENDPOINT = "/api/speech/realtime-sessions";

/** What the browser needs to open one transcription session, and nothing more. */
export interface RealtimeSessionResponse {
  /** A single-session credential. Short-lived by construction. */
  token: string;
  /** Unix seconds, when the provider says when the credential dies. */
  expiresAt?: number;
  /** Echoed so the browser can report which model produced a transcript. */
  model: string;
  /** Where to connect. Configurable, so a deployment can front it with a gateway. */
  url: string;
}

/**
 * PCM16 at 24 kHz, mono: what realtime transcription endpoints take and what
 * an `AudioWorklet` can produce without a codec. Both sides agree here rather
 * than in two places that could disagree.
 *
 * `audio/pcm` is the name the GA session shape (`/v1/realtime/client_secrets`,
 * `session.audio.input.format`) accepts. The beta name, `pcm16`, is refused
 * there, which made every credential request fail and every dictation fall
 * back to recording without a word to the user (mission #40).
 */
export const REALTIME_SAMPLE_RATE = 24_000;
export const REALTIME_AUDIO_FORMAT = "audio/pcm";

/**
 * A browser cannot put an `Authorization` header on a WebSocket, so the
 * credential travels as a subprotocol. That is the provider's documented
 * mechanism for ephemeral keys, and the reason the key handed over is a
 * single-session one rather than the deployment's own.
 *
 * No `openai-beta.realtime-v1` here: the credential is minted for a GA
 * session, and announcing the beta interface on the socket is a mismatch the
 * provider rejects.
 */
export function realtimeSubprotocols(token: string): string[] {
  return ["realtime", `openai-insecure-api-key.${token}`];
}

/**
 * The only two things the browser ever says on the socket: here is more audio,
 * and that is the end of it. The session itself was configured server-side
 * when its credential was minted, so nothing about the model, the format or
 * the language is negotiable from a browser.
 */
export const REALTIME_CLIENT_EVENTS = {
  append: "input_audio_buffer.append",
  commit: "input_audio_buffer.commit",
} as const;

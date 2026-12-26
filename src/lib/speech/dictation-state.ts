import { describeSpeechError, type SpeechErrorCode } from "./errors";

/**
 * The dictation lifecycle as a pure state machine, so every screen shows the
 * same states and the transitions can be tested without a microphone, a
 * browser or a provider. The hook owns the side effects (permission, the
 * recorder, the upload); this file owns what the user is told.
 */

export type DictationStatus =
  /** The browser cannot record at all; the microphone is not offered. */
  | "unsupported"
  | "idle"
  /** Waiting for the browser's microphone prompt. */
  | "requesting-permission"
  /** Opening the live transcription session (#109). */
  | "connecting"
  /** Recording — streaming, when the session is live. */
  | "listening"
  /** The live session dropped and is being re-established; audio keeps flowing. */
  | "reconnecting"
  /** Recording stopped, waiting for the last of the transcript. */
  | "transcribing"
  /** The transcript landed in the field. */
  | "completed"
  | "denied"
  | "error";

export interface DictationState {
  status: DictationStatus;
  /** Set for `denied` and `error`, so the UI can render one shared message. */
  errorCode?: SpeechErrorCode;
  /**
   * True once this dictation is streaming. It changes what the user is told —
   * words appear as they speak rather than at the end — and nothing else, so
   * the batch path reads exactly as it did before #109.
   */
  live?: boolean;
  /**
   * Set while recording on the fallback transport: why the live session was
   * not available. The user is told they are on the fallback — words arrive
   * when they stop, not as they speak — instead of being left to wonder why
   * the field stays empty (mission #40).
   */
  fallback?: SpeechErrorCode;
}

export type DictationEvent =
  | { type: "unsupported" }
  | { type: "request" }
  /** Permission is granted; the live session is being opened. */
  | { type: "connect" }
  /** The microphone is open: streaming (`live`), or recording because of `fallback`. */
  | { type: "granted"; live?: boolean; fallback?: SpeechErrorCode }
  /** The live session dropped mid-dictation. */
  | { type: "interrupted" }
  | { type: "stop" }
  | { type: "cancel" }
  | { type: "transcribed" }
  | { type: "acknowledge" }
  | { type: "failed"; code: SpeechErrorCode };

export const INITIAL_DICTATION_STATE: DictationState = { status: "idle" };

const IDLE: DictationState = { status: "idle" };

/** True while the microphone is open and must be released before leaving. */
export function isCapturing(status: DictationStatus): boolean {
  return (
    status === "requesting-permission" ||
    status === "connecting" ||
    status === "listening" ||
    status === "reconnecting"
  );
}

/** True while the user cannot start a new dictation. */
export function isBusy(status: DictationStatus): boolean {
  return isCapturing(status) || status === "transcribing";
}

export function dictationReducer(state: DictationState, event: DictationEvent): DictationState {
  // A browser without a recorder never leaves this state: there is nothing to
  // recover to, and the button stays hidden.
  if (event.type === "unsupported") return { status: "unsupported" };
  if (state.status === "unsupported") return state;

  switch (event.type) {
    case "request":
      return isBusy(state.status) ? state : { status: "requesting-permission" };
    case "connect":
      return state.status === "requesting-permission" ? { status: "connecting" } : state;
    case "granted":
      // Reached from the permission prompt (recording), from a live session
      // that just opened, and from one that just came back.
      if (state.status !== "requesting-permission" && state.status !== "connecting" && state.status !== "reconnecting") {
        return state;
      }
      if (event.live) return { status: "listening", live: true };
      return event.fallback ? { status: "listening", fallback: event.fallback } : { status: "listening" };
    case "interrupted":
      // The socket dropped. The microphone stays open and the text stays put:
      // losing a connection must not cost the user what they have already said.
      return state.status === "listening" ? { status: "reconnecting", live: true } : state;
    case "stop":
      return state.status === "listening" || state.status === "reconnecting"
        ? state.live
          ? { status: "transcribing", live: true }
          : { status: "transcribing" }
        : state;
    case "cancel":
      // Cancelling is always available while something is in flight, and is a
      // no-op otherwise, so a stray Escape never clears a finished transcript.
      return isBusy(state.status) ? IDLE : state;
    case "transcribed":
      return state.status === "transcribing"
        ? state.live
          ? { status: "completed", live: true }
          : { status: "completed" }
        : state;
    case "failed":
      return { status: event.code === "permission_denied" ? "denied" : "error", errorCode: event.code };
    case "acknowledge":
      return isBusy(state.status) ? state : IDLE;
  }
}

export interface DictationPresentation {
  /** One short line, shown under the field and announced politely. */
  message?: string;
  tone: "idle" | "active" | "success" | "error";
  /** Accessible name of the microphone button. */
  action: string;
  /** What pressing the button does next. */
  intent: "start" | "stop" | "none";
}

/** What a streaming dictation says while the words are arriving. */
export const LIVE_LISTENING_MESSAGE = "Listening — your words appear as you speak.";

/**
 * What a dictation on the recording fallback says while it listens: that live
 * transcription is not running, why, and when the words will arrive instead.
 */
export function describeFallback(reason: SpeechErrorCode): string {
  const cause =
    reason === "unsupported"
      ? "This browser cannot stream live transcription"
      : reason === "not_configured"
        ? "Live transcription is off on this deployment"
        : "Live transcription could not connect";
  return `${cause} — recording instead. Your words appear when you stop dictation.`;
}

/**
 * Everything the microphone control renders, derived from the state alone, so
 * each of the five states the product asks for — idle, listening,
 * transcribing, completed, denied, error — reads identically on every screen.
 */
export function describeDictation(state: DictationState, label = "Dictate"): DictationPresentation {
  switch (state.status) {
    case "unsupported":
      return { tone: "idle", action: label, intent: "none" };
    case "requesting-permission":
      return { message: "Waiting for microphone access…", tone: "active", action: "Cancel dictation", intent: "stop" };
    case "connecting":
      return { message: "Connecting live transcription…", tone: "active", action: "Cancel dictation", intent: "stop" };
    case "listening":
      return {
        message: state.live
          ? LIVE_LISTENING_MESSAGE
          : state.fallback
            ? describeFallback(state.fallback)
            : "Listening… speak now.",
        tone: "active",
        action: "Stop dictation",
        intent: "stop",
      };
    case "reconnecting":
      return {
        message: "Connection lost — reconnecting. Everything transcribed so far is kept.",
        tone: "active",
        action: "Stop dictation",
        intent: "stop",
      };
    case "transcribing":
      return {
        message: state.live ? "Finishing the last words…" : "Transcribing…",
        tone: "active",
        action: "Transcribing",
        intent: "none",
      };
    case "completed":
      return {
        message: state.live ? "Dictation stopped — the text is yours to edit." : "Transcript added — edit it as you like.",
        tone: "success",
        action: label,
        intent: "start",
      };
    case "denied":
    case "error":
      return {
        message: describeSpeechError(state.errorCode ?? "provider_error"),
        tone: "error",
        action: label,
        intent: "start",
      };
    case "idle":
      return { tone: "idle", action: label, intent: "start" };
  }
}

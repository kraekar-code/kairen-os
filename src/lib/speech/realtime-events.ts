import type { SpeechErrorCode } from "./errors";

/**
 * What the provider says on the transcription socket, translated into the few
 * things Kairen actually reacts to (#109).
 *
 * The translation is deliberately loose about names. Realtime transcription is
 * the fastest-moving part of the provider's surface — the ticket says as much,
 * and `KAIREN_SPEECH_REALTIME_MODEL` exists for the same reason — so events are
 * recognised by what they end in rather than by an exact string. A release that
 * renames `conversation.item.input_audio_transcription.delta` to something
 * ending the same way keeps working; one that changes the shape entirely
 * surfaces as unrecognised events rather than as wrong text in a field.
 *
 * Nothing unrecognised is ever guessed at. An event this module does not
 * understand is reported as ignored, and the dictation carries on.
 */

export type RealtimeEvent =
  /** The session is live; audio can start flowing. */
  | { type: "ready" }
  /** The provider's voice detector heard speech start or stop. */
  | { type: "speech-started" }
  | { type: "speech-stopped" }
  /**
   * The provider closed a stretch of audio into an item. `previous_item_id`
   * names the item spoken just before it (null for the first), so segments
   * whose transcripts land out of order can still be put back in speech order.
   * `item_id` is the same id deltas and finals carry as their `segment`.
   */
  | { type: "committed"; item_id: string; previous_item_id: string | null }
  /** A fragment of the current hypothesis. */
  | { type: "delta"; segment: string; text: string; language?: string }
  /** A segment the provider considers settled. */
  | { type: "final"; segment: string; text: string; language?: string }
  | { type: "failed"; code: SpeechErrorCode; message: string }
  | { type: "ignored"; name: string };

/**
 * A provider that names no item still transcribes: one anonymous segment is a
 * perfectly good session, it simply never gets replaced by a second one.
 */
const ANONYMOUS_SEGMENT = "segment";

interface RawEvent {
  type?: unknown;
  event?: unknown;
  item_id?: unknown;
  previous_item_id?: unknown;
  item?: { id?: unknown } | null;
  delta?: unknown;
  text?: unknown;
  transcript?: unknown;
  language?: unknown;
  error?: unknown;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function firstString(...values: unknown[]): string {
  for (const value of values) if (typeof value === "string") return value;
  return "";
}

function segmentOf(raw: RawEvent): string {
  return asString(raw.item_id) ?? asString(raw.item?.id) ?? ANONYMOUS_SEGMENT;
}

/**
 * A provider failure in the vocabulary the rest of Kairen speaks. The
 * provider's own wording never reaches the user — it can name a model, an
 * organisation or a key prefix — so only the code crosses.
 */
export function realtimeFailureCode(error: unknown): SpeechErrorCode {
  const shape = (error ?? {}) as { code?: unknown; type?: unknown; message?: unknown };
  const hint = `${firstString(shape.code)} ${firstString(shape.type)} ${firstString(shape.message)}`.toLowerCase();
  if (hint.includes("rate") && hint.includes("limit")) return "rate_limited";
  if (hint.includes("expired") || hint.includes("session_not_found")) return "session_expired";
  if (hint.includes("auth") || hint.includes("api_key") || hint.includes("unauthorized")) return "authentication";
  if (hint.includes("audio") && hint.includes("empty")) return "empty_audio";
  return "provider_error";
}

/** The provider's message, kept for the server-side log and nothing else. */
function failureMessage(error: unknown): string {
  const shape = (error ?? {}) as { message?: unknown };
  return firstString(shape.message) || "The transcription provider reported an error";
}

/**
 * What a development log may say about a raw provider event: its name and the
 * item it concerns, never its text. Transcribed words are the user's; they do
 * not belong in a console, even a developer's.
 */
export function realtimeEventDiagnostic(payload: unknown): { name: string; item_id: string | null } {
  let raw: RawEvent | undefined;
  if (typeof payload === "string") {
    try {
      raw = JSON.parse(payload) as RawEvent;
    } catch {
      return { name: "unparseable", item_id: null };
    }
  } else if (payload && typeof payload === "object") {
    raw = payload as RawEvent;
  }
  if (!raw || typeof raw !== "object") return { name: "unparseable", item_id: null };
  return {
    name: asString(raw.type) ?? asString(raw.event) ?? "unnamed",
    item_id: asString(raw.item_id) ?? asString(raw.item?.id) ?? null,
  };
}

export function parseRealtimeEvent(payload: unknown): RealtimeEvent {
  let raw: RawEvent;
  if (typeof payload === "string") {
    try {
      raw = JSON.parse(payload) as RawEvent;
    } catch {
      return { type: "ignored", name: "unparseable" };
    }
  } else if (payload && typeof payload === "object") {
    raw = payload as RawEvent;
  } else {
    return { type: "ignored", name: "unparseable" };
  }

  const name = asString(raw.type) ?? asString(raw.event) ?? "";
  if (!name) return { type: "ignored", name: "unnamed" };

  if (name === "error" || name.endsWith(".error")) {
    return { type: "failed", code: realtimeFailureCode(raw.error), message: failureMessage(raw.error) };
  }
  if (name.endsWith("input_audio_transcription.failed")) {
    return { type: "failed", code: realtimeFailureCode(raw.error), message: failureMessage(raw.error) };
  }
  if (name.endsWith("input_audio_transcription.delta")) {
    return {
      type: "delta",
      segment: segmentOf(raw),
      text: firstString(raw.delta, raw.text, raw.transcript),
      language: asString(raw.language),
    };
  }
  if (name.endsWith("input_audio_transcription.completed") || name.endsWith("input_audio_transcription.done")) {
    return {
      type: "final",
      segment: segmentOf(raw),
      text: firstString(raw.transcript, raw.text, raw.delta),
      language: asString(raw.language),
    };
  }
  if (name.endsWith("session.created") || name.endsWith("session.updated")) return { type: "ready" };
  if (name.endsWith("speech_started")) return { type: "speech-started" };
  if (name.endsWith("speech_stopped")) return { type: "speech-stopped" };
  if (name.endsWith("input_audio_buffer.committed")) {
    return {
      type: "committed",
      item_id: segmentOf(raw),
      previous_item_id: asString(raw.previous_item_id) ?? null,
    };
  }
  return { type: "ignored", name };
}

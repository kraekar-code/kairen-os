/** What Veqi is doing, as its face and the call view show it. */
export type VeqiPhase = "idle" | "listening" | "thinking" | "speaking";

/** Veqi counts as speaking above this loudness, and for HOLD_MS after, so pauses between words don't flicker. */
export const SPEAKING_LEVEL = 0.04;
export const SPEAKING_HOLD_MS = 700;

export const PHASE_COPY: Record<VeqiPhase, { label: string; hint: string }> = {
  idle: { label: "Connecting", hint: "Veqi is joining the call…" },
  listening: { label: "Listening", hint: "Veqi is hearing you…" },
  thinking: { label: "Thinking", hint: "Veqi is working on it…" },
  speaking: { label: "Speaking", hint: "Veqi is answering…" },
};

/**
 * What the call is doing now: connecting, Veqi speaking (heard recently),
 * Veqi thinking (a question is out), or listening to the owner.
 */
export function voicePhase({ live, waiting, veqiHeardAgoMs }: { live: boolean; waiting: boolean; veqiHeardAgoMs: number }): VeqiPhase {
  if (!live) return "idle";
  if (veqiHeardAgoMs < SPEAKING_HOLD_MS) return "speaking";
  if (waiting) return "thinking";
  return "listening";
}

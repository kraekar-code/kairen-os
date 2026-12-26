import { parseEffort, type VeqiEffort } from "@/veqi/core/types";

/**
 * How hard Veqi thinks about a question asked out loud. A spoken answer has
 * to come fast, so the voice asks at "simple" (Haiku) unless the owner picks
 * more in the call view, or asks for it in so many words: a phrase below
 * takes precedence over the call view's choice, for that question only.
 * Typed messages carry no effort and are not concerned.
 */

export const VOICE_EFFORT_DEFAULT: VeqiEffort = "simple";

/** The call view's choice, kept in the browser. */
export const VOICE_EFFORT_KEY = "veqi-voice-effort";

export const VOICE_EFFORT_COPY: Record<VeqiEffort, string> = {
  simple: "Rapide",
  balanced: "Équilibré",
  complex: "Approfondi",
};

/** The phrases that ask for more thought, strongest first: the first one heard wins. */
const VOICE_EFFORT_PHRASES: ReadonlyArray<{ phrase: string; effort: VeqiEffort }> = [
  { phrase: "réfléchis vraiment à fond", effort: "complex" },
  { phrase: "réfléchis bien", effort: "balanced" },
  { phrase: "analyse en profondeur", effort: "balanced" },
];

/** Lower case, accents dropped and spaces collapsed: a transcript may lose an accent or double a space. */
function normalized(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ");
}

/** The effort of a spoken question: a phrase asking for more thought, else the call view's choice. */
export function voiceEffort(question: string, selected: VeqiEffort = VOICE_EFFORT_DEFAULT): VeqiEffort {
  const heard = normalized(question);
  return VOICE_EFFORT_PHRASES.find(({ phrase }) => heard.includes(normalized(phrase)))?.effort ?? selected;
}

/** The call view's last choice in this browser; "simple" when none was made or storage is unavailable. */
export function readVoiceEffort(): VeqiEffort {
  try {
    return parseEffort(globalThis.localStorage?.getItem(VOICE_EFFORT_KEY)) ?? VOICE_EFFORT_DEFAULT;
  } catch {
    return VOICE_EFFORT_DEFAULT;
  }
}

export function storeVoiceEffort(effort: VeqiEffort): void {
  try {
    globalThis.localStorage?.setItem(VOICE_EFFORT_KEY, effort);
  } catch {
    // A private window: the choice holds until the call view closes.
  }
}

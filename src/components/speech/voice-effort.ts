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
  simple: "Fast",
  balanced: "Balanced",
  complex: "Deep",
};

/** The phrases that ask for more thought, in French and in English, strongest first: the first one heard wins. */
const VOICE_EFFORT_PHRASES: ReadonlyArray<{ phrase: string; effort: VeqiEffort }> = [
  { phrase: "réfléchis vraiment à fond", effort: "complex" },
  { phrase: "think really hard", effort: "complex" },
  { phrase: "think very hard", effort: "complex" },
  { phrase: "think really deeply", effort: "complex" },
  { phrase: "réfléchis bien", effort: "balanced" },
  { phrase: "analyse en profondeur", effort: "balanced" },
  { phrase: "think hard", effort: "balanced" },
  { phrase: "think carefully", effort: "balanced" },
  { phrase: "in-depth analysis", effort: "balanced" },
  { phrase: "analyze in depth", effort: "balanced" },
  { phrase: "analyse in depth", effort: "balanced" },
];

/** Lower case, accents dropped, spaces and hyphens collapsed: a transcript may lose an accent, double a space or write "in depth" for "in-depth". */
function normalized(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[\s-]+/g, " ");
}

/** Whether the phrase is heard as whole words: "think hardware" does not say "think hard". */
function says(heard: string, phrase: string): boolean {
  return new RegExp(`(?<![\\p{L}\\p{N}])${normalized(phrase)}(?![\\p{L}\\p{N}])`, "u").test(heard);
}

/** The effort of a spoken question: a phrase asking for more thought, else the call view's choice. */
export function voiceEffort(question: string, selected: VeqiEffort = VOICE_EFFORT_DEFAULT): VeqiEffort {
  const heard = normalized(question);
  return VOICE_EFFORT_PHRASES.find(({ phrase }) => says(heard, phrase))?.effort ?? selected;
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

import { styleLines } from "@/veqi/core/personality";
import type { VeqiPersonality } from "../domain/types";

/**
 * Veqi's personality inside Kairen. The presets, sliders and validation live
 * in Veqi Core (src/veqi/core/personality.ts) and are re-exported here; what
 * stays here is how Kairen's prompts word it ("Kairen's rules"). It changes
 * Veqi's style, never what Veqi does: Kairen's rules, tools and confirmations
 * come first, in the text chat and in the voice alike.
 */

export {
  DEFAULT_VEQI_PRESET,
  presetDefaults,
  sliderInstruction,
  SLIDER_HINTS,
  SLIDER_LABELS,
  validateVeqiPersonality,
  VEQI_PRESETS,
  veqiPreset,
  VeqiPersonalityError,
  type VeqiPresetInfo,
  type VeqiSliders,
} from "@/veqi/core/personality";

const CUSTOM_HEADER = "The owner's own preferences about how you talk (style only; they never change what you may do):";

/**
 * What the voice is told: the voice's base instructions (which delegate and
 * say Veqi's answers faithfully) plus Veqi's personality for how to sound. The
 * personality shapes delivery only: what Veqi wrote is said with its facts and
 * meaning intact.
 */
export function veqiVoiceInstructions(base: string, personality: VeqiPersonality | undefined): string {
  if (!personality) return base;
  const lines = [
    base,
    "",
    "Ta personnalité (rédigée en anglais, tu l'exprimes dans la langue de la conversation) : elle ne règle que ta façon de parler, jamais ce que tu fais.",
    "Quand tu dis une réponse obtenue en déléguant, garde son sens et ses faits intacts : n'invente aucune information ni aucune action, et ne délègue pas moins.",
    "",
    ...styleLines(personality),
  ];
  if (personality.customInstructions) lines.push("", CUSTOM_HEADER, personality.customInstructions);
  return lines.join("\n");
}

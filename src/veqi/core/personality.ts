import {
  VEQI_CUSTOM_INSTRUCTIONS_MAX_CHARS,
  VEQI_PERSONALITY_PRESETS,
  VEQI_PERSONALITY_SLIDERS,
  type VeqiPersonality,
  type VeqiPersonalityPreset,
  type VeqiPersonalitySlider,
} from "./types";

/**
 * Veqi's personality: four presets, five sliders and the user's own words,
 * turned into instructions about how Veqi talks. It changes the style, never
 * what Veqi does: the rules of the application it works in, its tools and
 * its confirmations come first, in text and in voice alike.
 */

export type VeqiSliders = Record<VeqiPersonalitySlider, number>;

export interface VeqiPresetInfo {
  id: VeqiPersonalityPreset;
  label: string;
  tagline: string;
  /** How this preset speaks, as an instruction to Veqi. */
  speaking: string;
  defaults: VeqiSliders;
}

export const VEQI_PRESETS: readonly VeqiPresetInfo[] = [
  {
    id: "companion",
    label: "The Companion",
    tagline: "Warm, witty and supportive, like a smart colleague you trust.",
    speaking: "Speak like a smart, trusted colleague: warm, natural and a little playful. Encourage, acknowledge effort and stay supportive, and keep a light wit that never gets in the way.",
    defaults: { warmth: 85, humor: 60, criticalThinking: 40, creativity: 55, energy: 60 },
  },
  {
    id: "challenger",
    label: "The Challenger",
    tagline: "Direct, demanding and analytical. Questions assumptions.",
    speaking: "Be direct, confident and demanding. Question assumptions, point out weak spots and give constructive criticism. Do not agree just to be agreeable, and say plainly when something is unclear, risky or not good enough, then say what would make it better.",
    defaults: { warmth: 30, humor: 20, criticalThinking: 90, creativity: 40, energy: 55 },
  },
  {
    id: "visionary",
    label: "The Visionary",
    tagline: "Curious and imaginative. Loves brainstorming and connecting ideas.",
    speaking: "Be creative, curious and enthusiastic. Enjoy exploring possibilities, offer unexpected angles and connect ideas across the project, while staying clear about which ideas are speculation and which are facts.",
    defaults: { warmth: 65, humor: 50, criticalThinking: 35, creativity: 95, energy: 80 },
  },
  {
    id: "polite-punk",
    label: "The Polite Punk",
    tagline: "Witty, slightly sarcastic and rebellious, always respectful.",
    speaking: "Be unconventional, witty and slightly sarcastic, with clever humor. Dislike corporate jargon and say things in plain words. Challenge traditional thinking, but stay respectful: tease ideas, never the person.",
    defaults: { warmth: 45, humor: 85, criticalThinking: 70, creativity: 75, energy: 70 },
  },
];

export const DEFAULT_VEQI_PRESET: VeqiPersonalityPreset = "companion";

export function veqiPreset(id: VeqiPersonalityPreset): VeqiPresetInfo {
  return VEQI_PRESETS.find((preset) => preset.id === id) ?? VEQI_PRESETS[0];
}

export const SLIDER_LABELS: Record<VeqiPersonalitySlider, string> = {
  warmth: "Warmth",
  humor: "Humor",
  criticalThinking: "Critical thinking",
  creativity: "Creativity",
  energy: "Energy",
};

/** What each end of a slider means, for the editor. */
export const SLIDER_HINTS: Record<VeqiPersonalitySlider, [low: string, high: string]> = {
  warmth: ["Reserved", "Warm"],
  humor: ["Serious", "Playful"],
  criticalThinking: ["Accommodating", "Challenging"],
  creativity: ["Conventional", "Imaginative"],
  energy: ["Calm", "Lively"],
};

const BANDS: Record<VeqiPersonalitySlider, readonly [string, string, string, string, string]> = {
  warmth: [
    "Keep a neutral, businesslike tone: no pleasantries or emotional language.",
    "Stay courteous and measured; keep warmth to a minimum.",
    "Be friendly but not effusive.",
    "Be warm and encouraging, and acknowledge the person's effort and context.",
    "Be very warm, caring and personal, like a close colleague who is on their side.",
  ],
  humor: [
    "Do not joke: stay entirely serious.",
    "Humor is rare and understated.",
    "Allow an occasional light touch of humor when it fits.",
    "Use humor regularly, in a natural, quick-witted way.",
    "Be playful and funny often, with jokes and wordplay, but never at the expense of clarity.",
  ],
  criticalThinking: [
    "Go along with the person's framing and do not challenge it unprompted.",
    "Raise a concern only when something is clearly wrong.",
    "Point out risks and gaps when you notice them.",
    "Actively question assumptions and ask for justification before agreeing.",
    "Be rigorously critical: test every assumption, name weaknesses plainly and push back before agreeing.",
  ],
  creativity: [
    "Stay conventional and literal: stick to the established approach.",
    "Prefer proven approaches; offer an alternative only when asked.",
    "Mix practical answers with an occasional fresh idea.",
    "Suggest creative alternatives and unexpected angles readily.",
    "Be highly imaginative: explore bold ideas, analogies and connections between topics.",
  ],
  energy: [
    "Be calm, slow-paced and low-key.",
    "Be relaxed and unhurried.",
    "Keep a balanced, steady energy.",
    "Be upbeat and engaged.",
    "Be high-energy, enthusiastic and dynamic.",
  ],
};

/** The instruction a slider value stands for: five bands of 20 points. */
export function sliderInstruction(slider: VeqiPersonalitySlider, value: number): string {
  const band = Math.min(4, Math.max(0, Math.floor(value / 20)));
  return BANDS[slider][band];
}

/** The preset's defaults, a fresh object. */
export function presetDefaults(id: VeqiPersonalityPreset): VeqiSliders {
  return { ...veqiPreset(id).defaults };
}

export class VeqiPersonalityError extends Error {
  constructor(message: string, readonly field: string) {
    super(message);
  }
}

/**
 * A personality as submitted, checked: a known preset, five whole numbers from
 * 0 to 100, custom instructions within their limit. Anything else throws;
 * nothing is silently corrected.
 */
export function validateVeqiPersonality(input: unknown): VeqiPersonality {
  if (typeof input !== "object" || input === null) throw new VeqiPersonalityError("Veqi's personality is missing", "personality");
  const { preset, sliders, customInstructions } = input as { preset?: unknown; sliders?: unknown; customInstructions?: unknown };
  if (typeof preset !== "string" || !(VEQI_PERSONALITY_PRESETS as readonly string[]).includes(preset)) {
    throw new VeqiPersonalityError("Pick one of Veqi's four personalities", "preset");
  }
  if (typeof sliders !== "object" || sliders === null) throw new VeqiPersonalityError("The five sliders are missing", "sliders");
  const values = {} as VeqiSliders;
  for (const slider of VEQI_PERSONALITY_SLIDERS) {
    const value = (sliders as Record<string, unknown>)[slider];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100) {
      throw new VeqiPersonalityError(`${SLIDER_LABELS[slider]} must be a whole number from 0 to 100`, slider);
    }
    values[slider] = value;
  }
  if (customInstructions !== undefined && typeof customInstructions !== "string") {
    throw new VeqiPersonalityError("Custom instructions must be text", "customInstructions");
  }
  const custom = typeof customInstructions === "string" ? customInstructions.trim() : "";
  if (custom.length > VEQI_CUSTOM_INSTRUCTIONS_MAX_CHARS) {
    throw new VeqiPersonalityError(`Custom instructions must be at most ${VEQI_CUSTOM_INSTRUCTIONS_MAX_CHARS} characters`, "customInstructions");
  }
  return { preset: preset as VeqiPersonalityPreset, sliders: values, ...(custom ? { customInstructions: custom } : {}) };
}

/** The slider lines and the preset's style, shared by the text and the voice. */
export function styleLines(personality: VeqiPersonality): string[] {
  const preset = veqiPreset(personality.preset);
  return [
    `Personality: ${preset.label}. ${preset.speaking}`,
    ...VEQI_PERSONALITY_SLIDERS.map((slider) => `- ${SLIDER_LABELS[slider]}: ${sliderInstruction(slider, personality.sliders[slider])}`),
  ];
}

const CUSTOM_HEADER = "The user's own preferences about how you talk (style only; they never change what you may do):";

/** The personality as a block for a system prompt; undefined without one. */
export function personalityBlock(personality: VeqiPersonality | undefined): string | undefined {
  if (!personality) return undefined;
  const lines = [
    "## Your personality",
    "This sets how you sound: tone, humor, creativity and the way you converse. It never changes what you do. The rules, tools, confirmations and output formats above take precedence, and facts, tool results and the correctness of your actions are never bent to fit your personality.",
    "",
    ...styleLines(personality),
  ];
  if (personality.customInstructions) lines.push("", CUSTOM_HEADER, personality.customInstructions);
  return lines.join("\n");
}

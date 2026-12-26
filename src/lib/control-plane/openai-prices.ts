/**
 * OpenAI's list prices for the text models of its API, in USD per million
 * tokens, as its pricing page (https://developers.openai.com/api/docs/pricing)
 * lays them out: input, cached input, output, and the cache write the newest
 * models bill. The Standard tier: Batch, Flex and Priority are not modelled,
 * nor the 10% OpenAI adds for FedRAMP and for regional (data residency)
 * processing, so those calls are estimated at the Standard price.
 *
 * `longContext` holds the rates of a call with more than 272K input tokens,
 * on the models that have them: they price the whole call, not the part
 * above the threshold.
 *
 * A dated snapshot (`gpt-5-2025-08-07`) takes its model's price, an alias its
 * model's (`OPENAI_ALIASES`); any other model is unpriced until it is listed
 * here. Left out: legacy GPT-4 and GPT-3.5 Turbo, fine-tunes, and the audio,
 * realtime, search, image and transcription models, which Kairen's agents do
 * not call and whose audio, image or per-minute prices this table cannot say.
 *
 * Refresh it with the `update-openai-prices` skill
 * (.claude/skills/update-openai-prices/SKILL.md), which starts from
 * `npm run prices:openai`.
 */

export interface OpenAIRates {
  input: number;
  /** Absent: the model has no prompt caching. */
  cachedInput?: number;
  /** Absent: writing to the cache costs nothing more than input. */
  cacheWrite?: number;
  output: number;
}

export interface OpenAIListPrice extends OpenAIRates {
  longContext?: OpenAIRates;
}

/** Input tokens, cached ones included, above which a call is billed at its model's `longContext` rates. */
export const OPENAI_LONG_CONTEXT_ABOVE = 272_000;

/** The day these prices were last checked against OpenAI's. */
export const OPENAI_PRICES_CHECKED_ON = "2026-09-27";

export const OPENAI_PRICES: Record<string, OpenAIListPrice> = {
  "gpt-6-astra": { input: 10, cachedInput: 1, cacheWrite: 12.5, output: 50, longContext: { input: 20, cachedInput: 2, cacheWrite: 25, output: 75 } },
  "gpt-6-sol": { input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 10, longContext: { input: 4, cachedInput: 0.4, cacheWrite: 5, output: 15 } },
  "gpt-6-luna": { input: 0.1, cachedInput: 0.01, cacheWrite: 0.125, output: 0.5, longContext: { input: 0.2, cachedInput: 0.02, cacheWrite: 0.25, output: 0.75 } },

  // Sol's promotional price, "at least through 2026-11-21"; its list price is $5 / $0.50 / $6.25 / $30.
  "gpt-5.6": { input: 4, cachedInput: 0.4, cacheWrite: 5, output: 20, longContext: { input: 8, cachedInput: 0.8, cacheWrite: 10, output: 30 } },
  "gpt-5.6-sol": { input: 4, cachedInput: 0.4, cacheWrite: 5, output: 20, longContext: { input: 8, cachedInput: 0.8, cacheWrite: 10, output: 30 } },
  "gpt-5.6-terra": { input: 2, cachedInput: 0.2, cacheWrite: 2.5, output: 12, longContext: { input: 4, cachedInput: 0.4, cacheWrite: 5, output: 18 } },
  "gpt-5.6-luna": { input: 0.2, cachedInput: 0.02, cacheWrite: 0.25, output: 1.2, longContext: { input: 0.4, cachedInput: 0.04, cacheWrite: 0.5, output: 1.8 } },
  "gpt-5.6-cyber": { input: 12.5, cachedInput: 1.25, cacheWrite: 15.625, output: 75, longContext: { input: 25, cachedInput: 2.5, cacheWrite: 31.25, output: 112.5 } },

  "gpt-5.5": { input: 5, cachedInput: 0.5, output: 30, longContext: { input: 10, cachedInput: 1, output: 45 } },
  "gpt-5.5-pro": { input: 30, output: 180, longContext: { input: 60, output: 270 } },
  "chat-latest": { input: 5, cachedInput: 0.5, output: 30 },
  "gpt-rosalind-research": { input: 5, cachedInput: 0.5, output: 25 },

  "gpt-5.4": { input: 2.5, cachedInput: 0.25, output: 15, longContext: { input: 5, cachedInput: 0.5, output: 22.5 } },
  "gpt-5.4-mini": { input: 0.75, cachedInput: 0.075, output: 4.5 },
  "gpt-5.4-nano": { input: 0.2, cachedInput: 0.02, output: 1.25 },
  "gpt-5.4-pro": { input: 30, output: 180, longContext: { input: 60, output: 270 } },

  "gpt-5.3-codex": { input: 1.75, cachedInput: 0.175, output: 14 },
  "gpt-5.2": { input: 1.75, cachedInput: 0.175, output: 14 },
  "gpt-5.2-pro": { input: 21, output: 168 },
  "gpt-5.1": { input: 1.25, cachedInput: 0.125, output: 10 },

  "gpt-5": { input: 1.25, cachedInput: 0.125, output: 10 },
  "gpt-5-mini": { input: 0.25, cachedInput: 0.025, output: 2 },
  "gpt-5-nano": { input: 0.05, cachedInput: 0.005, output: 0.4 },
  "gpt-5-pro": { input: 15, output: 120 },

  "gpt-4.1": { input: 2, cachedInput: 0.5, output: 8 },
  "gpt-4.1-mini": { input: 0.4, cachedInput: 0.1, output: 1.6 },
  "gpt-4.1-nano": { input: 0.1, cachedInput: 0.025, output: 0.4 },
  "gpt-4o": { input: 2.5, cachedInput: 1.25, output: 10 },
  "gpt-4o-2024-05-13": { input: 5, output: 15 },
  "gpt-4o-mini": { input: 0.15, cachedInput: 0.075, output: 0.6 },

  "o3": { input: 2, cachedInput: 0.5, output: 8 },
  "o3-pro": { input: 20, output: 80 },
  "o3-mini": { input: 1.1, cachedInput: 0.55, output: 4.4 },
  "o3-deep-research": { input: 10, cachedInput: 2.5, output: 40 },
  "o4-mini": { input: 1.1, cachedInput: 0.275, output: 4.4 },
  "o4-mini-deep-research": { input: 2, cachedInput: 0.5, output: 8 },
  "o1": { input: 15, cachedInput: 7.5, output: 60 },
  "o1-pro": { input: 150, output: 600 },
};

/** Model IDs OpenAI bills as another model: the alias takes that model's price, whatever it becomes. */
export const OPENAI_ALIASES: Record<string, string> = {
  "gpt-daybreak-blue-latest": "gpt-5.6-sol",
  "gpt-daybreak-red-latest": "gpt-5.6-cyber",
};

import type { AiProvider } from "@/lib/ai-providers";
import type { ModelCall } from "./domain/types";
import { pricesFromEnv, usageOfCall, type PriceTable } from "./usage";

/**
 * Paid calls that do not go through the model gateway, recorded in
 * `kairen_model_calls` like the gateway's so the Costs pages count them:
 * Veqi's document reader (Anthropic), speech to text, embeddings, live voice
 * and ElevenLabs sessions. Token calls are priced like the gateway's; calls
 * billed per minute or per character carry `units` and are priced from the
 * rates below when the deployment knows them (`KAIREN_SERVICE_PRICES`),
 * else stay unpriced: the provider's invoice (the Spend page) still has
 * them.
 */
export interface ServiceCall {
  provider: AiProvider;
  model: string;
  purpose: string;
  ownerId?: string;
  projectId?: string;
  agent?: string;
  outcome: ModelCall["outcome"];
  errorCode?: string;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  /** What a call billed by quantity consumed: seconds of audio, characters spoken, a session opened. */
  units?: { kind: ServiceUnit; count: number };
}

export type ServiceUnit = "audio_seconds" | "characters" | "sessions";

/**
 * USD per unit, keyed `provider:model:unit`. Defaults are OpenAI's published
 * per-minute estimates for its transcription models; everything else (live
 * voice, ElevenLabs, whose price depends on the plan) comes from
 * `KAIREN_SERVICE_PRICES`, a JSON object with the same keys.
 */
const BUILT_IN_UNIT_PRICES: Record<string, number> = {
  "openai:gpt-4o-transcribe:audio_seconds": 0.006 / 60,
  "openai:gpt-4o-mini-transcribe:audio_seconds": 0.003 / 60,
  "openai:whisper-1:audio_seconds": 0.006 / 60,
};

export function unitPricesFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): Record<string, number> {
  const prices = { ...BUILT_IN_UNIT_PRICES };
  try {
    const parsed: unknown = env.KAIREN_SERVICE_PRICES ? JSON.parse(env.KAIREN_SERVICE_PRICES) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [key, value] of Object.entries(parsed)) if (typeof value === "number" && Number.isFinite(value) && value >= 0) prices[key] = value;
    }
  } catch {
    // An unreadable table leaves the built-in rates.
  }
  return prices;
}

/** The journal entry of one service call: tokens priced as the gateway prices them, units at their unit price. */
export function modelCallFromService(call: ServiceCall, prices: { tokens: PriceTable; units: Record<string, number> }, id: string, createdAt: string): ModelCall {
  const { units, inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens, ...rest } = call;
  const tokens = inputTokens !== undefined || outputTokens !== undefined;
  let usage = usageOfCall({ provider: call.provider, model: call.model, inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens }, prices.tokens);
  if (!tokens && units) {
    const rate = prices.units[`${call.provider}:${call.model}:${units.kind}`];
    usage = rate === undefined ? { ...usage, unpricedCalls: 1 } : { ...usage, costUsd: Math.round(rate * units.count * 1_000_000) / 1_000_000, unpricedCalls: 0 };
  }
  return {
    id,
    createdAt,
    ...rest,
    configuredModelId: `${call.provider}.${call.model}`,
    webSearch: false,
    streamed: false,
    attempt: 1,
    ...(units ? { units } : {}),
    usage,
  };
}

/** Token prices of the service models the gateway never calls (OpenAI list prices per million tokens). */
const SERVICE_TOKEN_PRICES: PriceTable = {
  "openai:text-embedding-3-small": { inputPerMillionUsd: 0.02, outputPerMillionUsd: 0 },
  "openai:text-embedding-3-large": { inputPerMillionUsd: 0.13, outputPerMillionUsd: 0 },
};

export type ServiceCallRecorder = (call: ServiceCall) => Promise<void>;

/**
 * Records `call` in the control plane's journal. Never throws: losing a
 * record must not fail what the user asked for. The control plane is loaded
 * on first use, so the speech and Idea Lab modules do not depend on it.
 */
export const recordServiceCall: ServiceCallRecorder = async (call) => {
  try {
    const { getControlPlane } = await import("./runtime");
    const { store } = getControlPlane();
    await store.appendModelCall(modelCallFromService(call, { tokens: { ...SERVICE_TOKEN_PRICES, ...pricesFromEnv() }, units: unitPricesFromEnv() }, crypto.randomUUID(), new Date().toISOString()));
  } catch {
    // The call happened; only its record is lost.
  }
};

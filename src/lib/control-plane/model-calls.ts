import type { ModelCallRecord } from "@/lib/council/providers";
import type { ModelCall } from "./domain/types";
import { usageOfCall, type PriceTable } from "./usage";

/** The gateway's record of one attempt as the journal stores it: tokens counted and priced as usage.ts does. */
export function modelCallFromRecord(record: ModelCallRecord, prices: PriceTable, id: string, createdAt: string): ModelCall {
  const { inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens, webSearches, ...rest } = record;
  const usage = usageOfCall({ provider: record.provider, model: record.model, inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens, webSearches }, prices);
  return { id, createdAt, ...rest, ...(webSearches !== undefined ? { webSearches } : {}), usage };
}

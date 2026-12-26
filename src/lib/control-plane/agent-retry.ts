import { ModelCallError } from "@/lib/council/providers";
import { GitHubError } from "./github/port";
import { errorMessage } from "@/lib/error-message";

/**
 * Agent calls that fail on something passing are tried again later rather
 * than blocking the mission on the first error: a single rate limit at night
 * used to hold a mission until someone answered its decision in the morning.
 * The model gateway already retries within a call (seconds); these retries
 * are minutes apart, one per project advance once the delay is over.
 */

/** Delay before each new attempt: after the first failure, the second, the third. The failure after that blocks. */
export const AGENT_RETRY_DELAYS_MS: readonly number[] = [2 * 60_000, 10 * 60_000, 30 * 60_000];

const TRANSIENT_MODEL_CODES = new Set(["timeout", "rate_limited", "transient_provider_error", "network_error"]);

const TRANSIENT_MESSAGE =
  /\b(?:429|500|502|503|504|529)\b|rate.?limit|overloaded|temporarily unavailable|timed? ?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed/i;

/** Whether trying the same call again later may well succeed: rate limits, overloads, server errors, timeouts, network errors. */
export function isTransientAgentError(error: unknown): boolean {
  if (error instanceof ModelCallError) return error.retryable || TRANSIENT_MODEL_CODES.has(error.code);
  if (error instanceof GitHubError) {
    const status = error.status;
    if (status === 429 || (status !== undefined && status >= 500)) return true;
    if (status === 403) return /rate limit/i.test(error.message);
    if (status !== undefined) return false;
  }
  const message = errorMessage(error);
  return TRANSIENT_MESSAGE.test(message);
}

/** When the attempt after `failures` failed attempts may start, or undefined once the retries are spent. */
export function nextAgentAttemptAt(failures: number, now: Date): string | undefined {
  const delay = AGENT_RETRY_DELAYS_MS[failures - 1];
  return delay === undefined ? undefined : new Date(now.getTime() + delay).toISOString();
}

/**
 * Whether the model answered but its answer was unusable (it did not match
 * the schema, or named a passage that is not in the document). Asking the
 * same model the same question again rarely helps: in October 2026 the
 * documentation review failed this way 205 times, five attempts per release.
 */
export function isInvalidAnswerError(error: unknown): boolean {
  if (error instanceof ModelCallError) return error.code === "structured_output_invalid";
  return error instanceof Error && error.name === "AgentOutputError";
}

/** Attempts a background job gets when its model's answer is unusable, against the usual limit for passing failures. */
export const INVALID_ANSWER_MAX_ATTEMPTS = 2;

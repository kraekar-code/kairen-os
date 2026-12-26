import { errorMessage } from "@/lib/error-message";
import type { ProviderId, StructuredOutputSpec } from "./contracts";

/** What went wrong in a model call, in one shape for every provider. */

export type ModelErrorCode =
  | "cancelled"
  | "timeout"
  | "authentication"
  | "rate_limited"
  | "invalid_request"
  | "structured_output_invalid"
  | "output_truncated"
  | "transient_provider_error"
  | "network_error"
  | "provider_error"
  | "model_not_configured"
  | "budget_exceeded";

export class ModelCallError extends Error {
  readonly code: ModelErrorCode;
  readonly provider?: ProviderId;
  readonly model?: string;
  readonly retryable: boolean;
  readonly status?: number;
  /**
   * Tokens the provider billed for a call that still failed: an answer that
   * did not match the schema, or one cut at its output ceiling. Recorded with
   * the failed attempt, which otherwise cost nothing in `kairen_model_calls`.
   */
  usage?: BilledUsage;

  constructor(
    message: string,
    options: {
      code: ModelErrorCode;
      provider?: ProviderId;
      model?: string;
      retryable?: boolean;
      status?: number;
      cause?: unknown;
    },
  ) {
    super(message, { cause: options.cause });
    this.name = "ModelCallError";
    this.code = options.code;
    this.provider = options.provider;
    this.model = options.model;
    this.retryable = options.retryable ?? false;
    this.status = options.status;
  }
}

/** The token counts of a provider response, as `kairen_model_calls` records them. */
export type BilledUsage = { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; cacheWriteInputTokens?: number };

/** Runs `check` (an answer's completeness or parsing); a ModelCallError it throws carries the tokens the answer was billed. */
export function billedOnFailure<T>(usage: BilledUsage, check: () => T): T {
  try {
    return check();
  } catch (error) {
    if (error instanceof ModelCallError && !error.usage) error.usage = usage;
    throw error;
  }
}

function providerMessage(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const record = payload as Record<string, unknown>;
  const error = record.error;

  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === "string") return message;
  }

  const message = record.message;
  if (typeof message === "string") return message;
  // A validation error in FastAPI's shape (Mistral): the refused field is only named in there.
  const detail = message ?? record.detail;
  return detail && typeof detail === "object" ? briefly(JSON.stringify(detail)) : typeof detail === "string" ? detail : undefined;
}

export function normalizeHttpError(
  provider: ProviderId,
  model: string,
  status: number,
  payload: unknown,
): ModelCallError {
  const message = providerMessage(payload) ?? `${provider} request failed with HTTP ${status}`;

  if (status === 401 || status === 403) {
    return new ModelCallError(message, { code: "authentication", provider, model, status });
  }
  if (status === 429) {
    return new ModelCallError(message, {
      code: "rate_limited",
      provider,
      model,
      retryable: true,
      status,
    });
  }
  if (status >= 500) {
    return new ModelCallError(message, {
      code: "transient_provider_error",
      provider,
      model,
      retryable: true,
      status,
    });
  }
  if (status >= 400 && status < 500) {
    return new ModelCallError(message, { code: "invalid_request", provider, model, status });
  }
  return new ModelCallError(message, { code: "provider_error", provider, model, status });
}

export function normalizeUnknownError(error: unknown, provider: ProviderId, model: string): ModelCallError {
  if (error instanceof ModelCallError) return error;
  return new ModelCallError(error instanceof Error ? error.message : "Unknown model provider error", {
    code: "provider_error",
    provider,
    model,
    cause: error,
  });
}

/** Keeps a provider or validator message readable in a log line. */
export function briefly(value: string, max = 300): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}\u2026` : collapsed;
}

/**
 * A response that stopped at the output ceiling is not a model answering
 * badly: its JSON is cut mid-object, so it would otherwise surface as an
 * opaque "invalid structured output". Naming the truncation is what tells an
 * reader that the answer was cut, instead of sending them after a schema
 * bug — the models used here spend the same budget on reasoning tokens, so a
 * ceiling sized for the visible answer alone runs out mid-answer.
 */
export function assertCompleteResponse(options: {
  incomplete: boolean;
  reason?: string;
  provider: ProviderId;
  model: string;
  maxOutputTokens?: number;
}): void {
  if (!options.incomplete) return;
  if (options.reason === "content_filter" || options.reason === "refusal") {
    throw new ModelCallError(`Model stopped before answering: ${options.reason}`, {
      code: "provider_error",
      provider: options.provider,
      model: options.model,
    });
  }
  const ceiling = options.maxOutputTokens !== undefined ? ` of ${options.maxOutputTokens} tokens` : "";
  throw new ModelCallError(
    `Model hit its output ceiling${ceiling} before completing its answer; lower the effort or ask for a shorter answer`,
    { code: "output_truncated", provider: options.provider, model: options.model },
  );
}

export function parseModelOutput<T>(options: {
  text: string;
  response?: StructuredOutputSpec<T>;
  provider: ProviderId;
  model: string;
}): T {
  if (!options.response) return options.text as T;

  try {
    const parsed: unknown = JSON.parse(options.text);
    return options.response.validate ? options.response.validate(parsed) : (parsed as T);
  } catch (error) {
    // The reason (which field, or where the JSON ended) is the whole diagnostic
    // value here: without it every schema and truncation failure reads alike.
    const reason = errorMessage(error);
    throw new ModelCallError(`Model returned invalid structured output: ${briefly(reason)}`, {
      code: "structured_output_invalid",
      provider: options.provider,
      model: options.model,
      cause: error,
    });
  }
}

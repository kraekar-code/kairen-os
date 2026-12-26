import type { ISODateTime } from "./types";
import { errorMessage } from "@/lib/error-message";

/**
 * Step-level diagnostics of a Product Owner run, kept as JSON in
 * `AgentRun.summary` so its failures can be queried without any screen of their own. A temporary
 * diagnostic aid: runs stored before it carry a plain-text summary, read as
 * before.
 */

export const REFINEMENT_STEPS = ["prompt_built", "model_called", "output_parsed", "validation", "stored"] as const;

export type RefinementStep = (typeof REFINEMENT_STEPS)[number];

/**
 * How a step failed, by mechanism. Timeouts and an unavailable model are their
 * own kinds: they say nothing about the model's reasoning. Reasoning gaps and
 * hallucinations pass every check, so they are found by reading succeeded runs.
 */
export type RefinementFailureKind =
  | "timeout"
  | "model_unavailable"
  | "truncation"
  | "output_format"
  | "schema"
  | "provider_error"
  | "cancelled"
  | "storage"
  | "other";

/** Why the model was called: the first answer, again after vague or missing criteria, or again to split a large mission. */
export type RefinementCallPurpose = "first" | "criteria_retry" | "split_again";

export interface RefinementStepLog {
  step: RefinementStep;
  status: "ok" | "failed";
  at: ISODateTime;
  /** Which model call of the run, from 1; absent for the steps around them. */
  call?: number;
  purpose?: RefinementCallPurpose;
  inputTokens?: number;
  outputTokens?: number;
  failureKind?: RefinementFailureKind;
  error?: string;
  detail?: string;
}

export interface RefinementDiagnostics {
  kind: "product_owner_diagnostics";
  version: 1;
  model?: string;
  /** The run's attempt on this mission: 1, then 2 and more after a transient failure was retried. */
  attempt: number;
  missionNumber: number;
  status: "succeeded" | "failed";
  /** The kind of the failed step, on a failed run. */
  failureKind?: RefinementFailureKind;
  steps: RefinementStepLog[];
}

/** The diagnostics as stored in `AgentRun.summary`: the human-readable summary rides along. */
export interface StoredRefinementDiagnostics extends RefinementDiagnostics {
  summary: string;
}

const ERROR_CHARS = 500;

const UNAVAILABLE_CODES = new Set(["rate_limited", "transient_provider_error", "network_error", "model_not_configured", "authentication"]);

const TIMEOUT_MESSAGE = /timed? ?out|timeout|ETIMEDOUT/i;
const UNAVAILABLE_MESSAGE = /\b(?:429|500|502|503|504|529)\b|rate.?limit|overloaded|unavailable|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|no model is configured/i;

export function errorText(error: unknown): string {
  const message = errorMessage(error);
  return message.replace(/\s+/g, " ").trim().slice(0, ERROR_CHARS);
}

/**
 * The mechanism behind a failed model call, from the gateway's error code
 * (`ModelCallError`) or, for other errors, its message. A response whose JSON
 * did not parse is `output_format`; the caller tells a rejected field apart
 * (`schema`), having seen the validator run.
 */
export function refinementFailureKind(error: unknown): RefinementFailureKind {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  if (code === "timeout") return "timeout";
  if (typeof code === "string" && UNAVAILABLE_CODES.has(code)) return "model_unavailable";
  if (code === "output_truncated") return "truncation";
  if (code === "structured_output_invalid") return "output_format";
  if (code === "cancelled") return "cancelled";
  // The gateway files an unrecognised error (a failed fetch, a 503 page) as provider_error: its message tells more.
  const message = errorText(error);
  if (TIMEOUT_MESSAGE.test(message)) return "timeout";
  if (UNAVAILABLE_MESSAGE.test(message)) return "model_unavailable";
  return code === "invalid_request" || code === "provider_error" ? "provider_error" : "other";
}

function withStored(diagnostics: RefinementDiagnostics, step: Omit<RefinementStepLog, "step" | "at">, at: ISODateTime): RefinementDiagnostics {
  const failed = step.status === "failed";
  return {
    ...diagnostics,
    ...(failed ? { status: "failed" as const, failureKind: step.failureKind } : {}),
    steps: [...diagnostics.steps, { step: "stored", at, ...step }],
  };
}

/**
 * The run's summary with its diagnostics: JSON whose `summary` is the text
 * shown to people, the step `stored` written by the very save that stores it.
 * Without diagnostics, or should they not serialize, the plain text as before.
 */
export function diagnosticSummary(diagnostics: RefinementDiagnostics | undefined, summary: string, at: ISODateTime): string {
  if (!diagnostics) return summary;
  try {
    const stored: StoredRefinementDiagnostics = { ...withStored(diagnostics, { status: "ok" }, at), summary };
    return JSON.stringify(stored);
  } catch {
    return summary;
  }
}

/** The diagnostics of a run whose result could not be saved: the step `stored` failed. */
export function storeFailureDiagnostics(diagnostics: RefinementDiagnostics, error: unknown, at: ISODateTime): RefinementDiagnostics {
  return withStored(diagnostics, { status: "failed", failureKind: "storage", error: errorText(error) }, at);
}

/** The diagnostics a run summary holds, or undefined for a plain-text summary (every run stored before them). */
export function runDiagnostics(summary: string | undefined): StoredRefinementDiagnostics | undefined {
  if (!summary || !summary.startsWith("{")) return undefined;
  try {
    const value: unknown = JSON.parse(summary);
    if (typeof value !== "object" || value === null) return undefined;
    const stored = value as Partial<StoredRefinementDiagnostics>;
    if (stored.kind !== "product_owner_diagnostics" || !Array.isArray(stored.steps)) return undefined;
    return { ...stored, summary: typeof stored.summary === "string" ? stored.summary : "" } as StoredRefinementDiagnostics;
  } catch {
    return undefined;
  }
}

/** The text a run's summary shows people: the summary itself, or the one its diagnostics carry. */
export function runSummaryText(summary: string | undefined): string | undefined {
  const diagnostics = runDiagnostics(summary);
  if (!diagnostics) return summary;
  return diagnostics.summary || undefined;
}

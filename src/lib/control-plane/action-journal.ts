import { AsyncLocalStorage } from "node:async_hooks";
import type { UsageOutcome, UsageTarget } from "./domain/types";
import { ValidationError } from "./service";
import { RevisionConflictError } from "./store/store";

/**
 * The server-side journal of Server Action calls: each call is timed, its
 * outcome classified, and one event handed to a sink. An event holds the
 * action's name, ids, a field name and an error kind, never what the owner
 * typed or any error message. The journal never changes what an action does:
 * a failing sink is logged and the action's result (or error) goes through.
 */

export interface UsageCall {
  action: string;
  target: UsageTarget;
  outcome: UsageOutcome;
  durationMs: number;
}

export interface UsageSink {
  /** Called once per call, once the owner is known; a call without an owner (redirected to the login) is not recorded. */
  record(ownerId: string, call: UsageCall): void | Promise<void>;
  /** Where a failing `record` is reported. */
  logFailure(action: string, error: unknown): void;
}

interface CallState {
  ownerId?: string;
  /** The last error `failure()` turned into a result. */
  error?: unknown;
}

const calls = new AsyncLocalStorage<CallState>();

/** Called by the action once the owner is authenticated. */
export function noteOwner(ownerId: string): void {
  const state = calls.getStore();
  if (state) state.ownerId = ownerId;
}

/** Called by `failure()`: the error behind an `{ error }` result. */
export function noteError(error: unknown): void {
  const state = calls.getStore();
  if (state) state.error = error;
}

function isRedirect(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
}

export function classifyError(error: unknown): UsageOutcome {
  if (error instanceof ValidationError) return { status: "error", kind: "validation", ...(error.field ? { field: error.field } : {}) };
  if (error instanceof RevisionConflictError) return { status: "error", kind: "revision_conflict" };
  return { status: "error", kind: "other" };
}

/** An action's result that is an error without a thrown error behind it (a check the action made itself). */
function classifyResult(result: unknown): UsageOutcome {
  const { error, field } = (typeof result === "object" && result !== null ? result : {}) as { error?: unknown; field?: unknown };
  if (typeof error !== "string") return { status: "ok" };
  return typeof field === "string" ? { status: "error", kind: "validation", field } : { status: "error", kind: "other" };
}

/** Runs the action, then journals it. A redirect is a success; any other thrown error is journaled and rethrown. */
export async function trackAction<T>(action: string, target: UsageTarget, run: () => Promise<T>, sink: UsageSink): Promise<T> {
  const state: CallState = {};
  const startedAt = performance.now();
  let outcome: UsageOutcome;
  let result: T;
  try {
    result = await calls.run(state, run);
    outcome = state.error !== undefined ? classifyError(state.error) : classifyResult(result);
  } catch (error) {
    outcome = isRedirect(error) ? { status: "ok" } : classifyError(error);
    await journal(action, target, outcome, startedAt, state, sink);
    throw error;
  }
  await journal(action, target, outcome, startedAt, state, sink);
  return result;
}

async function journal(action: string, target: UsageTarget, outcome: UsageOutcome, startedAt: number, state: CallState, sink: UsageSink): Promise<void> {
  if (!state.ownerId) return;
  try {
    await sink.record(state.ownerId, { action, target, outcome, durationMs: Math.max(0, Math.round(performance.now() - startedAt)) });
  } catch (error) {
    try {
      sink.logFailure(action, error);
    } catch {
      // The journal must never throw into the action.
    }
  }
}

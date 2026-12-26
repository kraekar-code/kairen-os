import type { FetchLike, ProviderId, WebSource } from "./contracts";
import { briefly, ModelCallError, type ModelErrorCode, normalizeHttpError } from "./errors";

/** Server-sent events, read with an idle timeout and a ceiling. */

// ---------------------------------------------------------------------------
// Streaming transport (#77)
// ---------------------------------------------------------------------------

/**
 * Both providers are called with `stream: true` and read as Server-Sent
 * Events.
 *
 * On a single non-streaming POST a council member reasoning through a hard
 * question is silent for minutes, which is indistinguishable from a dead
 * connection: the wall-clock ceiling had to be guessed high enough for the
 * slowest member on the hardest question, and a call that overran was lost
 * outright. Streamed, the useful question becomes "has the stream gone
 * quiet" — `idleTimeoutMs` — and the only remaining wall-clock limit is the
 * one that is not a guess: the invocation's own deadline.
 */

/** Longest silence between stream events before a call is abandoned. */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 45_000;

/** Ceiling applied when the caller knows neither a deadline nor a timeout (CLI, eval harness). */
const DEFAULT_STREAM_CEILING_MS = 600_000;

/** Left between the end of a call and the invocation deadline so its result can still be persisted. */
export const STREAM_DEADLINE_RESERVE_MS = 5_000;

interface SseEvent {
  event?: string;
  data: string;
}

/** Why a stream was cut short by this side of the connection. */
type StreamStop = "idle" | "ceiling";

interface StreamOptions {
  fetchImpl: FetchLike;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  provider: ProviderId;
  model: string;
  idleTimeoutMs?: number;
  timeoutMs?: number;
  deadlineAt?: number;
  signal?: AbortSignal;
  /** Whether part of the answer has already arrived; decides whether a broken stream is worth retrying. */
  hasPartialOutput: () => boolean;
}

/**
 * The overall ceiling. A deadline is a fact about this invocation, so when
 * there is one it *is* the ceiling — taking the minimum with `timeoutMs`
 * would leave the guessed constant in the way, which is the thing streaming
 * was meant to retire. The backstop only applies to callers that run outside
 * an invocation and therefore have no deadline: the CLI, the eval harness.
 */
export function streamCeilingMs(
  options: { timeoutMs?: number; deadlineAt?: number },
  now: number = Date.now(),
): number {
  if (options.deadlineAt === undefined) return Math.max(1_000, options.timeoutMs ?? DEFAULT_STREAM_CEILING_MS);
  return Math.max(1_000, options.deadlineAt - now - STREAM_DEADLINE_RESERVE_MS);
}

/** One `event:`/`data:` block of the SSE wire format; comments and unknown fields are ignored. */
function parseSseBlock(block: string): SseEvent | undefined {
  let event: string | undefined;
  const data: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  }
  return data.length > 0 ? { event, data: data.join("\n") } : undefined;
}

function streamFailure(options: {
  error: unknown;
  provider: ProviderId;
  model: string;
  stopped?: StreamStop;
  idleTimeoutMs: number;
  ceilingMs: number;
  cancelled: boolean;
  hasPartialOutput: boolean;
}): ModelCallError {
  if (options.error instanceof ModelCallError) return options.error;
  const { provider, model } = options;
  if (options.cancelled) {
    return new ModelCallError("Model call cancelled", { code: "cancelled", provider, model, cause: options.error });
  }
  if (options.stopped === "idle") {
    return new ModelCallError(
      `Provider stream sent nothing for ${options.idleTimeoutMs}ms and was abandoned; raise COUNCIL_CALL_IDLE_TIMEOUT_MS if the provider is merely slow to start`,
      { code: "timeout", provider, model, cause: options.error },
    );
  }
  if (options.stopped === "ceiling") {
    return new ModelCallError(
      `Model call ran past the ${options.ceilingMs}ms this invocation had left; the stream was still alive, so raise the route's maxDuration or lower COUNCIL_MAX_OUTPUT_TOKENS if this repeats`,
      { code: "timeout", provider, model, cause: options.error },
    );
  }
  return new ModelCallError(options.error instanceof Error ? options.error.message : "Provider stream failed", {
    code: "network_error",
    provider,
    model,
    // See DEFAULT_RETRY_POLICY: a broken stream is only cheap to retry
    // while nothing has been generated yet.
    retryable: !options.hasPartialOutput,
    cause: options.error,
  });
}

/**
 * A stream that ends without its provider's terminal event stopped mid-answer:
 * the accumulated text is cut at an arbitrary point, usually mid-JSON. That is
 * a transport failure, not a model producing bad JSON, so it must not be
 * reported as `structured_output_invalid` — that code keeps meaning "the model
 * returned a complete answer that does not match the schema".
 */
export function truncatedStreamError(options: {
  provider: ProviderId;
  model: string;
  received: number;
}): ModelCallError {
  return new ModelCallError(
    `Provider stream ended after ${options.received} characters without completing the response`,
    {
      code: "network_error",
      provider: options.provider,
      model: options.model,
      retryable: options.received === 0,
    },
  );
}

/**
 * The provider's SSE frames, in order. Two clocks bound the call: an idle
 * timer rearmed on every chunk, and an overall ceiling taken from the
 * invocation budget. Both, and the caller's signal, abort the same request.
 */
export async function* streamSse(options: StreamOptions): AsyncGenerator<SseEvent> {
  const controller = new AbortController();
  const idleTimeoutMs = Math.max(1_000, options.idleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS);
  const ceilingMs = streamCeilingMs(options);
  let stopped: StreamStop | undefined;

  const relayAbort = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) relayAbort();
  else options.signal?.addEventListener("abort", relayAbort, { once: true });

  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    // Deliberately not unref'd: these two timers are the call's only limits,
    // and both are cleared in the `finally` below whatever happens.
    idleTimer = setTimeout(() => {
      stopped = "idle";
      controller.abort(new Error(`Provider stream idle for ${idleTimeoutMs}ms`));
    }, idleTimeoutMs);
  };
  const ceilingTimer = setTimeout(() => {
    stopped = "ceiling";
    controller.abort(new Error(`Model call exceeded ${ceilingMs}ms`));
  }, ceilingMs);

  const fail = (error: unknown): ModelCallError =>
    streamFailure({
      error,
      provider: options.provider,
      model: options.model,
      stopped,
      idleTimeoutMs,
      ceilingMs,
      cancelled: Boolean(options.signal?.aborted),
      hasPartialOutput: options.hasPartialOutput(),
    });

  try {
    armIdle();
    let response: Response;
    try {
      response = await options.fetchImpl(options.url, {
        method: "POST",
        headers: { ...options.headers, accept: "text/event-stream" },
        body: JSON.stringify(options.body),
        signal: controller.signal,
      });
    } catch (error) {
      throw fail(error);
    }

    // An error is answered as a plain JSON body even when a stream was asked for.
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      let payload: unknown = {};
      if (text) {
        try {
          payload = JSON.parse(text);
        } catch {
          payload = { error: { message: briefly(text) } };
        }
      }
      throw normalizeHttpError(options.provider, options.model, response.status, payload);
    }
    if (!response.body) {
      throw new ModelCallError("Provider returned a response with no stream to read", {
        code: "provider_error",
        provider: options.provider,
        model: options.model,
        status: response.status,
      });
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        armIdle();
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch (error) {
          throw fail(error);
        }
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = blocks.pop() ?? "";
        for (const block of blocks) {
          const event = parseSseBlock(block);
          if (event) yield event;
        }
      }
      // A last block the provider did not terminate with a blank line, plus
      // whatever the decoder was still holding of a split character.
      const tail = parseSseBlock(buffer + decoder.decode());
      if (tail) yield tail;
    } finally {
      await reader.cancel().catch(() => undefined);
    }
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    clearTimeout(ceilingTimer);
    options.signal?.removeEventListener("abort", relayAbort);
    // The generator may be abandoned mid-stream (the adapter threw, or saw
    // its terminal event); nothing should keep reading from the provider.
    if (!controller.signal.aborted) controller.abort(new Error("Provider stream no longer needed"));
  }
}

/** A tool call's argument JSON, whole; an empty string is a call without arguments. */
export function parseToolArguments(json: string, tool: string, provider: ProviderId, model: string): unknown {
  if (!json.trim()) return {};
  try {
    return JSON.parse(json);
  } catch (error) {
    throw new ModelCallError(`Model sent arguments for tool '${tool}' that are not JSON: ${briefly(json)}`, {
      code: "provider_error",
      provider,
      model,
      cause: error,
    });
  }
}

/** The JSON payload of one SSE frame, or a provider error when the frame is not JSON. */
export function parseStreamEvent<T>(frame: SseEvent, provider: ProviderId, model: string): T {
  try {
    return JSON.parse(frame.data) as T;
  } catch (error) {
    throw new ModelCallError(`Provider stream sent a frame that is not JSON: ${briefly(frame.data)}`, {
      code: "provider_error",
      provider,
      model,
      cause: error,
    });
  }
}

/** An error the provider delivers as a stream event rather than as an HTTP status. */
export function streamEventError(options: {
  message: string;
  code: ModelErrorCode;
  provider: ProviderId;
  model: string;
}): ModelCallError {
  return new ModelCallError(options.message, {
    code: options.code,
    provider: options.provider,
    model: options.model,
    retryable: options.code === "rate_limited" || options.code === "transient_provider_error",
  });
}

/**
 * The pages a web search turned up, each once: those the answer cites first,
 * in the order it cites them, then the rest in the order they were found.
 */
export function webSourceCollector() {
  const cited = new Map<string, WebSource>();
  const found = new Map<string, WebSource>();
  return {
    add(entry: { url?: unknown; title?: unknown } | undefined, wasCited: boolean): void {
      if (typeof entry?.url !== "string" || !/^https?:\/\//i.test(entry.url)) return;
      const title = typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : undefined;
      const target = wasCited ? cited : found;
      if (!target.get(entry.url)?.title) target.set(entry.url, title ? { url: entry.url, title } : { url: entry.url });
    },
    list(): WebSource[] {
      const merged = new Map(cited);
      for (const [url, source] of found) {
        const known = merged.get(url);
        if (!known || (!known.title && source.title)) merged.set(url, known ? { ...known, title: source.title } : source);
      }
      return [...merged.values()];
    },
  };
}

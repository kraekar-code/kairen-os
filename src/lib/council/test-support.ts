/** Server-sent event fixtures for the provider adapter tests. */
export interface SseFrameInput {
  event?: string;
  /** Serialized as JSON unless it is already a string (for malformed-frame cases). */
  data: unknown;
}

/**
 * A `text/event-stream` response, shaped as `fetch` returns one.
 *
 * `keepOpen` leaves the stream unfinished and silent, so what ends the call is
 * the adapter's idle timer rather than the body; `signal` is the request's own
 * signal, so an abort errors the body the way a real fetch does.
 */
export function sseResponse(
  frames: SseFrameInput[],
  options: { keepOpen?: boolean; signal?: AbortSignal | null; status?: number } = {},
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        const data = typeof frame.data === "string" ? frame.data : JSON.stringify(frame.data);
        controller.enqueue(encoder.encode(`${frame.event ? `event: ${frame.event}\n` : ""}data: ${data}\n\n`));
      }
      if (!options.keepOpen) {
        controller.close();
        return;
      }
      const signal = options.signal ?? undefined;
      const abort = () => controller.error(signal?.reason ?? new Error("aborted"));
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort, { once: true });
    },
  });
  return new Response(stream, {
    status: options.status ?? 200,
    headers: { "content-type": "text/event-stream" },
  });
}

/** OpenAI Responses stream events: text deltas, then the terminal response object. */
export function openAiStreamFrames(options: {
  chunks?: string[];
  /** Omit to leave the stream without a terminal event, as a dropped connection does. */
  response?: Record<string, unknown>;
}): SseFrameInput[] {
  const frames: SseFrameInput[] = [
    { event: "response.created", data: { type: "response.created", response: { id: "resp_stream", status: "in_progress" } } },
  ];
  for (const chunk of options.chunks ?? []) {
    frames.push({ event: "response.output_text.delta", data: { type: "response.output_text.delta", delta: chunk } });
  }
  if (options.response) {
    const type = options.response.status === "incomplete" ? "response.incomplete" : "response.completed";
    frames.push({ event: type, data: { type, response: options.response } });
  }
  return frames;
}

/** Anthropic Messages stream events: identity, text deltas, stop reason, terminator. */
export function anthropicStreamFrames(options: {
  chunks?: string[];
  message?: Record<string, unknown>;
  stopReason?: string;
  usage?: Record<string, number>;
  /** False leaves the stream without `message_stop`, as a dropped connection does. */
  complete?: boolean;
}): SseFrameInput[] {
  const frames: SseFrameInput[] = [
    { event: "message_start", data: { type: "message_start", message: { id: "msg_stream", model: "claude-stream", usage: { input_tokens: 0 }, ...options.message } } },
    { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
  ];
  for (const chunk of options.chunks ?? []) {
    frames.push({ event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: chunk } } });
  }
  if (options.complete === false) return frames;
  frames.push({ event: "content_block_stop", data: { type: "content_block_stop", index: 0 } });
  frames.push({
    event: "message_delta",
    data: { type: "message_delta", delta: { stop_reason: options.stopReason ?? "end_turn" }, usage: options.usage ?? {} },
  });
  frames.push({ event: "message_stop", data: { type: "message_stop" } });
  return frames;
}

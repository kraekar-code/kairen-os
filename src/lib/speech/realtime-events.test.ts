import assert from "node:assert/strict";
import test from "node:test";
import { parseRealtimeEvent, realtimeEventDiagnostic, realtimeFailureCode } from "./realtime-events";

test("the development diagnostic names the event and its item, never its text", () => {
  const raw = JSON.stringify({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "item_7",
    transcript: "Mot de passe secret",
  });
  const diagnostic = realtimeEventDiagnostic(raw);
  assert.deepEqual(diagnostic, { name: "conversation.item.input_audio_transcription.completed", item_id: "item_7" });
  assert.equal(JSON.stringify(diagnostic).includes("secret"), false);
  assert.deepEqual(realtimeEventDiagnostic({ type: "input_audio_buffer.committed", item: { id: "item_8" } }), {
    name: "input_audio_buffer.committed",
    item_id: "item_8",
  });
  assert.deepEqual(realtimeEventDiagnostic({ type: "session.created" }), { name: "session.created", item_id: null });
  assert.deepEqual(realtimeEventDiagnostic("{nope"), { name: "unparseable", item_id: null });
  assert.deepEqual(realtimeEventDiagnostic({}), { name: "unnamed", item_id: null });
});

test("transcript deltas and finals are recognised, with the segment they belong to", () => {
  assert.deepEqual(
    parseRealtimeEvent({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "item_1",
      delta: "Bon",
    }),
    { type: "delta", segment: "item_1", text: "Bon", language: undefined },
  );
  assert.deepEqual(
    parseRealtimeEvent({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "item_1",
      transcript: "Bonjour.",
      language: "fr",
    }),
    { type: "final", segment: "item_1", text: "Bonjour.", language: "fr" },
  );
});

test("a renamed event is still recognised by what it ends in", () => {
  // The provider's realtime surface moves; the suffix is what we bind to.
  const delta = parseRealtimeEvent({
    type: "transcription.item.input_audio_transcription.delta",
    item: { id: "x" },
    text: "hello",
  });
  assert.deepEqual(delta, { type: "delta", segment: "x", text: "hello", language: undefined });
  assert.equal(parseRealtimeEvent({ type: "realtime.input_audio_transcription.done", text: "hi" }).type, "final");
});

test("a provider that names no item still produces one usable segment", () => {
  const first = parseRealtimeEvent({ type: "conversation.item.input_audio_transcription.delta", delta: "a" });
  const second = parseRealtimeEvent({ type: "conversation.item.input_audio_transcription.delta", delta: "b" });
  assert.equal(first.type === "delta" && first.segment, second.type === "delta" && second.segment);
});

test("session and voice-activity events are reported, not mistaken for text", () => {
  assert.deepEqual(parseRealtimeEvent({ type: "transcription_session.created" }), { type: "ready" });
  assert.deepEqual(parseRealtimeEvent({ type: "session.updated" }), { type: "ready" });
  assert.deepEqual(parseRealtimeEvent({ type: "input_audio_buffer.speech_started" }), { type: "speech-started" });
  assert.deepEqual(parseRealtimeEvent({ type: "input_audio_buffer.speech_stopped" }), { type: "speech-stopped" });
});

test("a committed buffer names its item and the item spoken before it", () => {
  // The first segment of a session has nothing before it.
  assert.deepEqual(
    parseRealtimeEvent({ type: "input_audio_buffer.committed", item_id: "item_1", previous_item_id: null }),
    { type: "committed", item_id: "item_1", previous_item_id: null },
  );
  // Each later segment points back at the one before, whatever order its transcript lands in.
  const second = parseRealtimeEvent({
    type: "input_audio_buffer.committed",
    item_id: "item_2",
    previous_item_id: "item_1",
  });
  assert.deepEqual(second, { type: "committed", item_id: "item_2", previous_item_id: "item_1" });
  // The committed id is the segment that item's deltas and finals report.
  const final = parseRealtimeEvent({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "item_2",
    transcript: "Suite.",
  });
  assert.equal(second.type === "committed" && second.item_id, final.type === "final" && final.segment);
  // A missing link reads as none, not as a guess.
  assert.deepEqual(parseRealtimeEvent({ type: "input_audio_buffer.committed", item_id: "item_3" }), {
    type: "committed",
    item_id: "item_3",
    previous_item_id: null,
  });
});

test("failures arrive as a code from the shared vocabulary", () => {
  const expired = parseRealtimeEvent({ type: "error", error: { code: "session_expired", message: "expired" } });
  assert.deepEqual(expired, { type: "failed", code: "session_expired", message: "expired" });

  assert.equal(realtimeFailureCode({ code: "rate_limit_exceeded" }), "rate_limited");
  assert.equal(realtimeFailureCode({ type: "invalid_request_error", message: "Invalid api_key" }), "authentication");
  assert.equal(realtimeFailureCode({ message: "something odd" }), "provider_error");
  assert.equal(realtimeFailureCode(undefined), "provider_error");
});

test("a transcription that fails for one segment is a failure, not an empty transcript", () => {
  const failed = parseRealtimeEvent({
    type: "conversation.item.input_audio_transcription.failed",
    item_id: "item_2",
    error: { message: "could not transcribe" },
  });
  assert.equal(failed.type, "failed");
});

test("anything unrecognised is ignored rather than guessed at", () => {
  assert.deepEqual(parseRealtimeEvent({ type: "response.output_text.delta", delta: "nope" }), {
    type: "ignored",
    name: "response.output_text.delta",
  });
  assert.equal(parseRealtimeEvent("{not json").type, "ignored");
  assert.equal(parseRealtimeEvent(null).type, "ignored");
  assert.equal(parseRealtimeEvent({}).type, "ignored");
});

test("the socket's own JSON strings are accepted directly", () => {
  const event = parseRealtimeEvent(
    JSON.stringify({ type: "conversation.item.input_audio_transcription.delta", item_id: "i", delta: "salut" }),
  );
  assert.deepEqual(event, { type: "delta", segment: "i", text: "salut", language: undefined });
});

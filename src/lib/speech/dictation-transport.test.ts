import assert from "node:assert/strict";
import test from "node:test";
import { describeDictation, dictationReducer, INITIAL_DICTATION_STATE, LIVE_LISTENING_MESSAGE, type DictationEvent } from "./dictation-state";
import { chooseDictationTransport } from "./dictation-transport";
import { SpeechError } from "./errors";
import { applyTranscriptDelta, applyTranscriptFinal, beginLiveTranscript, type TranscriptSegmentEvent } from "./live-transcript";

/** Mission #40: the live path is taken when it opens, and a fallback is said out loud. */

function run(events: DictationEvent[]) {
  return events.reduce(dictationReducer, INITIAL_DICTATION_STATE);
}

test("a session that opens streams, and says the words appear as they are spoken", async () => {
  const choice = await chooseDictationTransport({ supported: true, open: async () => "transcriber" });
  assert.deepEqual(choice, { transport: "live", transcriber: "transcriber" });

  const listening = run([{ type: "request" }, { type: "connect" }, { type: "granted", live: true }]);
  assert.equal(describeDictation(listening).message, "Listening — your words appear as you speak.");
  assert.equal(LIVE_LISTENING_MESSAGE, "Listening — your words appear as you speak.");
});

test("live deltas reach the field one by one, before dictation is stopped", async () => {
  // The transport pushes events as the provider sends them; the field is
  // reconciled on each, exactly as VoiceTextarea does.
  let field = beginLiveTranscript("Context: ", 9);
  const seen: string[] = [];
  let push: (event: TranscriptSegmentEvent & { type: "delta" | "final" }) => void = () => {};
  const choice = await chooseDictationTransport({
    supported: true,
    open: async () => {
      push = (event) => {
        field = event.type === "delta" ? applyTranscriptDelta(field, event) : applyTranscriptFinal(field, event);
        seen.push(field.value);
      };
      return { finish: async () => undefined };
    },
  });
  assert.equal(choice.transport, "live");

  push({ type: "delta", segment: "s1", text: "Add" });
  push({ type: "delta", segment: "s1", text: " a login" });
  push({ type: "delta", segment: "s1", text: " page" });
  assert.deepEqual(seen, ["Context: Add", "Context: Add a login", "Context: Add a login page"]);

  push({ type: "final", segment: "s1", text: "Add a login page." });
  assert.equal(field.value, "Context: Add a login page.");
});

test("a session that fails to open falls back to recording, and says so", async () => {
  for (const [error, reason, wording] of [
    [new SpeechError("off", { code: "not_configured" }), "not_configured", /off on this deployment/],
    [new SpeechError("offline", { code: "network_error" }), "network_error", /could not connect/],
    [new SpeechError("socket", { code: "connection_failed" }), "connection_failed", /could not connect/],
    [new Error("anything else"), "provider_error", /could not connect/],
  ] as const) {
    const choice = await chooseDictationTransport({
      supported: true,
      open: async () => {
        throw error;
      },
    });
    assert.deepEqual(choice, { transport: "recording", reason });

    const listening = run([{ type: "request" }, { type: "connect" }, { type: "granted", fallback: reason }]);
    assert.deepEqual(listening, { status: "listening", fallback: reason });
    const message = describeDictation(listening).message ?? "";
    assert.match(message, wording);
    assert.match(message, /recording instead/i);
    assert.match(message, /when you stop/i);
    assert.notEqual(message, "Listening… speak now.", "the fallback is never the ambiguous generic line");
  }
});

test("a browser that cannot stream never tries, and is told why", async () => {
  let opened = false;
  const choice = await chooseDictationTransport({
    supported: false,
    open: async () => {
      opened = true;
      return "transcriber";
    },
  });
  assert.equal(opened, false);
  assert.deepEqual(choice, { transport: "recording", reason: "unsupported" });

  // No `connect`: the permission prompt goes straight to recording.
  const listening = run([{ type: "request" }, { type: "granted", fallback: "unsupported" }]);
  assert.match(describeDictation(listening).message ?? "", /browser cannot stream/i);
});

test("the fallback still records and transcribes on stop, as before", () => {
  const listening = run([{ type: "request" }, { type: "connect" }, { type: "granted", fallback: "network_error" }]);
  assert.equal(describeDictation(listening).intent, "stop");
  const transcribing = dictationReducer(listening, { type: "stop" });
  assert.deepEqual(transcribing, { status: "transcribing" });
  assert.equal(describeDictation(transcribing).message, "Transcribing…");
  assert.deepEqual(dictationReducer(transcribing, { type: "transcribed" }), { status: "completed" });
});

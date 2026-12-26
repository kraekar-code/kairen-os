import assert from "node:assert/strict";
import test from "node:test";
import {
  describeDictation,
  dictationReducer,
  INITIAL_DICTATION_STATE,
  isBusy,
  isCapturing,
  type DictationEvent,
  type DictationState,
} from "./dictation-state";

function run(events: DictationEvent[], from: DictationState = INITIAL_DICTATION_STATE): DictationState {
  return events.reduce(dictationReducer, from);
}

test("a dictation runs idle → permission → listening → transcribing → completed", () => {
  assert.deepEqual(run([{ type: "request" }]), { status: "requesting-permission" });
  assert.deepEqual(run([{ type: "request" }, { type: "granted" }]), { status: "listening" });
  assert.deepEqual(run([{ type: "request" }, { type: "granted" }, { type: "stop" }]), { status: "transcribing" });
  assert.deepEqual(
    run([{ type: "request" }, { type: "granted" }, { type: "stop" }, { type: "transcribed" }]),
    { status: "completed" },
  );
  assert.deepEqual(
    run([{ type: "request" }, { type: "granted" }, { type: "stop" }, { type: "transcribed" }, { type: "acknowledge" }]),
    { status: "idle" },
  );
});

test("a refused microphone is its own state, and a new attempt is still allowed", () => {
  const denied = run([{ type: "request" }, { type: "failed", code: "permission_denied" }]);
  assert.deepEqual(denied, { status: "denied", errorCode: "permission_denied" });
  assert.equal(describeDictation(denied).tone, "error");
  assert.match(describeDictation(denied).message ?? "", /microphone access/i);
  assert.deepEqual(dictationReducer(denied, { type: "request" }), { status: "requesting-permission" });
});

test("every other failure lands in error with the code that caused it", () => {
  for (const code of ["empty_audio", "network_error", "not_configured", "rate_limited"] as const) {
    const state = run([{ type: "request" }, { type: "granted" }, { type: "stop" }, { type: "failed", code }]);
    assert.deepEqual(state, { status: "error", errorCode: code });
    assert.equal(describeDictation(state).intent, "start");
  }
});

test("cancelling returns to idle from anywhere in flight and is inert otherwise", () => {
  assert.deepEqual(run([{ type: "request" }, { type: "cancel" }]), { status: "idle" });
  assert.deepEqual(run([{ type: "request" }, { type: "granted" }, { type: "cancel" }]), { status: "idle" });
  assert.deepEqual(run([{ type: "request" }, { type: "granted" }, { type: "stop" }, { type: "cancel" }]), { status: "idle" });
  const completed = run([{ type: "request" }, { type: "granted" }, { type: "stop" }, { type: "transcribed" }]);
  assert.deepEqual(dictationReducer(completed, { type: "cancel" }), completed);
});

test("out-of-order events cannot skip a step", () => {
  assert.deepEqual(dictationReducer(INITIAL_DICTATION_STATE, { type: "granted" }), INITIAL_DICTATION_STATE);
  assert.deepEqual(dictationReducer(INITIAL_DICTATION_STATE, { type: "stop" }), INITIAL_DICTATION_STATE);
  assert.deepEqual(dictationReducer(INITIAL_DICTATION_STATE, { type: "transcribed" }), INITIAL_DICTATION_STATE);
  const listening = run([{ type: "request" }, { type: "granted" }]);
  assert.deepEqual(dictationReducer(listening, { type: "request" }), listening);
});

test("a browser without a recorder stays unsupported whatever happens next", () => {
  const unsupported = dictationReducer(INITIAL_DICTATION_STATE, { type: "unsupported" });
  assert.deepEqual(unsupported, { status: "unsupported" });
  for (const event of [{ type: "request" }, { type: "granted" }, { type: "acknowledge" }] as DictationEvent[]) {
    assert.deepEqual(dictationReducer(unsupported, event), unsupported);
  }
  assert.equal(describeDictation(unsupported).intent, "none");
});

test("the microphone is known to be open exactly while capturing", () => {
  assert.equal(isCapturing("requesting-permission"), true);
  assert.equal(isCapturing("listening"), true);
  assert.equal(isCapturing("transcribing"), false);
  assert.equal(isBusy("transcribing"), true);
  assert.equal(isBusy("completed"), false);
});

test("each state describes itself for the control", () => {
  assert.equal(describeDictation({ status: "idle" }, "Dictate your answer").action, "Dictate your answer");
  assert.equal(describeDictation({ status: "listening" }).intent, "stop");
  assert.match(describeDictation({ status: "listening" }).message ?? "", /listening/i);
  assert.equal(describeDictation({ status: "transcribing" }).intent, "none");
  assert.equal(describeDictation({ status: "completed" }).tone, "success");
  assert.equal(describeDictation({ status: "error" }).tone, "error");
});

test("a live dictation connects before it listens, and says so", () => {
  const connecting = run([{ type: "request" }, { type: "connect" }]);
  assert.deepEqual(connecting, { status: "connecting" });
  assert.equal(isCapturing(connecting.status), true, "the prompt was already answered; the device is open");
  assert.match(describeDictation(connecting).message ?? "", /connecting/i);

  const listening = dictationReducer(connecting, { type: "granted", live: true });
  assert.deepEqual(listening, { status: "listening", live: true });
  assert.match(describeDictation(listening).message ?? "", /as you speak/i);
});

test("recording without a live session reads exactly as it did before", () => {
  const listening = run([{ type: "request" }, { type: "granted" }]);
  assert.deepEqual(listening, { status: "listening" });
  assert.match(describeDictation(listening).message ?? "", /speak now/i);
  assert.deepEqual(dictationReducer(listening, { type: "stop" }), { status: "transcribing" });
});

test("a dropped socket reconnects with the microphone still open and the text still there", () => {
  const listening = run([{ type: "request" }, { type: "connect" }, { type: "granted", live: true }]);
  const dropped = dictationReducer(listening, { type: "interrupted" });
  assert.deepEqual(dropped, { status: "reconnecting", live: true });
  assert.equal(isCapturing(dropped.status), true);
  assert.match(describeDictation(dropped).message ?? "", /kept/i);
  assert.equal(describeDictation(dropped).intent, "stop", "stopping stays available while reconnecting");

  assert.deepEqual(dictationReducer(dropped, { type: "granted", live: true }), { status: "listening", live: true });
});

test("stopping while reconnecting still finalizes rather than discarding", () => {
  const dropped = run([
    { type: "request" },
    { type: "connect" },
    { type: "granted", live: true },
    { type: "interrupted" },
  ]);
  assert.deepEqual(dictationReducer(dropped, { type: "stop" }), { status: "transcribing", live: true });
});

test("a live dictation ends by handing the text over, not by announcing an insertion", () => {
  const done = run([
    { type: "request" },
    { type: "connect" },
    { type: "granted", live: true },
    { type: "stop" },
    { type: "transcribed" },
  ]);
  assert.deepEqual(done, { status: "completed", live: true });
  assert.match(describeDictation(done).message ?? "", /yours to edit/i);
  assert.deepEqual(dictationReducer(done, { type: "acknowledge" }), { status: "idle" });
});

test("cancelling and failing work the same whether or not the session was live", () => {
  const live = run([{ type: "request" }, { type: "connect" }, { type: "granted", live: true }]);
  assert.deepEqual(dictationReducer(live, { type: "cancel" }), { status: "idle" });
  assert.deepEqual(dictationReducer(live, { type: "failed", code: "connection_failed" }), {
    status: "error",
    errorCode: "connection_failed",
  });
  assert.match(describeDictation(dictationReducer(live, { type: "failed", code: "session_expired" })).message ?? "", /expired/i);
});

test("connecting and interruption are inert outside the states that own them", () => {
  assert.deepEqual(dictationReducer(INITIAL_DICTATION_STATE, { type: "connect" }), INITIAL_DICTATION_STATE);
  assert.deepEqual(dictationReducer(INITIAL_DICTATION_STATE, { type: "interrupted" }), INITIAL_DICTATION_STATE);
  const unsupported = run([{ type: "unsupported" }]);
  assert.deepEqual(dictationReducer(unsupported, { type: "connect" }), unsupported);
});

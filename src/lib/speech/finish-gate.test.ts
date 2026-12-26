import assert from "node:assert/strict";
import test from "node:test";
import { FinishGate } from "./finish-gate";

/** Whether `promise` has settled once pending callbacks have run. */
async function settled(promise: Promise<void>): Promise<boolean> {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  return done;
}

test("a stopped dictation closes on the final of the last committed segment", async () => {
  const gate = new FinishGate();
  gate.committed("item_1");
  const waiting = gate.wait(60_000);
  gate.committed("item_2");
  gate.final("item_2");
  assert.equal(await settled(waiting), true);
});

test("a late final from an earlier segment does not close it", async () => {
  const gate = new FinishGate();
  gate.committed("item_0");
  gate.committed("item_1");
  const waiting = gate.wait(60_000);
  gate.committed("item_2");
  gate.final("item_1");
  assert.equal(await settled(waiting), false);
  gate.final("item_2");
  assert.equal(await settled(waiting), true);
});

test("the commit sent on stop moves the segment to wait for", async () => {
  const gate = new FinishGate();
  gate.committed("item_1");
  const waiting = gate.wait(60_000);
  // Stopping committed the last stretch of audio as a segment of its own.
  gate.committed("item_2");
  gate.final("item_1");
  assert.equal(await settled(waiting), false);
  gate.final("item_2");
  assert.equal(await settled(waiting), true);
  assert.equal(gate.awaiting, "item_2");
});

test("a late final for the item committed before stopping waits for the stop's commit", async () => {
  const gate = new FinishGate();
  gate.committed("item_1");
  const waiting = gate.wait(60_000);
  // item_1 settles before the provider announces the stop's own commit.
  gate.final("item_1");
  assert.equal(await settled(waiting), false);
  gate.committed("item_2");
  assert.equal(await settled(waiting), false);
  gate.final("item_2");
  assert.equal(await settled(waiting), true);
});

test("a stop that commits nothing new closes on the grace period", async (t) => {
  // A mocked clock: on a busy machine a real 5 ms grace can run out before the first check.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gate = new FinishGate();
  gate.committed("item_1");
  const waiting = gate.wait(5);
  gate.final("item_1");
  assert.equal(await settled(waiting), false);
  t.mock.timers.tick(5);
  assert.equal(await settled(waiting), true);
});

test("a final that races ahead of its own commit still counts", async () => {
  const gate = new FinishGate();
  gate.committed("item_1");
  const waiting = gate.wait(60_000);
  gate.final("item_2");
  assert.equal(await settled(waiting), false);
  gate.committed("item_2");
  assert.equal(await settled(waiting), true);
});

test("a final received before stopping is not the last word", async () => {
  const gate = new FinishGate();
  gate.committed("item_1");
  gate.final("item_1");
  const waiting = gate.wait(60_000);
  assert.equal(await settled(waiting), false);
  gate.open();
  assert.equal(await settled(waiting), true);
});

test("without commits from the provider, any final is the last word", async () => {
  const gate = new FinishGate();
  const waiting = gate.wait(60_000);
  gate.final("segment");
  assert.equal(await settled(waiting), true);
});

test("the grace period closes a session the provider never answers", async (t) => {
  // A mocked clock: on a busy machine a real 5 ms grace can run out before the first check.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gate = new FinishGate();
  gate.committed("item_1");
  const waiting = gate.wait(5);
  assert.equal(await settled(waiting), false);
  t.mock.timers.tick(5);
  assert.equal(await settled(waiting), true);
});

test("events before a stop never resolve anything", () => {
  const gate = new FinishGate();
  gate.committed("item_1");
  gate.final("item_1");
  gate.open();
  assert.equal(gate.awaiting, "item_1");
});

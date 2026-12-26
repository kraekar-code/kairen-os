import assert from "node:assert/strict";
import test from "node:test";
import { pollWhileVisible, type PollEnvironment } from "./visible-poll";

function fakeEnvironment() {
  const listeners = new Set<() => void>();
  const timers = new Map<number, () => void>();
  let next = 1;
  const doc = { hidden: false, addEventListener: (_: string, fn: () => void) => void listeners.add(fn), removeEventListener: (_: string, fn: () => void) => void listeners.delete(fn) };
  const env = {
    document: doc as unknown as PollEnvironment["document"],
    setInterval: (handler: () => void) => {
      timers.set(next, handler);
      return next++;
    },
    clearInterval: (id: number) => void timers.delete(id),
  };
  return { env, doc, tick: () => timers.forEach((handler) => handler()), show: () => listeners.forEach((fn) => fn()), timers, listeners };
}

test("a hidden tab reads nothing, and reads once as soon as it is shown again", () => {
  const fake = fakeEnvironment();
  let reads = 0;
  pollWhileVisible(() => reads++, 4_000, fake.env);
  fake.tick();
  assert.equal(reads, 1);
  fake.doc.hidden = true;
  fake.tick();
  fake.tick();
  fake.show();
  assert.equal(reads, 1, "nothing read while hidden");
  fake.doc.hidden = false;
  fake.show();
  assert.equal(reads, 2, "read on being shown");
  fake.tick();
  assert.equal(reads, 3);
});

test("stopping clears the timer and the visibility listener", () => {
  const fake = fakeEnvironment();
  const stop = pollWhileVisible(() => {}, 30_000, fake.env);
  assert.equal(fake.timers.size, 1);
  assert.equal(fake.listeners.size, 1);
  stop();
  assert.equal(fake.timers.size, 0);
  assert.equal(fake.listeners.size, 0);
});

import assert from "node:assert/strict";
import test from "node:test";
import { FaceMotion, LIP_SEAM, feelingWarp, mouthWarp, pupils } from "./face-motion";

function run(motion: FaceMotion, phase: Parameters<FaceMotion["step"]>[2], from: number, to: number, level = 0) {
  for (let t = from; t <= to; t += 1 / 60) motion.step(t, 1 / 60, phase, level);
}

test("an open mouth parts at the middle and leaves the lip corners joined", () => {
  const middle = mouthWarp(0.5, LIP_SEAM + 0.01, 1, 0);
  assert.ok(middle.inside !== undefined, "the middle of the lips is inside the open mouth");
  for (const corner of [0.36, 0.64]) {
    const atCorner = mouthWarp(corner, LIP_SEAM + 0.002, 1, 0);
    assert.equal(atCorner.inside, undefined, `the corner at u=${corner} is not inside the mouth`);
    assert.ok(Math.abs(atCorner.v - (LIP_SEAM + 0.002)) < 1e-4, `the corner at u=${corner} does not move`);
  }
});

test("with the mouth open, the chin comes down with the jaw and the forehead does not move", () => {
  const chin = mouthWarp(0.5, 0.85, 1, 0);
  assert.ok(chin.v < 0.85 - 0.02, "the chin is read from higher up, so it shows lower");
  assert.equal(mouthWarp(0.5, 0.2, 1, 0).v, 0.2);
  assert.equal(mouthWarp(0.5, 0.85, 0, 0).v, 0.85, "a closed mouth moves nothing");
});

test("Veqi blinks within the first few seconds and the eyes reopen fully", () => {
  const motion = new FaceMotion(() => 0.5);
  let closed = 0;
  for (let t = 0; t <= 3; t += 1 / 60) {
    motion.step(t, 1 / 60, "idle", 0);
    closed = Math.max(closed, motion.blink);
  }
  assert.ok(closed > 0.9, "the eyes close during the blink");
  assert.equal(motion.blink, 0);
});

test("the mouth stays closed at rest and opens while Veqi speaks", () => {
  const motion = new FaceMotion(() => 0);
  run(motion, "idle", 0, 1);
  assert.ok(motion.open < 0.01);
  run(motion, "speaking", 1, 2, 1);
  assert.ok(motion.open > 0.3, `open was ${motion.open}`);
});


test("the lips close within 0.2 s once the voice goes silent", () => {
  const motion = new FaceMotion(() => 0);
  run(motion, "speaking", 0, 1, 1);
  assert.ok(motion.open > 0.5);
  run(motion, "speaking", 1, 1.2, 0);
  assert.ok(motion.open < 0.1, `open was ${motion.open}`);
});

test("while listening, clicks in the mic at a low frame rate never throw the mouth wide open", () => {
  const motion = new FaceMotion(() => 0.5);
  let widest = 0;
  for (let i = 0, t = 0; i < 400; i++, t += 0.05) {
    motion.step(t, 0.05, "listening", i % 7 === 0 ? 1 : 0);
    widest = Math.max(widest, motion.open, Math.abs(motion.wide));
  }
  assert.ok(widest < 0.15, `the mouth reached ${widest}`);
});

test("the lights in the eyes follow the gaze and go out when the eyes close", () => {
  const motion = new FaceMotion(() => 0.5);
  const ahead = pupils(motion);
  assert.ok(ahead.every((pupil) => pupil.visible === 1));
  motion.weights.lookB = 1;
  assert.ok(pupils(motion).every((pupil, eye) => pupil.x > ahead[eye].x), "looking to the right moves both lights right");
  motion.blink = 1;
  assert.ok(pupils(motion).every((pupil) => pupil.visible === 0));
});

test("smiling lifts the mouth corners more than the middle, and surprise opens the eyes wider", () => {
  const corner = feelingWarp(0.37, LIP_SEAM, 1, 0);
  const middle = feelingWarp(0.5, LIP_SEAM, 1, 0);
  assert.ok(corner.v - LIP_SEAM > middle.v - LIP_SEAM + 0.01, "the corners are read from lower down, so they show higher");
  assert.ok(corner.squint > 0, "the eyes narrow a little");
  assert.deepEqual(feelingWarp(0.37, LIP_SEAM, 0, 0), { u: 0.37, v: LIP_SEAM, squint: 0 });
  const lid = feelingWarp(0.33, 0.35, 0, 1);
  assert.ok(lid.v > 0.35, "above the eye, the portrait is read nearer the eye's centre");
});

test("a held expression wins over Veqi's own choice", () => {
  const motion = new FaceMotion(() => 0.5);
  motion.hold.smile = 1;
  motion.hold.lookA = 1;
  run(motion, "idle", 0, 2);
  assert.ok(motion.smile > 0.95 && motion.weights.lookA > 0.95);
});

// A repeatable random: the same choices on every run.
function seeded(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
}

test("at rest, small involuntary moves of the lips happen now and then; while speaking, none", () => {
  const idle = new FaceMotion(seeded(7));
  let moved = 0;
  for (let t = 0; t <= 120; t += 1 / 60) {
    idle.step(t, 1 / 60, "idle", 0);
    if (idle.press > 0.05 || idle.bite > 0.05) moved++;
  }
  assert.ok(moved > 0, "two minutes at rest show at least one pressed or bitten lip");
  const speaking = new FaceMotion(seeded(7));
  for (let t = 0; t <= 60; t += 1 / 60) {
    speaking.step(t, 1 / 60, "speaking", 0.5);
    assert.ok(speaking.press < 0.01 && speaking.bite < 0.01, `no lip tic while speaking (t=${t.toFixed(2)})`);
  }
});

test("looking at someone, the eyes rest on one of theirs, then the other", () => {
  const motion = new FaceMotion(seeded(3));
  const sides = new Set<number>();
  for (let t = 0; t <= 30; t += 1 / 60) {
    motion.step(t, 1 / 60, "listening", 0);
    if (Math.abs(motion.glanceX) > 0.003) sides.add(Math.sign(motion.glanceX));
  }
  assert.deepEqual([...sides].sort(), [-1, 1]);
});

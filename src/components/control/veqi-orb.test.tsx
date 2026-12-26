import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { EYE_FORM, EYE_SHAPE, lookToward, ringFor } from "./veqi-orb-model";
import { VeqiOrb } from "./veqi-orb";

test("Veqi looks straight ahead when the pointer is on it", () => {
  assert.deepEqual(lookToward(0, 0), { x: 0, y: 0 });
});

test("Veqi turns fully toward a pointer 400 px or more away, and halfway at 200 px", () => {
  assert.deepEqual(lookToward(800, 0), { x: 1, y: 0 });
  assert.deepEqual(lookToward(0, -200), { x: 0, y: -0.5 });
});

test("the eyes open wide on attention and become flat bars while thinking", () => {
  assert.ok(EYE_SHAPE.attention.y > EYE_SHAPE.idle.y);
  assert.deepEqual([EYE_FORM.idle, EYE_FORM.attention, EYE_FORM.thinking], ["dot", "dot", "bar"]);
  assert.ok(EYE_SHAPE.thinking.x > EYE_SHAPE.thinking.y * 4, "the bar is at least four times wider than tall");
});

test("each mood has its ring: none at rest, gold on attention, the violet arc while thinking", () => {
  assert.equal(ringFor("idle"), "none");
  assert.doesNotMatch(renderToStaticMarkup(<VeqiOrb mood="idle" />), /data-veqi-ring/);
  assert.match(renderToStaticMarkup(<VeqiOrb mood="attention" />), /data-veqi-ring="attention"/);
  assert.match(renderToStaticMarkup(<VeqiOrb mood="thinking" />), /data-veqi-ring="thinking"/);
});

test("on the server Veqi renders as its portrait, the 3D scene loading only in the browser", () => {
  assert.match(renderToStaticMarkup(<VeqiOrb mood="idle" size={56} />), /assistant-mascot\.webp/);
});

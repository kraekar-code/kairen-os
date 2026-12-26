import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ActionState } from "./action-state";
import { DecisionForm } from "./forms";

const action = async (): Promise<ActionState> => ({ ok: true });
const options = [
  { id: "retry", label: "Retry" },
  { id: "stop", label: "Stop" },
];

test("a large decision form renders every option as a button at least 44 px high", () => {
  const html = renderToStaticMarkup(<DecisionForm action={action} options={options} allowFreeText={false} large returnTo="/m" />);
  const buttons = html.match(/<button[^>]*>/g) ?? [];
  assert.equal(buttons.length, 2);
  for (const button of buttons) assert.match(button, /min-h-11/);
  assert.match(html, /value="retry"[^>]*name="optionId"/);
  assert.ok(!html.includes("<textarea"), "options only: no free text");
});

test("the free-text answer is labelled, dictated and has no placeholder", () => {
  const html = renderToStaticMarkup(<DecisionForm action={action} options={[]} allowFreeText large returnTo="/m" />);
  assert.match(html, /<textarea[^>]*aria-label="Your answer"/);
  assert.match(html, /name="text"/);
  assert.ok(!/\splaceholder="/.test(html), "no placeholder");
  assert.match(html, /min-h-11/);
  assert.match(html.match(/<textarea[^>]*>/)?.[0] ?? "", /text-base sm:text-sm/);
});

test("the desktop defaults stay compact", () => {
  const html = renderToStaticMarkup(<DecisionForm action={action} options={options} allowFreeText={false} />);
  assert.ok(!html.includes("min-h-11"));
});

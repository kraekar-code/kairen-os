import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AGENT_DEFINITIONS } from "@/lib/control-plane/agents/catalog";
import { CodingModelField } from "./coding-model-field";

/**
 * The Developer's model was a text field with a datalist: with Sonnet saved in
 * it, browsers listed Sonnet alone, and Opus could not be picked. Every
 * suggested model is now an option whatever the seat holds.
 */

const claudeCode = AGENT_DEFINITIONS.find((agent) => agent.id === "claude-code")!;
const suggestions = claudeCode.modelSuggestions!;

function render(model?: string): string {
  return renderToStaticMarkup(<CodingModelField role="developer" label="Developer" agentLabel="Claude Code" suggestions={suggestions} model={model} className="" />);
}

test("every suggested model is offered while another one is saved", () => {
  const html = render("claude-sonnet-5");
  for (const option of suggestions) assert.match(html, new RegExp(`<option value="${option.id}"`), `${option.label} is offered`);
  assert.match(html, /<option value="claude-sonnet-5" selected="">/, "the saved model stays selected");
  assert.match(html, /<select[^>]*name="model:developer"/, "the list submits the model");
  assert.doesNotMatch(html, /<input/, "no text field while a suggested model is chosen");
});

test("Opus 5.5 is among the Developer's suggestions", () => {
  assert.ok(suggestions.some((option) => option.id === "claude-opus-5-5"));
});

test("no saved model selects the agent's default", () => {
  assert.match(render(), /<option value="" selected="">Claude Code&#x27;s default model<\/option>/);
});

test("a saved model outside the suggestions opens the model ID field with it", () => {
  const html = render("claude-opus-5-5-20260901");
  assert.match(html, /<option value="__other__" selected="">/);
  assert.doesNotMatch(html, /<select[^>]*name=/, "only the text field submits the model");
  assert.match(html, /<input[^>]*name="model:developer"[^>]*value="claude-opus-5-5-20260901"/);
});

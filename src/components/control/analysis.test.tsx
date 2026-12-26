import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ANALYSIS_DEFAULT_BUDGET_USD, ANALYSIS_MAX_BUDGET_USD } from "@/lib/control-plane/analyses";
import { AnalysisProposalCard, stepBudget, type AnalysisDefaults } from "./analysis";

/**
 * The deep analysis ceiling starts at $5 and its − and + step a whole dollar
 * per click, shown in dollars, never in cents.
 */

const defaults: AnalysisDefaults = {
  question: "Should notes sync offline first?",
  angles: ["Map the sync engine"],
  model: "claude-opus-5-5",
  models: [{ id: "claude-opus-5-5", label: "Opus 5.5" }],
  budgetUsd: ANALYSIS_DEFAULT_BUDGET_USD,
  maxBudgetUsd: ANALYSIS_MAX_BUDGET_USD,
  maxTurns: 120,
  estimate: "Usually $2 to $4.",
};

const noop = async () => ({});

test("the default ceiling of a deep analysis is $5", () => {
  assert.equal(ANALYSIS_DEFAULT_BUDGET_USD, 5);
});

test("a new proposal shows a $5 ceiling, in dollars", () => {
  const html = renderToStaticMarkup(<AnalysisProposalCard defaults={defaults} launch={noop} decline={noop} />);
  assert.match(html, /<input[^>]*name="budget"[^>]*value="5"/);
  assert.match(html, /It stops at <span[^>]*>\$5<\/span>/);
  assert.doesNotMatch(html, /value="500"|\$5\.00|cents/);
  assert.match(html, /aria-label="One dollar less"/);
  assert.match(html, /aria-label="One dollar more"/);
});

test("+ raises the ceiling from $5 to $6 and − lowers it to $4", () => {
  assert.equal(stepBudget("5", 1, 200), "6");
  assert.equal(stepBudget("5", -1, 200), "4");
});

test("every click moves the ceiling by exactly one dollar", () => {
  for (const start of ["2", "5", "17", "199", "7.5"]) {
    assert.equal(Number(stepBudget(start, 1, 200)) - Number(start), 1, `+ from ${start}`);
    assert.equal(Number(start) - Number(stepBudget(start, -1, 200)), 1, `− from ${start}`);
  }
});

test("the stepper stops at $1 and at the maximum instead of moving less than a dollar", () => {
  assert.equal(stepBudget("1", -1, 200), null);
  assert.equal(stepBudget("1.5", -1, 200), null);
  assert.equal(stepBudget("200", 1, 200), null);
  assert.equal(stepBudget("", 1, 200), "1");
});

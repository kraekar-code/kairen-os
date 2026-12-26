import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DeveloperUsageReport, TokenUsage } from "@/lib/control-plane/domain/types";
import type { UsageBreakdown } from "@/lib/control-plane/usage";
import { MissionCostCard } from "./usage";

/**
 * The mission Cost widget (#9): a summary — total and per-agent breakdown —
 * is always on screen, and the run-by-run timeline sits behind a "View
 * details" disclosure so it stays out of the way until asked for.
 */

function tokenUsage(overrides: Partial<TokenUsage> = {}): TokenUsage {
  return { calls: 8, inputTokens: 18_000, outputTokens: 43_000, cacheReadTokens: 4_140_000, cacheWriteTokens: 114_000, costUsd: 1.65, unpricedCalls: 0, ...overrides };
}

function usage(): UsageBreakdown {
  return {
    total: tokenUsage(),
    byRole: [
      { role: "developer", usage: tokenUsage({ calls: 3, costUsd: 1.5 }) },
      { role: "code_review", usage: tokenUsage({ calls: 2, costUsd: 0.09 }) },
      { role: "qa", usage: tokenUsage({ calls: 2, costUsd: 0.04 }) },
      { role: "product_owner", usage: tokenUsage({ calls: 1, costUsd: 0.02 }) },
    ],
  };
}

function report(overrides: Partial<DeveloperUsageReport> = {}): DeveloperUsageReport {
  return {
    commentId: 1,
    url: "https://github.com/acme/snapnotes/pull/148#issuecomment-1",
    at: "2026-09-27T00:00:00.000Z",
    model: "claude-sonnet-5",
    inputTokens: 18_000,
    outputTokens: 43_000,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0.55,
    ...overrides,
  };
}

test("the summary shows the total and every agent's cost with no timeline entry in sight", () => {
  const html = renderToStaticMarkup(<MissionCostCard usage={usage()} empty="No model call recorded for this mission yet." developerLabel="The developer" reports={[]} now={0} />);
  assert.ok(html.includes("$1.65"), "the total cost");
  assert.ok(html.includes(">Marcus · Developer<") && html.includes("$1.50"), "the developer's share");
  assert.ok(html.includes(">Nina · QA<") && html.includes("$0.04"), "another agent's share");
  assert.ok(!html.includes("View details"), "nothing to expand when there is no run to list");
  assert.doesNotMatch(html, /\b(undefined|NaN|\[object Object\])\b/, "nothing unrendered leaks into the card");
});

test("the empty state renders instead of a summary when nothing has run yet", () => {
  const html = renderToStaticMarkup(
    <MissionCostCard usage={{ total: tokenUsage({ calls: 0, costUsd: 0, unpricedCalls: 0 }), byRole: [] }} empty="No model call recorded for this mission yet." developerLabel="The developer" reports={[]} now={0} />,
  );
  assert.ok(html.includes("No model call recorded for this mission yet."));
  assert.ok(!html.includes("View details"), "no timeline disclosure without a summary to collapse it into");
});

test("a 'View details' disclosure holds the timeline, collapsed by default", () => {
  const html = renderToStaticMarkup(
    <MissionCostCard usage={usage()} empty="No model call recorded for this mission yet." developerLabel="The developer" reports={[report()]} now={new Date("2026-09-27T00:37:00.000Z").getTime()} />,
  );
  assert.ok(html.includes("View details"), "the CTA is present");
  assert.ok(html.includes("<details"), "the timeline sits in a disclosure");
  assert.ok(!html.includes("<details open"), "and stays collapsed by default — no timeline visible up front");
  assert.ok(html.includes("Hide details"), "the disclosure carries the collapsed label for when it is open");
  assert.ok(html.includes("The developer run (claude-sonnet-5)"), "the run entry names the agent and model");
  assert.ok(html.includes("$0.55"), "the run's own cost");
  assert.match(html, /href="https:\/\/github\.com\/acme\/snapnotes\/pull\/148#issuecomment-1"/, "the run links back to its GitHub comment");
});

test("every report in the timeline gets its own row, each with its own cost", () => {
  const html = renderToStaticMarkup(
    <MissionCostCard
      usage={usage()}
      empty="No model call recorded for this mission yet."
      developerLabel="The developer"
      reports={[report({ commentId: 1, costUsd: 0.55 }), report({ commentId: 2, costUsd: 0.33 }), report({ commentId: 3, costUsd: 0.62 })]}
      now={0}
    />,
  );
  assert.ok(html.includes("$0.55") && html.includes("$0.33") && html.includes("$0.62"), "each run's cost is its own, not summed into one row");
});

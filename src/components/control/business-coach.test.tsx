import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { CoachRun } from "@/lib/control-plane/domain/types";
import { BusinessCoachPanel, coachSpendLine } from "./business-coach";

const RUN: CoachRun = {
  id: "coach-1",
  projectId: "project-1",
  agentId: "claude",
  summary: "You spent $12.50 and earned nothing yet.",
  spentUsd: 12.5,
  revenue: "$0",
  noRevenue: true,
  actions: [
    { rank: 1, kind: "commercial", title: "Call ten freelance designers", rationale: "They are the target customer.", estimatedMonthlyRevenueUsd: 900 },
    { rank: 2, kind: "technical", title: "Add a checkout", rationale: "Nobody can pay today.", estimatedMonthlyRevenueUsd: 500, unblocksSelling: "Taking the first payment" },
    { rank: 3, kind: "commercial", title: "Publish the price", rationale: "Anchor the offer.", estimatedMonthlyRevenueUsd: 200 },
  ],
  createdAt: "2026-09-30T10:00:00.000Z",
};

test("the Coach page lists the latest run's actions in rank order, with their kind, estimate and what the spend was", () => {
  const html = renderToStaticMarkup(<BusinessCoachPanel latest={RUN} seat={{ available: true, agent: "Claude" }} launch={<button>Run the coach</button>} now={Date.parse("2026-09-30T11:00:00.000Z")} />);
  const titles = [...html.matchAll(/text-foreground">([^<]+)<\/span>/g)].map((match) => match[1]);
  assert.deepEqual(titles, ["Call ten freelance designers", "Add a checkout", "Publish the price"]);
  assert.ok(html.includes("$12.50 spent so far, no revenue yet."));
  assert.ok(html.includes("Unblocks selling: Taking the first payment"));
  assert.ok(html.includes("≈ $900.00/month"));
  assert.ok(html.includes(">Technical<"));
  assert.ok(html.includes("Run the coach"));
});

test("each action carries the CTAs the page gives it, for that run and rank", () => {
  const html = renderToStaticMarkup(
    <BusinessCoachPanel
      latest={RUN}
      seat={{ available: true, agent: "Claude" }}
      launch={null}
      ctas={(run, action) => <button>{`Open an exploration ${run.id}#${action.rank}`}</button>}
      now={Date.parse("2026-09-30T11:00:00.000Z")}
    />,
  );
  const buttons = [...html.matchAll(/<button>([^<]+)<\/button>/g)].map((match) => match[1]);
  assert.deepEqual(buttons, ["Open an exploration coach-1#1", "Open an exploration coach-1#2", "Open an exploration coach-1#3"]);
});

test("without a run the page says so, and an unavailable seat says why", () => {
  const html = renderToStaticMarkup(<BusinessCoachPanel seat={{ available: false, reason: "No Business Coach on the team" }} launch={null} now={0} />);
  assert.ok(html.includes("The coach hasn&#x27;t run on this project yet"));
  assert.ok(html.includes("The Coach can&#x27;t run: No Business Coach on the team."));
});

test("with revenue, the spend line states it", () => {
  assert.equal(coachSpendLine({ spentUsd: 1234.5, noRevenue: false, revenue: "$1,200 MRR" }), "$1,234.50 spent so far; current revenue: $1,200 MRR.");
});

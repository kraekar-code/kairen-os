import assert from "node:assert/strict";
import test from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { RecommendationListItem } from "@/lib/control-plane/service";
import { RecommendationList } from "./control-center";
import { CostRecommendations } from "./cost-recommendations";

/** The Costs page's Recommendations section (#198): loading, failed, empty and listed. */

const router: AppRouterInstance = {
  push: () => undefined,
  replace: () => undefined,
  prefetch: () => undefined,
  back: () => undefined,
  forward: () => undefined,
  refresh: () => undefined,
  bfcacheId: "test",
};

function render(element: ReactElement): string {
  return renderToStaticMarkup(<AppRouterContext.Provider value={router}>{element}</AppRouterContext.Provider>);
}

function recommendation(overrides: Partial<RecommendationListItem> = {}): RecommendationListItem {
  return {
    id: "mission-1:rework:qa",
    projectId: "project-1",
    projectSlug: "atlas",
    missionId: "mission-1",
    missionNumber: 7,
    category: "rework",
    title: "Cut the rework rounds",
    rationale: "The mission went back to development 3 times, 45% of its cost.",
    estimatedSavingsUsd: 4.2,
    createdAt: "2026-09-28T10:00:00.000Z",
    ...overrides,
  };
}

test("the section shows it is loading until the recommendations arrive", () => {
  const html = render(<CostRecommendations />);
  assert.match(html, /role="status"/);
  assert.match(html, /Loading recommendations/);
});

test("with no recommendation yet, the section explains where they come from", () => {
  const html = render(<RecommendationList state={{ status: "ready", recommendations: [] }} />);
  assert.match(html, /No recommendations yet/);
  assert.match(html, /Once a mission merges/);
  assert.doesNotMatch(html, /<li/);
});

test("a failed load says so", () => {
  const html = render(<RecommendationList state={{ status: "error", message: "Couldn’t load the recommendations." }} />);
  assert.match(html, /role="alert"/);
  assert.match(html, /Couldn’t load the recommendations/);
});

/** The list's entries, one per improvement (their own list holds what was seen on each mission). */
function entries(html: string): string[] {
  return html.split('<li class="flex flex-col').slice(1);
}

test("each entry shows its category, the action to execute, savings, and behind “Why” what was seen on its mission", () => {
  const html = render(
    <RecommendationList
      state={{
        status: "ready",
        recommendations: [recommendation(), recommendation({ id: "mission-2:timeline:blocked", missionId: "mission-2", missionNumber: 9, projectSlug: "big bird", category: "timeline", title: "Unblock sooner", rationale: "Blocked for 2 days.", estimatedSavingsUsd: undefined })],
      }}
    />,
  );
  assert.equal(entries(html).length, 2);
  assert.match(html, /Rework/);
  assert.match(html, /Timeline/);
  assert.match(html, /Do: <\/span>Settle scope, limits and open decisions/);
  assert.match(html, /<details[^>]*>.*The mission went back to development 3 times/);
  assert.match(html, /Blocked for 2 days\./);
  assert.match(html, /href="\/projects\/atlas\/missions\/7"/);
  assert.match(html, /href="\/projects\/big%20bird\/missions\/9"/);
  assert.match(html, /\$4\.20/);
  // Savings only where they could be estimated.
  assert.equal((html.match(/Could have saved/g) ?? []).length, 1);
});

test("the same improvement on several missions is one entry, with its mission count and total saving; entries by saving, highest first", () => {
  const recommendations = [
    recommendation({ id: "mission-1:rework:rounds", missionNumber: 2, estimatedSavingsUsd: 0.45 }),
    recommendation({ id: "mission-3:model_choice:qa:claude-opus-5-5", missionId: "mission-3", missionNumber: 3, category: "model_choice", title: "Try Claude Sonnet 5 for the QA", estimatedSavingsUsd: 1 }),
    recommendation({ id: "mission-2:rework:rounds", missionId: "mission-2", missionNumber: 25, estimatedSavingsUsd: 7.34 }),
    recommendation({ id: "mission-4:rework:rounds", missionId: "mission-4", missionNumber: 32, estimatedSavingsUsd: 0.79 }),
  ];
  const html = render(<RecommendationList state={{ status: "ready", recommendations }} />);
  const [rework, model] = entries(html);
  assert.equal(entries(html).length, 2);
  assert.match(rework, /3 missions/);
  assert.match(rework, /Could have saved <span[^>]*>\$8\.58<\/span> across 3 missions/);
  for (const number of [2, 25, 32]) assert.match(rework, new RegExp(`href="/projects/atlas/missions/${number}"`));
  assert.equal((rework.match(/Start exploration/g) ?? []).length, 1);
  assert.match(model, /1 mission</);
  assert.match(model, /\$1\.00/);
  assert.doesNotMatch(model, /across/);
});

test("each entry offers to start an exploration from it, never to create or launch a mission", () => {
  const recommendations = [recommendation(), recommendation({ id: "mission-2:timeline:blocked", missionId: "mission-2", missionNumber: 9, category: "timeline" })];
  const html = render(<RecommendationList state={{ status: "ready", recommendations }} />);
  const items = entries(html);
  assert.equal(items.length, 2);
  for (const item of items) {
    assert.match(item, /<button type="button"[^>]*>Start exploration<\/button>/);
    assert.doesNotMatch(item, /Create mission|Launch mission|View Mission/i);
  }
});

test("once an exploration was opened from a recommendation, a link to it replaces the button", () => {
  const recommendations = [recommendation({ createdExploration: { id: "exploration-4", number: 4, projectSlug: "kairen" } }), recommendation({ id: "mission-2:timeline:blocked", missionId: "mission-2", missionNumber: 9, category: "timeline" })];
  const html = render(<RecommendationList state={{ status: "ready", recommendations }} />);
  const [opened, fresh] = entries(html);
  assert.doesNotMatch(opened, /<button/);
  assert.match(opened, /href="\/projects\/kairen\/explore\/4"/);
  assert.match(opened, /Open Exploration #(<!-- -->)?4/);
  assert.match(fresh, /Start exploration/);
  assert.doesNotMatch(fresh, /Open Exploration/);
});

test("a recommendation a mission was created from before (#42) keeps its link to that mission", () => {
  const recommendations = [recommendation({ createdMission: { id: "mission-42", number: 42, projectSlug: "kairen" } })];
  const [created] = entries(render(<RecommendationList state={{ status: "ready", recommendations }} />));
  assert.doesNotMatch(created, /<button/);
  assert.match(created, /href="\/projects\/kairen\/missions\/42"/);
  assert.match(created, /View Mission #(<!-- -->)?42/);
});

test("every recommendation links to its mission's detail page", () => {
  const recommendations = [
    recommendation({ estimatedSavingsUsd: 3 }),
    recommendation({ id: "mission-2:model_choice:qa:claude-opus-5-5", missionId: "mission-2", missionNumber: 2, projectSlug: "snapnotes", category: "model_choice", estimatedSavingsUsd: 2 }),
    recommendation({ id: "mission-3:run_cost:qa", missionId: "mission-3", missionNumber: 3, projectSlug: "kairen", category: "run_cost", estimatedSavingsUsd: 1 }),
  ];
  const html = render(<RecommendationList state={{ status: "ready", recommendations }} />);
  const items = entries(html);
  assert.equal(items.length, recommendations.length);
  items.forEach((item, index) => {
    const { projectSlug, missionNumber } = recommendations[index];
    assert.equal((item.match(/<a /g) ?? []).length, 1);
    assert.match(item, new RegExp(`href="/projects/${projectSlug}/missions/${missionNumber}"`));
  });
});

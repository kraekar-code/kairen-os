import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { BranchMapData } from "@/lib/control-plane/branch-map";
import { BranchMap, DEFAULT_ZOOM, zoomScale } from "./branch-map";

test("the zoom scale grows with the zoom, is 1 at the default zoom, and bounds the chart height, points and lines", () => {
  assert.equal(zoomScale(DEFAULT_ZOOM), 1);
  const zooms = [DEFAULT_ZOOM, 2.5, 3.5, 5];
  for (let i = 1; i < zooms.length; i += 1) assert.ok(zoomScale(zooms[i]) > zoomScale(zooms[i - 1]));
  assert.ok(zoomScale(100) <= 4);
});

test("the default render keeps the default frame, point size and line width", () => {
  const html = renderToStaticMarkup(<BranchMap initial={data} />);
  assert.match(html, /class="relative flex overflow-hidden"[^>]*data-testid="branch-map-frame"/);
  assert.match(html, /stroke-width="1\.6"/);
  assert.match(html, /<circle[^>]*r="2\.5"/);
});

const data: BranchMapData = {
  now: "2026-10-26T10:30:00.000Z",
  projects: [
    { id: "p1", name: "kairen", slug: "kairen" },
    { id: "p2", name: "atlas-api", slug: "atlas-api" },
  ],
  branches: [
    { projectId: "p1", name: "mission/12-stripe-webhooks", mission: { number: 12, title: "Add Stripe webhooks" } },
    { projectId: "p2", name: "fix/null-tenant" },
  ],
  events: [
    { id: "1", projectId: "p1", branch: "mission/12-stripe-webhooks", kind: "created", at: "2026-10-26T08:00:00.000Z" },
    { id: "2", projectId: "p2", branch: "fix/null-tenant", kind: "created", at: "2026-10-26T08:30:00.000Z" },
    { id: "3", projectId: "p1", branch: "mission/12-stripe-webhooks", kind: "conflict", at: "2026-10-26T09:50:00.000Z", pullRequest: { number: 218, url: "https://github.com/o/r/pull/218" } },
    { id: "4", projectId: "p2", branch: "fix/null-tenant", kind: "merged", at: "2026-10-26T10:00:00.000Z", pullRequest: { number: 214, url: "https://github.com/o/r/pull/214" } },
  ],
};

test("the branch map shows each project's line, its open branches, the counts, and no event feed or hover card", () => {
  const html = renderToStaticMarkup(<BranchMap initial={data} />);
  assert.match(html, /1 open · 0 waiting on you · 1 in conflict · 1 merged/);
  // Branch names are not drawn on the map: they show in the details of a selected branch.
  assert.doesNotMatch(html, /<text[^>]*>mission\/12-stripe-webhooks</);
  assert.match(html, /role="tablist"/);
  // No event feed under the map and no hover card: the map and a selected branch's details are enough.
  assert.doesNotMatch(html, /Latest branch events|PR #218 has a merge conflict|PR #214 merged|data-branch-card/);
  assert.match(html, /Live from GitHub/);
});

test("a project's map has no project tabs, and an empty map says how to connect the webhook", () => {
  assert.doesNotMatch(renderToStaticMarkup(<BranchMap initial={data} slug="kairen" />), /role="tablist"/);
  const empty = renderToStaticMarkup(<BranchMap initial={{ ...data, branches: [], events: [] }} />);
  assert.match(empty, /No branch activity yet/);
  assert.match(empty, /\/api\/github\/webhook/);
});

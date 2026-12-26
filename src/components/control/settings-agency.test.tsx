import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { describeAgents, ROLE_INFO, type ModelOption } from "../../lib/control-plane/agents/catalog";
import type { TeamAssignment } from "../../lib/control-plane/domain/types";
import { AGENCY_ROLES, AgencyTab, agencySeats } from "./settings-agency";

/** Mission #295: the Settings overlay's read-only Agency tab. */

const models: ModelOption[] = [
  { id: "claude.sonnet-3-5", label: "Claude 3.5 Sonnet", provider: "anthropic", model: "claude-3-5-sonnet", effort: false },
  { id: "claude.opus-5-5", label: "Claude Opus 5.5", provider: "anthropic", model: "claude-opus-5-5", effort: true },
];
const agents = describeAgents({ models, githubAccess: "app" });

const team: TeamAssignment[] = [
  { role: "coordinator", agentId: "kairen" },
  { role: "product_owner", agentId: "claude", model: "claude.sonnet-3-5" },
  { role: "developer", agentId: "claude", model: "claude.opus-5-5", effort: "high" },
  { role: "qa", agentId: "claude", model: "claude.sonnet-3-5" },
  { role: "code_review", agentId: "claude", model: "claude.sonnet-3-5" },
  { role: "merge", agentId: "claude", model: "claude.sonnet-3-5" },
  { role: "release_manager", agentId: "claude", model: "claude.sonnet-3-5" },
  { role: "assistant", agentId: "claude", model: "claude.sonnet-3-5" },
];

function rows(html: string) {
  return [...html.matchAll(/<li data-seat="([a-z_]+)"[^>]*>(.*?)<\/li>/g)].map(([, role, inner]) => ({ role, inner, href: /href="([^"]+)"/.exec(inner)?.[1] }));
}

test("the Agency tab lists the 8 AI roles with their portrait, name and seat model, each linking to /agents/[role]", () => {
  const seats = agencySeats(team, agents);
  const html = renderToStaticMarkup(<AgencyTab seats={seats} />);
  const listed = rows(html);

  assert.deepEqual(
    listed.map((row) => row.role),
    ["product_owner", "developer", "qa", "code_review", "merge", "release_manager", "business_coach", "assistant"],
  );
  assert.equal(AGENCY_ROLES.length, 8);
  for (const row of listed) {
    assert.equal(row.href, `/agents/${row.role}`, `${row.role} links to its page`);
    assert.ok(row.inner.includes("<img"), `${row.role} shows its portrait`);
    assert.ok(row.inner.includes(ROLE_INFO[row.role as keyof typeof ROLE_INFO].label), `${row.role} shows its name`);
  }
  assert.ok(listed.find((row) => row.role === "product_owner")!.inner.includes("Claude · 3.5 Sonnet"));
  assert.ok(listed.find((row) => row.role === "developer")!.inner.includes("Claude · Opus 5.5 · effort high"));
  assert.ok(!html.includes("Coordinator"), "only the 8 roles of the tab are listed");
});

test("a role with no seat shows an Empty badge; the others show none", () => {
  const html = renderToStaticMarkup(<AgencyTab seats={agencySeats(team, agents)} />);
  const listed = rows(html);
  const coach = listed.find((row) => row.role === "business_coach")!;
  assert.ok(coach.inner.includes(">Empty<"));
  assert.ok(coach.inner.includes("No agent in this seat"));
  assert.equal(listed.filter((row) => row.inner.includes(">Empty<")).length, 1);
});

test("the tab is read-only: no form, input, select or button, and a note says the team is global to all projects", () => {
  const html = renderToStaticMarkup(<AgencyTab seats={agencySeats(team, agents)} />);
  for (const tag of ["<form", "<input", "<select", "<textarea", "<button"]) assert.ok(!html.includes(tag), `no ${tag}>`);
  assert.match(html, /Your AI team is global: the same seats work on all your projects\./);
});

test("without the team, the tab says it could not be loaded instead of listing seats", () => {
  const html = renderToStaticMarkup(<AgencyTab />);
  assert.equal(rows(html).length, 0);
  assert.match(html, /could not be loaded/);
});

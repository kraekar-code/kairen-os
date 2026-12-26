import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ActivitySection, AGENCY_SECTIONS, AgentsSection, BillingSection, CostsSection } from "./agency-overview";
import { AGENCY_ROLES } from "./settings-agency";

const NOW = Date.parse("2026-10-14T12:00:00Z");

function page(data: { usage?: []; seats?: { role: (typeof AGENCY_ROLES)[number]; model: string | null }[]; activity?: [] }): string {
  return renderToStaticMarkup(
    <>
      <BillingSection usage={data.usage} now={NOW} />
      <AgentsSection seats={data.seats} />
      <CostsSection usage={data.usage} now={NOW} />
      <ActivitySection activity={data.activity} now={NOW} />
    </>,
  );
}

const SEATS = AGENCY_ROLES.map((role) => ({ role, model: role === "assistant" ? null : "Claude Sonnet 5" }));

test("/agency stacks Billing, AI team, Costs and Activity in that order, each an anchored section with a real heading (Mission #303)", () => {
  const html = page({ usage: [], seats: SEATS, activity: [] });
  const ids = [...html.matchAll(/<section id="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(ids, ["billing", "agents", "costs", "activity"]);
  assert.deepEqual(ids, AGENCY_SECTIONS.map((section) => section.id));
  for (const { title } of AGENCY_SECTIONS) assert.ok(html.includes(`>${title}</h2>`), `${title} is an h2`);
});

test("Billing and Costs show spend Stat tiles; Costs and Activity link to their full pages", () => {
  const html = page({ usage: [], seats: SEATS, activity: [] });
  const billing = html.slice(html.indexOf('id="billing"'), html.indexOf('id="agents"'));
  assert.equal(billing.match(/tabular-nums/g)?.length, 3, "three spend tiles");
  assert.ok(billing.includes("Spent · 30 days") && billing.includes(">$0<"));
  assert.ok(html.includes('href="/costs"'), "Open costs");
  assert.ok(html.includes('href="/activity"'), "Open activity");
  assert.ok(html.includes("No activity yet"), "the Activity page's empty state");
});

test("the AI team lists every seat as a link to /agents/[role], an empty seat badged Empty", () => {
  const html = page({ usage: [], seats: SEATS, activity: [] });
  for (const role of AGENCY_ROLES) assert.ok(html.includes(`href="/agents/${role}"`), role);
  assert.ok(html.includes("No agent in this seat"));
  assert.match(html, /bg-warning-soft[^"]*text-warning-strong">Empty</);
});

test("a section whose data could not be read shows its error instead of failing the page", () => {
  const html = page({});
  assert.match(html, /text-danger-strong">Could not load billing\.</);
  assert.ok(html.includes("Could not load your AI team."));
  assert.ok(html.includes("Could not load costs."));
  assert.ok(html.includes("Could not load activity."));
});

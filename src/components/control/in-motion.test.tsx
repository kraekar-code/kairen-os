import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { InMotion as InMotionModel, InMotionExplorationRow, InMotionMissionRow } from "@/lib/control-plane/overview";
import { modernLightTechEnabled } from "@/lib/feature-flags";
import { filterInMotion, InMotion, type InMotionFilter } from "./in-motion";
import { LegacyInMotion } from "./in-motion-legacy";

/** Mission #208: the In motion card on the Overview. */

const NOW = Date.parse("2026-10-04T12:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const spend = { calls: 3, inputTokens: 1_000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, unpricedCalls: 0, costUsd: 3.84 };

const live: InMotionMissionRow = {
  kind: "mission",
  id: "m177",
  number: 177,
  marker: "M #177",
  title: "Overview: attention strip and Next outcome",
  note: "Editing src/components/control/project-overview.tsx",
  who: { kind: "agent", role: "developer", roleLabel: "Developer", agentLabel: "Claude Code", model: "claude-opus-5-5" },
  live: true,
  updatedAt: minutesAgo(4),
  stage: "In development",
  state: "working",
  statusLabel: "In development",
  planPercent: 62,
  spend,
};

const waiting: InMotionMissionRow = { ...live, id: "m176", number: 176, marker: "M #176", title: "Empty state for Workflows filters", note: "Correction limit reached", who: { kind: "owner" }, live: false, state: "waiting", statusLabel: "Waiting for you", attention: "waiting", planPercent: undefined, updatedAt: minutesAgo(40) };
const blocked: InMotionMissionRow = { ...waiting, id: "m178", number: 178, marker: "M #178", title: "Pocket: offline capture queue", note: "Developer seat unavailable", state: "blocked", statusLabel: "Blocked", attention: "blocked", spend: { ...spend, calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 }, updatedAt: minutesAgo(60) };

const draft: InMotionExplorationRow = { kind: "exploration", id: "e42", number: 42, marker: "E #42", title: "Business Coach pricing advice", note: "5 questions", who: { kind: "owner" }, live: false, updatedAt: minutesAgo(180), nextAction: "Brouillon prêt", draftReady: true };
const thinking: InMotionExplorationRow = { kind: "exploration", id: "e44", number: 44, marker: "E #44", title: "Per-exploration spend", note: "3 questions", who: { kind: "agent", role: "explorer", roleLabel: "Explorer" }, live: true, updatedAt: minutesAgo(31), activity: "answering", draftReady: false };

const motion: InMotionModel = { rows: [live, thinking, waiting, blocked, draft], total: 11, totals: { mission: 7, exploration: 4 } };

function render(model: InMotionModel = motion, initialFilter?: InMotionFilter, nextAction: string | null = "The Product Owner will pick up #180.") {
  return renderToStaticMarkup(<InMotion motion={model} slug="kairen" now={NOW} nextAction={nextAction ?? undefined} initialFilter={initialFilter} />);
}

const rowsOf = (html: string) => html.match(/<tr [^>]*data-kind="[a-z]+"/g) ?? [];

test("each row shows its M #N or E #N marker, linking missions and explorations", () => {
  const html = render();
  for (const marker of ["M #177", "E #44", "M #176", "M #178", "E #42"]) assert.ok(html.includes(marker), marker);
  assert.ok(html.includes('href="/projects/kairen/missions/177"'));
  assert.ok(html.includes('href="/projects/kairen/explore/44"'));
  assert.equal(rowsOf(html).length, 5);
});

test("the All / Missions / Explorations control filters the rows client-side", () => {
  assert.deepEqual(filterInMotion(motion.rows, "all").map((row) => row.marker), ["M #177", "E #44", "M #176", "M #178", "E #42"]);
  assert.deepEqual(filterInMotion(motion.rows, "mission").map((row) => row.marker), ["M #177", "M #176", "M #178"]);
  assert.deepEqual(filterInMotion(motion.rows, "exploration").map((row) => row.marker), ["E #44", "E #42"]);

  const all = render();
  assert.match(all, /aria-pressed="true"[^>]*>All<span[^>]*>5<\/span>/);
  assert.match(all, /aria-pressed="false"[^>]*>Missions<span[^>]*>3<\/span>/);
  assert.match(all, /aria-pressed="false"[^>]*>Explorations<span[^>]*>2<\/span>/);

  const missions = render(motion, "mission");
  assert.match(missions, /aria-pressed="true"[^>]*>Missions/);
  assert.ok(rowsOf(missions).every((row) => row.includes('data-kind="mission"')));
  assert.equal(rowsOf(missions).length, 3);
  assert.ok(missions.includes("3 of 7 shown"), "the footer counts the kind shown");

  const explorations = render(motion, "exploration");
  assert.equal(rowsOf(explorations).length, 2);
  assert.ok(!explorations.includes("M #177"));
});

test("mission rows show the role, its provider and model, a live stage with a WorkingDot and plan, and spend; explorations show badges and no spend", () => {
  const html = render(motion, "mission");
  assert.ok(html.includes(encodeURIComponent("/agents/developer.webp")), "the role avatar");
  assert.ok(html.includes("Developer") && html.includes("Claude Code · claude-opus-5-5"));
  assert.ok(html.includes("animate-pulse-dot"), "a WorkingDot for the live run");
  assert.ok(html.includes("In development"));
  assert.ok(html.includes("62%"));
  assert.ok(html.includes("$3.84"));

  const notLive = render({ rows: [waiting], total: 1, totals: { mission: 1, exploration: 0 } });
  assert.ok(!notLive.includes("animate-pulse-dot"), "no dot without a live run");
  assert.ok(!notLive.includes('data-testid="plan-percent"'));

  const explorations = render(motion, "exploration");
  assert.ok(explorations.includes("Thinking…"), "the activity badge");
  assert.ok(explorations.includes("Draft ready"), "the next-action badge");
  assert.ok(explorations.includes(encodeURIComponent("/agents/explorer.webp")));
  assert.equal(explorations.match(/>—</g)?.length, 2, "an em dash for each exploration's spend");
});

test("the Spend cell shows the mission's cost, $0 before any call, and — for every exploration", () => {
  const spendCells = (html: string) => [...html.matchAll(/<td class="[^"]*text-right tabular-nums[^"]*">([^<]*)<\/td>/g)].map((match) => match[1]);
  assert.deepEqual(spendCells(render(motion)), ["$3.84", "—", "$3.84", "$0", "—"]);
});

test("waiting and blocked rows carry the warning and danger states, and a draft-ready exploration offers one Review draft link", () => {
  const html = render();
  assert.match(html, /data-attention="waiting" class="[^"]*bg-warning-soft/);
  assert.match(html, /data-attention="blocked" class="[^"]*bg-danger-soft/);
  assert.ok(html.includes("Waiting for you") && html.includes("Blocked"));
  assert.equal(html.match(/>Review draft</g)?.length, 1);
  assert.match(html, /href="\/projects\/kairen\/explore\/42"[^>]*>Review draft</);
});

test("the footer shows the next autonomous action and the shown/total count linking to Workflows", () => {
  const html = render();
  assert.ok(html.includes("Next autonomous action"));
  assert.ok(html.includes("The Product Owner will pick up #180."));
  assert.match(html, /href="\/workflows\?project=kairen"[^>]*>5 of 11 shown · View all in Workflows/);
  assert.ok(html.includes("bg-success-soft"));
  assert.ok(!render(motion, undefined, null).includes("Next autonomous action"), "nothing when no agent has a next action");
});

test("with no active work a short line replaces the table", () => {
  const html = render({ rows: [], total: 0, totals: { mission: 0, exploration: 0 } });
  assert.ok(html.includes("No mission or exploration is in motion."));
  assert.ok(!html.includes("<table"));
});

test("below lg the Who and Spend columns are hidden and the table never scrolls sideways", () => {
  const html = render();
  assert.match(html, /<th scope="col" class="hidden lg:table-cell[^"]*">Who<\/th>/);
  assert.match(html, /<th scope="col" class="hidden lg:table-cell[^"]*">Spend<\/th>/);
  const cells = html.match(/<td class="hidden lg:table-cell/g) ?? [];
  assert.equal(cells.length, 2 * motion.rows.length, "both cells of every row");
  for (const visible of ["Type", "Work item", "Status"]) assert.match(html, new RegExp(`<th scope="col" class="(?![^"]*hidden)[^"]*">${visible}</th>`));
  assert.ok(!html.includes("overflow-x-auto") && !/min-w-\[/.test(html), "no minimum width and no sideways scroll");
});

test("the card, its header and the table are the shared Card, CardHeader and Table, and mission states use the shared status tones (Mission #354)", () => {
  const html = render();
  assert.match(html, /^<section aria-labelledby="in-motion-title" class="card-premium [^"]*shadow-card/, "the shared Card");
  assert.match(html, /<h2 id="in-motion-title"[^>]*>.*In motion<\/h2>/, "the CardHeader names the card");
  assert.match(html, /<table aria-label="In motion" class="[^"]*\[&amp;_th\]:uppercase/, "the shared Table look");
  assert.match(html, /data-tone="in_progress"[^>]*><span[^>]*aria-hidden="true"><\/span>In development</, "a live mission is In progress");
  assert.match(html, /data-tone="warning"[^>]*><span[^>]*aria-hidden="true"><\/span>Waiting for you</, "waiting is the warning tone");
  assert.match(html, /data-tone="failed"[^>]*><span[^>]*aria-hidden="true"><\/span>Blocked</, "blocked is the failed tone");
  assert.match(html, /role="progressbar" aria-label="Plan 62% done"/, "the plan is the shared ProgressBar");
  const classes = [...html.matchAll(/class="([^"]*)"/g)].map((match) => match[1]).join(" ");
  assert.ok(!/#[0-9a-f]{3,6}\b|rgb\(|hsl\(|text-white|-(slate|gray|blue|red|green|amber|violet)-\d/i.test(classes), "only theme tokens");
});

test("the empty card keeps its copy inside the shared EmptyState", () => {
  const html = render({ rows: [], total: 0, totals: { mission: 0, exploration: 0 } });
  assert.match(html, /<div class="px-5 py-8 text-center"><p[^>]*>No mission or exploration is in motion\.<\/p>/);
});

test("below sm the Updated time moves under the work item, so the title keeps the room for whole words (Mission #241)", () => {
  const html = render();
  assert.match(html, /<th scope="col" class="hidden sm:table-cell[^"]*">Updated<\/th>/);
  assert.equal((html.match(/<td class="hidden sm:table-cell/g) ?? []).length, motion.rows.length, "the Updated cell of every row is sm-up");
  const narrow = html.match(/<time[^>]*data-narrow-updated="true"[^>]*class="[^"]*sm:hidden[^"]*"/g) ?? [];
  assert.equal(narrow.length, motion.rows.length, "every row shows its time under the title below sm");
});

test("with modern-light-tech off, the Overview shows the In motion card it had before, with the same rows and links (Mission #354)", () => {
  const html = renderToStaticMarkup(<LegacyInMotion motion={motion} slug="kairen" now={NOW} nextAction="The Product Owner will pick up #180." />);
  assert.match(html, /^<section aria-labelledby="in-motion-title" class="rounded-2xl border border-surface-border bg-surface">/);
  assert.ok(!html.includes("card-premium") && !html.includes("data-tone="), "no shared Card or tone badges");
  for (const row of motion.rows) assert.ok(html.includes(row.title), row.title);
  assert.ok(html.includes('href="/projects/kairen/missions/177"') && html.includes('href="/projects/kairen/explore/42"') && html.includes("Review draft"));
  assert.ok(html.includes("5 of 11 shown · View all in Workflows"));
});

test("the modern-light-tech flag is registered, and the Overview picks In motion by it (Mission #354)", () => {
  // Registered off by Mission #354; a release activates it, so either state is valid here.
  const { enabled } = JSON.parse(readFileSync(path.join(process.cwd(), "feature-flags/modern-light-tech.json"), "utf8"));
  assert.equal(typeof enabled, "boolean");
  assert.equal(modernLightTechEnabled({}), enabled);
  assert.equal(modernLightTechEnabled({ FEATURE_FLAG_MODERN_LIGHT_TECH: "true" }), true);
  const page = readFileSync(path.join(process.cwd(), "src/app/(app)/projects/[slug]/page.tsx"), "utf8");
  assert.ok(page.includes("const modern = modernLightTechEnabled();") && page.includes("modern ? InMotion : LegacyInMotion"));
  assert.ok(page.includes("modern={modern} />") && page.includes("<SinceLastVisit changes={changes} now={now} modern={modern} />"));
});

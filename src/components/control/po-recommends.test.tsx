import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { BacklogItem, BacklogJob } from "@/lib/control-plane/domain/types";
import { backlogAnalysisState } from "@/lib/control-plane/backlog";
import { PoRecommends } from "./po-recommends";

const NOW = Date.parse("2026-10-04T12:00:00.000Z");

function item(overrides: Partial<BacklogItem> & { id: string }): BacklogItem {
  return {
    projectId: "project-1",
    title: `Title ${overrides.id}`,
    summary: `Summary ${overrides.id}`,
    size: "small",
    files: [],
    estimatedCostUsd: 2.4,
    defaultEstimate: false,
    status: "active",
    createdAt: "2026-09-30T10:00:00.000Z",
    updatedAt: "2026-09-30T10:00:00.000Z",
    ...overrides,
  };
}

const job = (status: BacklogJob["status"], updatedAt = "2026-10-04T10:00:00.000Z"): BacklogJob => ({
  id: `job-${status}`,
  projectId: "project-1",
  status,
  attempts: 1,
  dueAt: updatedAt,
  createdAt: updatedAt,
  updatedAt,
});

/** `jobs` oldest first, as the store lists them; the card reads them through the service's one state. */
const render = (items: BacklogItem[], jobs: BacklogJob[] = []) =>
  renderToStaticMarkup(
    <PoRecommends
      slug="kairen"
      items={items}
      analysis={backlogAnalysisState(jobs)}
      now={NOW}
      refresh={<button>↻ Refresh</button>}
      actions={(entry) => <button>{`Create mission ${entry.id}`}</button>}
    />,
  );

test("the card lists at most five active items by ROI with rank, title and value rationale", () => {
  const items = [
    item({ id: "none" }),
    ...[1, 2, 3, 4, 5].map((roi) => item({ id: `r${roi}`, roi, monthlyValueUsd: roi * 10, valueRationale: `Why r${roi}` })),
    item({ id: "launched", status: "launched", roi: 99, monthlyValueUsd: 99 }),
  ];
  const html = render(items, [job("done")]);
  assert.equal(html.split('data-testid="po-recommendation"').length - 1, 5);
  const order = ["Title r5", "Title r4", "Title r3", "Title r2", "Title r1"].map((title) => html.indexOf(title));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.ok(order.every((index) => index >= 0));
  assert.ok(!html.includes("Title none") && !html.includes("Title launched"));
  assert.ok(html.includes("Why r5"));
  assert.ok(html.includes("Create mission r5"));
  assert.ok(html.includes('href="/projects/kairen/backlog"') && html.includes("View backlog"));
});

test("each row shows the value, size and cost, the default estimate when set, and up to three file chips", () => {
  const html = render(
    [item({ id: "a", roi: 50, monthlyValueUsd: 120, valueRationale: "Owners cannot judge spend", defaultEstimate: true, files: ["src/lib/overview.ts", "src/lib/usage.ts", "src/a.ts", "src/b.ts"] })],
    [job("done")],
  );
  for (const text of ["≈ $120/month", "Small · $2.40", "Default estimate", "Grounded in", "overview.ts", "usage.ts", "a.ts"]) assert.ok(html.includes(text), text);
  assert.ok(!html.includes("b.ts"));
  assert.ok(!html.includes("Business Coach was unavailable"));
});

test("an item without a value shows the no-value warning instead of the value chip, and no default-estimate chip when not a default", () => {
  const html = render([item({ id: "a" })], [job("done")]);
  assert.ok(html.includes("No value estimate: the Business Coach was unavailable"));
  assert.ok(!html.includes("/month"));
  assert.ok(!html.includes("Default estimate"));
  assert.ok(!html.includes("Grounded in"));
  assert.ok(html.includes("Summary a"));
});

test("the header shows 'Updated' from the last finished job, the Refresh note and button", () => {
  const html = render([item({ id: "a", roi: 1, monthlyValueUsd: 5 })], [job("done")]);
  assert.ok(html.includes("Updated 2 h ago"));
  assert.ok(html.includes("Refresh runs the Product Owner and the Business Coach"));
  assert.ok(html.includes("↻ Refresh"));
  assert.ok(!html.includes("Analysis in progress"));
});

test("while the job runs the header shows 'Analysis in progress…' instead of 'Updated'", () => {
  const html = render([item({ id: "a", roi: 1, monthlyValueUsd: 5 })], [job("done"), job("pending", "2026-10-04T11:59:00.000Z")]);
  assert.ok(html.includes("Analysis in progress…"));
  assert.ok(!html.includes("Updated"));
});

test("a pending job after a failed one shows 'Analysis in progress…', then 'Updated' at the new job's end", () => {
  const items = [item({ id: "a", roi: 1, monthlyValueUsd: 5 })];
  const failed = job("failed", "2026-10-03T12:00:00.000Z");
  const pending = { ...job("pending", "2026-10-04T11:50:00.000Z"), id: "job-new" };
  const during = render(items, [failed, pending]);
  assert.ok(during.includes("Analysis in progress…"));
  assert.ok(!during.includes("failed") && !during.includes("Updated"));
  const after = render(items, [failed, { ...pending, status: "done", updatedAt: "2026-10-04T11:55:00.000Z" }]);
  assert.ok(after.includes("Updated 5 min ago"), after);
  assert.ok(!after.includes("Analysis in progress") && !after.includes("Last analysis failed"));
});

test("a failed latest job shows 'Last analysis failed' with its time", () => {
  const html = render([item({ id: "a", roi: 1, monthlyValueUsd: 5 })], [job("done", "2026-10-01T12:00:00.000Z"), job("failed")]);
  assert.ok(html.includes("Last analysis failed 2 h ago"));
});

test("an empty or never-analysed backlog shows a short empty line with Refresh", () => {
  const never = render([]);
  const empty = render([item({ id: "gone", status: "obsolete" })], [job("done")]);
  for (const html of [never, empty]) {
    // One line: the text and Refresh, with no title, header note, list or footer.
    assert.equal(html.split("<p").length - 1, 1, html);
    assert.ok(html.includes("No recommendations yet."));
    assert.ok(!html.includes("No Product Owner recommendations"));
    assert.ok(html.includes("↻ Refresh"));
    for (const absent of ["<h2", "Updated", "Refresh runs the Product Owner", "<li", "View backlog"]) assert.ok(!html.includes(absent), absent);
  }
  const analysing = render([], [job("pending")]);
  assert.equal(analysing.split("<p").length - 1, 1);
  assert.ok(analysing.includes("Analysis in progress…"));
  assert.ok(!analysing.includes("No recommendations yet.") && !analysing.includes("<h2"));
});

test("an audit finding leads the card with its priority pill, and is not flagged for having no value", () => {
  const audit = { role: "ciso" as const, auditId: "a", priority: "P1" as const, severity: "high" as const, confidence: "high" as const, area: "", reference: "", recommendation: "", acceptanceCriteria: [] };
  const html = render([item({ id: "valued", roi: 9, monthlyValueUsd: 50 }), item({ id: "finding", audit })]);
  assert.ok(html.includes("P1 · Security"));
  assert.ok(html.indexOf("finding") < html.indexOf("valued"), "the P1 finding comes first");
  assert.ok(!html.includes("No value estimate"));
});

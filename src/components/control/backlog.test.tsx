import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { BacklogItem, BacklogJob } from "@/lib/control-plane/domain/types";
import { BacklogPanel, PriorityPill, rankBacklogItems } from "./backlog";
import { BacklogPrioritySelect } from "./backlog-priority";
import { BACKLOG_PANEL_ACTION_LABELS, BacklogItemActions, OVERVIEW_ACTION_LABELS, type BacklogItemActionLabels, type BacklogItemTargets } from "./backlog-item-actions";
import {
  EFFORT_HIGH_ABOVE_USD,
  EFFORT_LOW_BELOW_USD,
  IMPACT_HIGH_ABOVE_USD,
  IMPACT_MEDIUM_ABOVE_USD,
  backlogCategory,
  backlogEffort,
  backlogImpact,
  categoryCounts,
  sortBacklogItems,
  visibleBacklogItems,
} from "./backlog-view";

function item(overrides: Partial<BacklogItem> & { id: string }): BacklogItem {
  return {
    projectId: "project-1",
    title: `Title ${overrides.id}`,
    summary: `Summary ${overrides.id}`,
    size: "M",
    files: [],
    estimatedCostUsd: 4,
    defaultEstimate: false,
    status: "active",
    createdAt: "2026-09-30T10:00:00.000Z",
    updatedAt: "2026-09-30T10:00:00.000Z",
    ...overrides,
  };
}

const job = (status: BacklogJob["status"], lastError?: string): BacklogJob => ({
  id: "job-1",
  projectId: "project-1",
  status,
  attempts: 1,
  dueAt: "2026-09-30T10:05:00.000Z",
  ...(lastError ? { lastError } : {}),
  createdAt: "2026-09-30T10:00:00.000Z",
  updatedAt: "2026-09-30T10:00:00.000Z",
});

const AUDIT = { role: "ciso" as const, priority: "P2" as const, auditId: "audit-1", severity: "high" as const, confidence: "confirmed" as const, area: "Payments", reference: "A08:2025, CWE-345", recommendation: "Check the Stripe-Signature header.", acceptanceCriteria: ["An unsigned request returns 400.", "A signed request is accepted."] };

type PanelProps = Parameters<typeof BacklogPanel>[0];

const render = (items: BacklogItem[], backlogJob?: BacklogJob, extra: Partial<PanelProps> = {}) =>
  renderToStaticMarkup(
    <BacklogPanel
      slug="kairen"
      items={items}
      job={backlogJob}
      launch={<button>Start the analysis</button>}
      actions={(entry) => ({ launch: <button>{`Create mission ${entry.id}`}</button>, explore: <button>{`Open an exploration ${entry.id}`}</button>, priority: <select aria-label={`Priority ${entry.id}`} /> })}
      now={Date.parse("2026-10-02T10:00:00.000Z")}
      {...extra}
    />,
  );

/** The list's rows, in order, and the detail panel. */
function parts(html: string) {
  const [list, panel = ""] = html.split('data-testid="backlog-detail"');
  return { rows: list.split('data-testid="backlog-item"').slice(1), panel };
}

const titles = (html: string) => parts(html).rows.map((row) => row.match(/>(Title [^<]+)</)?.[1]);

// One idea per category, plus one that left the queue.
const MIXED = [
  item({ id: "po", roi: 2, monthlyValueUsd: 20 }),
  item({ id: "infra", title: "Title infra", summary: "Cache the deploy pipeline", roi: 1, monthlyValueUsd: 8 }),
  item({ id: "ciso", priority: "P1", audit: { ...AUDIT, priority: "P1" } }),
  item({ id: "dpo", priority: "P2", audit: { ...AUDIT, role: "dpo", priority: "P2" } }),
  item({ id: "po2", roi: 3, monthlyValueUsd: 30 }),
  item({ id: "gone", status: "explored", exploration: { id: "x1", number: 4 } }),
];

test("before any analysis the page shows the empty state and the start button", () => {
  const html = render([]);
  assert.ok(html.includes("No analysis yet"));
  assert.ok(html.includes("Start the analysis"));
  assert.ok(!html.includes("in progress"));
  assert.ok(!html.includes('data-testid="backlog-detail"'), "no panel without an item");
});

test("a pending job shows the in-progress state, a failed one its message", () => {
  assert.ok(render([], job("pending")).includes("Analysis in progress"));
  const failed = render([], job("failed", "The Product Owner is unavailable"));
  assert.ok(failed.includes("The last analysis failed: The Product Owner is unavailable"));
  assert.ok(!failed.includes("Analysis in progress"));
  assert.ok(render([item({ id: "gone", status: "obsolete" })], job("done")).includes("No active items"));
});

test("the header is 'AI recommendations' with its description and the analysis button", () => {
  const html = render([], job("pending"));
  assert.match(html, /<h1[^>]*>AI recommendations<\/h1>/);
  assert.ok(html.includes("Ideas and improvements proposed by your specialized agents. Review, prioritize and launch the ones that create the most value."));
  assert.ok(html.includes("Start the analysis"));
  assert.match(html, /role="status"[^>]*bg-accent-soft/);
});

test("the category comes from the proposer's role, and Infrastructure from the item", () => {
  assert.equal(backlogCategory(item({ id: "a" })), "product");
  assert.equal(backlogCategory(item({ id: "b", audit: AUDIT })), "security");
  assert.equal(backlogCategory(item({ id: "c", audit: { ...AUDIT, role: "dpo" } })), "privacy");
  assert.equal(backlogCategory(item({ id: "d", title: "Move the database to Neon" })), "infrastructure");
  assert.equal(backlogCategory(item({ id: "e", files: [".github/workflows/ci.yml"] })), "infrastructure");
  assert.equal(backlogCategory(item({ id: "f", title: "Faster deploys", audit: AUDIT })), "security", "the auditor's role wins");
});

test("the tabs show each category's count of active items, and 'All ideas' is their sum", () => {
  const html = render(MIXED, job("done"));
  const counts = Object.fromEntries([...html.matchAll(/data-tab="(\w+)"[^>]*>([^<]+)<span data-count="true"[^>]*>(\d+)<\/span>/g)].map((match) => [match[2], Number(match[3])]));
  assert.deepEqual(counts, { "All ideas": 5, Product: 2, Security: 1, Privacy: 1, Infrastructure: 1 });
  assert.deepEqual(categoryCounts(MIXED.filter((entry) => entry.status === "active")), { all: 5, product: 2, security: 1, privacy: 1, infrastructure: 1 });
  assert.match(html, /aria-selected="true" data-tab="all"/);
});

test("selecting a tab lists only that category's active items", () => {
  assert.deepEqual(titles(render(MIXED, job("done"), { initialTab: "security" })), ["Title ciso"]);
  assert.deepEqual(titles(render(MIXED, job("done"), { initialTab: "product" })), ["Title po2", "Title po"]);
  assert.deepEqual(titles(render(MIXED, job("done"), { initialTab: "infrastructure" })), ["Title infra"]);
  assert.deepEqual(titles(render(MIXED, job("done"), { initialTab: "privacy" })), ["Title dpo"]);
  const all = titles(render(MIXED, job("done")));
  assert.equal(all.length, 5);
  assert.ok(!all.includes("Title gone"), "an explored item is not active");
});

test("'Sort by priority' puts P0 then P1 first and the rest by ROI; 'newest' by creation date; 'ROI' by ROI alone", () => {
  const items = [
    item({ id: "old-roi", roi: 9, createdAt: "2026-09-01T00:00:00.000Z" }),
    item({ id: "p1", priority: "P1", roi: 1, createdAt: "2026-09-02T00:00:00.000Z" }),
    item({ id: "new", roi: 2, createdAt: "2026-09-29T00:00:00.000Z" }),
    item({ id: "p0", priority: "P0", createdAt: "2026-09-03T00:00:00.000Z" }),
    item({ id: "none", createdAt: "2026-09-04T00:00:00.000Z" }),
  ];
  const ids = (sorted: BacklogItem[]) => sorted.map((entry) => entry.id);
  assert.deepEqual(ids(sortBacklogItems(items, "priority")), ["p0", "p1", "old-roi", "new", "none"]);
  assert.deepEqual(ids(sortBacklogItems(items, "priority")), ids(rankBacklogItems(items)));
  assert.deepEqual(ids(sortBacklogItems(items, "newest")), ["new", "none", "p0", "p1", "old-roi"]);
  assert.deepEqual(ids(sortBacklogItems(items, "roi")), ["old-roi", "new", "p1", "p0", "none"]);
  assert.deepEqual(titles(render(items, job("done"))), ["Title p0", "Title p1", "Title old-roi", "Title new", "Title none"]);
  const newest = render(items, job("done"), { initialSort: "newest" });
  assert.deepEqual(titles(newest), ["Title new", "Title none", "Title p0", "Title p1", "Title old-roi"]);
  assert.match(newest, /<select aria-label="Sort"[^>]*>.*<option value="priority">Sort by priority<\/option><option value="newest" selected="">Sort by newest<\/option><option value="roi">Sort by ROI<\/option>/);
});

test("choosing a status lists only the items with that status", () => {
  const items = [item({ id: "a" }), item({ id: "o", status: "obsolete" }), item({ id: "e", status: "explored", exploration: { id: "x1", number: 4 } }), item({ id: "l", status: "launched", mission: { id: "m1", number: 12 } })];
  assert.deepEqual(titles(render(items, job("done"))), ["Title a"]);
  assert.deepEqual(titles(render(items, job("done"), { initialStatus: "explored" })), ["Title e"]);
  assert.deepEqual(titles(render(items, job("done"), { initialStatus: "obsolete" })), ["Title o"]);
  const launched = render(items, job("done"), { initialStatus: "launched" });
  assert.deepEqual(titles(launched), ["Title l"]);
  assert.equal(titles(render(items, job("done"), { initialStatus: "all" })).length, 4);
  assert.deepEqual(
    visibleBacklogItems(items, { tab: "all", sort: "priority", status: "explored" }).map((entry) => entry.id),
    ["e"],
  );
  // An item that left the queue links to what took it up, and offers neither action.
  const { panel } = parts(launched);
  assert.ok(panel.includes('href="/projects/kairen/missions/12"'));
  assert.ok(!panel.includes("Create mission") && !panel.includes("Keep in backlog"));
  for (const label of ["All statuses", "Active", "Explored", "Launched", "Obsolete"]) assert.ok(launched.includes(`>${label}</option>`), label);
});

test("Impact and Effort come from the value and the cost, at the documented thresholds", () => {
  assert.deepEqual([IMPACT_HIGH_ABOVE_USD, IMPACT_MEDIUM_ABOVE_USD, EFFORT_LOW_BELOW_USD, EFFORT_HIGH_ABOVE_USD], [500, 100, 5, 12]);
  const impact = (monthlyValueUsd: number) => backlogImpact({ monthlyValueUsd });
  assert.deepEqual([impact(900), impact(500.01), impact(500), impact(100.01), impact(100), impact(0)], ["high", "high", "medium", "medium", "low", "low"]);
  const effort = (estimatedCostUsd: number) => backlogEffort({ estimatedCostUsd });
  assert.deepEqual([effort(2), effort(4.99), effort(5), effort(12), effort(12.01), effort(15)], ["low", "low", "medium", "medium", "high", "high"]);
  // Without a value, Impact follows the priority.
  assert.deepEqual([backlogImpact({ priority: "P0" }), backlogImpact({ priority: "P2" }), backlogImpact({})], ["high", "medium", "low"]);
  const readme = readFileSync(path.join(process.cwd(), "design/README.md"), "utf8");
  for (const text of ["above $500/month", "above $100/month", "below $5", "above $12"]) assert.ok(readme.includes(text), text);
});

test("each row shows the portrait, title, chips, priority, Impact and Effort bars, age and a chevron", () => {
  const html = render([item({ id: "win", monthlyValueUsd: 900, roi: 225, estimatedCostUsd: 4 }), item({ id: "finding", priority: "P1", audit: { ...AUDIT, priority: "P1" }, estimatedCostUsd: 15 })], job("done"));
  const [finding, win] = parts(html).rows;
  for (const text of ["Title win", ">PO<", ">Product<", "High impact", "Low effort", "2 d ago"]) assert.ok(win.includes(text), text);
  assert.match(win, /aria-label="Impact: High" data-level="high"/);
  assert.match(win, /aria-label="Effort: Low" data-level="low"/);
  assert.equal(win.split('data-filled="true"').length - 1, 3 + 1, "three filled segments for High, one for Low");
  assert.equal(win.split("rounded-full bg-surface-border-strong").length - 1, 2, "Low leaves two segments empty");
  assert.match(win, /src="\/_next\/image\?url=%2Fagents%2Fproduct-owner\.webp/, "the Product Owner's portrait");
  assert.ok(win.includes('d="m6 3.5 4.5 4.5L6 12.5"'), "the chevron");
  for (const text of ["Title finding", ">CISO<", ">Security<", "P1 · High", "High impact", "High effort"]) assert.ok(finding.includes(text), text);
  assert.match(finding, /src="\/_next\/image\?url=%2Fagents%2Fciso\.webp/, "the CISO's portrait");
});

test("a row leaves the summary out; the panel of the selected item still shows it", () => {
  const items = [item({ id: "a", roi: 5 }), item({ id: "b", roi: 1 })];
  const { rows, panel } = parts(render(items, job("done"), { initialSelectedId: "b" }));
  assert.equal(rows.length, 2);
  for (const row of rows) assert.ok(!row.includes("Summary a") && !row.includes("Summary b"), "no summary in the row");
  assert.ok(panel.includes("Summary b"), "the panel shows the selected item's summary");
});

test("the first row is selected by default; the chosen row is highlighted and fills the panel", () => {
  const items = [item({ id: "a", roi: 5, monthlyValueUsd: 20 }), item({ id: "finding", title: "Verify webhook signatures", audit: AUDIT, priority: "P2", createdAt: "2026-10-01T10:00:00.000Z" })];
  const first = parts(render(items, job("done")));
  assert.match(first.rows[0], /aria-pressed="true"[^>]*border-accent bg-accent-soft/);
  assert.ok(first.panel.includes("Title a"));

  const { rows, panel } = parts(render(items, job("done"), { initialSelectedId: "finding" }));
  const selected = rows.find((row) => row.includes("Verify webhook signatures"))!;
  const other = rows.find((row) => row.includes("Title a"))!;
  assert.match(selected, /data-selected="true"/);
  assert.match(selected, /aria-pressed="true"[^>]*border-accent bg-accent-soft/);
  assert.match(other, /aria-pressed="false"[^>]*border-surface-border bg-surface/);
  for (const text of ["Verify webhook signatures", "Summary finding", ">CISO<", ">Security<", "1 d ago", "Why this matters", "Check the Stripe-Signature header.", ">Impact<", ">Effort<", ">Priority<", "P2 · Medium", "Acceptance criteria", "An unsigned request returns 400.", "A signed request is accepted."]) assert.ok(panel.includes(text), text);
  assert.match(panel, /<h2[^>]*>Verify webhook signatures<\/h2>/);
  assert.ok(!panel.includes("Title a"));
});

test("the panel's Overview, Details and Analysis tabs each show different content", () => {
  const items = [item({ id: "a", roi: 5, monthlyValueUsd: 20, valueRationale: "Saves an hour a week", files: ["src/app/page.tsx"] })];
  const tab = (initialPanelTab: "overview" | "details" | "analysis") => {
    const { panel } = parts(render(items, job("done"), { initialPanelTab }));
    assert.match(panel, new RegExp(`role="tab" aria-selected="true"[^>]*>${initialPanelTab[0].toUpperCase()}${initialPanelTab.slice(1)}<`));
    return panel.slice(panel.indexOf('role="tabpanel"'), panel.lastIndexOf("Keep in backlog"));
  };
  const overview = tab("overview");
  const details = tab("details");
  const analysis = tab("analysis");
  assert.ok(overview.includes("Why this matters") && overview.includes("Saves an hour a week") && overview.includes("Acceptance criteria"));
  assert.ok(details.includes("src/app/page.tsx") && details.includes("Estimated cost") && details.includes("Open an exploration a") && details.includes('aria-label="Priority a"'));
  assert.ok(analysis.includes("ROI rank") && analysis.includes("#1") && analysis.includes("5×") && analysis.includes("≈ $20.00/month") && analysis.includes("High above $500.00"));
  assert.ok(!details.includes("Why this matters") && !analysis.includes("Why this matters") && !overview.includes("ROI rank") && !analysis.includes("src/app/page.tsx"));
  assert.notEqual(overview, details);
  assert.notEqual(details, analysis);
});

test("'Create mission' and 'Keep in backlog' sit in the panel only, never in the rows", () => {
  const html = render([item({ id: "a", roi: 2 }), item({ id: "b", roi: 1 })], job("done"));
  const { rows, panel } = parts(html);
  for (const row of rows) for (const text of ["Create mission", "Keep in backlog", "Open an exploration", "Priority"]) assert.ok(!row.includes(text), text);
  assert.ok(panel.includes("Create mission a") && panel.includes("Keep in backlog"));
  assert.ok(!panel.includes("Create mission b"), "only the selected item's actions");
  assert.ok(panel.indexOf("Create mission a") < panel.indexOf("Keep in backlog"), "the primary action first");
  assert.match(panel, /<button type="button" class="[^"]*border-surface-border-strong bg-surface[^"]*">Keep in backlog<\/button>/, "a secondary button that calls no action");
});

test("below md the panel stacks under the list in one column; from md it sits at the right", () => {
  const html = render([item({ id: "a" })], job("done"));
  const board = html.match(/<div data-testid="backlog-board" class="([^"]*)"/)?.[1] ?? "";
  assert.ok(board.split(" ").includes("grid-cols-1"), "one column by default");
  assert.ok(board.includes("md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]"));
  assert.ok(html.indexOf('data-testid="backlog-item"') < html.indexOf('data-testid="backlog-detail"'), "the panel comes after the list");
  assert.match(html, /<aside data-testid="backlog-detail"[^>]*class="min-w-0 /);
  assert.match(html, /role="tablist" aria-label="Categories" class="flex flex-wrap/, "the tabs wrap rather than scroll");
  assert.ok(!/overflow-x-(auto|scroll)|min-w-\[|w-\[\d/.test(html), "nothing forces a horizontal scroll");
});

test("the Backlog page no longer renders an Audits card or its launch buttons", () => {
  const html = render(MIXED, job("done"));
  for (const text of ["Audits", "Run the audit", "Audit again", "Security audit", "Legal audit"]) assert.ok(!html.includes(text), text);
  const page = readFileSync(path.join(process.cwd(), "src/app/(app)/projects/[slug]/backlog/page.tsx"), "utf8");
  assert.ok(!/runAuditAction|auditLaunch|auditors/.test(page));
});

test("the backlog components hardcode no color", () => {
  const files = ["backlog.tsx", "backlog-board.tsx", "backlog-view.ts", "backlog-actions.tsx", "backlog-item-actions.tsx", "backlog-priority.tsx"].map((file) => readFileSync(path.join(process.cwd(), "src/components/control", file), "utf8"));
  for (const source of files) assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|oklch\(|\[(?:color:)?#/.test(source));
});

test("the page wires the analysis, the panel's launch on the rows' former target, and the priority select", () => {
  const page = readFileSync(path.join(process.cwd(), "src/app/(app)/projects/[slug]/backlog/page.tsx"), "utf8");
  const actions = readFileSync(path.join(process.cwd(), "src/components/control/backlog-actions.tsx"), "utf8");
  assert.ok(page.includes("startBacklogAnalysisAction"));
  assert.ok(page.includes("...backlogPanelItemActions(project.slug, item.id)"));
  assert.ok(page.includes("setBacklogItemPriorityAction.bind(null, project.slug, item.id)"));
  assert.ok(actions.includes("exploreBacklogItemAction.bind(null, slug, itemId)") && actions.includes("launchBacklogItemAction.bind(null, slug, itemId)"));
  assert.ok(actions.includes('launch: <ActionButton action={targets.launch} label={labels.launch.label} pendingLabel={labels.launch.pending} variant="primary" size="sm" />'));
  assert.ok(page.includes('disabled={job?.status === "pending"}'));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(|placeholder=/.test(page + actions));
});

test("the Overview's Product Owner recommends card reuses the item actions and refreshes through refreshBacklogAction", () => {
  const overview = readFileSync(path.join(process.cwd(), "src/app/(app)/projects/[slug]/page.tsx"), "utf8");
  const actions = readFileSync(path.join(process.cwd(), "src/components/control/backlog-actions.tsx"), "utf8");
  assert.ok(overview.includes("<OverviewItemActions slug={slug} itemId={item.id} />"));
  assert.ok(overview.includes("refreshBacklogAction.bind(null, slug)"));
  assert.ok(overview.indexOf("<InMotion") < overview.indexOf("<PoRecommends"));
  // The two actions are bound once, for the Overview's card and the Backlog panel alike.
  assert.equal(actions.match(/exploreBacklogItemAction\.bind/g)?.length, 1);
  assert.equal(actions.match(/launchBacklogItemAction\.bind/g)?.length, 1);
  assert.equal(actions.match(/backlogItemTargets\(slug, itemId\)/g)?.length, 2);
  assert.ok(!/AutoRefresh|BacklogAnalysisWatch|awaitBacklogAnalysis/.test(overview));
  assert.ok(overview.includes("analysis={backlog.analysis}"));
  const card = readFileSync(path.join(process.cwd(), "src/components/control/po-recommends.tsx"), "utf8");
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/.test(card + overview));
});

test("the Overview's two actions render in order on the shared targets; the panel labels its launch 'Create mission'", () => {
  const targets: BacklogItemTargets = { explore: async () => ({ ok: true }), launch: async () => ({ ok: true }) };
  const buttons = (labels: BacklogItemActionLabels) =>
    (BacklogItemActions({ targets, labels }).props as { children: ReactElement<{ action: unknown; label: string }>[] }).children.map((button) => ({ action: button.props.action, label: button.props.label }));
  const overview = buttons(OVERVIEW_ACTION_LABELS);
  assert.deepEqual(overview.map((button) => button.action), [targets.explore, targets.launch]);
  assert.deepEqual(overview.map((button) => button.label), ["Explore", "Create mission"]);
  assert.deepEqual(BACKLOG_PANEL_ACTION_LABELS, { explore: { label: "Open an exploration", pending: "Opening…" }, launch: { label: "Create mission", pending: "Creating…" } });
});

test("the priority pill shows the priority and, for an audit finding, its source", () => {
  assert.match(renderToStaticMarkup(<PriorityPill item={{ priority: "P1", audit: { ...AUDIT, priority: "P1" } }} />), /data-priority="P1"[^>]*>P1 · Security<\/span>/);
  assert.match(renderToStaticMarkup(<PriorityPill item={{ priority: "P3", audit: { ...AUDIT, role: "dpo", priority: "P3" } }} />), />P3 · Legal</);
  assert.match(renderToStaticMarkup(<PriorityPill item={{ priority: "P2" }} />), /data-priority="P2"[^>]*>P2<\/span>/);
  assert.equal(renderToStaticMarkup(<PriorityPill item={{}} />), "");
});

test("the priority select offers None only for an item that is not an audit finding, and starts on the stored value", () => {
  const plain = renderToStaticMarkup(<BacklogPrioritySelect value="P2" clearable action={async () => ({ ok: true })} />);
  assert.ok(plain.includes('<option value="">None</option>'));
  assert.match(plain, /<option value="P2" selected="">P2 · Planned<\/option>/);
  const finding = renderToStaticMarkup(<BacklogPrioritySelect value="P1" clearable={false} action={async () => ({ ok: true })} />);
  assert.ok(!finding.includes("None"));
  assert.ok(finding.includes("P3 · When there is room"));
});

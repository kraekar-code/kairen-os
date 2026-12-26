import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkflowColumn, WorkflowItem } from "@/lib/control-plane/control-center";
import type { DashboardProject } from "@/lib/control-plane/service";
import { makeProject } from "@/lib/control-plane/testing";
import { projectUsage } from "@/lib/control-plane/usage";
import { summarizeProject } from "@/lib/control-plane/views";
import { AiFactory, DashboardProjectCard, FACTORY_PAGE_SIZE, factoryEntries, factoryPage, FactoryRow, FactoryRowsSkeleton, missionCosts, type FactoryProject } from "./dashboard";
import { ProjectMark } from "./project-mark";
import { projectMarkSrc } from "./project-mark-src";

/** Mission #285: the simplified dashboard, and the project mark on every mission row. */

const NOW = Date.parse("2026-10-14T12:00:00.000Z");
const render = (element: ReactElement) => renderToStaticMarkup(element);

function item(overrides: Partial<WorkflowItem> = {}): WorkflowItem {
  return {
    missionId: "m1",
    number: 272,
    title: "Add pointer cursor on the Veqi dock launcher",
    status: "in_progress",
    priority: "normal",
    mode: "autopilot",
    projectName: "Kairen",
    projectSlug: "kairen",
    role: "developer",
    roleLabel: "Developer",
    working: true,
    updatedAt: "2026-10-14T11:58:00.000Z",
    ...overrides,
  };
}

function columns(items: Partial<Record<string, WorkflowItem[]>>): WorkflowColumn[] {
  return ["inbox", "refining", "ready", "in_progress", "review", "ready_to_merge"].map((id) => ({ id, label: id, items: items[id] ?? [] }));
}

const KAIREN: FactoryProject = { name: "Kairen", slug: "kairen", markSrc: "https://blob.example/kairen-favicon.png" };
const BARE: FactoryProject = { name: "filmLab", slug: "filmlab" };

test("a mission row shows its project's uploaded image to the left of the number and title", () => {
  const html = render(<FactoryRow entry={{ item: item(), stage: 3, stages: 5 }} project={KAIREN} now={NOW} />);
  const image = html.indexOf('src="https://blob.example/kairen-favicon.png"');
  assert.ok(image > 0, "the project's image is the mark");
  assert.ok(image < html.indexOf("#272") && html.indexOf("#272") < html.indexOf("Add pointer cursor"), "mark, then number, then title");
  assert.match(html, /<span [^>]*class="[^"]*overflow-hidden rounded-full[^"]*"><img [^>]*class="h-full w-full object-cover"/);
  assert.match(html, /<a [^>]*href="\/projects\/kairen"[^>]*>[\s\S]*?<span class="sr-only">Kairen<\/span><\/a>/, "the mark opens the project's Overview and names it for screen readers");
  assert.match(html, /<a [^>]*href="\/projects\/kairen\/missions\/272"[^>]*>Add pointer cursor on the Veqi dock launcher<\/a>/, "the title opens the mission");
  assert.match(html, /Kairen · <span[^>]*>2 min ago<\/span> · Developer/, "project, relative time and who moves it");
  assert.match(html, /In progress/);
  assert.match(html, /Autopilot/);
});

test("a mission whose project has no uploaded image shows the placeholder mark, never an empty <img>", () => {
  const html = render(<FactoryRow entry={{ item: item({ projectName: "filmLab", projectSlug: "filmlab" }), stage: 1, stages: 5 }} project={BARE} now={NOW} />);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<span aria-hidden="true" data-project-mark="placeholder" class="[^"]*rounded-full[^"]*bg-surface-alt[^"]*">F<\/span>/);
});

test("ProjectMark: an image when there is a source, the initial otherwise, and a label only when asked", () => {
  assert.match(render(<ProjectMark name="Storefront" src="https://blob.example/v.png" />), /<img [^>]*src="https:\/\/blob.example\/v.png"[^>]*alt=""[^>]*aria-hidden="true"/);
  assert.match(render(<ProjectMark name="Storefront" />), />S<\/span>$/);
  assert.match(render(<ProjectMark name="  " />), />\?<\/span>$/, "a blank name still fills the slot");
  assert.match(render(<ProjectMark name="Storefront" src="https://blob.example/v.png" label="Storefront" />), /alt="Storefront"/);
  assert.match(render(<ProjectMark name="Storefront" label="Storefront" />), /role="img" aria-label="Storefront"/);
});

test("projectMarkSrc prefers the favicon, then the logo, and is absent without either", () => {
  assert.equal(projectMarkSrc({ faviconUrl: "f.png", logoUrl: "l.png" }), "f.png");
  assert.equal(projectMarkSrc({ logoUrl: "l.png" }), "l.png");
  assert.equal(projectMarkSrc({ faviconUrl: "", logoUrl: "" }), undefined);
  assert.equal(projectMarkSrc({}), undefined);
});

test("projectMarkSrc lives in a server-callable module, since the dashboard page calls it on the server", () => {
  const source = readFileSync(path.join(process.cwd(), "src/components/control/project-mark-src.ts"), "utf8");
  assert.doesNotMatch(source, /^\s*["']use client["']/m, "a client module's functions throw when called from a server component");
  const page = readFileSync(path.join(process.cwd(), "src/app/(app)/(dashboard)/page.tsx"), "utf8");
  assert.match(page, /import \{ projectMarkSrc \} from "@\/components\/control\/project-mark-src";/);
});

test("ProjectMark falls back to the placeholder once its image fails to load", () => {
  const source = readFileSync(path.join(process.cwd(), "src/components/control/project-mark.tsx"), "utf8");
  assert.match(source, /onError=\{\(\) => setFailedSrc\(src\)\}/, "a load error swaps the image for the placeholder");
  assert.match(source, /naturalWidth === 0\) setFailedSrc\(src\)/, "an image that failed before hydration is caught too");
});

test("the factory lists missions past the inbox, worked-on first then most recent, each with its stage", () => {
  const entries = factoryEntries(
    columns({
      inbox: [item({ missionId: "i", working: false })],
      refining: [item({ missionId: "r", working: false, updatedAt: "2026-10-14T11:00:00.000Z" })],
      review: [item({ missionId: "v", working: false, updatedAt: "2026-10-14T11:30:00.000Z" })],
      in_progress: [item({ missionId: "p", working: true, updatedAt: "2026-10-13T00:00:00.000Z" })],
    }),
  );
  assert.deepEqual(entries.map((entry) => [entry.item.missionId, entry.stage, entry.stages]), [["p", 3, 5], ["v", 4, 5], ["r", 1, 5]]);
});

test("the factory's page stays within the pages there are", () => {
  assert.deepEqual(factoryPage(undefined, 0), { page: 1, pages: 1 });
  assert.deepEqual(factoryPage("2", FACTORY_PAGE_SIZE * 2 + 1), { page: 2, pages: 3 });
  assert.deepEqual(factoryPage("9", FACTORY_PAGE_SIZE + 1), { page: 2, pages: 2 });
  assert.deepEqual(factoryPage("nope", 3), { page: 1, pages: 1 });
});

test("a mission's cost adds up its own records only", () => {
  const usage = (costUsd: number) => ({ calls: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, unpricedCalls: 0 });
  const record = { projectId: "p", role: "developer" as const, agentId: "claude", modelLabel: "Claude", at: "2026-10-14T00:00:00.000Z" };
  const costs = missionCosts([{ ...record, missionId: "a", usage: usage(0.1) }, { ...record, missionId: "a", usage: usage(0.2) }, { ...record, usage: usage(5) }]);
  assert.equal(costs.size, 1);
  assert.ok(Math.abs((costs.get("a")?.costUsd ?? 0) - 0.3) < 1e-9);
});

function factory(entries = factoryEntries(columns({ in_progress: [item()] })), page = 1, pages = 1) {
  return render(<AiFactory entries={entries} projects={new Map([["kairen", KAIREN]])} costs={new Map()} page={page} pages={pages} now={NOW} pageHref={(n) => `/?page=${n}`} newMissionHref="/projects/kairen/missions#new-mission" />);
}

test("the AI Factory is the ink board, with a row per mission and a link to every mission", () => {
  const html = factory();
  assert.match(html, /<section class="[^"]*shadow-card theme-ink"/);
  assert.match(html, />AI Factory</);
  assert.match(html, /1 mission being worked on right now/);
  assert.match(html, /<a [^>]*href="\/workflows"[^>]*>View all missions →<\/a>/);
  assert.doesNotMatch(html, /AI Factory pages/, "no pager for a single page");
});

test("the AI Factory pages through its missions", () => {
  const entries = factoryEntries(columns({ in_progress: Array.from({ length: FACTORY_PAGE_SIZE + 2 }, (_, index) => item({ missionId: `m${index}`, number: index + 1 })) }));
  const html = factory(entries, 2, 2);
  assert.match(html, /2 \/ 2/);
  assert.equal((html.match(/data-project-mark=/g) ?? []).length, 2, "the second page holds the remaining two");
  assert.match(html, /<a aria-label="Previous page"[^>]*href="\/\?page=1"/);
  assert.match(html, /aria-disabled="true" aria-label="Next page"/);
});

test("with nothing in motion the AI Factory says so and offers a new mission", () => {
  const html = factory([]);
  assert.match(html, /Nothing running right now/);
  assert.match(html, /<a [^>]*href="\/projects\/kairen\/missions#new-mission"[^>]*>\+ New mission<\/a>/);
});

test("while loading, the factory shows placeholder rows", () => {
  const html = render(<FactoryRowsSkeleton />);
  assert.match(html, /aria-busy="true"/);
  assert.equal((html.match(/<li /g) ?? []).length, FACTORY_PAGE_SIZE);
});

function card(overrides: Partial<DashboardProject["project"]> = {}): DashboardProject {
  return { project: makeProject({ name: "Storefront", slug: "storefront", description: "AI video editing platform", ...overrides }), missions: [], agents: [], work: [], summary: summarizeProject([], [], []), usage: projectUsage([], []) };
}

test("a project card shows its mark, name, description and what runs, and opens the project", () => {
  const html = render(<DashboardProjectCard card={card({ faviconUrl: "https://blob.example/storefront.png" })} />);
  assert.match(html, /src="https:\/\/blob.example\/storefront.png"/);
  assert.match(html, /<a [^>]*href="\/projects\/storefront"[^>]*>Storefront<\/a>/);
  assert.match(html, /AI video editing platform/);
  assert.match(html, /0 running · 0 in review/);
  assert.match(render(<DashboardProjectCard card={card()} />), /data-project-mark="placeholder"[^>]*>S<\/span>/);
});

test("the dashboard page shows only the mockup's blocks: header, figures, AI Factory and projects", () => {
  const page = readFileSync(path.join(process.cwd(), "src/app/(app)/(dashboard)/page.tsx"), "utf8");
  for (const kept of ["<PageHeader", "<DashboardStats", "<AiFactory", 'title="Projects"']) assert.ok(page.includes(kept), kept);
  for (const dropped of ["KpiStrip", "AiCostCard", "AllClear", "Needs your attention", "AgentsPanel", "WorkflowBoard", "CompactActivity", "ModelUsage", "CostTrend", "TopProjects"]) assert.ok(!page.includes(dropped), dropped);
});

import assert from "node:assert/strict";
import test from "node:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { agentWorkload, filterWorkflowItems, recentActivity, workflowHealth, WORKFLOW_STAGES, WORKFLOW_STATUSES, type WorkflowItem, type WorkflowMetrics } from "@/lib/control-plane/workflows";
import { ActiveWorkTable, AgentWorkloadCard, AttentionList, WorkflowFilterBar, WorkflowInsights, WorkflowMetricCards, WorkflowPipeline, WorkflowTypeTabs } from "./workflows";

/** Mission #110: the Workflows screen's metrics, tabs, filters, attention list and pipeline. */

const router: AppRouterInstance = {
  push: () => undefined,
  replace: () => undefined,
  prefetch: () => undefined,
  back: () => undefined,
  forward: () => undefined,
  refresh: () => undefined,
  bfcacheId: "test",
};

const render = (element: ReactElement) => renderToStaticMarkup(<AppRouterContext.Provider value={router}>{element}</AppRouterContext.Provider>);

function item(number: number, overrides: Partial<WorkflowItem> = {}): WorkflowItem {
  return {
    key: `mission:m${number}`,
    type: "mission",
    id: `m${number}`,
    number,
    title: `Work ${number}`,
    projectSlug: "snapnotes",
    projectName: "Snapnotes",
    status: "in_progress",
    stage: "in_progress",
    blocked: false,
    agent: "Developer",
    nextStep: "Developer implements the mission",
    updatedAt: "2026-09-30T12:00:00.000Z",
    priority: "normal",
    href: `/projects/snapnotes/missions/${number}`,
    ...overrides,
  };
}

const attention = (href: string) => ({ reason: "blocked" as const, message: "Blocked by a dependency.", cta: { label: "Unblock", href } });

test("attention rows show title, type badge, project, status, reason and CTA", () => {
  const html = render(
    <AttentionList
      items={[
        item(1, { title: "Fix contrast", status: "blocked", blocked: true, attention: attention("/projects/snapnotes/missions/1") }),
        item(2, { key: "exploration:e2", type: "exploration", title: "Clarify release", projectName: "FilmLab", status: "ready_to_convert", stage: "ready_for_mission", attention: { reason: "ready_to_convert", message: "Draft is ready.", cta: { label: "Turn into mission", href: "/projects/flip/explore/2" } } }),
        item(3, { title: "Quiet work" }),
      ]}
    />,
  );
  assert.match(html, /Fix contrast/);
  assert.match(html, />Mission</);
  assert.match(html, />Exploration</);
  assert.match(html, />Snapnotes</);
  assert.match(html, />FilmLab</);
  assert.match(html, />Blocked</);
  assert.match(html, />Ready to convert</);
  assert.match(html, /Blocked by a dependency\./);
  assert.match(html, /href="\/projects\/flip\/explore\/2"[^>]*>Turn into mission</);
  assert.match(html, />Unblock</);
  assert.doesNotMatch(html, /Quiet work/);
});

test("the attention list takes a single line when nothing needs the owner", () => {
  const html = render(<AttentionList items={[item(1)]} />);
  assert.match(html, /Nothing needs your attention\./);
  assert.doesNotMatch(html, /<li/);
});

test("type tabs link to the type and keep the other filters; the current one is marked", () => {
  const html = render(<WorkflowTypeTabs filters={{ type: "mission", project: "snapnotes", search: "hdr" }} />);
  assert.match(html, /href="\/workflows\?project=snapnotes&amp;q=hdr"[^>]*>All work</);
  assert.match(html, /aria-current="page"[^>]*>Missions</);
  assert.match(html, /href="\/workflows\?type=exploration&amp;project=snapnotes&amp;q=hdr"[^>]*>Explorations</);
});

test("Mission #355: type tabs are a tablist, status pills use the shared status palette", () => {
  const tabs = render(<WorkflowTypeTabs filters={{ type: "exploration" }} modern />);
  assert.match(tabs, /role="tablist" aria-label="Work type"/);
  assert.equal(tabs.match(/role="tab"/g)?.length, 3);
  assert.match(tabs, /aria-selected="true"[^>]*>Explorations</);
  const html = render(<ActiveWorkTable items={[item(1, { status: "blocked" }), item(2, { status: "in_progress" })]} now={NOW} modern />);
  assert.match(html, /data-tone="failed"[^>]*><span[^>]*><\/span>Blocked</);
  assert.match(html, /data-tone="in_progress"/);
  assert.match(html, /<caption class="sr-only">Active work<\/caption>/);
  assert.doesNotMatch(html, /#[0-9a-fA-F]{3,8}\b/);
});

test("Mission #355: with the modern-light-tech flag off, the tabs and the table keep their previous markup", () => {
  const tabs = render(<WorkflowTypeTabs filters={{ type: "exploration" }} />);
  assert.match(tabs, /<nav aria-label="Work type"/);
  assert.doesNotMatch(tabs, /role="tab/);
  const html = render(<ActiveWorkTable items={[item(1, { status: "blocked" })]} now={NOW} />);
  assert.match(html, /<table aria-label="Active work"/);
  assert.doesNotMatch(html, /data-tone=/);
});

test("the filter bar offers every filter and a Clear link once one is set", () => {
  const html = render(<WorkflowFilterBar filters={{ onlyAttention: true }} projects={[{ slug: "snapnotes", name: "Snapnotes" }]} agents={["Developer"]} />);
  for (const label of ["Search", "Project", "Status", "Agent / Owner", "Priority", "Only my attention"]) assert.match(html, new RegExp(label));
  assert.match(html, /name="attention" value="1"/);
  assert.match(html, /href="\/workflows"[^>]*>Only my attention</);
  assert.match(html, />Clear</);
  assert.doesNotMatch(render(<WorkflowFilterBar filters={{}} projects={[]} agents={[]} />), />Clear</);
});

test("six metric cards, the attention and convert ones emphasised", () => {
  const metrics: WorkflowMetrics = { total: 24, projects: 2, attention: 6, missions: 16, explorations: 8, readyToConvert: 4, blocked: 2 };
  const html = render(<WorkflowMetricCards metrics={metrics} />);
  assert.equal(html.match(/data-metric=/g)?.length, 6);
  assert.match(html, /data-metric="attention" data-emphasis="true"/);
  assert.match(html, /data-metric="convert" data-emphasis="true"/);
  assert.equal(html.match(/data-emphasis/g)?.length, 2);
  assert.match(html, /Across 2 projects/);
  assert.match(html, /67% of total/);
});

const NOW = Date.parse("2026-09-30T14:00:00.000Z");

test("the Active work table shows the nine columns, one compact row per item, in the order given", () => {
  const work = [
    item(2, { title: "Second", priority: "urgent", attention: attention("/projects/snapnotes/missions/2") }),
    item(1, { title: "First", agent: "Claude Code", priority: "low" }),
  ];
  const html = render(<ActiveWorkTable items={work} now={NOW} />);
  for (const column of ["Work item", "Type", "Project", "Status", "Agent/Owner", "Next step", "Updated", "Priority", "Actions"]) assert.match(html, new RegExp(`>${column}<`));
  assert.equal(html.match(/data-row=/g)?.length, 2);
  assert.ok(html.indexOf("Second") < html.indexOf("First"));
  assert.match(html, />Claude Code</);
  assert.match(html, />2 h ago</);
  assert.match(html, />Unblock</);
  assert.match(html, />Open</);
});

test("the Active work table shows an empty state when no item matches", () => {
  assert.match(render(<ActiveWorkTable items={[]} now={NOW} />), /No active work matches/);
});

test("the table lists exactly the items the active filters keep", () => {
  const work = [item(1), item(2, { projectSlug: "flip", projectName: "FilmLab" })];
  const html = render(<ActiveWorkTable items={filterWorkflowItems(work, { project: "flip" })} now={NOW} />);
  assert.equal(html.match(/data-row=/g)?.length, 1);
  assert.match(html, /Work 2/);
  assert.doesNotMatch(html, /Work 1/);
});

test("the insights column holds the four widgets", () => {
  const work = [item(1), item(2), item(3, { agent: "OpenAI" })];
  const view = {
    health: workflowHealth(work),
    funnel: { exploring: 12, readyForDecision: 6, readyToConvert: 4, convertedRecently: 5, windowDays: 30 },
    workload: agentWorkload(work),
    activity: recentActivity(work),
  };
  const html = render(<WorkflowInsights view={view} now={NOW} />);
  for (const title of ["Workflow health", "Exploration funnel", "Agent workload", "Recent activity"]) assert.match(html, new RegExp(`>${title}`));
  assert.match(html, />Healthy</);
  assert.match(html, /data-funnel="exploring"[^>]*><p[^>]*>12</);
  assert.match(html, /data-bucket="in_progress"/);
  assert.match(html, /href="\/projects\/snapnotes\/missions\/1"/);
});

test("Agent workload flags the agent holding a disproportionate share of the active items", () => {
  const work = [item(1), item(2), item(3), item(4, { agent: "OpenAI" })];
  const html = render(<AgentWorkloadCard workload={agentWorkload(work)} />);
  assert.match(html, /data-agent="Developer" data-heavy="true"/);
  assert.match(html, />Heavy load</);
  assert.equal(html.match(/data-heavy/g)?.length, 1);
  assert.match(html, /3 items · 75%/);
  const balanced = agentWorkload([item(1), item(2, { agent: "A" }), item(3, { agent: "B" })]);
  assert.doesNotMatch(render(<AgentWorkloadCard workload={balanced} />), /Heavy load/);
});

test("the pipeline shows five stages with counts, three linked items with their project and + X more", () => {
  const work = [1, 2, 3, 4, 5].map((n) => item(n));
  const html = render(<WorkflowPipeline items={work} />);
  assert.equal(html.match(/data-stage=/g)?.length, 5);
  for (const label of ["Exploration", "Ready for Mission", "In Progress", "In Review", "Ready to Merge"]) assert.match(html, new RegExp(label));
  assert.match(html, />\+ 2 more</);
  assert.match(html, /href="\/projects\/snapnotes\/missions\/3"/);
  assert.doesNotMatch(html, /Work 4/);
  assert.equal(html.match(/>Snapnotes</g)?.length, 3);
});

test("Mission #246: the metrics, filters, attention list and pipeline show no French text, whatever the statuses", () => {
  const metrics: WorkflowMetrics = { total: 0, projects: 1, attention: 1, missions: 1, explorations: 0, readyToConvert: 0, blocked: 0 };
  const work = WORKFLOW_STATUSES.map((status, index) =>
    item(index + 1, { status, stage: WORKFLOW_STAGES[index % WORKFLOW_STAGES.length], attention: attention(`/projects/snapnotes/missions/${index + 1}`) }),
  );
  const html = [
    render(<WorkflowMetricCards metrics={metrics} />),
    render(<WorkflowFilterBar filters={{ onlyAttention: true, status: "blocked" }} projects={[{ slug: "snapnotes", name: "Snapnotes" }]} agents={["Developer"]} />),
    render(<AttentionList items={work} />),
    render(<AttentionList items={[]} />),
    render(<WorkflowPipeline items={work} />),
    render(<WorkflowPipeline items={[]} />),
  ].join("");
  const text = html.replace(/<[^>]+>/g, " ");
  const labels = [...html.matchAll(/(?:aria-label|placeholder|title)="([^"]*)"/g)].map((match) => match[1]).join(" ");
  assert.doesNotMatch(`${text} ${labels}`, /[àâçéèêëîïôûùœ]|\b(le|la|les|des|une|du|aucun|aucune|tout|rien|bloquée?s?|projet|statut|priorité|rechercher|effacer)\b/i);
  for (const status of WORKFLOW_STATUSES) assert.ok(html.includes(`value="${status}"`), `the status filter offers ${status}`);
});

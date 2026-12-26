import assert from "node:assert/strict";
import test from "node:test";
import type { BacklogItem } from "./domain/types";
import { NotFoundError, ValidationError } from "./service";
import { createHarness, OWNER } from "./test-harness";

function item(id: string, projectId: string): BacklogItem {
  return {
    id,
    projectId,
    title: `Add ${id}`,
    summary: `Build ${id} for the project.`,
    size: "S",
    files: [],
    estimatedCostUsd: 3,
    defaultEstimate: true,
    monthlyValueUsd: 30,
    valueRationale: "Customers ask for it.",
    roi: 10,
    status: "active",
    createdAt: "2026-09-30T10:00:00.000Z",
    updatedAt: "2026-09-30T10:00:00.000Z",
  };
}

async function setup() {
  const harness = createHarness();
  const project = await harness.createProject({ brief: "Snapnotes turns screenshots into searchable notes." });
  await harness.store.saveBacklogItem(item("a", project.id));
  await harness.store.saveBacklogItem(item("b", project.id));
  return { harness, project };
}

test("'Open an exploration' creates a seeded exploration and marks the item explored with its id and number, creating nothing else", async () => {
  const { harness, project } = await setup();
  const missions = (await harness.store.listMissions(project.id)).length;
  const { exploration } = await harness.service.exploreBacklogItem(OWNER, project.slug, "a");
  assert.match(exploration.messages[0].content, /The backlog proposes: Add a/);
  const saved = await harness.store.getBacklogItem("a");
  assert.equal(saved?.status, "explored");
  assert.deepEqual(saved?.exploration, { id: exploration.id, number: exploration.number });
  assert.equal((await harness.store.listExplorations(project.id)).length, 1);
  assert.equal((await harness.store.listMissions(project.id)).length, missions);
  assert.equal((await harness.store.getBacklogItem("b"))?.status, "active");
  await assert.rejects(harness.service.exploreBacklogItem(OWNER, project.slug, "a"), ValidationError);
});

test("'Launch a mission' creates a mission through submitRequest and marks the item launched with its id and number, creating nothing else", async () => {
  const { harness, project } = await setup();
  const { mission } = await harness.service.launchBacklogItem(OWNER, project.slug, "a");
  const saved = await harness.store.getBacklogItem("a");
  assert.equal(saved?.status, "launched");
  assert.deepEqual(saved?.mission, { id: mission.id, number: mission.number });
  assert.equal((await harness.store.listMissions(project.id)).length, 1);
  assert.equal((await harness.store.listExplorations(project.id)).length, 0);
  await assert.rejects(harness.service.launchBacklogItem(OWNER, project.slug, "a"), ValidationError);
  await assert.rejects(harness.service.launchBacklogItem(OWNER, project.slug, "missing"), NotFoundError);
});

test("starting the analysis while a job is pending returns that job and creates no second one", async () => {
  const { harness, project } = await setup();
  const first = await harness.service.startBacklogAnalysis(OWNER, project.slug);
  const second = await harness.service.startBacklogAnalysis(OWNER, project.slug);
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.job.id, first.job.id);
  assert.equal((await harness.store.listBacklogJobs(project.id)).length, 1);
  assert.equal((await harness.service.backlog(OWNER, project.slug)).job?.id, first.job.id);
});

test("the Overview's Refresh starts the analysis due now, while 'Analyze again' keeps the grace delay", async () => {
  const { harness, project } = await setup();
  const refreshed = await harness.service.startBacklogAnalysis(OWNER, project.slug, { immediate: true });
  assert.equal(refreshed.created, true);
  assert.equal(refreshed.job.dueAt, refreshed.job.createdAt);
  await harness.orchestrator.idle();
  const other = await harness.createProject({ name: "Other" });
  const again = await harness.service.startBacklogAnalysis(OWNER, other.slug);
  assert.ok(Date.parse(again.job.dueAt) > Date.parse(again.job.createdAt));
});

test("the backlog view's analysis is running while the latest job is pending, then ended at that job's time", async () => {
  const { harness, project } = await setup();
  assert.equal((await harness.service.backlog(OWNER, project.slug)).analysis.kind, "never");
  const { job } = await harness.service.startBacklogAnalysis(OWNER, project.slug, { immediate: true });
  const during = (await harness.service.backlog(OWNER, project.slug)).analysis;
  assert.equal(during.kind === "running" && during.job.id, job.id);
  await harness.orchestrator.idle();
  const after = (await harness.service.backlog(OWNER, project.slug)).analysis;
  assert.ok(after.kind === "done" || after.kind === "failed");
  const stored = (await harness.store.listBacklogJobs(project.id)).at(-1);
  assert.equal(after.job.id, job.id);
  assert.equal(after.at, stored?.updatedAt);
});

test("the owner sets, changes and clears an item's priority; an audit finding's can change but not be cleared", async () => {
  const { harness, project } = await setup();
  const { item: set } = await harness.service.setBacklogItemPriority(OWNER, project.slug, "a", "P1");
  assert.equal(set.priority, "P1");
  assert.equal((await harness.store.getBacklogItem("a"))?.priority, "P1");
  assert.equal((await harness.service.setBacklogItemPriority(OWNER, project.slug, "a", "")).item.priority, undefined);
  assert.equal("priority" in (await harness.store.getBacklogItem("a"))!, false);
  await assert.rejects(harness.service.setBacklogItemPriority(OWNER, project.slug, "a", "urgent"), (error: unknown) => error instanceof ValidationError && /P0, P1, P2, P3/.test(error.message));

  const audit = { role: "dpo" as const, auditId: "x", priority: "P2" as const, severity: "medium" as const, confidence: "high" as const, area: "", reference: "", recommendation: "", acceptanceCriteria: [] };
  await harness.store.saveBacklogItem({ ...item("c", project.id), audit });
  assert.equal((await harness.service.setBacklogItemPriority(OWNER, project.slug, "c", "P0")).item.priority, "P0");
  assert.equal((await harness.store.getBacklogItem("c"))?.audit?.priority, "P2", "the auditor's own priority is kept");
  await assert.rejects(harness.service.setBacklogItemPriority(OWNER, project.slug, "c", ""), /An audit finding keeps a priority/);

  await harness.service.exploreBacklogItem(OWNER, project.slug, "b");
  await assert.rejects(harness.service.setBacklogItemPriority(OWNER, project.slug, "b", "P1"), /already explored/);
  await assert.rejects(harness.service.setBacklogItemPriority(OWNER, project.slug, "missing", "P1"), NotFoundError);
});

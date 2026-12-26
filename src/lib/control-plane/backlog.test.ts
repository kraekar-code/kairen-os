import assert from "node:assert/strict";
import test from "node:test";
import type { BacklogGroomInput, BacklogGroomOutput } from "./agents/contracts";
import { createSimulationProvider } from "./agents/simulation";
import { DEFAULT_COST_BY_SIZE, estimateCostBySize } from "./usage";
import { applyBacklogEstimates, BACKLOG_JOB_GRACE_MS, BACKLOG_JOB_MAX_ATTEMPTS, BacklogGroomError, backlogAnalysisState, newBacklogJob, reconcileBacklog, topBacklogItems, validateGroomOutput } from "./backlog";
import type { BacklogItem, BacklogJob } from "./domain/types";
import { createHarness, OWNER, simulationTeam } from "./test-harness";

const START = Date.parse("2026-09-28T10:00:00.000Z");

function groomer(groom: (input: BacklogGroomInput) => Promise<BacklogGroomOutput>) {
  const calls: BacklogGroomInput[] = [];
  const provider = {
    ...createSimulationProvider(),
    async groomBacklog(_context: unknown, input: BacklogGroomInput) {
      calls.push(input);
      return groom(input);
    },
  };
  return { calls, providers: { simulation: provider } };
}

const groomed = async (): Promise<BacklogGroomOutput> => ({ summary: "Groomed.", operations: [] });

function item(projectId: string): BacklogItem {
  return {
    id: "item-1",
    projectId,
    title: "Export notes",
    summary: "Export as PDF",
    size: "S",
    files: ["src/export.ts"],
    estimatedCostUsd: 1,
    defaultEstimate: true,
    monthlyValueUsd: 10,
    valueRationale: "Asked for often",
    roi: 10,
    status: "active",
    createdAt: new Date(START).toISOString(),
    updatedAt: new Date(START).toISOString(),
  };
}

test("starting a job while one is pending returns the existing job and runs it once", async () => {
  const po = groomer(groomed);
  const harness = createHarness({ providers: po.providers, now: () => new Date(START) });
  const target = await harness.createProject();
  const first = await harness.orchestrator.startBacklogJob(target.id);
  const second = await harness.orchestrator.startBacklogJob(target.id);
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.job.id, first.job.id);
  await harness.orchestrator.idle();
  assert.equal(po.calls.length, 1);
  assert.deepEqual((await harness.store.listBacklogJobs(target.id)).map((job) => [job.id, job.status, job.attempts]), [[first.job.id, "done", 1]]);
});

test("an interrupted pending job is resumed by the due-jobs processor with attempts incremented", async () => {
  let time = START;
  const dropped: Array<() => Promise<void>> = [];
  const po = groomer(groomed);
  const harness = createHarness({ providers: po.providers, now: () => new Date(time), background: (task) => dropped.push(task) });
  const target = await harness.createProject();
  const { job } = await harness.orchestrator.startBacklogJob(target.id);
  assert.equal(dropped.length, 1, "the background run was lost");

  assert.equal(await harness.orchestrator.processDueBacklogJobs(), 0, "not due yet");
  time += BACKLOG_JOB_GRACE_MS;
  assert.equal(await harness.orchestrator.processDueBacklogJobs(), 1);
  const resumed = await harness.store.getBacklogJob(job.id);
  assert.equal(resumed?.status, "done");
  assert.equal(resumed?.attempts, 1);
  assert.equal(po.calls.length, 1);
});

test("a failing grooming is retried with attempts incremented, then ends failed", async () => {
  let time = START;
  const po = groomer(async () => {
    throw new Error("model down");
  });
  const harness = createHarness({ providers: po.providers, now: () => new Date(time), background: () => {} });
  const target = await harness.createProject();
  const { job } = await harness.orchestrator.startBacklogJob(target.id);
  for (let attempt = 1; attempt <= BACKLOG_JOB_MAX_ATTEMPTS; attempt += 1) {
    time += 24 * 60 * 60_000;
    assert.equal(await harness.orchestrator.processDueBacklogJobs(), 1);
    const stored = await harness.store.getBacklogJob(job.id);
    assert.equal(stored?.attempts, attempt);
    assert.equal(stored?.lastError, "model down");
    assert.equal(stored?.status, attempt === BACKLOG_JOB_MAX_ATTEMPTS ? "failed" : "pending");
  }
  time += 24 * 60 * 60_000;
  assert.equal(await harness.orchestrator.processDueBacklogJobs(), 0);
  // Failed: a new job may start.
  assert.equal((await harness.orchestrator.startBacklogJob(target.id)).created, true);
});

test("a Product Owner whose provider lacks groomBacklog ends the job failed with an explicit message and leaves the backlog unchanged", async () => {
  const harness = createHarness({ now: () => new Date(START) });
  const target = await harness.createProject();
  await harness.store.saveBacklogItem(item(target.id));
  const { job } = await harness.orchestrator.startBacklogJob(target.id);
  await harness.orchestrator.idle();
  const stored = await harness.store.getBacklogJob(job.id);
  assert.equal(stored?.status, "failed");
  assert.match(stored?.lastError ?? "", /cannot groom a backlog.*groomBacklog/);
  assert.deepEqual(await harness.store.listBacklogItems(target.id), [item(target.id)]);
});

test("a Product Owner seat that is unavailable ends the job failed with the reason", async () => {
  const harness = createHarness({ now: () => new Date(START) });
  const target = await harness.createProject();
  // The seat names an agent with no provider in this deployment, saved behind the service's validation.
  const saved = (await harness.store.getOwnerTeam(OWNER))!;
  await harness.store.saveOwnerTeam({ ...saved, team: simulationTeam({ product_owner: "claude" }) });
  await harness.store.saveBacklogItem(item(target.id));
  const { job } = await harness.orchestrator.startBacklogJob(target.id);
  await harness.orchestrator.idle();
  const stored = await harness.store.getBacklogJob(job.id);
  assert.equal(stored?.status, "failed");
  assert.match(stored?.lastError ?? "", /^Backlog grooming needs the Product Owner: /);
  assert.deepEqual(await harness.store.listBacklogItems(target.id), [item(target.id)]);
});

// ----- validation and reconciliation ------------------------------------------------

const NOW = new Date(START).toISOString();

function entry(id: string, status: BacklogItem["status"], title = `Item ${id}`): BacklogItem {
  return { ...item("p"), id, title, status };
}

const CURRENT = [entry("a", "active"), entry("b", "active"), entry("x", "explored"), entry("l", "launched"), entry("o", "obsolete")];

const newItem = { op: "create", title: "Add search", summary: "Search notes", size: "small", files: ["src/search.ts"] };

function rejects(operations: unknown[], items = CURRENT, pattern?: RegExp) {
  assert.throws(() => validateGroomOutput({ summary: "s", operations }, items), (error: unknown) => error instanceof BacklogGroomError && (!pattern || pattern.test(error.message)));
}

test("reconciling saves the created, updated and obsoleted items and nothing else", () => {
  const output = validateGroomOutput({ summary: "s", operations: [newItem, { op: "update", id: "a", summary: "Better", files: ["src/a.ts"] }, { op: "obsolete", id: "b" }] }, CURRENT);
  let next = 0;
  const saved = reconcileBacklog(CURRENT, output, "p", () => `new-${(next += 1)}`, NOW);
  assert.deepEqual(saved.map((entry) => [entry.id, entry.status]), [["new-1", "active"], ["a", "active"], ["b", "obsolete"]]);
  assert.equal(saved[0].title, "Add search");
  assert.equal(saved[0].defaultEstimate, true);
  assert.equal(saved[1].summary, "Better");
  assert.deepEqual(saved[1].files, ["src/a.ts"]);
  assert.equal(saved[1].title, "Item a", "fields not given are kept");
  assert.equal(saved[2].title, "Item b", "an obsoleted item keeps its content");
});

test("validation rejects unknown ids, untouchable items, repeated titles, repeated operations and an emptied backlog", () => {
  rejects([{ op: "update", id: "nope", title: "T" }], CURRENT, /unknown id/);
  rejects([{ op: "obsolete", id: "nope" }], CURRENT, /unknown id/);
  rejects([{ op: "keep", id: "nope" }], CURRENT, /unknown id/);
  for (const id of ["x", "l"]) for (const op of ["keep", "update", "obsolete"]) rejects([{ op, id, title: "Renamed" }], CURRENT, /not to be touched/);
  rejects([{ ...newItem, title: "  item A " }], CURRENT, /matches an active item/);
  rejects([newItem, { ...newItem, title: "ADD SEARCH" }], CURRENT, /matches an active item/);
  rejects([{ op: "update", id: "a", title: "Item b" }], CURRENT, /matches an active item/);
  rejects([{ op: "keep", id: "a" }, { op: "obsolete", id: "a" }], CURRENT, /more than one operation/);
  rejects([{ op: "obsolete", id: "a" }, { op: "obsolete", id: "b" }], CURRENT, /every active item/);
  rejects([{ op: "obsolete", id: "a" }, { op: "obsolete", id: "b" }, newItem], CURRENT, /every active item/);
  rejects([{ op: "update", id: "a" }], CURRENT, /changes nothing/);
  rejects([{ ...newItem, size: "huge" }], CURRENT, /size/);
  rejects([{ ...newItem, summary: "" }], CURRENT, /summary/);
  rejects([{ op: "merge", id: "a" }], CURRENT, /op must be/);
  assert.throws(() => validateGroomOutput({ summary: "s" }, CURRENT), BacklogGroomError);
  assert.throws(() => validateGroomOutput("nope", CURRENT), BacklogGroomError);
});

test("the Product Owner prioritises new items and items without a priority, but never changes one an audit or the owner set", () => {
  const prioritised = { ...entry("p1", "active"), priority: "P1" as const };
  const audited = { ...entry("au", "active"), audit: { role: "ciso" as const, auditId: "x", priority: "P0" as const, severity: "critical" as const, confidence: "high" as const, area: "", reference: "", recommendation: "", acceptanceCriteria: [] } };
  const items = [...CURRENT, prioritised, audited];
  const output = validateGroomOutput(
    {
      summary: "s",
      operations: [
        { ...newItem, priority: "P2" },
        { op: "update", id: "a", priority: "P3" },
        { op: "update", id: "p1", priority: "P3" },
        { op: "update", id: "au", priority: "P3", summary: "Kept summary" },
        { op: "update", id: "b", priority: "" , summary: "No priority given" },
      ],
    },
    items,
  );
  assert.deepEqual(output.operations, [
    { op: "create", title: "Add search", summary: "Search notes", size: "small", files: ["src/search.ts"], priority: "P2" },
    { op: "update", id: "a", priority: "P3" },
    { op: "keep", id: "p1" },
    { op: "update", id: "au", summary: "Kept summary" },
    { op: "update", id: "b", summary: "No priority given" },
  ]);
  let next = 0;
  const saved = reconcileBacklog(items, output, "p", () => `new-${(next += 1)}`, NOW);
  assert.deepEqual(saved.map((item) => [item.id, item.priority]), [["new-1", "P2"], ["a", "P3"], ["au", undefined], ["b", undefined]]);
  rejects([{ ...newItem, priority: "P4" }], CURRENT, /priority must be one of P0, P1, P2, P3/);
});

test("an output the validation rejects writes nothing and records a failed Product Owner run with its usage", async () => {
  const po = {
    ...createSimulationProvider(),
    async groomBacklog(context: { onUsage?: (usage: never) => void }) {
      (context.onUsage as (usage: unknown) => void)({ provider: "anthropic", requestedModel: "m", model: "m", latencyMs: 1, usage: { inputTokens: 10, outputTokens: 5 } });
      return { summary: "s", operations: [{ op: "obsolete", id: "item-1" }] } as BacklogGroomOutput;
    },
  };
  const harness = createHarness({ providers: { simulation: po }, now: () => new Date(START) });
  const target = await harness.createProject();
  await harness.store.saveBacklogItem(item(target.id));
  await harness.orchestrator.startBacklogJob(target.id);
  await harness.orchestrator.idle();
  assert.deepEqual(await harness.store.listBacklogItems(target.id), [item(target.id)]);
  const runs = (await harness.store.listRuns(target.id)).filter((run) => run.activity === "Grooming the backlog");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].role, "product_owner");
  assert.equal(runs[0].status, "failed");
  assert.match(runs[0].error ?? "", /every active item/);
  assert.equal(runs[0].usage?.calls, 1);
});

test("grooming validates against the backlog as it is after the call: an item explored meanwhile is not overwritten", async () => {
  const meanwhile: { save?: (entry: BacklogItem) => Promise<void>; projectId: string } = { projectId: "" };
  const po = {
    ...createSimulationProvider(),
    async groomBacklog() {
      await meanwhile.save?.({ ...item(meanwhile.projectId), status: "explored", updatedAt: "2026-09-28T10:05:00.000Z" });
      return { summary: "s", operations: [{ op: "update", id: "item-1", summary: "Stale edit" }, newItem] } as BacklogGroomOutput;
    },
  };
  const harness = createHarness({ providers: { simulation: po }, now: () => new Date(START) });
  const target = await harness.createProject();
  meanwhile.save = (entry) => harness.store.saveBacklogItem(entry);
  meanwhile.projectId = target.id;
  await harness.store.saveBacklogItem(item(target.id));
  await harness.orchestrator.startBacklogJob(target.id);
  await harness.orchestrator.idle();
  const items = await harness.store.listBacklogItems(target.id);
  assert.equal(items.length, 1);
  assert.equal(items[0].status, "explored");
  assert.equal(items[0].summary, "Export as PDF");
});

test("a valid grooming applies its operations and records a succeeded Product Owner run with its usage", async () => {
  const po = {
    ...createSimulationProvider(),
    async groomBacklog(context: { onUsage?: (usage: never) => void }) {
      (context.onUsage as (usage: unknown) => void)({ provider: "anthropic", requestedModel: "m", model: "m", latencyMs: 1, usage: { inputTokens: 10, outputTokens: 5 } });
      return { summary: "Groomed.", operations: [newItem, { op: "obsolete", id: "item-1" }] } as BacklogGroomOutput;
    },
  };
  const harness = createHarness({ providers: { simulation: po }, now: () => new Date(START) });
  const target = await harness.createProject();
  await harness.store.saveBacklogItem(item(target.id));
  await harness.store.saveBacklogItem({ ...item(target.id), id: "item-2", title: "Other" });
  await harness.orchestrator.startBacklogJob(target.id);
  await harness.orchestrator.idle();
  const items = await harness.store.listBacklogItems(target.id);
  assert.equal(items.length, 3);
  assert.equal(items.find((entry) => entry.id === "item-1")?.status, "obsolete");
  const created = items.find((entry) => entry.title === "Add search");
  assert.ok(created && created.id !== "item-1" && created.status === "active");
  const run = (await harness.store.listRuns(target.id)).find((entry) => entry.activity === "Grooming the backlog");
  assert.equal(run?.role, "product_owner");
  assert.equal(run?.status, "succeeded");
  assert.equal(run?.usage?.calls, 1);
});

const COACH_MODEL = { id: "anthropic.sonnet", label: "Claude Sonnet 5", provider: "anthropic" as const, model: "claude-sonnet-5", effort: true };
const unusedCoach = async () => {
  throw new Error("the coach is not asked for advice here");
};

async function seatCoach(harness: ReturnType<typeof createHarness>, agentId: string): Promise<void> {
  const saved = (await harness.store.getOwnerTeam(OWNER))!;
  await harness.store.saveOwnerTeam({ ...saved, team: [...saved.team, { role: "business_coach", agentId }] });
}

test("with no Business Coach seat the items get a cost but no value or ROI, the job says so, and nobody stands in", async () => {
  const po = groomer(groomed);
  const harness = createHarness({ providers: po.providers, now: () => new Date(START) });
  const target = await harness.createProject();
  await harness.store.saveBacklogItem(item(target.id));
  const { job } = await harness.orchestrator.startBacklogJob(target.id);
  await harness.orchestrator.idle();
  const [stored] = await harness.store.listBacklogItems(target.id);
  assert.equal(stored.estimatedCostUsd, DEFAULT_COST_BY_SIZE.medium);
  assert.equal(stored.defaultEstimate, true);
  assert.equal(stored.monthlyValueUsd, undefined);
  assert.equal(stored.valueRationale, undefined);
  assert.equal(stored.roi, undefined);
  const done = await harness.store.getBacklogJob(job.id);
  assert.equal(done?.status, "done");
  assert.match(done?.valueMessage ?? "", /without value or ROI.*Business Coach/);
  assert.equal((await harness.store.listRuns(target.id)).filter((run) => run.role === "business_coach").length, 0);
  assert.equal(po.calls.length, 1, "the Product Owner groomed once and did not value");
});

test("a coach seat whose provider lacks assessBacklog leaves the items without value and the job done with a message", async () => {
  const po = groomer(groomed);
  const harness = createHarness({ models: [COACH_MODEL], providers: { ...po.providers, anthropic: { coach: unusedCoach } }, now: () => new Date(START) });
  const target = await harness.createProject();
  await seatCoach(harness, "claude");
  await harness.store.saveBacklogItem(item(target.id));
  const { job } = await harness.orchestrator.startBacklogJob(target.id);
  await harness.orchestrator.idle();
  assert.equal((await harness.store.listBacklogItems(target.id))[0].roi, undefined);
  const done = await harness.store.getBacklogJob(job.id);
  assert.equal(done?.status, "done");
  assert.match(done?.valueMessage ?? "", /no assessBacklog/);
  assert.equal((await harness.store.listRuns(target.id)).filter((run) => run.role === "business_coach").length, 0);
});

test("the Business Coach values the active items: ROI is value over cost, unknown ids are ignored, and the call is a Business Coach run with usage", async () => {
  const coach = {
    coach: unusedCoach,
    async assessBacklog(context: { onUsage?: (usage: never) => void }) {
      (context.onUsage as (usage: unknown) => void)({ provider: "anthropic", requestedModel: "m", model: "m", latencyMs: 1, usage: { inputTokens: 10, outputTokens: 5 } });
      return { values: [{ id: "item-1", monthlyValueUsd: 120, rationale: "Designers ask for it" }, { id: "ghost", monthlyValueUsd: 999, rationale: "Unknown" }] };
    },
  };
  const harness = createHarness({ models: [COACH_MODEL], providers: { simulation: groomer(groomed).providers.simulation, anthropic: coach }, now: () => new Date(START) });
  const target = await harness.createProject();
  await seatCoach(harness, "claude");
  await harness.store.saveBacklogItem(item(target.id));
  await harness.store.saveBacklogItem({ ...item(target.id), id: "item-2", title: "Other", monthlyValueUsd: undefined, roi: undefined });
  const { job } = await harness.orchestrator.startBacklogJob(target.id);
  await harness.orchestrator.idle();
  const items = await harness.store.listBacklogItems(target.id);
  assert.equal(items.length, 2, "no item was made for the unknown id");
  const valued = items.find((entry) => entry.id === "item-1");
  assert.equal(valued?.monthlyValueUsd, 120);
  assert.equal(valued?.valueRationale, "Designers ask for it");
  assert.equal(valued?.estimatedCostUsd, DEFAULT_COST_BY_SIZE.medium);
  assert.equal(valued?.roi, 120 / DEFAULT_COST_BY_SIZE.medium);
  const unvalued = items.find((entry) => entry.id === "item-2");
  assert.equal(unvalued?.monthlyValueUsd, undefined);
  assert.equal(unvalued?.roi, undefined);
  assert.equal((await harness.store.getBacklogJob(job.id))?.valueMessage, undefined);
  const runs = (await harness.store.listRuns(target.id)).filter((run) => run.role === "business_coach");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "succeeded");
  assert.equal(runs[0].usage?.calls, 1);
});

test("applyBacklogEstimates prices items by size, defaults an unknown size to medium and returns only what changes", () => {
  const costs = estimateCostBySize([], []);
  const small = { ...entry("s", "active"), size: "small", monthlyValueUsd: undefined, valueRationale: undefined, roi: undefined };
  const settled = applyBacklogEstimates([{ ...small, estimatedCostUsd: DEFAULT_COST_BY_SIZE.small }], costs, undefined, NOW);
  assert.deepEqual(settled, []);
  const [priced] = applyBacklogEstimates([small, entry("o", "obsolete")], costs, new Map([["s", { monthlyValueUsd: 20, rationale: "r" }]]), NOW);
  assert.equal(priced.estimatedCostUsd, DEFAULT_COST_BY_SIZE.small);
  assert.equal(priced.roi, 10);
  assert.equal(priced.updatedAt, NOW);
});

test("newBacklogJob with immediate is due now, not deferred by the grace delay", () => {
  const job = newBacklogJob("p", "j", new Date(START), { immediate: true });
  assert.equal(job.status, "pending");
  assert.equal(Date.parse(job.dueAt), START);
  assert.notEqual(Date.parse(job.dueAt), START + BACKLOG_JOB_GRACE_MS);
});

test("Refresh (an immediate start) makes the job due at once: the due-jobs processor runs it without waiting the grace delay", async () => {
  const dropped: Array<() => Promise<void>> = [];
  const po = groomer(groomed);
  const harness = createHarness({ providers: po.providers, now: () => new Date(START), background: (task) => dropped.push(task) });
  const target = await harness.createProject();
  const { job } = await harness.orchestrator.startBacklogJob(target.id, { immediate: true });
  assert.equal(dropped.length, 1, "the run starts at once in the background, as Analyze again's does");
  assert.equal(job.dueAt, new Date(START).toISOString());
  assert.equal(await harness.orchestrator.processDueBacklogJobs(), 1, "due without the grace delay");
  assert.equal((await harness.store.getBacklogJob(job.id))?.status, "done");
});

test("topBacklogItems keeps the first five active items by descending ROI, unvalued ones last", () => {
  const ranked = (id: string, roi: number | undefined, status: BacklogItem["status"] = "active") => ({ ...entry(id, status), roi, ...(roi === undefined ? { monthlyValueUsd: undefined } : {}) });
  const items = [ranked("none", undefined), ranked("low", 1), ranked("gone", 99, "launched"), ranked("high", 9), ranked("mid", 5), ranked("m2", 4), ranked("m3", 3)];
  assert.deepEqual(topBacklogItems(items).map((each) => each.id), ["high", "mid", "m2", "m3", "low"]);
  assert.deepEqual(topBacklogItems(items, 3).map((each) => each.id), ["high", "mid", "m2"]);
  assert.deepEqual(topBacklogItems([ranked("none", undefined), ranked("low", 1)]).map((each) => each.id), ["low", "none"]);
  assert.deepEqual(topBacklogItems([]), []);
});

test("backlogAnalysisState reads the latest job alone: running while pending, else its end time", () => {
  const job = (id: string, status: BacklogJob["status"], updatedAt = new Date(START).toISOString()): BacklogJob => ({ ...newBacklogJob("p", id, new Date(START)), status, updatedAt });
  assert.deepEqual(backlogAnalysisState([]), { kind: "never" });
  // A pending job after a failed one: in progress, never the failed job's time.
  const running = backlogAnalysisState([job("1", "done"), job("2", "failed"), job("3", "pending")]);
  assert.equal(running.kind, "running");
  assert.equal(running.kind === "running" && running.job.id, "3");
  const ended = backlogAnalysisState([job("1", "failed"), job("2", "done", "2026-09-28T11:00:00.000Z")]);
  assert.deepEqual(ended.kind !== "never" && ended.kind !== "running" && [ended.kind, ended.job.id, ended.at], ["done", "2", "2026-09-28T11:00:00.000Z"]);
  assert.equal(backlogAnalysisState([job("1", "done"), job("2", "failed")]).kind, "failed");
});

test("newBacklogJob is pending, due after the grace delay", () => {
  const job = newBacklogJob("p", "j", new Date(START));
  assert.equal(job.status, "pending");
  assert.equal(job.attempts, 0);
  assert.equal(Date.parse(job.dueAt), START + BACKLOG_JOB_GRACE_MS);
});

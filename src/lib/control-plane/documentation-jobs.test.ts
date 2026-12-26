import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import type { DocumentationReviewInput, DocumentationReviewOutput } from "./agents/contracts";
import { createSimulationProvider } from "./agents/simulation";
import type { Project, Release } from "./domain/types";
import { knowledgeUpdateDecisionId } from "./orchestrator";
import { ANALYSIS_GRACE_MS, ANALYSIS_MAX_ATTEMPTS, analysisRetryDelayMs } from "./recommendations";
import { createHarness, OWNER, type Harness } from "./test-harness";

// These tests expect a release's documentation changes as a knowledge_update
// decision, which only exists with "auto-apply-doc-updates" off: pin it, so
// the flag's own file (switched on by a release) does not decide.
process.env.FEATURE_FLAG_AUTO_APPLY_DOC_UPDATES = "false";

/**
 * The documentation review an approved release owes: stored as a job when
 * the release is approved, run in the background, resumed by reconciliation
 * or the scheduled advance, and at most one knowledge_update decision per
 * release.
 */

// These tests cover the manual flow; "auto-apply-doc-updates" (Mission #436) is on in production.
const FLAG = "FEATURE_FLAG_AUTO_APPLY_DOC_UPDATES";
let previousFlag: string | undefined;
before(() => {
  previousFlag = process.env[FLAG];
  process.env[FLAG] = "false";
});
after(() => {
  if (previousFlag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = previousFlag;
});

const KNOWLEDGE ="- Use server actions.";

function productOwner(review: (input: DocumentationReviewInput) => Promise<DocumentationReviewOutput>) {
  const calls: DocumentationReviewInput[] = [];
  const provider = {
    ...createSimulationProvider(),
    async reviewProjectDocumentation(_context: unknown, input: DocumentationReviewInput) {
      calls.push(input);
      return review(input);
    },
  };
  return { calls, providers: { simulation: provider } };
}

const unchanged = async (): Promise<DocumentationReviewOutput> => ({ changed: false, summary: "Nothing to change." });
const addsExport = async (input: DocumentationReviewInput): Promise<DocumentationReviewOutput> => ({ changed: true, knowledge: `${input.knowledge}\n- Notes export as PDF.`, summary: "The knowledge now mentions the PDF export." });

async function project(harness: Harness): Promise<Project> {
  return harness.createProject({ knowledge: KNOWLEDGE });
}

/** Builds and merges one mission per request, then approves the release that includes them. */
async function ship(harness: Harness, target: Project, requests: string[]): Promise<Release> {
  for (const text of requests) {
    const number = await harness.request(target, text);
    const mission = (await harness.store.getMissionByNumber(target.id, number))!;
    const merged = await harness.service.executeMerge(OWNER, target.slug, mission.id);
    assert.equal(merged.result.ok, true, text);
  }
  await harness.settle(target);
  const approval = (await harness.store.listDecisions([target.id], { status: "open" })).find((decision) => decision.kind === "release_approval");
  assert.ok(approval, "the release waits for approval");
  await harness.service.answerDecision(OWNER, approval.id, { optionId: "approve" });
  const release = (await harness.store.getRelease(approval.releaseId!))!;
  assert.equal(release.status, "released");
  return release;
}

async function knowledgeUpdates(harness: Harness, target: Project) {
  return (await harness.store.listDecisions([target.id])).filter((decision) => decision.kind === "knowledge_update");
}

test("approving a release with a feature stores the job and returns before the Product Owner answers", async () => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => (finish = resolve));
  const po = productOwner(async () => {
    await gate;
    return unchanged();
  });
  const harness = createHarness({ providers: po.providers, recommend: async () => {} });
  const target = await project(harness);
  const release = await ship(harness, target, ["Show a word count on each note", "Fix the crash when a screenshot upload fails"]);

  // The approval returned; the review is stored and still running.
  const job = await harness.store.getDocumentationJob(release.id);
  assert.equal(job?.status, "pending");
  assert.equal(job?.projectId, target.id);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(po.calls.length, 1);

  // One call for the whole release, with the brief, the knowledge and the feature only.
  const [input] = po.calls;
  assert.equal(input.brief, target.brief);
  assert.equal(input.knowledge, KNOWLEDGE);
  assert.deepEqual(input.missions.map((mission) => [mission.title, mission.type]), [["Show a word count on each note", "feature"]]);
  assert.ok(input.missions[0].spec, "the delivered mission carries its specification");

  finish();
  await harness.orchestrator.idle();
  assert.equal((await harness.store.getDocumentationJob(release.id))?.status, "done");
  // changed:false: no decision, the documents stay as they are.
  assert.deepEqual(await knowledgeUpdates(harness, target), []);
  const after = (await harness.store.getProject(target.id))!;
  assert.equal(after.brief, target.brief);
  assert.equal(after.knowledge, KNOWLEDGE);
  assert.equal((await harness.store.getDocumentationJob(release.id))?.decisionId, undefined);
});

test("a release of bugs and chores only has no job and no Product Owner call", async () => {
  const po = productOwner(addsExport);
  const harness = createHarness({ providers: po.providers, recommend: async () => {} });
  const target = await project(harness);
  const release = await ship(harness, target, ["Fix the crash when a screenshot upload fails", "Upgrade the dependencies"]);
  await harness.orchestrator.idle();
  await harness.settle(target);
  assert.equal(await harness.store.getDocumentationJob(release.id), undefined);
  assert.deepEqual(await harness.store.listDocumentationJobs(target.id), []);
  assert.equal(po.calls.length, 0);
  assert.deepEqual(await knowledgeUpdates(harness, target), []);
});

test("a proposed change becomes one knowledge_update decision with the diff and summary; the project is left untouched", async () => {
  const po = productOwner(addsExport);
  const harness = createHarness({ providers: po.providers, recommend: async () => {} });
  const target = await project(harness);
  const release = await ship(harness, target, ["Show a word count on each note"]);
  await harness.orchestrator.idle();

  const [decision] = await knowledgeUpdates(harness, target);
  assert.ok(decision);
  assert.equal(decision.id, knowledgeUpdateDecisionId(release.id));
  assert.equal(decision.releaseId, release.id);
  assert.equal(decision.status, "open");
  assert.equal(decision.context, "The knowledge now mentions the PDF export.");
  assert.deepEqual(decision.documentationUpdate, {
    summary: "The knowledge now mentions the PDF export.",
    knowledge: { before: KNOWLEDGE, after: `${KNOWLEDGE}\n- Notes export as PDF.` },
    // The project as it was reviewed: nothing wrote it since.
    projectRevision: (await harness.store.getProject(target.id))!.revision,
  });
  assert.match(decision.question, /knowledge/);
  assert.equal((await harness.store.getDocumentationJob(release.id))?.decisionId, decision.id);
  assert.equal((await harness.store.getProject(target.id))?.knowledge, KNOWLEDGE);

  // The Product Owner's run is recorded against the release.
  const runs = (await harness.store.listRuns(target.id)).filter((run) => run.releaseId === release.id && run.role === "product_owner");
  assert.deepEqual(runs.map((run) => run.status), ["succeeded"]);
});

test("applying a knowledge_update writes the proposed knowledge to the project and resolves the decision", async () => {
  const po = productOwner(addsExport);
  const harness = createHarness({ providers: po.providers, recommend: async () => {} });
  const target = await project(harness);
  await ship(harness, target, ["Show a word count on each note"]);
  await harness.orchestrator.idle();
  const [decision] = await knowledgeUpdates(harness, target);

  // Edited elsewhere in the meantime (its settings): the stale revision is re-diffed and the update still applies.
  const before = (await harness.store.getProject(target.id))!;
  await harness.store.updateProject({ ...before, name: "Renamed" });
  const { result } = await harness.service.answerDecision(OWNER, decision.id, { optionId: "apply" });
  assert.deepEqual(result, { ok: true, message: "The knowledge is up to date" });
  const stored = (await harness.store.getProject(target.id))!;
  assert.equal(stored.knowledge, `${KNOWLEDGE}\n- Notes export as PDF.`);
  assert.equal(stored.name, "Renamed");
  assert.equal((await harness.store.getDecision(decision.id))?.status, "resolved");
});

test("dismissing a knowledge_update leaves the project as it is and resolves the decision", async () => {
  const po = productOwner(addsExport);
  const harness = createHarness({ providers: po.providers, recommend: async () => {} });
  const target = await project(harness);
  await ship(harness, target, ["Show a word count on each note"]);
  await harness.orchestrator.idle();
  const [decision] = await knowledgeUpdates(harness, target);
  const before = (await harness.store.getProject(target.id))!;

  const { result } = await harness.service.answerDecision(OWNER, decision.id, { optionId: "dismiss" });
  assert.equal(result.ok, true);
  assert.deepEqual(await harness.store.getProject(target.id), before);
  assert.equal((await harness.store.getDecision(decision.id))?.status, "resolved");
  assert.deepEqual(await harness.store.listDecisions([target.id], { status: "open" }), []);
});

test("applying a knowledge_update after the knowledge was edited fails explicitly, writes nothing and keeps the decision open", async () => {
  const po = productOwner(addsExport);
  const harness = createHarness({ providers: po.providers, recommend: async () => {} });
  const target = await project(harness);
  await ship(harness, target, ["Show a word count on each note"]);
  await harness.orchestrator.idle();
  const [decision] = await knowledgeUpdates(harness, target);

  const edited = await harness.store.updateProject({ ...(await harness.store.getProject(target.id))!, knowledge: "- Written by hand." });
  const { result } = await harness.service.answerDecision(OWNER, decision.id, { optionId: "apply" });
  assert.equal(result.ok, false);
  assert.match(result.message, /knowledge changed since this update was proposed/);
  assert.deepEqual(await harness.store.getProject(target.id), edited);
  assert.equal((await harness.store.getDecision(decision.id))?.status, "open");

  // Keeping them as they are still clears it.
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "dismiss" });
  assert.equal((await harness.store.getDecision(decision.id))?.status, "resolved");
  assert.equal((await harness.store.getProject(target.id))?.knowledge, "- Written by hand.");
});

test("an interrupted review is resumed when the project next advances, and makes one decision per release", async () => {
  let time = Date.parse("2026-09-28T10:00:00.000Z");
  const dropped: Array<() => Promise<void>> = [];
  const po = productOwner(addsExport);
  // The background task is dropped: the invocation ended before it ran.
  const harness = createHarness({ providers: po.providers, recommend: async () => {}, now: () => new Date(time), background: (task) => dropped.push(task) });
  const target = await project(harness);
  const release = await ship(harness, target, ["Show a word count on each note"]);
  assert.equal((await harness.store.getDocumentationJob(release.id))?.status, "pending");

  // Within the grace period the background run still has, reconciliation leaves it alone.
  await harness.settle(target);
  assert.equal(po.calls.length, 0);

  time += ANALYSIS_GRACE_MS;
  await harness.settle(target);
  assert.equal(po.calls.length, 1);
  const job = (await harness.store.getDocumentationJob(release.id))!;
  assert.deepEqual([job.status, job.attempts], ["done", 1]);
  assert.equal((await knowledgeUpdates(harness, target)).length, 1);

  // The lost background run showing up late, or the job found pending again, never makes a second decision.
  for (const task of dropped) await task();
  await harness.store.saveDocumentationJob({ ...job, status: "pending", dueAt: new Date(time).toISOString() });
  await harness.settle(target);
  assert.equal(po.calls.length, 1, "an earlier decision short-cuts the review");
  assert.equal((await knowledgeUpdates(harness, target)).length, 1);
  assert.equal((await harness.store.getDocumentationJob(release.id))?.status, "done");
});

test("the scheduled advance runs a due review even when the project has nothing in flight", async () => {
  let time = Date.parse("2026-09-28T10:00:00.000Z");
  const po = productOwner(addsExport);
  const harness = createHarness({ providers: po.providers, recommend: async () => {}, now: () => new Date(time), background: () => {} });
  const target = await project(harness);
  const release = await ship(harness, target, ["Show a word count on each note"]);

  assert.equal(await harness.orchestrator.processDueDocumentationJobs(), 0);
  time += ANALYSIS_GRACE_MS;
  await harness.service.advanceProjectsInFlight();
  assert.equal(po.calls.length, 1);
  assert.equal((await harness.store.getDocumentationJob(release.id))?.status, "done");
  assert.equal((await knowledgeUpdates(harness, target)).length, 1);
  assert.equal(await harness.orchestrator.processDueDocumentationJobs(), 0);
});

test("an approval whose documentation job cannot be stored fails and releases nothing, and the retry owes the review", async () => {
  const po = productOwner(addsExport);
  const harness = createHarness({ providers: po.providers, recommend: async () => {} });
  const target = await project(harness);
  const number = await harness.request(target, "Show a word count on each note");
  const mission = (await harness.store.getMissionByNumber(target.id, number))!;
  assert.equal((await harness.service.executeMerge(OWNER, target.slug, mission.id)).result.ok, true);
  await harness.settle(target);
  const approval = (await harness.store.listDecisions([target.id], { status: "open" })).find((decision) => decision.kind === "release_approval")!;

  const save = harness.store.saveDocumentationJob.bind(harness.store);
  harness.store.saveDocumentationJob = async () => Promise.reject(new Error("database down"));
  await assert.rejects(harness.service.answerDecision(OWNER, approval.id, { optionId: "approve" }), /documentation review could not be scheduled/);
  assert.notEqual((await harness.store.getRelease(approval.releaseId!))?.status, "released");
  assert.equal(await harness.store.getDocumentationJob(approval.releaseId!), undefined);

  harness.store.saveDocumentationJob = save;
  await harness.service.answerDecision(OWNER, approval.id, { optionId: "approve" });
  await harness.orchestrator.idle();
  assert.equal((await harness.store.getRelease(approval.releaseId!))?.status, "released");
  assert.equal((await harness.store.getDocumentationJob(approval.releaseId!))?.status, "done");
  assert.equal((await knowledgeUpdates(harness, target)).length, 1);
});

test("a job left by an approval that failed afterwards is set aside, and a later approval stores it again", async () => {
  const time = Date.parse("2026-09-28T10:00:00.000Z");
  const po = productOwner(addsExport);
  const harness = createHarness({ providers: po.providers, recommend: async () => {}, now: () => new Date(time) });
  const target = await project(harness);
  const number = await harness.request(target, "Show a word count on each note");
  const mission = (await harness.store.getMissionByNumber(target.id, number))!;
  assert.equal((await harness.service.executeMerge(OWNER, target.slug, mission.id)).result.ok, true);
  await harness.settle(target);
  const approval = (await harness.store.listDecisions([target.id], { status: "open" })).find((decision) => decision.kind === "release_approval")!;
  const releaseId = approval.releaseId!;

  // The job is stored, then the approval stops before the release is marked released.
  await harness.store.saveDocumentationJob({ releaseId, projectId: target.id, status: "pending", attempts: 0, dueAt: new Date(time).toISOString(), updatedAt: new Date(time).toISOString() });
  await harness.orchestrator.processDueDocumentationJobs();
  assert.equal(po.calls.length, 0);
  assert.equal((await harness.store.getDocumentationJob(releaseId))?.status, "failed");

  await harness.service.answerDecision(OWNER, approval.id, { optionId: "approve" });
  await harness.orchestrator.idle();
  assert.equal(po.calls.length, 1);
  assert.equal((await harness.store.getDocumentationJob(releaseId))?.status, "done");
});

test("a failed review is retried with backoff and given up after the last attempt", async () => {
  let time = Date.parse("2026-09-28T10:00:00.000Z");
  const po = productOwner(async () => Promise.reject(new Error("model down")));
  const harness = createHarness({ providers: po.providers, recommend: async () => {}, now: () => new Date(time) });
  const target = await project(harness);
  const release = await ship(harness, target, ["Show a word count on each note"]);
  await harness.orchestrator.idle();
  let job = (await harness.store.getDocumentationJob(release.id))!;
  assert.deepEqual([job.status, job.attempts, job.lastError, job.dueAt], ["pending", 1, "model down", new Date(time + analysisRetryDelayMs(1)).toISOString()]);

  for (let attempt = 1; attempt < ANALYSIS_MAX_ATTEMPTS; attempt += 1) {
    time += analysisRetryDelayMs(attempt);
    await harness.orchestrator.processDueDocumentationJobs();
  }
  job = (await harness.store.getDocumentationJob(release.id))!;
  assert.deepEqual([job.status, job.attempts], ["failed", ANALYSIS_MAX_ATTEMPTS]);
  assert.equal(po.calls.length, ANALYSIS_MAX_ATTEMPTS);
  assert.deepEqual(await knowledgeUpdates(harness, target), []);
});

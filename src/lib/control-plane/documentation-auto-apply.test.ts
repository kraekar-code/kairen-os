import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { DocumentationReviewInput, DocumentationReviewOutput } from "./agents/contracts";
import { createSimulationProvider } from "./agents/simulation";
import { attentionItems } from "./attention";
import type { Project, Release } from "./domain/types";
import { createHarness, OWNER, type Harness } from "./test-harness";

/**
 * The "auto-apply-doc-updates" flag (Mission #436): a release's documentation
 * review writes the Product Owner's change straight to the project, through
 * the revision-checked write, records it in the activity and never makes a
 * knowledge_update decision.
 */

const FLAG = "FEATURE_FLAG_AUTO_APPLY_DOC_UPDATES";
let previous: string | undefined;
before(() => {
  previous = process.env[FLAG];
  process.env[FLAG] = "true";
});
after(() => {
  if (previous === undefined) delete process.env[FLAG];
  else process.env[FLAG] = previous;
});

const KNOWLEDGE = "- Use server actions.";
const UPDATED = `${KNOWLEDGE}\n- Notes export as PDF.`;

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

const addsExport = async (input: DocumentationReviewInput): Promise<DocumentationReviewOutput> => ({
  changed: true,
  brief: `${input.brief}\nNotes export as PDF.`,
  knowledge: `${input.knowledge}\n- Notes export as PDF.`,
  summary: "The brief and knowledge now mention the PDF export.",
});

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

async function activity(harness: Harness, target: Project): Promise<string[]> {
  return (await harness.store.listActivity([target.id])).map((entry) => entry.message);
}

test("a release with a feature updates the brief and knowledge once its review completes, with no knowledge_update decision", async () => {
  const po = productOwner(addsExport);
  const harness = createHarness({ providers: po.providers, recommend: async () => {} });
  const target = await harness.createProject({ knowledge: KNOWLEDGE });
  const release = await ship(harness, target, ["Show a word count on each note", "Fix the crash when a screenshot upload fails"]);
  await harness.orchestrator.idle();

  assert.equal(po.calls.length, 1);
  const stored = (await harness.store.getProject(target.id))!;
  assert.equal(stored.knowledge, UPDATED);
  assert.equal(stored.brief, `${target.brief}\nNotes export as PDF.`);
  const job = await harness.store.getDocumentationJob(release.id);
  assert.equal(job?.status, "done");
  assert.equal(job?.decisionId, undefined);
  assert.deepEqual(await knowledgeUpdates(harness, target), []);

  // Needs your attention lists no knowledge_update item.
  const openDecisions = await harness.store.listDecisions([target.id], { status: "open" });
  const items = attentionItems({ slug: target.slug, missions: await harness.store.listMissions(target.id), openDecisions, now: new Date().toISOString(), autoApplyDocUpdates: true });
  assert.equal(
    items.some((item) => item.decision?.kind === "knowledge_update"),
    false,
  );

  // The activity says what was updated.
  assert.ok((await activity(harness, target)).includes(`Updated the brief and knowledge after v${release.version}: The brief and knowledge now mention the PDF export.`));
});

test("a release of bugs and chores only runs no review and leaves the brief and knowledge as they are", async () => {
  const po = productOwner(addsExport);
  const harness = createHarness({ providers: po.providers, recommend: async () => {} });
  const target = await harness.createProject({ knowledge: KNOWLEDGE });
  const release = await ship(harness, target, ["Fix the crash when a screenshot upload fails", "Upgrade the dependencies"]);
  await harness.orchestrator.idle();

  assert.equal(await harness.store.getDocumentationJob(release.id), undefined);
  assert.equal(po.calls.length, 0);
  const stored = (await harness.store.getProject(target.id))!;
  assert.equal(stored.knowledge, KNOWLEDGE);
  assert.equal(stored.brief, target.brief);
  assert.deepEqual(await knowledgeUpdates(harness, target), []);
});

test("a project written elsewhere during the review is updated at its latest revision, keeping the other write", async () => {
  const during = { write: async () => {} };
  const po = productOwner(async (input) => {
    await during.write();
    return addsExport(input);
  });
  const harness = createHarness({ providers: po.providers, recommend: async () => {} });
  const target = await harness.createProject({ knowledge: KNOWLEDGE });
  // Its settings change while the Product Owner reviews: the proposal's revision is stale.
  during.write = async () => void (await harness.store.updateProject({ ...(await harness.store.getProject(target.id))!, name: "Renamed" }));
  await ship(harness, target, ["Show a word count on each note"]);
  await harness.orchestrator.idle();

  const stored = (await harness.store.getProject(target.id))!;
  assert.equal(stored.name, "Renamed");
  assert.equal(stored.knowledge, UPDATED);
  assert.deepEqual(await knowledgeUpdates(harness, target), []);
});

test("switching the flag on hides and locks a knowledge_update left open from before, switching it off restores the accept path, and no new one is made while it is on", async () => {
  const po = productOwner(addsExport);
  const harness = createHarness({ providers: po.providers, recommend: async () => {} });
  const target = await harness.createProject({ knowledge: KNOWLEDGE });
  const attention = async (autoApplyDocUpdates: boolean) =>
    attentionItems({ slug: target.slug, missions: await harness.store.listMissions(target.id), openDecisions: await harness.store.listDecisions([target.id], { status: "open" }), now: new Date().toISOString(), autoApplyDocUpdates });
  const listsUpdate = async (autoApplyDocUpdates: boolean) => (await attention(autoApplyDocUpdates)).some((item) => item.decision?.kind === "knowledge_update");

  // Off: the release's review proposes the change as a decision, and nothing is written.
  process.env[FLAG] = "false";
  await ship(harness, target, ["Show a word count on each note"]);
  await harness.orchestrator.idle();
  const [left] = await knowledgeUpdates(harness, target);
  assert.equal(left?.status, "open");
  assert.equal((await harness.store.getProject(target.id))!.knowledge, KNOWLEDGE);
  assert.equal(await listsUpdate(false), true);

  // On: the decision stays stored but is not listed, and it can be neither accepted nor dismissed.
  process.env[FLAG] = "true";
  assert.equal(await listsUpdate(true), false);
  for (const optionId of ["apply", "dismiss"]) {
    await assert.rejects(harness.service.answerDecision(OWNER, left.id, { optionId }), /applied automatically/);
  }
  assert.equal((await harness.store.getDecision(left.id))?.status, "open");
  assert.equal((await harness.store.getProject(target.id))!.knowledge, KNOWLEDGE);

  // Off again: listed with its buttons, and accepting it writes the change as before.
  process.env[FLAG] = "false";
  assert.equal(await listsUpdate(false), true);
  const accepted = await harness.service.answerDecision(OWNER, left.id, { optionId: "apply" });
  assert.equal(accepted.result.ok, true);
  assert.equal((await harness.store.getProject(target.id))!.knowledge, UPDATED);

  // On: the next release's change is written straight away, with no second decision.
  process.env[FLAG] = "true";
  const next = await ship(harness, target, ["Export notes as PDF"]);
  await harness.orchestrator.idle();
  assert.deepEqual((await knowledgeUpdates(harness, target)).map((decision) => decision.id), [left.id]);
  assert.equal((await harness.store.getProject(target.id))!.knowledge, `${UPDATED}\n- Notes export as PDF.`);
  assert.ok((await activity(harness, target)).some((message) => message.startsWith(`Updated the brief and knowledge after v${next.version}:`)));
});

test("knowledge edited during the review is never overwritten, and the activity says nothing was applied", async () => {
  const during = { write: async () => {} };
  const po = productOwner(async (input) => {
    await during.write();
    return addsExport(input);
  });
  const harness = createHarness({ providers: po.providers, recommend: async () => {} });
  const target = await harness.createProject({ knowledge: KNOWLEDGE });
  during.write = async () => void (await harness.store.updateProject({ ...(await harness.store.getProject(target.id))!, knowledge: "- Written by hand." }));
  const release = await ship(harness, target, ["Show a word count on each note"]);
  await harness.orchestrator.idle();

  const stored = (await harness.store.getProject(target.id))!;
  assert.equal(stored.knowledge, "- Written by hand.");
  // Nothing is written, not even the brief that was not edited.
  assert.equal(stored.brief, target.brief);
  assert.deepEqual(await knowledgeUpdates(harness, target), []);
  assert.equal((await harness.store.getDocumentationJob(release.id))?.status, "done");
  assert.ok((await activity(harness, target)).some((message) => message.startsWith(`Did not update the brief and knowledge after v${release.version}: the knowledge changed`)));
});

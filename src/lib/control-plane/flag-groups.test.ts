import assert from "node:assert/strict";
import test from "node:test";
import { RevisionConflictError } from "./store/store";
import { ValidationError } from "./service";
import { createHarness, OWNER } from "./test-harness";
import { at } from "./testing";

async function setup() {
  const harness = createHarness();
  const project = await harness.createProject();
  return { harness, project, read: async () => (await harness.store.getProject(project.id))! };
}

test("groups are created last in the order, renamed, reordered and ungrouped, each saved and moving the revision", async () => {
  const { harness, project, read } = await setup();
  const service = harness.service;
  let current = await read();
  const start = current.revision;
  current = await service.createFlagGroup(OWNER, project.slug, "Billing & Invoicing", current.revision);
  current = await service.createFlagGroup(OWNER, project.slug, "Search", current.revision);
  assert.deepEqual((await read()).flagGroups?.map((group) => [group.name, group.order]), [["Billing & Invoicing", 0], ["Search", 1]]);
  const [billing, search] = (await read()).flagGroups!;

  current = await service.moveFlagToGroup(OWNER, project.slug, "invoicing", billing.id, current.revision);
  current = await service.moveFlagToGroup(OWNER, project.slug, "recurring-billing", billing.id, current.revision);
  current = await service.renameFlagGroup(OWNER, project.slug, search.id, "Full-text search", current.revision);
  current = await service.reorderFlagGroups(OWNER, project.slug, [search.id, billing.id], current.revision);
  assert.deepEqual((await read()).flagGroups?.map((group) => [group.name, group.order, group.flags]), [["Full-text search", 0, []], ["Billing & Invoicing", 1, ["invoicing", "recurring-billing"]]]);

  current = await service.ungroupFlagGroup(OWNER, project.slug, billing.id, current.revision);
  const stored = await read();
  assert.deepEqual(stored.flagGroups, [{ id: search.id, name: "Full-text search", order: 0, flags: [] }], "the flags are Ungrouped: in no group");
  assert.equal(stored.revision, current.revision);
  assert.equal(stored.revision, start + 7);
});

test("an edit at a stale revision is refused with the conflict and saves nothing", async () => {
  const { harness, project, read } = await setup();
  const stale = (await read()).revision;
  await harness.service.createFlagGroup(OWNER, project.slug, "Billing", stale);
  for (const edit of [
    () => harness.service.createFlagGroup(OWNER, project.slug, "Search", stale),
    () => harness.service.renameFlagGroup(OWNER, project.slug, "any", "Search", stale),
    () => harness.service.reorderFlagGroups(OWNER, project.slug, [], stale),
    () => harness.service.ungroupFlagGroup(OWNER, project.slug, "any", stale),
    () => harness.service.moveFlagToGroup(OWNER, project.slug, "invoicing", null, stale),
  ]) {
    await assert.rejects(edit(), (error) => error instanceof RevisionConflictError && error.entity === "project");
  }
  assert.deepEqual((await read()).flagGroups?.map((group) => group.name), ["Billing"]);
});

test("an invalid edit is a ValidationError on its field", async () => {
  const { harness, project, read } = await setup();
  await assert.rejects(harness.service.createFlagGroup(OWNER, project.slug, " ", (await read()).revision), (error) => error instanceof ValidationError && error.field === "name");
  await assert.rejects(harness.service.ungroupFlagGroup(OWNER, project.slug, "missing", (await read()).revision), (error) => error instanceof ValidationError && error.field === "group");
});

test("the release flag of an incomplete deliverable cannot be moved to another group, with an explanatory message", async () => {
  const { harness, project, read } = await setup();
  let current = await harness.service.createFlagGroup(OWNER, project.slug, "Billing", (await read()).revision);
  current = await harness.service.createFlagGroup(OWNER, project.slug, "Other", current.revision);
  const [billing, other] = (await read()).flagGroups!;
  current = await harness.service.moveFlagToGroup(OWNER, project.slug, "invoicing", billing.id, current.revision);
  // Mission 41 is not known to Kairen yet: the deliverable is incomplete.
  await harness.store.replaceDeliverables(project.id, [{ id: "d-1", projectId: project.id, name: "Invoices", summary: "", missionNumbers: [41], source: "owner", releaseFlag: "invoicing", createdAt: at(0), updatedAt: at(0) }]);

  await assert.rejects(harness.service.moveFlagToGroup(OWNER, project.slug, "invoicing", other.id, current.revision), (error) => error instanceof ValidationError && error.field === "flag" && /invoicing is the release flag of the deliverable "Invoices", which is not complete yet/.test(error.message));
  await assert.rejects(harness.service.ungroupFlagGroup(OWNER, project.slug, billing.id, current.revision), /not complete yet/);
  assert.deepEqual((await read()).flagGroups?.map((group) => group.flags), [["invoicing"], []]);
  // Another flag still moves.
  await harness.service.moveFlagToGroup(OWNER, project.slug, "recurring-billing", other.id, current.revision);
});

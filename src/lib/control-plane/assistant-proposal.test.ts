import assert from "node:assert/strict";
import test from "node:test";
import { confirmProposal, parseProposalForm } from "./assistant-proposal";
import { NotFoundError, ValidationError } from "./service";
import { createHarness, OWNER } from "./test-harness";

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

test("only the editable fields of a card are read, and they are revalidated", () => {
  assert.deepEqual(parseProposalForm(form({ kind: "exploration", question: " Why? ", extra: "ignored" })), { kind: "exploration", question: "Why?" });
  assert.deepEqual(parseProposalForm(form({ kind: "mission", title: "T", request: "R", projectId: "other" })), { kind: "mission", title: "T", request: "R" });
  assert.throws(() => parseProposalForm(form({ kind: "exploration", question: "  " })), ValidationError);
  assert.throws(() => parseProposalForm(form({ kind: "mission", title: "T" })), ValidationError);
  const long = "x".repeat(100_000);
  assert.deepEqual(parseProposalForm(form({ kind: "mission", title: "T", request: long })), { kind: "mission", title: "T", request: long });
  assert.throws(() => parseProposalForm(form({ kind: "delete" })), ValidationError);
});

test("confirming creates the exploration or the mission, and nothing exists before", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  assert.equal((await harness.service.explorations(OWNER, project.slug)).explorations.length, 0);

  const exploration = await confirmProposal(harness.service, OWNER, project.slug, { kind: "exploration", question: "Could we export to PDF?" });
  assert.equal(exploration.kind, "exploration");
  assert.equal((await harness.service.explorations(OWNER, project.slug)).explorations.length, 1);

  const mission = await confirmProposal(harness.service, OWNER, project.slug, { kind: "mission", title: "PDF export", request: "Export notes to PDF" });
  assert.equal(mission.kind, "mission");
  assert.equal((await harness.service.workspace(OWNER, project.slug)).missions.length, 1);
});

test("confirming on a project of another owner is NotFound and creates nothing", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  await assert.rejects(confirmProposal(harness.service, "other_owner", project.slug, { kind: "exploration", question: "Q?" }), NotFoundError);
  await assert.rejects(confirmProposal(harness.service, "other_owner", project.slug, { kind: "mission", title: "T", request: "R" }), NotFoundError);
  assert.equal((await harness.service.explorations(OWNER, project.slug)).explorations.length, 0);
  assert.equal((await harness.service.workspace(OWNER, project.slug)).missions.length, 0);
});

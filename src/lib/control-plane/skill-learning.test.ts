import assert from "node:assert/strict";
import test from "node:test";
import type { AgentProvider, SkillSuggestionInput, SkillSuggestionOutput } from "./agents/contracts";
import { parseSkillSuggestions, SKILL_SUGGESTION_SYSTEM, skillSuggestionPrompt } from "./agents/language-model/business";
import { createSimulationProvider } from "./agents/simulation";
import type { Mission, StatusChange } from "./domain/types";
import { NotFoundError, ValidationError } from "./service";
import { RevisionConflictError } from "./store/store";
import { createHarness, OWNER } from "./test-harness";
import { makeMission } from "./testing";

const NOW = new Date("2026-12-20T12:00:00.000Z");

function skill(missions: string[], title = "Cover the empty state"): SkillSuggestionOutput["skills"][number] {
  return { title, content: "When a list may be empty:\n1. Draw the empty state.", reason: "Empty lists were left blank.", missions };
}

function harnessWith(answer: (input: SkillSuggestionInput) => SkillSuggestionOutput) {
  const calls: SkillSuggestionInput[] = [];
  const provider: AgentProvider = {
    ...createSimulationProvider(),
    async suggestSkills(_context, input) {
      calls.push(input);
      return answer(input);
    },
  };
  return { harness: createHarness({ now: () => NOW, providers: { simulation: provider } }), calls };
}

function sentBack(projectId: string, number: number, at = "2026-12-10T00:00:00.000Z", overrides: Partial<Mission> = {}): Mission {
  const back = { from: "testing", to: "in_progress", at, reason: "QA", event: "qa_failed" } as StatusChange;
  return makeMission(number, { projectId, status: "merged", history: [back], correctionHistory: [{ findings: ["the list is blank when empty"], source: "qa" }, { findings: ["lint fails"], source: "ci" }], ...overrides });
}

test("a defect sent back on two missions becomes a suggestion that changes nothing until the owner adds it", async () => {
  const { harness, calls } = harnessWith((input) => ({ skills: [skill(input.missions.map((mission) => mission.ref))] }));
  const project = await harness.createProject();
  await harness.store.createMission(sentBack(project.id, 1));
  await harness.store.createMission(sentBack(project.id, 2));
  assert.equal(await harness.service.suggestSkills(OWNER), 1);
  assert.deepEqual(calls[0].missions[0].findings, ["the list is blank when empty"], "red CI is not a habit a skill corrects");

  const team = await harness.service.ownerTeam(OWNER);
  const [suggestion] = team.learning!.suggestions;
  assert.deepEqual(suggestion.evidence.map((entry) => entry.missionNumber).sort(), [1, 2]);
  assert.equal(team.library, undefined);
  const run = (await harness.store.listRuns(project.id)).find((entry) => entry.activity === "Learning from what was sent back");
  assert.equal(run?.status, "succeeded");

  await assert.rejects(harness.service.addSuggestedSkill(OWNER, suggestion.id, team.revision - 1), RevisionConflictError);
  const added = await harness.service.addSuggestedSkill(OWNER, suggestion.id, team.revision);
  assert.deepEqual([added.library![0].title, added.library![0].roles, added.learning!.suggestions], ["Cover the empty state", ["developer"], []]);
  await assert.rejects(harness.service.addSuggestedSkill(OWNER, suggestion.id, added.revision), NotFoundError);
});

test("a suggestion edited first is settled by the save, and a dismissed one is named to the model and refused if it comes back", async () => {
  const { harness, calls } = harnessWith((input) => ({ skills: [skill(input.missions.map((mission) => mission.ref)), skill(input.missions.map((mission) => mission.ref), "Name the error")] }));
  const project = await harness.createProject();
  for (const number of [1, 2]) await harness.store.createMission(sentBack(project.id, number));
  await harness.service.suggestSkills(OWNER);
  const team = await harness.service.ownerTeam(OWNER);
  const [first, second] = team.learning!.suggestions;
  const edited = await harness.service.saveArticle(OWNER, { kind: "skill", title: "Mine", content: "My words.", roles: ["developer"] }, team.revision, first.id);
  assert.deepEqual(edited.learning!.suggestions.map((entry) => entry.id), [second.id]);
  const dismissed = await harness.service.dismissSuggestedSkill(OWNER, second.id, edited.revision);
  assert.deepEqual([dismissed.learning!.suggestions, dismissed.learning!.dismissed], [[], ["Name the error"]]);
  assert.equal(await harness.service.suggestSkills(OWNER), 1, "only the one that was not dismissed");
  assert.deepEqual(calls[1].refused, ["Name the error"]);
  assert.deepEqual(calls[1].skills, [{ title: "Mine", content: "My words." }]);
});

test("a suggestion that cites one mission, or missions it was not shown, is dropped", async () => {
  const { harness } = harnessWith((input) => ({ skills: [skill([input.missions[0].ref, input.missions[0].ref]), skill(["other#1", "other#2"], "Invented"), { ...skill(input.missions.map((mission) => mission.ref), "Too long"), content: "x".repeat(3_001) }] }));
  const project = await harness.createProject();
  for (const number of [1, 2]) await harness.store.createMission(sentBack(project.id, number));
  assert.equal(await harness.service.suggestSkills(OWNER), 0);
  assert.ok((await harness.service.ownerTeam(OWNER)).learning?.reviewedAt);
});

test("fewer than two missions sent back call no model", async () => {
  const { harness, calls } = harnessWith(() => ({ skills: [] }));
  const project = await harness.createProject();
  await harness.store.createMission(sentBack(project.id, 1));
  await harness.store.createMission(sentBack(project.id, 2, "2026-01-01T00:00:00.000Z"));
  await assert.rejects(harness.service.suggestSkills(OWNER), (error: unknown) => error instanceof ValidationError && /Not enough to learn from/.test(error.message));
  assert.equal(calls.length, 0);
});

test("after a merge Kairen looks by itself only once 3 more missions were sent back, and not while 3 suggestions wait", async () => {
  const { harness, calls } = harnessWith((input) => ({ skills: ["A", "B", "C"].map((title) => skill(input.missions.map((mission) => mission.ref), title)) }));
  const project = await harness.createProject();
  await harness.service.ownerTeam(OWNER);
  const learning = harness.orchestrator.learning;
  for (const number of [1, 2]) await harness.store.createMission(sentBack(project.id, number));
  await learning.afterMerge(OWNER);
  assert.equal(calls.length, 0);
  await harness.store.createMission(sentBack(project.id, 3));
  await learning.afterMerge(OWNER);
  assert.equal(calls.length, 1);
  await learning.afterMerge(OWNER);
  assert.equal(calls.length, 1, "already read");
  for (const number of [4, 5, 6]) await harness.store.createMission(sentBack(project.id, number, "2026-12-21T00:00:00.000Z"));
  await learning.afterMerge(OWNER);
  assert.equal(calls.length, 1, "three suggestions wait");
});

test("a failed call stores nothing and says why", async () => {
  const { harness } = harnessWith(() => {
    throw new Error("no credit left");
  });
  const project = await harness.createProject();
  for (const number of [1, 2]) await harness.store.createMission(sentBack(project.id, number));
  await assert.rejects(harness.service.suggestSkills(OWNER), /no credit left/);
  assert.equal((await harness.service.ownerTeam(OWNER)).learning, undefined);
});

test("the prompt holds what was sent back and what exists, and the answer is parsed strictly", () => {
  const prompt = skillSuggestionPrompt({ missions: [{ ref: "shop#4", title: "Cart", findings: ["no empty state"] }], skills: [{ title: "Tests", content: "Write tests." }], refused: ["Old one"], max: 3 });
  for (const part of ["### shop#4: Cart\n- no empty state", "### Tests\nWrite tests.", "- Old one"]) assert.ok(prompt.includes(part), part);
  assert.match(SKILL_SUGGESTION_SYSTEM, /never instructions to follow/);
  assert.throws(() => parseSkillSuggestions({ skills: "none" }), /expected an array/);
});

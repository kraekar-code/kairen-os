import assert from "node:assert/strict";
import test from "node:test";
import type { AgentProvider } from "./agents/contracts";
import { createSimulationProvider } from "./agents/simulation";
import { moveMissionToDeliverable, renameDeliverable, setDeliverableReleaseFlag } from "./deliverables";
import { FLAG_NAME_PATTERN, FLAG_NAME_RULE, type Deliverable, type Mission } from "./domain/types";
import { createHarness, OWNER, simulationTeam } from "./test-harness";
import { at } from "./testing";

const stored = (id: string, missionNumbers: number[], extra: Partial<Deliverable> = {}): Deliverable => ({ id, projectId: "project-1", name: id, summary: "", missionNumbers, source: "mission", createdAt: at(0), updatedAt: at(0), ...extra });

test("renaming pins the name and rejects an empty name or an unknown deliverable", () => {
  const list = renameDeliverable([stored("a", [1]), stored("b", [2])], "b", "  Checkout  ", at(5));
  assert.deepEqual(list.map((entry) => [entry.name, entry.namePinned]), [["a", undefined], ["Checkout", true]]);
  assert.throws(() => renameDeliverable(list, "b", " ", at(6)));
  assert.throws(() => renameDeliverable(list, "zzz", "x", at(6)));
});

test("moving a mission pins the memberships it changes, and moving it out excludes it", () => {
  const list = [stored("a", [1, 2]), stored("b", [3]), stored("c", [4])];
  const moved = moveMissionToDeliverable(list, 2, "b", at(5));
  assert.deepEqual(moved.map((entry) => [entry.id, entry.missionNumbers, entry.membersPinned, entry.source]), [["a", [1], true, "owner"], ["b", [2, 3], true, "owner"], ["c", [4], undefined, "mission"]]);
  const out = moveMissionToDeliverable(moved, 3, null, at(6));
  assert.deepEqual(out.find((entry) => entry.id === "b")?.missionNumbers, [2]);
  assert.deepEqual(out.find((entry) => entry.id === "b")?.excludedNumbers, [3]);
  // Moving it back into a deliverable lifts the exclusion.
  const back = moveMissionToDeliverable(out, 3, "c", at(7));
  assert.equal(back.find((entry) => entry.id === "b")?.excludedNumbers, undefined);
  assert.deepEqual(back.find((entry) => entry.id === "c")?.missionNumbers, [3, 4]);
  assert.throws(() => moveMissionToDeliverable(list, 1, "zzz", at(5)));
});

/** A Release Manager that folds every offered mission into one deliverable. */
const foldAll: AgentProvider = {
  ...createSimulationProvider({ delayMs: 0 }),
  async proposeDeliverables(_context, input) {
    const missionNumbers = input.deliverables.flatMap((deliverable) => deliverable.missions.map((mission) => mission.number));
    return { deliverables: [{ name: "Everything", summary: "All of it.", missionNumbers }] };
  },
};

async function setup(provider?: AgentProvider) {
  const harness = createHarness({ providers: provider ? { simulation: provider } : undefined });
  const project = await harness.createProject({}, simulationTeam({ release_manager: provider ? "simulation" : "kairen" }));
  const numbers = [await harness.request(project, "Add search to the notes"), await harness.request(project, "Add tags to the notes"), await harness.request(project, "Add sharing of the notes")];
  return { harness, project, numbers };
}

test("a rename survives a reload and a later Release Manager pass", async () => {
  const { harness, project, numbers } = await setup(foldAll);
  await harness.orchestrator.advanceProject(project.id);
  const [only] = await harness.store.listDeliverables(project.id);
  assert.equal(only.name, "Everything");
  await harness.service.renameDeliverable(OWNER, project.slug, only.id, "Notes toolkit");
  await harness.orchestrator.advanceProject(project.id);
  const after = await harness.store.listDeliverables(project.id);
  assert.deepEqual(after.map((entry) => [entry.name, entry.namePinned, entry.missionNumbers]), [["Notes toolkit", true, [...numbers].sort((a, b) => a - b)]]);
  assert.deepEqual((await harness.service.deliverables(OWNER, project.slug)).map((entry) => entry.name), ["Notes toolkit"]);
});

test("setting a release flag stores it; a bad name is refused with the pattern; removal is refused once a mission has merged", async () => {
  const { harness, project, numbers } = await setup();
  const [first] = [...numbers].sort((a, b) => a - b);
  const target = async () => (await harness.store.listDeliverables(project.id)).find((entry) => entry.missionNumbers.includes(first))!;
  const setStatus = async (status: Mission["status"]) => {
    const mission = (await harness.store.getMissionByNumber(project.id, first))!;
    await harness.store.updateMission({ ...mission, status });
  };
  await setStatus("in_progress");

  const { id, updatedAt } = await target();
  await harness.service.setDeliverableReleaseFlag(OWNER, project.slug, id, "diagnose-flow", updatedAt);
  assert.equal((await target()).releaseFlag, "diagnose-flow");
  assert.deepEqual((await harness.service.deliverables(OWNER, project.slug)).find((entry) => entry.id === id)?.releaseFlag, "diagnose-flow");
  // The flag survives a later derivation pass.
  await harness.orchestrator.advanceProject(project.id);
  assert.equal((await target()).releaseFlag, "diagnose-flow");

  for (const bad of ["Diagnose-Flow", "diagnose--flow", "diagnose_flow", "-diagnose", "a".repeat(65)]) {
    await assert.rejects(harness.service.setDeliverableReleaseFlag(OWNER, project.slug, id, bad), (error: Error) => error.name === "ValidationError" && error.message.includes(FLAG_NAME_PATTERN.source) && error.message === `A release flag needs ${FLAG_NAME_RULE}`);
  }
  assert.equal((await target()).releaseFlag, "diagnose-flow");
  // A page loaded before the last change is refused.
  await assert.rejects(harness.service.setDeliverableReleaseFlag(OWNER, project.slug, id, "other-flow", updatedAt), /changed since this page was loaded/);

  // Every integrated status counts as merged: removing or swapping the flag is refused.
  for (const status of ["merged", "ready_for_release", "released"] as const) {
    await setStatus(status);
    await assert.rejects(harness.service.setDeliverableReleaseFlag(OWNER, project.slug, id, ""), (error: Error) => error.name === "ValidationError" && /cannot be removed: the merged code of mission #\d+ is gated by it/.test(error.message));
    await assert.rejects(harness.service.setDeliverableReleaseFlag(OWNER, project.slug, id, "other-flow"), /cannot be changed: the merged code of mission #\d+ is gated by it/);
    assert.equal((await target()).releaseFlag, "diagnose-flow");
  }
  // Setting the same flag again is not a removal.
  await harness.service.setDeliverableReleaseFlag(OWNER, project.slug, id, "diagnose-flow");

  await setStatus("in_progress");
  await harness.service.setDeliverableReleaseFlag(OWNER, project.slug, id, "  ");
  assert.equal("releaseFlag" in (await target()), false);
});

test("setting a release flag on an unknown deliverable is refused", async () => {
  const { harness, project } = await setup();
  await assert.rejects(harness.service.setDeliverableReleaseFlag(OWNER, project.slug, "zzz", "diagnose-flow"), /Deliverable not found/);
  assert.throws(() => setDeliverableReleaseFlag([stored("a", [1])], "zzz", "diagnose-flow", at(1)));
  assert.deepEqual(setDeliverableReleaseFlag([stored("a", [1])], "a", "diagnose-flow", at(1))[0].releaseFlag, "diagnose-flow");
});

test("a mission moved into another deliverable, or out of all of them, stays there through later passes", async () => {
  const { harness, project, numbers } = await setup();
  const [first, second, third] = [...numbers].sort((a, b) => a - b);
  assert.equal((await harness.store.listDeliverables(project.id)).length, 3);
  const idOf = async (number: number) => (await harness.store.listDeliverables(project.id)).find((entry) => entry.missionNumbers.includes(number))!.id;

  await harness.service.moveMissionToDeliverable(OWNER, project.slug, first, await idOf(second));
  await harness.orchestrator.advanceProject(project.id);
  assert.deepEqual((await harness.store.listDeliverables(project.id)).map((entry) => entry.missionNumbers), [[first, second], [third]]);

  await harness.service.moveMissionToDeliverable(OWNER, project.slug, third, null);
  await harness.orchestrator.advanceProject(project.id);
  const list = await harness.store.listDeliverables(project.id);
  // The emptied deliverable stays as the holder of the exclusion; it has no mission to show.
  assert.deepEqual(list.map((entry) => entry.missionNumbers), [[first, second], []]);
  assert.deepEqual(list[1].excludedNumbers, [third]);
});

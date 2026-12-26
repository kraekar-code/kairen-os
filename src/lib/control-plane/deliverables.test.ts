import assert from "node:assert/strict";
import test from "node:test";
import { deriveDeliverables } from "./deliverables";
import type { Deliverable, Mission } from "./domain/types";
import { at, makeMission } from "./testing";

const titles = new Map([["exploration-1", "Billing overhaul"]]);
const derive = (missions: Mission[], existing: Deliverable[] = [], now = at(10)) =>
  deriveDeliverables({ projectId: "project-1", missions, explorationTitles: titles, existing, now });
const summary = (list: Deliverable[]) => list.map((entry) => [entry.name, entry.missionNumbers, entry.source]);

test("two unreleased missions from one exploration derive one deliverable named after the exploration", () => {
  const exploration = { id: "exploration-1", number: 1 };
  const list = derive([makeMission(1, { exploration }), makeMission(2, { exploration, type: "bug" }), makeMission(3)]);
  assert.deepEqual(summary(list), [
    ["Billing overhaul", [1, 2], "exploration"],
    ["Mission 3", [3], "mission"],
  ]);
});

test("unreleased parts of a split share a deliverable named after the parent mission, released or not", () => {
  const splitFrom = { id: "mission-1", number: 1 };
  const parts = [makeMission(2, { splitFrom, type: "chore" }), makeMission(3, { splitFrom })];
  assert.deepEqual(summary(derive([makeMission(1, { status: "released", title: "Big feature" }), ...parts])), [["Big feature", [2, 3], "split"]]);
  assert.deepEqual(summary(derive([makeMission(1, { status: "ready", title: "Big feature" }), ...parts])), [["Big feature", [1, 2, 3], "split"]]);
});

test("missions linked by dependsOn share a deliverable, transitively", () => {
  const list = derive([makeMission(1), makeMission(2, { dependsOn: ["mission-1"] }), makeMission(3, { dependsOn: ["mission-2"], type: "improvement" }), makeMission(4)]);
  assert.deepEqual(summary(list), [
    ["Mission 1", [1, 2, 3], "dependency"],
    ["Mission 4", [4], "mission"],
  ]);
});

test("an unlinked feature or design mission is its own deliverable, other unlinked types are in none, released ones are never included", () => {
  const list = derive([
    makeMission(1, { type: "feature" }),
    makeMission(2, { type: "design" }),
    makeMission(3, { type: "bug" }),
    makeMission(4, { type: "improvement" }),
    makeMission(5, { type: "chore" }),
    makeMission(6, { status: "released" }),
    makeMission(7, { dependsOn: ["mission-6"] }),
    makeMission(8, { status: "cancelled" }),
  ]);
  assert.deepEqual(list.map((entry) => entry.missionNumbers), [[1], [2], [7]]);
});

test("a released mission does not link the missions around it", () => {
  const exploration = { id: "exploration-1", number: 1 };
  const list = derive([makeMission(1, { exploration, status: "released" }), makeMission(2, { exploration }), makeMission(3, { exploration })]);
  assert.deepEqual(list.map((entry) => entry.missionNumbers), [[2, 3]]);
});

test("derivation is stable: running again keeps ids, creation dates and untouched records", () => {
  const missions = [makeMission(1), makeMission(2, { dependsOn: ["mission-1"] })];
  const first = derive(missions);
  const again = derive(missions, first, at(20));
  assert.deepEqual(again, first);
  const grown = derive([...missions, makeMission(3, { dependsOn: ["mission-2"] })], first, at(30));
  assert.equal(grown[0].id, first[0].id);
  assert.equal(grown[0].createdAt, first[0].createdAt);
  assert.deepEqual(grown[0].missionNumbers, [1, 2, 3]);
  assert.equal(grown[0].updatedAt, at(30));
});

test("an owner-pinned name is kept while derivation runs again, even as the group grows", () => {
  const exploration = { id: "exploration-1", number: 1 };
  const first = derive([makeMission(1, { exploration }), makeMission(2, { exploration })]);
  const pinned = [{ ...first[0], name: "Pay better", namePinned: true }];
  const list = derive([makeMission(1, { exploration }), makeMission(2, { exploration }), makeMission(3, { exploration })], pinned);
  assert.deepEqual(summary(list), [["Pay better", [1, 2, 3], "exploration"]]);
  assert.equal(list[0].namePinned, true);
  assert.equal(list[0].id, first[0].id);
});

test("an owner-pinned membership is kept, those missions leave derivation, and finished members drop out", () => {
  const exploration = { id: "exploration-1", number: 1 };
  const missions = [makeMission(1, { exploration }), makeMission(2, { exploration }), makeMission(3, { exploration }), makeMission(4)];
  const stored: Deliverable = {
    id: "d-owner",
    projectId: "project-1",
    name: "Hand picked",
    summary: "",
    missionNumbers: [2, 4, 9],
    source: "owner",
    namePinned: true,
    membersPinned: true,
    createdAt: at(0),
    updatedAt: at(0),
  };
  const list = derive(missions, [stored]);
  assert.deepEqual(summary(list), [
    ["Billing overhaul", [1, 3], "exploration"],
    ["Hand picked", [2, 4], "owner"],
  ]);
  const afterRelease = derive(missions.map((mission) => (mission.number === 2 || mission.number === 4 ? { ...mission, status: "released" as const } : mission)), [stored]);
  assert.deepEqual(summary(afterRelease), [["Billing overhaul", [1, 3], "exploration"]]);
});

test("a deliverable with an accepted release flag keeps its members, name and flag through derivation; an owner pin still wins and released members drop out", () => {
  const missions = [makeMission(1), makeMission(2), makeMission(3), makeMission(4)];
  const flagged: Deliverable = { id: "d-flag", projectId: "project-1", name: "Notes search", summary: "Find notes.", missionNumbers: [1, 2, 3], source: "dependency", releaseFlag: "notes-search", createdAt: at(0), updatedAt: at(0) };
  const list = derive(missions, [flagged]);
  assert.deepEqual(list[0], flagged);
  assert.deepEqual(summary(list), [["Notes search", [1, 2, 3], "dependency"], ["Mission 4", [4], "mission"]]);
  const pinned: Deliverable = { ...flagged, id: "a-pin", name: "Mine", releaseFlag: undefined, missionNumbers: [3], source: "owner", membersPinned: true };
  const withPin = derive(missions.map((mission) => (mission.number === 1 ? { ...mission, status: "released" as const } : mission)), [flagged, pinned]);
  assert.deepEqual(withPin.map((entry) => [entry.id, entry.missionNumbers, entry.releaseFlag ?? null]), [["d-flag", [2], "notes-search"], ["a-pin", [3], null], ["deliverable-project-1-4", [4], null]]);
});

test("a mission the owner moved out of every deliverable stays out on later passes and after a reload", () => {
  const exploration = { id: "exploration-1", number: 1 };
  const missions = [makeMission(1, { exploration }), makeMission(2, { exploration }), makeMission(3, { type: "bug" })];
  const first = derive(missions);
  assert.deepEqual(first[0].missionNumbers, [1, 2]);
  // The owner pins the membership to [1]: mission 2 is excluded.
  const edited: Deliverable = { ...first[0], missionNumbers: [1], membersPinned: true, excludedNumbers: [2] };
  const list = derive(missions, [edited]);
  assert.deepEqual(summary(list), [["Billing overhaul", [1], "owner"]]);
  // Reload: the stored JSON document comes back and further passes keep it out, even as new missions arrive.
  const reloaded = JSON.parse(JSON.stringify(list)) as Deliverable[];
  const later = derive([...missions, makeMission(4, { exploration })], reloaded, at(20));
  assert.deepEqual(summary(later), [
    ["Billing overhaul", [1], "owner"],
    ["Billing overhaul", [4], "exploration"],
  ]);
  assert.deepEqual(later[0].excludedNumbers, [2]);
  // Once the excluded mission is released the exclusion is dropped.
  const released = derive(missions.map((mission) => (mission.number === 2 ? { ...mission, status: "released" as const } : mission)), reloaded, at(30));
  assert.equal(released[0].excludedNumbers, undefined);
});

test("an owner who empties a deliverable keeps its exclusions", () => {
  const missions = [makeMission(1), makeMission(2)];
  const stored: Deliverable = { id: "d-owner", projectId: "project-1", name: "Empty", summary: "", missionNumbers: [], source: "owner", membersPinned: true, excludedNumbers: [1], createdAt: at(0), updatedAt: at(0) };
  const list = derive(missions, [stored]);
  assert.deepEqual(list.map((entry) => entry.missionNumbers), [[2], []]);
});

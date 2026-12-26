import assert from "node:assert/strict";
import test from "node:test";
import type { Mission, Release } from "./domain/types";
import { sortByLatestRelease } from "./release-order";
import { at, makeMission } from "./testing";

function release(id: string, missionIds: string[], releasedAt?: string): Pick<Release, "id" | "missionIds" | "releasedAt"> {
  return { id, missionIds, ...(releasedAt ? { releasedAt } : {}) };
}

function released(number: number, releaseId?: string): Mission {
  return makeMission(number, { status: "released", ...(releaseId ? { releaseId } : {}) });
}

const numbers = (missions: readonly Mission[]) => missions.map((mission) => mission.number);

test("released missions run from the most recent release to the oldest (Mission #59)", () => {
  const releases = [release("r1", ["mission-1", "mission-15"], at(0)), release("r2", ["mission-4"], at(60)), release("r3", ["mission-2"], at(30))];
  const missions = [released(1, "r1"), released(15, "r1"), released(4, "r2"), released(2, "r3")];
  assert.deepEqual(numbers(sortByLatestRelease(missions, releases)), [4, 2, 15, 1]);
  assert.deepEqual(numbers(sortByLatestRelease([...missions].reverse(), releases)), [4, 2, 15, 1], "stable whatever order they arrive in");
});

test("missions not released yet come before every released one, highest number first (Mission #59)", () => {
  const releases = [release("r1", ["mission-9"], at(0))];
  const missions = [released(9, "r1"), makeMission(3, { status: "ready" }), makeMission(12, { status: "in_progress" }), makeMission(7, { status: "refining" })];
  assert.deepEqual(numbers(sortByLatestRelease(missions, releases)), [12, 7, 3, 9]);
});

test("missions of the same release run by number, highest first (Mission #59)", () => {
  const releases = [release("r1", ["mission-5", "mission-20", "mission-11"], at(10))];
  const missions = [released(5, "r1"), released(20, "r1"), released(11, "r1")];
  assert.deepEqual(numbers(sortByLatestRelease(missions, releases)), [20, 11, 5]);
});

test("the release is found from its mission list when the mission has no releaseId (Mission #59)", () => {
  const releases = [release("r1", ["mission-1"], at(0)), release("r2", ["mission-2"], at(60))];
  assert.deepEqual(numbers(sortByLatestRelease([released(1), released(2)], releases)), [2, 1]);
});

test("a released mission whose release is missing or undated goes after the dated ones (Mission #59)", () => {
  const releases = [release("r1", ["mission-1"], at(0)), release("undated", ["mission-30"]), release("bad", ["mission-31"], "not a date")];
  const missions = [released(30, "undated"), released(40, "gone"), released(31, "bad"), released(1, "r1"), makeMission(2, { status: "ready" })];
  assert.deepEqual(numbers(sortByLatestRelease(missions, releases)), [2, 1, 40, 31, 30]);
  assert.deepEqual(numbers(sortByLatestRelease(missions, [])), [2, 40, 31, 30, 1], "no release records at all");
});

test("the input list is left as it was (Mission #59)", () => {
  const missions = [makeMission(1), makeMission(2)];
  sortByLatestRelease(missions, []);
  assert.deepEqual(numbers(missions), [1, 2]);
});

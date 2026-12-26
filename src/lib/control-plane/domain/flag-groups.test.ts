import assert from "node:assert/strict";
import test from "node:test";
import { at, makeMission } from "../testing";
import { createFlagGroup, lockedFlags, moveFlagToGroup, orderedFlagGroups, pendingActivationFlags, renameFlagGroup, reorderFlagGroups, ungroupFlagGroup, type FlagGroupEdit } from "./flag-groups";
import type { Deliverable, FlagGroup } from "./types";

const groupsOf = (edit: FlagGroupEdit): FlagGroup[] => {
  assert.equal(edit.ok, true, edit.ok ? "" : edit.error);
  return edit.ok ? edit.groups : [];
};
const errorOf = (edit: FlagGroupEdit): string => (edit.ok ? assert.fail("the edit was not refused") : edit.error);

const billing: FlagGroup = { id: "g-1", name: "Billing", order: 0, flags: ["invoicing", "recurring-billing"] };
const search: FlagGroup = { id: "g-2", name: "Search", order: 1, flags: ["full-text"] };

function deliverable(overrides: Partial<Deliverable> = {}): Deliverable {
  return { id: "d-1", projectId: "project-1", name: "Billing", summary: "", missionNumbers: [1, 2], source: "mission", releaseFlag: "invoicing", createdAt: at(0), updatedAt: at(0), ...overrides };
}

test("a created group is empty, trimmed and last in the order; an empty, too long or duplicate name is refused", () => {
  const groups = groupsOf(createFlagGroup([search, billing], "g-3", "  Notifications  "));
  assert.deepEqual(groups.map((group) => [group.id, group.order]), [["g-1", 0], ["g-2", 1], ["g-3", 2]]);
  assert.deepEqual(groups[2], { id: "g-3", name: "Notifications", order: 2, flags: [] });
  assert.match(errorOf(createFlagGroup([], "g-3", "   ")), /name/);
  assert.match(errorOf(createFlagGroup([], "g-3", "x".repeat(81))), /at most 80/);
  assert.match(errorOf(createFlagGroup([billing], "g-3", "billing")), /already named billing/);
});

test("renaming keeps a group's flags and place; an unknown group or another group's name is refused", () => {
  const groups = groupsOf(renameFlagGroup([billing, search], "g-1", "Billing & Invoicing"));
  assert.deepEqual(groups[0], { ...billing, name: "Billing & Invoicing" });
  assert.deepEqual(groupsOf(renameFlagGroup([billing], "g-1", "BILLING"))[0].name, "BILLING", "a group can change its own name's case");
  assert.match(errorOf(renameFlagGroup([billing], "missing", "Other")), /no longer exists/);
  assert.match(errorOf(renameFlagGroup([billing, search], "g-2", "Billing")), /already named/);
});

test("reordering follows the ids given and renumbers the order; ids that are not every group once are refused", () => {
  assert.deepEqual(groupsOf(reorderFlagGroups([billing, search], ["g-2", "g-1"])), [{ ...search, order: 0 }, { ...billing, order: 1 }]);
  assert.match(errorOf(reorderFlagGroups([billing, search], ["g-2"])), /reload the page/);
  assert.match(errorOf(reorderFlagGroups([billing, search], ["g-2", "g-2"])), /reload the page/);
  assert.match(errorOf(reorderFlagGroups([billing, search], ["g-2", "g-9"])), /reload the page/);
  assert.deepEqual(orderedFlagGroups([{ ...search, order: 4 }, { ...billing, order: 2 }]).map((group) => [group.id, group.order]), [["g-1", 0], ["g-2", 1]]);
});

test("ungrouping removes the group only: its flags are then in no group, and the others are renumbered", () => {
  const groups = groupsOf(ungroupFlagGroup([billing, search], "g-1"));
  assert.deepEqual(groups, [{ ...search, order: 0 }]);
  assert.match(errorOf(ungroupFlagGroup([billing], "missing")), /no longer exists/);
});

test("a flag moves into a group (last) out of the one it was in, or to Ungrouped", () => {
  const moved = groupsOf(moveFlagToGroup([billing, search], "invoicing", "g-2"));
  assert.deepEqual(moved.map((group) => group.flags), [["recurring-billing"], ["full-text", "invoicing"]]);
  const ungrouped = groupsOf(moveFlagToGroup([billing, search], "full-text", null));
  assert.deepEqual(ungrouped.map((group) => group.flags), [["invoicing", "recurring-billing"], []]);
  assert.deepEqual(groupsOf(moveFlagToGroup([search], "new-flag", "g-2"))[0].flags, ["full-text", "new-flag"]);
  assert.match(errorOf(moveFlagToGroup([billing], "Not A Flag", "g-1")), /kebab-case/);
  assert.match(errorOf(moveFlagToGroup([billing], "invoicing", "missing")), /no longer exists/);
});

test("the release flag of an incomplete deliverable cannot change group, nor be ungrouped, with the deliverable named", () => {
  const locked = lockedFlags([makeMission(1, { status: "merged" }), makeMission(2, { status: "in_progress" })], [deliverable()], []);
  assert.deepEqual([...locked.keys()], ["invoicing"]);
  assert.match(errorOf(moveFlagToGroup([billing, search], "invoicing", "g-2", locked)), /invoicing is the release flag of the deliverable "Billing", which is not complete yet/);
  assert.match(errorOf(moveFlagToGroup([billing, search], "invoicing", null, locked)), /not complete yet/);
  assert.match(errorOf(ungroupFlagGroup([billing, search], "g-1", locked)), /not complete yet/);
  // Its other flags still move, and staying in its own group is no move.
  assert.equal(moveFlagToGroup([billing, search], "recurring-billing", "g-2", locked).ok, true);
  assert.equal(moveFlagToGroup([billing, search], "invoicing", "g-1", locked).ok, true);
});

test("a release flag is locked until every mission of its deliverable is merged, and never once a release activated it", () => {
  const flagsLocked = (statuses: Array<"merged" | "in_progress" | "cancelled" | "released">, missionNumbers = [1, 2], activated: string[] = []) =>
    [...lockedFlags(statuses.map((status, index) => makeMission(index + 1, { status })), [deliverable({ missionNumbers }), deliverable({ id: "d-2", releaseFlag: undefined })], [{ activatedFlags: activated }]).keys()];
  assert.deepEqual(flagsLocked(["merged", "in_progress"]), ["invoicing"]);
  assert.deepEqual(flagsLocked(["merged"], [1, 2]), ["invoicing"], "a mission Kairen does not know yet keeps it incomplete");
  assert.deepEqual(flagsLocked(["merged", "merged"]), []);
  assert.deepEqual(flagsLocked(["merged", "cancelled"]), [], "a cancelled mission does not count");
  assert.deepEqual(flagsLocked(["cancelled", "cancelled"]), []);
  assert.deepEqual(flagsLocked(["merged", "in_progress"], [1, 2], ["invoicing"]), []);
});

test("a release flag is pending activation once its deliverable is complete, until a release activates it", () => {
  const pending = (statuses: Array<"merged" | "in_progress" | "cancelled" | "released">, activated: string[] = []) =>
    [...pendingActivationFlags(statuses.map((status, index) => makeMission(index + 1, { status })), [deliverable()], [{ activatedFlags: activated }])];
  assert.deepEqual(pending(["merged", "released"]), ["invoicing"]);
  assert.deepEqual(pending(["merged", "cancelled"]), ["invoicing"]);
  assert.deepEqual(pending(["merged", "in_progress"]), [], "incomplete: not pending yet");
  assert.deepEqual(pending(["cancelled", "cancelled"]), [], "nothing left to ship");
  assert.deepEqual(pending(["merged", "merged"], ["invoicing"]), [], "a release activated it");
});

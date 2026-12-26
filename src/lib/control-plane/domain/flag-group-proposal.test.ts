import assert from "node:assert/strict";
import test from "node:test";
import { at } from "../testing";
import { applyFlagGroupProposal, parseFlagGroupProposal, sameFlagGrouping, type FlagGroupProposalResult } from "./flag-groups";
import type { Deliverable, FlagGroup } from "./types";

const known = new Set(["invoicing", "recurring-billing", "full-text", "cockpit-overview"]);
const reasonOf = (result: FlagGroupProposalResult): string => (result.ok ? assert.fail("the proposal was not rejected") : result.reason);

const invoicing: FlagGroup = { id: "g-1", name: "Invoicing", order: 0, flags: ["invoicing"] };
const recurring: FlagGroup = { id: "g-2", name: "Recurring billing", order: 1, flags: ["recurring-billing"] };
const search: FlagGroup = { id: "g-3", name: "Search", order: 2, flags: ["full-text"] };

test("a valid proposal is kept with trimmed names and rationale", () => {
  const parsed = parseFlagGroupProposal({ groups: [{ name: "  Billing &  Invoicing ", flags: ["invoicing", "recurring-billing"] }, { name: "Search", flags: ["full-text"] }], rationale: " Both gate the same deliverable. " }, known);
  assert.deepEqual(parsed, {
    ok: true,
    groups: [
      { name: "Billing & Invoicing", flags: ["invoicing", "recurring-billing"] },
      { name: "Search", flags: ["full-text"] },
    ],
    rationale: "Both gate the same deliverable.",
  });
});

test("a proposal naming a flag the default branch does not declare is rejected whole", () => {
  assert.match(reasonOf(parseFlagGroupProposal({ groups: [{ name: "Billing", flags: ["invoicing", "ghost-flag"] }], rationale: "" }, known)), /ghost-flag is not declared/);
});

test("a proposal assigning a flag to two groups, or twice to one, is rejected whole", () => {
  assert.match(
    reasonOf(parseFlagGroupProposal({ groups: [{ name: "Billing", flags: ["invoicing"] }, { name: "Money", flags: ["invoicing"] }], rationale: "" }, known)),
    /invoicing is in more than one group/,
  );
  assert.match(reasonOf(parseFlagGroupProposal({ groups: [{ name: "Billing", flags: ["invoicing", "invoicing"] }], rationale: "" }, known)), /more than one group/);
});

test("a malformed proposal is rejected: no list, no group, unnamed, duplicate name, too long, empty or non-string flags", () => {
  for (const value of [
    null,
    "groups",
    {},
    { groups: "Billing" },
    { groups: [] },
    { groups: [null] },
    { groups: [{ name: "  ", flags: ["invoicing"] }] },
    { groups: [{ name: "x".repeat(81), flags: ["invoicing"] }] },
    { groups: [{ name: "Billing", flags: ["invoicing"] }, { name: "billing", flags: ["full-text"] }] },
    { groups: [{ name: "Billing", flags: [] }] },
    { groups: [{ name: "Billing" }] },
    { groups: [{ name: "Billing", flags: [42] }] },
  ]) {
    assert.equal(parseFlagGroupProposal(value, known).ok, false, JSON.stringify(value));
  }
});

test("accepting replaces the grouping, keeps the id of a group of the same name and leaves out flags Ungrouped", () => {
  const ids = ["new-1", "new-2"];
  const edit = applyFlagGroupProposal([invoicing, recurring, search], [{ name: "Billing & Invoicing", flags: ["invoicing", "recurring-billing"] }, { name: "search", flags: ["full-text"] }], () => ids.shift()!);
  assert.deepEqual(edit, {
    ok: true,
    groups: [
      { id: "new-1", name: "Billing & Invoicing", order: 0, flags: ["invoicing", "recurring-billing"] },
      { id: "g-3", name: "search", order: 1, flags: ["full-text"] },
    ],
  });
  const partial = applyFlagGroupProposal([invoicing, search], [{ name: "Search", flags: ["full-text"] }], () => "unused");
  assert.deepEqual(partial.ok && partial.groups, [{ ...search, order: 0 }], "invoicing is left out, so Ungrouped");
});

test("accepting is refused when it would move the release flag of an incomplete deliverable", () => {
  const deliverable: Deliverable = { id: "d-1", projectId: "project-1", name: "Invoicing", summary: "", missionNumbers: [1], source: "mission", releaseFlag: "invoicing", createdAt: at(0), updatedAt: at(0) };
  const locked = new Map([["invoicing", deliverable]]);
  const moved = applyFlagGroupProposal([invoicing, recurring], [{ name: "Billing", flags: ["invoicing", "recurring-billing"] }], () => "new-1", locked);
  assert.equal(moved.ok, false);
  assert.match(moved.ok ? "" : moved.error, /release flag of the deliverable "Invoicing"/);
  const kept = applyFlagGroupProposal([invoicing, recurring], [{ name: "Invoicing", flags: ["invoicing", "recurring-billing"] }], () => "new-1", locked);
  assert.equal(kept.ok, true, "the locked flag stays in its group");
});

test("sameFlagGrouping compares names, order and flags, ignoring empty groups", () => {
  assert.equal(sameFlagGrouping([invoicing, { id: "g-9", name: "Empty", order: 1, flags: [] }], [{ name: "Invoicing", flags: ["invoicing"] }]), true);
  assert.equal(sameFlagGrouping([invoicing, recurring], [{ name: "Recurring billing", flags: ["recurring-billing"] }, { name: "Invoicing", flags: ["invoicing"] }]), false);
});

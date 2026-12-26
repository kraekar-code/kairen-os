import assert from "node:assert/strict";
import test from "node:test";
import type { AgentProvider, DeliverableProposalOutput } from "./agents/contracts";
import { createSimulationProvider } from "./agents/simulation";
import { applyDeliverableProposal, parseDeliverableProposal } from "./deliverables";
import type { Deliverable } from "./domain/types";
import { createHarness, simulationTeam } from "./test-harness";
import { at } from "./testing";

const allowed = new Set([1, 2, 3]);
const group = (missionNumbers: unknown, name: unknown = "Billing", summary: unknown = "Pay by card.") => ({ deliverables: [{ name, summary, missionNumbers }] });

test("the parser accepts a valid regrouping and sorts its missions", () => {
  const result = parseDeliverableProposal({ deliverables: [{ name: " Billing ", summary: "Pay by card.", missionNumbers: [2, 1] }, { name: "Search", summary: "Find notes.", missionNumbers: [3] }] }, allowed);
  assert.deepEqual(result, { ok: true, deliverables: [{ name: "Billing", summary: "Pay by card.", missionNumbers: [1, 2] }, { name: "Search", summary: "Find notes.", missionNumbers: [3] }] });
});

test("the parser rejects the whole proposal for an unknown or released mission, a repeated mission or a malformed entry", () => {
  const rejected = (value: unknown) => assert.equal(parseDeliverableProposal(value, allowed).ok, false);
  rejected(group([1, 9]));
  rejected({ deliverables: [{ name: "A", summary: "a", missionNumbers: [1] }, { name: "B", summary: "b", missionNumbers: [2, 1] }] });
  rejected(group([1, 1]));
  rejected(group([]));
  rejected(group([1.5]));
  rejected(group(["1"]));
  rejected(group([1], ""));
  rejected(group([1], "A", " "));
  rejected({ deliverables: "none" });
  rejected(null);
});

const stored = (id: string, missionNumbers: number[], extra: Partial<Deliverable> = {}): Deliverable => ({
  id,
  projectId: "p",
  name: `Name ${id}`,
  summary: "s",
  missionNumbers,
  source: "mission",
  createdAt: at(1),
  updatedAt: at(1),
  ...extra,
});

test("an accepted proposal replaces the derived groups it covers, keeps the others, and leaves owner-pinned memberships alone", () => {
  const derived = [stored("a", [1]), stored("b", [2]), stored("c", [3, 4]), stored("pinned", [5], { membersPinned: true, source: "owner" })];
  const result = applyDeliverableProposal({ projectId: "p", derived, proposal: [{ name: "Merged", summary: "One thing.", missionNumbers: [1, 2, 3] }], existing: derived, now: at(5) });
  assert.deepEqual(result.map((entry) => [entry.name, entry.missionNumbers]), [["Merged", [1, 2, 3]], ["Name c", [4]], ["Name pinned", [5]]]);
  assert.equal(result[0].summary, "One thing.");
  assert.equal(result[0].id, "a");
});

test("an owner-pinned name survives an accepted proposal", () => {
  const derived = [stored("a", [1], { name: "Mine", namePinned: true }), stored("b", [2])];
  const result = applyDeliverableProposal({ projectId: "p", derived, proposal: [{ name: "Model name", summary: "x", missionNumbers: [1, 2] }], existing: derived, now: at(5) });
  assert.equal(result.length, 1);
  assert.equal(result[0].name, "Mine");
  assert.equal(result[0].namePinned, true);
  assert.equal(result[0].summary, "x");
});

test("a proposal that merges two name-pinned deliverables keeps both pinned names, also through a later pass", () => {
  const derived = [stored("a", [1], { name: "Mine", namePinned: true }), stored("b", [2], { name: "Yours", namePinned: true }), stored("c", [3])];
  const proposal = [{ name: "Model name", summary: "x", missionNumbers: [1, 2, 3] }];
  const first = applyDeliverableProposal({ projectId: "p", derived, proposal, existing: derived, now: at(5) });
  assert.deepEqual(first.map((entry) => [entry.id, entry.name, entry.namePinned, entry.missionNumbers]), [["a", "Mine", true, [1, 3]], ["b", "Yours", true, [2]]]);
  const later = applyDeliverableProposal({ projectId: "p", derived, proposal, existing: first, now: at(6) });
  assert.deepEqual(later.map((entry) => [entry.id, entry.name, entry.namePinned]), [["a", "Mine", true], ["b", "Yours", true]]);
});

test("a proposal never regroups or re-flags a deliverable with an accepted release flag", () => {
  const derived = [stored("flagged", [1, 2], { releaseFlag: "notes-search", proposedReleaseFlag: "other" }), stored("b", [3]), stored("c", [4])];
  const proposal = [
    { name: "Taken over", summary: "x", missionNumbers: [1, 2, 3], proposedReleaseFlag: "notes-everything" },
    { name: "Only flagged", summary: "y", missionNumbers: [1, 2], proposedReleaseFlag: "notes-again" },
  ];
  const result = applyDeliverableProposal({ projectId: "p", derived, proposal, existing: derived, now: at(5) });
  assert.deepEqual(result[0], derived[0]);
  assert.deepEqual(result.map((entry) => [entry.id, entry.missionNumbers, entry.releaseFlag ?? null]), [["flagged", [1, 2], "notes-search"], ["b", [3], null], ["c", [4], null]]);
  assert.equal(result[1].name, "Taken over");
  assert.equal(result.filter((entry) => entry.releaseFlag === "notes-search").length, 1);
  // The accepted flag's name is not proposed for another deliverable either.
  const again = applyDeliverableProposal({ projectId: "p", derived, proposal: [{ name: "Other", summary: "z", missionNumbers: [3, 4], proposedReleaseFlag: "notes-search" }], existing: derived, now: at(5) });
  assert.deepEqual(again.map((entry) => [entry.id, entry.releaseFlag ?? null, entry.proposedReleaseFlag ?? null]), [["flagged", "notes-search", "other"], ["b", null, null]]);
});

async function twoFeatures(provider: AgentProvider | undefined, releaseManager: string, now?: () => Date) {
  const harness = createHarness({ providers: provider ? { simulation: provider } : undefined, now });
  const project = await harness.createProject({}, simulationTeam({ release_manager: releaseManager }));
  const first = await harness.request(project, "Add search to the notes");
  const second = await harness.request(project, "Add tags to the notes");
  return { harness, project, numbers: [first, second] };
}

test("a valid proposal from a language-model Release Manager is stored and replaces the derived grouping", async () => {
  const proposals: DeliverableProposalOutput[] = [];
  const provider: AgentProvider = {
    ...createSimulationProvider({ delayMs: 0 }),
    async proposeDeliverables(_context, input) {
      const numbers = input.deliverables.flatMap((deliverable) => deliverable.missions.map((mission) => mission.number));
      const proposal = { deliverables: [{ name: "Organise notes", summary: "Find and label your notes.", missionNumbers: numbers }] };
      proposals.push(proposal);
      return proposal;
    },
  };
  const { harness, project, numbers } = await twoFeatures(provider, "simulation");
  await harness.orchestrator.advanceProject(project.id);
  const deliverables = await harness.store.listDeliverables(project.id);
  assert.ok(proposals.length > 0);
  assert.deepEqual(deliverables.map((entry) => [entry.name, entry.summary, entry.missionNumbers]), [["Organise notes", "Find and label your notes.", [...numbers].sort((a, b) => a - b)]]);
});

test("a rejected proposal keeps the derived grouping", async () => {
  const provider: AgentProvider = {
    ...createSimulationProvider({ delayMs: 0 }),
    proposeDeliverables: async () => ({ deliverables: [{ name: "Ghost", summary: "x", missionNumbers: [999] }] }),
  };
  const { harness, project, numbers } = await twoFeatures(provider, "simulation");
  await harness.orchestrator.advanceProject(project.id);
  const deliverables = await harness.store.listDeliverables(project.id);
  assert.deepEqual(deliverables.map((entry) => entry.missionNumbers).sort(), numbers.map((number) => [number]).sort());
});

test("with the Release Manager on Kairen's rules, a project pass calls no model", async () => {
  const throwing: AgentProvider = {
    ...createSimulationProvider({ delayMs: 0 }),
    proposeDeliverables: async () => {
      throw new Error("no model may be called");
    },
  };
  const calls: string[] = [];
  const guarded = new Proxy(throwing, { get: (target, key) => (key === "proposeDeliverables" ? (...args: unknown[]) => (calls.push("called"), (target.proposeDeliverables as (...a: unknown[]) => unknown)(...args)) : Reflect.get(target, key)) });
  const { harness, project } = await twoFeatures(guarded, "kairen");
  await harness.orchestrator.advanceProject(project.id);
  assert.deepEqual(calls, []);
  assert.equal((await harness.store.listDeliverables(project.id)).length, 2);
});

test("the Release Manager is asked once per input: later passes over unchanged missions reuse its regrouping", async () => {
  let calls = 0;
  const provider: AgentProvider = {
    ...createSimulationProvider({ delayMs: 0 }),
    async proposeDeliverables(_context, input) {
      calls += 1;
      const numbers = input.deliverables.flatMap((deliverable) => deliverable.missions.map((mission) => mission.number));
      return { deliverables: [{ name: "Organise notes", summary: "Find and label your notes.", missionNumbers: numbers }] };
    },
  };
  // A clock that moves on every read: a pass that rewrote the deliverables would change their revision.
  let tick = Date.parse("2026-10-04T15:00:00.000Z");
  const { harness, project, numbers } = await twoFeatures(provider, "simulation", () => new Date((tick += 1000)));
  await harness.orchestrator.refreshDeliverables(project.id);
  const first = await harness.store.listDeliverables(project.id);
  assert.equal(calls, 1);
  await harness.orchestrator.refreshDeliverables(project.id);
  await harness.orchestrator.refreshDeliverables(project.id);
  assert.equal(calls, 1);
  assert.deepEqual(await harness.store.listDeliverables(project.id), first);
  assert.deepEqual(first.map((entry) => [entry.name, entry.missionNumbers]), [["Organise notes", [...numbers].sort((a, b) => a - b)]]);

  // A new mission changes the input: the Release Manager is asked again.
  await harness.request(project, "Add sharing to the notes");
  await harness.orchestrator.refreshDeliverables(project.id);
  assert.equal(calls, 2);
});

test("a rejected proposal is not asked again for the same input", async () => {
  let calls = 0;
  const provider: AgentProvider = {
    ...createSimulationProvider({ delayMs: 0 }),
    proposeDeliverables: async () => {
      calls += 1;
      return { deliverables: [{ name: "Ghost", summary: "x", missionNumbers: [999] }] };
    },
  };
  const { harness, project } = await twoFeatures(provider, "simulation");
  await harness.orchestrator.refreshDeliverables(project.id);
  await harness.orchestrator.refreshDeliverables(project.id);
  assert.equal(calls, 1);
});

test("a Release Manager that rewords its answer on every call is still asked once per set of missions", async () => {
  let calls = 0;
  const provider: AgentProvider = {
    ...createSimulationProvider({ delayMs: 0 }),
    async proposeDeliverables(_context, input) {
      calls += 1;
      const numbers = input.deliverables.flatMap((deliverable) => deliverable.missions.map((mission) => mission.number));
      // A language model names the same grouping differently each time.
      return { deliverables: [{ name: `Organise notes (${calls})`, summary: `Find and label your notes, take ${calls}.`, missionNumbers: numbers }] };
    },
  };
  const { harness, project } = await twoFeatures(provider, "simulation");
  for (let pass = 0; pass < 5; pass += 1) await harness.orchestrator.refreshDeliverables(project.id);
  assert.equal(calls, 1);
  assert.deepEqual((await harness.store.listDeliverables(project.id)).map((entry) => entry.name), ["Organise notes (1)"]);

  await harness.request(project, "Add sharing to the notes");
  await harness.orchestrator.refreshDeliverables(project.id);
  await harness.orchestrator.refreshDeliverables(project.id);
  assert.equal(calls, 2);
});

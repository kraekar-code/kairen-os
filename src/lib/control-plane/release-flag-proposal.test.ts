import assert from "node:assert/strict";
import test from "node:test";
import type { AgentProvider } from "./agents/contracts";
import { createSimulationProvider } from "./agents/simulation";
import { dismissReleaseFlagProposal, dropIneligibleReleaseFlagProposals, parseDeliverableProposal, setDeliverableReleaseFlag } from "./deliverables";
import type { Deliverable, Mission } from "./domain/types";
import { missionFlagGate } from "./feature-flag-check";
import { createHarness, OWNER, simulationTeam } from "./test-harness";
import { at } from "./testing";

const allowed = new Set([1, 2, 3, 4]);
const types = new Map<number, Mission["type"]>([
  [1, "feature"],
  [2, "bug"],
  [3, "design"],
  [4, "chore"],
]);
const proposing = (missionNumbers: number[], proposeReleaseFlag: unknown) => ({ deliverables: [{ name: "Billing", summary: "Pay by card.", missionNumbers, proposeReleaseFlag }] });
const flagOf = (value: unknown) => {
  const result = parseDeliverableProposal(value, allowed, types);
  assert.equal(result.ok, true, "a bad release flag proposal never rejects the regrouping");
  return result.ok ? result.deliverables[0].proposedReleaseFlag : undefined;
};

test("a release flag proposal is kept only for two or more missions including a feature or design mission, with a valid flag name", () => {
  assert.equal(flagOf(proposing([1, 2], " billing-flow ")), "billing-flow");
  assert.equal(flagOf(proposing([3, 4], "billing-flow")), "billing-flow");
  // Fewer than two missions, or no feature or design mission: ignored.
  assert.equal(flagOf(proposing([1], "billing-flow")), undefined);
  assert.equal(flagOf(proposing([2, 4], "billing-flow")), undefined);
  // An invalid or missing flag name: ignored.
  for (const bad of ["", "Billing-Flow", "billing_flow", "billing--flow", "-billing", "a".repeat(65), 42, null, undefined]) {
    assert.equal(flagOf(proposing([1, 2], bad)), undefined, `flag ${JSON.stringify(bad)}`);
  }
  // Without mission types nothing qualifies.
  const untyped = parseDeliverableProposal(proposing([1, 2], "billing-flow"), allowed);
  assert.equal(untyped.ok && untyped.deliverables[0].proposedReleaseFlag, undefined);
});

const stored = (id: string, missionNumbers: number[], extra: Partial<Deliverable> = {}): Deliverable => ({ id, projectId: "p", name: id, summary: "", missionNumbers, source: "mission", createdAt: at(0), updatedAt: at(0), ...extra });

test("a pending proposal gates no mission; setting the flag settles it; dismissing records the name", () => {
  const list = [stored("a", [1, 2], { proposedReleaseFlag: "billing-flow" })];
  assert.equal(missionFlagGate({ number: 1 }, list), undefined);
  const accepted = setDeliverableReleaseFlag(list, "a", "billing-flow", at(1));
  assert.equal(accepted[0].releaseFlag, "billing-flow");
  assert.equal("proposedReleaseFlag" in accepted[0], false);
  assert.deepEqual(missionFlagGate({ number: 1 }, accepted), { breaking: true, flagName: "billing-flow" });
  // Removing a flag (none set here) keeps a pending proposal.
  assert.equal(setDeliverableReleaseFlag(list, "a", null, at(1))[0].proposedReleaseFlag, "billing-flow");

  const dismissed = dismissReleaseFlagProposal(list, "a", at(2));
  assert.deepEqual([dismissed[0].proposedReleaseFlag, dismissed[0].dismissedReleaseFlag, dismissed[0].releaseFlag], [undefined, "billing-flow", undefined]);
  assert.throws(() => dismissReleaseFlagProposal(dismissed, "a", at(3)), /no proposed release flag/);

  // A deliverable that no longer qualifies loses its proposal.
  const shrunk = dropIneligibleReleaseFlagProposals([stored("a", [1], { proposedReleaseFlag: "billing-flow" })], [{ number: 1, type: "feature" }]);
  assert.equal("proposedReleaseFlag" in shrunk[0], false);
});

/** A language-model Release Manager that folds every offered mission into one deliverable and proposes `flag` for it. */
const proposer = (flag: string, calls: string[] = []): AgentProvider => ({
  ...createSimulationProvider({ delayMs: 0 }),
  async proposeDeliverables(_context, input) {
    calls.push(flag);
    const missionNumbers = input.deliverables.flatMap((deliverable) => deliverable.missions.map((mission) => mission.number));
    return { deliverables: [{ name: "Notes toolkit", summary: "Find and label your notes.", missionNumbers, proposeReleaseFlag: flag }] };
  },
});

async function setup(provider: AgentProvider | undefined, releaseManager: string) {
  const harness = createHarness({ providers: provider ? { simulation: provider } : undefined });
  const project = await harness.createProject({}, simulationTeam({ release_manager: releaseManager }));
  const numbers = [await harness.request(project, "Add search to the notes"), await harness.request(project, "Add tags to the notes")];
  await harness.orchestrator.advanceProject(project.id);
  return { harness, project, numbers };
}

test("a model's proposal waits on the deliverable until the owner accepts it, and Accept sets the release flag", async () => {
  const { harness, project, numbers } = await setup(proposer("notes-toolkit"), "simulation");
  const [only] = await harness.store.listDeliverables(project.id);
  assert.deepEqual(only.missionNumbers, [...numbers].sort((a, b) => a - b));
  assert.equal(only.proposedReleaseFlag, "notes-toolkit");
  assert.equal(only.releaseFlag, undefined, "a proposal is never applied by itself");
  for (const number of numbers) assert.equal(missionFlagGate({ number }, [only]), undefined);
  // A later pass keeps it pending.
  await harness.orchestrator.advanceProject(project.id);
  const [later] = await harness.store.listDeliverables(project.id);
  assert.deepEqual([later.proposedReleaseFlag, later.releaseFlag], ["notes-toolkit", undefined]);

  await harness.service.acceptReleaseFlagProposal(OWNER, project.slug, later.id, { proposedReleaseFlag: "notes-toolkit", missionNumbers: later.missionNumbers });
  const [accepted] = await harness.store.listDeliverables(project.id);
  assert.deepEqual([accepted.releaseFlag, accepted.proposedReleaseFlag], ["notes-toolkit", undefined]);
  for (const number of numbers) assert.deepEqual(missionFlagGate({ number }, [accepted]), { breaking: true, flagName: "notes-toolkit" });
  await assert.rejects(harness.service.acceptReleaseFlagProposal(OWNER, project.slug, accepted.id), /no proposed release flag/);
});

test("Dismiss clears the proposal without setting a flag, and the same name is not proposed again", async () => {
  const { harness, project } = await setup(proposer("notes-toolkit"), "simulation");
  const [only] = await harness.store.listDeliverables(project.id);
  await assert.rejects(harness.service.dismissReleaseFlagProposal(OWNER, project.slug, only.id, "notes-other"), /now proposes notes-toolkit instead of notes-other/);
  await harness.service.dismissReleaseFlagProposal(OWNER, project.slug, only.id, "notes-toolkit");
  const [dismissed] = await harness.store.listDeliverables(project.id);
  assert.deepEqual([dismissed.proposedReleaseFlag, dismissed.releaseFlag], [undefined, undefined]);
  await harness.orchestrator.advanceProject(project.id);
  const [later] = await harness.store.listDeliverables(project.id);
  assert.deepEqual([later.proposedReleaseFlag, later.releaseFlag], [undefined, undefined]);
  await assert.rejects(harness.service.dismissReleaseFlagProposal(OWNER, project.slug, later.id), /no proposed release flag/);
});

test("an invalid flag name from the model is ignored while its regrouping is kept", async () => {
  const { harness, project } = await setup(proposer("Notes Toolkit"), "simulation");
  const deliverables = await harness.store.listDeliverables(project.id);
  assert.deepEqual(deliverables.map((entry) => [entry.name, entry.proposedReleaseFlag]), [["Notes toolkit", undefined]]);
});

test("the simulation agent proposes nothing, and on Kairen's rules no proposal is asked", async () => {
  assert.equal(createSimulationProvider({ delayMs: 0 }).proposeDeliverables, undefined);
  const simulated = await setup(undefined, "simulation");
  assert.ok((await simulated.harness.store.listDeliverables(simulated.project.id)).every((entry) => entry.proposedReleaseFlag === undefined));

  const calls: string[] = [];
  const rules = await setup(proposer("notes-toolkit", calls), "kairen");
  assert.deepEqual(calls, []);
  assert.ok((await rules.harness.store.listDeliverables(rules.project.id)).every((entry) => entry.proposedReleaseFlag === undefined));
});

import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import type { AgentProvider, FlagGroupingProposalInput, FlagGroupingProposalOutput } from "./agents/contracts";
import { createRulesProvider, createSimulationProvider } from "./agents/simulation";
import { FakeGitHub } from "./github/fake";
import { createHarness, OWNER, simulationTeam } from "./test-harness";

/** The Release Manager's proposed flag grouping (Kairen Mission #290), behind the `feature-flag-hierarchy` flag. */

const FLAG = "FEATURE_FLAG_FEATURE_FLAG_HIERARCHY";
const previousFlag = process.env[FLAG];
before(() => {
  process.env[FLAG] = "true";
});
after(() => {
  if (previousFlag === undefined) delete process.env[FLAG];
  else process.env[FLAG] = previousFlag;
});

const merge: FlagGroupingProposalOutput = { groups: [{ name: "Billing & Invoicing", flags: ["invoicing", "recurring-billing"] }], rationale: "Both gate the same deliverable." };

async function setup(propose: ((input: FlagGroupingProposalInput) => FlagGroupingProposalOutput) | undefined, releaseManager = "simulation") {
  const calls: FlagGroupingProposalInput[] = [];
  const provider: AgentProvider = {
    ...createSimulationProvider({ delayMs: 0 }),
    ...(propose
      ? {
          async proposeFlagGroupings(_context, input) {
            calls.push(input);
            return propose(input);
          },
        }
      : {}),
  };
  const github = new FakeGitHub();
  const harness = createHarness({ github, providers: { simulation: provider } });
  const project = await harness.createProject({}, simulationTeam({ release_manager: releaseManager }));
  github.setFile("feature-flags/invoicing.json", '{ "enabled": false, "description": "One-off invoices" }');
  github.setFile("feature-flags/recurring-billing.json", '{ "enabled": true }');
  github.setFile("feature-flags.json", '{ "cockpit-overview": { "enabled": true } }');
  const read = async () => (await harness.store.getProject(project.id))!;
  let current = await read();
  current = await harness.service.createFlagGroup(OWNER, project.slug, "Invoicing", current.revision);
  current = await harness.service.moveFlagToGroup(OWNER, project.slug, "invoicing", current.flagGroups![0].id, current.revision);
  current = await harness.service.createFlagGroup(OWNER, project.slug, "Recurring billing", current.revision);
  await harness.service.moveFlagToGroup(OWNER, project.slug, "recurring-billing", current.flagGroups![1].id, current.revision);
  return { harness, project, calls, read };
}

test("a language-model Release Manager's valid proposal is stored, shown on the Flags page, and accepting applies and saves it", async () => {
  const { harness, project, calls, read } = await setup(() => merge);
  await harness.orchestrator.advanceProject(project.id);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].flags.map((flag) => flag.name), ["cockpit-overview", "invoicing", "recurring-billing"]);
  assert.deepEqual(calls[0].groups, [{ name: "Invoicing", flags: ["invoicing"] }, { name: "Recurring billing", flags: ["recurring-billing"] }]);
  assert.deepEqual((await read()).flagGroupProposal?.groups, merge.groups);

  const view = await harness.service.featureFlags(OWNER, project.slug);
  assert.equal(view.status, "ok");
  if (view.status !== "ok") return;
  assert.deepEqual(view.proposal?.groups, merge.groups);
  assert.equal(view.proposal?.rationale, "Both gate the same deliverable.");
  assert.deepEqual(view.groups.map((group) => group.name), ["Invoicing", "Recurring billing"], "never applied by itself");

  await harness.service.acceptFlagGroupProposal(OWNER, project.slug, view.revision);
  const stored = await read();
  assert.deepEqual(stored.flagGroups?.map((group) => [group.name, group.order, group.flags]), [["Billing & Invoicing", 0, ["invoicing", "recurring-billing"]]]);
  assert.equal(stored.flagGroupProposal, undefined);
  const after = await harness.service.featureFlags(OWNER, project.slug);
  assert.equal(after.status === "ok" && after.proposal, undefined, "no banner once accepted");

  await harness.orchestrator.proposeFlagGroupings(project.id);
  assert.equal(calls.length, 1, "the same flags are not reviewed again");
});

test("with the feature-flag-hierarchy flag off, no model is called, a stored proposal shows no banner and cannot be accepted", async () => {
  const { harness, project, calls, read } = await setup(() => merge);
  process.env[FLAG] = "false";
  try {
    await harness.orchestrator.advanceProject(project.id);
    assert.deepEqual(calls, []);
    assert.equal((await read()).flagGroupProposal, undefined);
    await harness.store.updateProject({ ...(await read()), flagGroupProposal: { groups: merge.groups, rationale: merge.rationale, proposedAt: "2026-10-14T00:00:00.000Z" } });
    const view = await harness.service.featureFlags(OWNER, project.slug);
    assert.equal(view.status === "ok" && view.proposal, undefined);
    await assert.rejects(harness.service.acceptFlagGroupProposal(OWNER, project.slug, (await read()).revision), /No grouping proposal is pending/);
    assert.deepEqual((await read()).flagGroups?.map((group) => group.name), ["Invoicing", "Recurring billing"]);
  } finally {
    process.env[FLAG] = "true";
  }
});

test("dismissing clears the proposal and leaves the groups as they were", async () => {
  const { harness, project, read } = await setup(() => merge);
  await harness.orchestrator.proposeFlagGroupings(project.id);
  const before = await read();
  assert.ok(before.flagGroupProposal);
  await harness.service.dismissFlagGroupProposal(OWNER, project.slug, before.revision);
  const after = await read();
  assert.equal(after.flagGroupProposal, undefined);
  assert.deepEqual(after.flagGroups, before.flagGroups);
});

test("a proposal naming an unknown flag, or putting a flag in two groups, is rejected and no banner appears", async () => {
  for (const output of [
    { groups: [{ name: "Billing", flags: ["invoicing", "ghost-flag"] }], rationale: "" },
    { groups: [{ name: "Billing", flags: ["invoicing"] }, { name: "Money", flags: ["invoicing", "recurring-billing"] }], rationale: "" },
  ]) {
    const { harness, project, calls, read } = await setup(() => output);
    await harness.orchestrator.proposeFlagGroupings(project.id);
    assert.equal(calls.length, 1);
    assert.equal((await read()).flagGroupProposal, undefined);
    const view = await harness.service.featureFlags(OWNER, project.slug);
    assert.equal(view.status === "ok" && view.proposal, undefined);
  }
});

test("a stored proposal that no longer fits the default branch's flags shows no banner and cannot be accepted", async () => {
  const { harness, project, read } = await setup(() => merge);
  await harness.store.updateProject({ ...(await read()), flagGroupProposal: { groups: [{ name: "Billing", flags: ["invoicing", "removed-flag"] }], rationale: "", proposedAt: "2026-10-14T00:00:00.000Z" } });
  const view = await harness.service.featureFlags(OWNER, project.slug);
  assert.equal(view.status === "ok" && view.proposal, undefined);
  await assert.rejects(harness.service.acceptFlagGroupProposal(OWNER, project.slug, (await read()).revision), /no longer fits/);
});

test("the Kairen-rules and simulation Release Manager seats emit no flag-grouping proposal", async () => {
  assert.equal(createRulesProvider().proposeFlagGroupings, undefined);
  assert.equal(createSimulationProvider({ delayMs: 0 }).proposeFlagGroupings, undefined);
  const rules = await setup(() => merge, "kairen");
  await rules.harness.orchestrator.advanceProject(rules.project.id);
  assert.deepEqual(rules.calls, [], "no model is called on Kairen's rules");
  assert.equal((await rules.read()).flagGroupProposal, undefined);
  const simulation = await setup(undefined);
  await simulation.harness.orchestrator.advanceProject(simulation.project.id);
  assert.equal((await simulation.read()).flagGroupProposal, undefined);
});

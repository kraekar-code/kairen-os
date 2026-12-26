import assert from "node:assert/strict";
import test from "node:test";
import type { AgentProvider, FlagAdditionProposalInput, FlagAdditionProposalOutput } from "./agents/contracts";
import { createRulesProvider, createSimulationProvider } from "./agents/simulation";
import { changesByFile, flagChangeCommitMessage, flagChangeContent, groupsWithAddedFlags, parseFlagAdditionProposal, type DeclaredFlag } from "./flag-additions";
import type { ProposedFlagChange } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import { createHarness, OWNER, simulationTeam } from "./test-harness";

/** "Refresh feature flags" (Kairen Mission #332): the Release Manager's on-demand analysis of the code for missing flags. */

const declared: DeclaredFlag[] = [
  { name: "invoicing", path: "feature-flags/invoicing.json", subOptions: [{ name: "pdf" }] },
  { name: "cockpit-overview", path: "feature-flags.json", subOptions: [] },
];

const addExport: ProposedFlagChange = { kind: "add", flag: "billing-export", file: "feature-flags/billing-export.json", description: "Exports invoices as CSV.", subOptions: [{ name: "csv", description: "CSV files" }], group: "Billing & Invoicing" };
const extendInvoicing: ProposedFlagChange = { kind: "modify", flag: "invoicing", file: "feature-flags/invoicing.json", description: "", subOptions: [{ name: "recurring", description: "Recurring invoices" }], group: "" };

// ----- parser -------------------------------------------------------------------------

test("the parser keeps a well-formed proposal of additions and modifications", () => {
  const parsed = parseFlagAdditionProposal({ changes: [addExport, extendInvoicing], rationale: "  Export   is ungated. " }, declared);
  assert.ok(parsed.ok);
  if (!parsed.ok) return;
  assert.equal(parsed.rationale, "Export is ungated.");
  assert.deepEqual(parsed.changes, [addExport, extendInvoicing]);
});

test("no change is a valid answer: nothing is missing", () => {
  assert.deepEqual(parseFlagAdditionProposal({ changes: [], rationale: "All covered." }, declared), { ok: true, changes: [], rationale: "All covered." });
});

test("the parser rejects unknown files and malformed entries whole", () => {
  const reject = (changes: unknown[], pattern: RegExp) => {
    const parsed = parseFlagAdditionProposal({ changes, rationale: "" }, declared);
    assert.equal(parsed.ok, false);
    if (!parsed.ok) assert.match(parsed.reason, pattern);
  };
  assert.equal(parseFlagAdditionProposal({ rationale: "" }, declared).ok, false);
  assert.equal(parseFlagAdditionProposal(null, declared).ok, false);
  reject([{ ...addExport, file: "src/secrets.json" }], /writes src\/secrets\.json, not feature-flags\/billing-export\.json/);
  reject([{ ...extendInvoicing, file: "feature-flags.json" }], /not feature-flags\/invoicing\.json/);
  reject([{ ...addExport, kind: "remove" }], /unknown kind/);
  reject([{ ...addExport, flag: "Billing Export" }], /flag/);
  reject([{ ...addExport, flag: "invoicing", file: "feature-flags/invoicing.json" }], /already declared/);
  reject([{ ...extendInvoicing, flag: "ghost", file: "feature-flags/ghost.json" }], /not declared/);
  reject([{ ...extendInvoicing, subOptions: [{ name: "pdf", description: "" }] }], /invoicing\/pdf is already declared/);
  reject([{ ...extendInvoicing, subOptions: [] }], /adds no sub-option/);
  reject([{ ...addExport, subOptions: [{ name: "Bad Name", description: "" }] }], /sub-option/);
  reject([{ ...addExport, subOptions: [{ name: "csv" }, { name: "csv" }] }], /proposed twice/);
  reject([{ ...addExport, description: " " }], /no description/);
  reject([addExport, addExport], /changed twice/);
  reject(["billing-export"], /not an object/);
  reject(Array.from({ length: 21 }, (_, index) => ({ ...addExport, flag: `flag-${index}`, file: `feature-flags/flag-${index}.json` })), /more than 20/);
});

// ----- file contents and groups -------------------------------------------------------

test("an addition writes a new flag file, on, with its description and sub-options", () => {
  const change = addExport;
  assert.deepEqual(JSON.parse(flagChangeContent("feature-flags/billing-export.json", undefined, [change])), { enabled: true, description: "Exports invoices as CSV.", subOptions: { csv: { enabled: true, description: "CSV files" } } });
  assert.equal(flagChangeCommitMessage([change]), "Add feature flag billing-export");
});

test("a modification adds sub-options to the flag's file or legacy entry, every other field kept", () => {
  const own = flagChangeContent("feature-flags/invoicing.json", '{ "enabled": false, "owner": "ada", "subOptions": { "pdf": { "enabled": false } } }', [extendInvoicing]);
  assert.deepEqual(JSON.parse(own), { enabled: false, owner: "ada", subOptions: { pdf: { enabled: false }, recurring: { enabled: true, description: "Recurring invoices" } } });
  const legacyChange = { kind: "modify" as const, flag: "cockpit-overview", file: "feature-flags.json", description: "", subOptions: [{ name: "charts", description: "" }], group: "" };
  const legacy = flagChangeContent("feature-flags.json", '{ "cockpit-overview": { "enabled": true }, "other": { "enabled": false } }', [legacyChange]);
  assert.deepEqual(JSON.parse(legacy), { "cockpit-overview": { enabled: true, subOptions: { charts: { enabled: true } } }, other: { enabled: false } });
  assert.equal(flagChangeCommitMessage([extendInvoicing]), "Add sub-option recurring to invoicing");
  assert.deepEqual([...changesByFile([addExport, extendInvoicing, legacyChange]).keys()], ["feature-flags/billing-export.json", "feature-flags/invoicing.json", "feature-flags.json"]);
});

test("added flags join the group their change names, case aside, or a new group last", () => {
  const groups = [{ id: "g1", name: "Billing & invoicing", order: 0, flags: ["invoicing"] }];
  const ids = ["new-1"];
  const added = groupsWithAddedFlags(groups, [addExport, { ...addExport, flag: "reports", group: "Analytics" }, { ...addExport, flag: "loose", group: "" }], () => ids.shift()!);
  assert.deepEqual(added, [
    { id: "g1", name: "Billing & invoicing", order: 0, flags: ["invoicing", "billing-export"] },
    { id: "new-1", name: "Analytics", order: 1, flags: ["reports"] },
  ]);
  assert.deepEqual(groups[0].flags, ["invoicing"], "the groups given are not changed");
});

// ----- service: refresh, accept, dismiss ----------------------------------------------

async function setup(propose: ((input: FlagAdditionProposalInput) => FlagAdditionProposalOutput | Promise<FlagAdditionProposalOutput>) | undefined, releaseManager = "simulation") {
  const calls: FlagAdditionProposalInput[] = [];
  const provider: AgentProvider = {
    ...createSimulationProvider({ delayMs: 0 }),
    ...(propose
      ? {
          async proposeFlagAdditions(_context, input) {
            calls.push(input);
            return propose(input);
          },
        }
      : {}),
  };
  const github = new FakeGitHub();
  github.paths = ["src/", "src/billing/", "src/billing/export.ts", "src/billing/invoices.ts"];
  const harness = createHarness({ github, providers: { simulation: provider } });
  const project = await harness.createProject({}, simulationTeam({ release_manager: releaseManager }));
  github.setFile("feature-flags/invoicing.json", '{ "enabled": false, "description": "One-off invoices", "subOptions": { "pdf": { "enabled": false } } }');
  github.setFile("feature-flags.json", '{ "cockpit-overview": { "enabled": true } }');
  const read = async () => (await harness.store.getProject(project.id))!;
  return { harness, github, project, calls, read };
}

const proposal: FlagAdditionProposalOutput = { changes: [addExport, extendInvoicing], rationale: "CSV export ships ungated." };

test("refresh sends the flag files and source structure to the Release Manager and stores its proposal for the Flags page, changing no file", async () => {
  const { harness, github, project, calls, read } = await setup(() => proposal);
  const result = await harness.service.refreshFeatureFlags(OWNER, project.slug);
  assert.equal(result.found, 2);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].flags.map((flag) => [flag.name, flag.path]), [["cockpit-overview", "feature-flags.json"], ["invoicing", "feature-flags/invoicing.json"]]);
  assert.deepEqual(calls[0].files.map((file) => file.path), ["feature-flags/invoicing.json", "feature-flags.json"]);
  assert.ok(calls[0].files[0].content.includes("One-off invoices"));
  assert.ok(calls[0].paths.includes("src/billing/export.ts"));
  assert.deepEqual(github.fileCommits, [], "nothing is committed before the owner accepts");
  assert.deepEqual((await read()).flagAdditionProposal?.changes, proposal.changes);
  const view = await harness.service.featureFlags(OWNER, project.slug);
  assert.ok(view.status === "ok" && view.additionProposal);
  if (view.status === "ok") assert.equal(view.additionProposal?.rationale, "CSV export ships ungated.");
});

test("accept commits each proposed flag file on the default branch, groups the added flags and clears the proposal", async () => {
  const { harness, github, project, read } = await setup(() => proposal);
  await harness.service.refreshFeatureFlags(OWNER, project.slug);
  await harness.service.acceptFlagAdditionProposal(OWNER, project.slug, (await read()).revision, "Ada");
  assert.deepEqual(github.fileCommits.map((commit) => [commit.path, commit.message]), [
    ["feature-flags/billing-export.json", "Add feature flag billing-export"],
    ["feature-flags/invoicing.json", "Add sub-option recurring to invoicing"],
  ]);
  const branch = project.repository!.defaultBranch;
  assert.deepEqual(JSON.parse((await github.getFile("feature-flags/billing-export.json", branch))!.content).subOptions, { csv: { enabled: true, description: "CSV files" } });
  assert.deepEqual(Object.keys(JSON.parse((await github.getFile("feature-flags/invoicing.json", branch))!.content).subOptions), ["pdf", "recurring"]);
  const stored = await read();
  assert.equal(stored.flagAdditionProposal, undefined);
  assert.deepEqual(stored.flagGroups?.map((group) => [group.name, group.flags]), [["Billing & Invoicing", ["billing-export"]]]);
  const view = await harness.service.featureFlags(OWNER, project.slug);
  assert.ok(view.status === "ok" && !view.additionProposal && view.rows.some((row) => row.name === "billing-export"));
});

test("dismiss clears the proposal without changing any file", async () => {
  const { harness, github, project, read } = await setup(() => proposal);
  await harness.service.refreshFeatureFlags(OWNER, project.slug);
  await harness.service.dismissFlagAdditionProposal(OWNER, project.slug, (await read()).revision);
  assert.equal((await read()).flagAdditionProposal, undefined);
  assert.deepEqual(github.fileCommits, []);
});

test("a proposal that no longer fits the flags is hidden and refused on accept, with no commit", async () => {
  const { harness, github, project, read } = await setup(() => proposal);
  await harness.service.refreshFeatureFlags(OWNER, project.slug);
  github.setFile("feature-flags/billing-export.json", '{ "enabled": false }');
  const view = await harness.service.featureFlags(OWNER, project.slug);
  assert.equal(view.status === "ok" && view.additionProposal, undefined);
  await assert.rejects(harness.service.acceptFlagAdditionProposal(OWNER, project.slug, (await read()).revision, "Ada"), /no longer fits/);
  assert.deepEqual(github.fileCommits, []);
});

test("when nothing is missing, refresh answers 0 and clears a pending proposal", async () => {
  let answer: FlagAdditionProposalOutput = proposal;
  const { harness, project, read } = await setup(() => answer);
  await harness.service.refreshFeatureFlags(OWNER, project.slug);
  answer = { changes: [], rationale: "Every feature has a flag." };
  assert.equal((await harness.service.refreshFeatureFlags(OWNER, project.slug)).found, 0);
  assert.equal((await read()).flagAdditionProposal, undefined);
});

test("without a language-model Release Manager, or when the model fails or answers off, refresh fails explicitly and nothing is stored", async () => {
  assert.equal(createRulesProvider().proposeFlagAdditions, undefined);
  assert.equal(createSimulationProvider({ delayMs: 0 }).proposeFlagAdditions, undefined);

  const simulation = await setup(undefined);
  await assert.rejects(simulation.harness.service.refreshFeatureFlags(OWNER, simulation.project.slug), /cannot analyze the code for missing flags/);
  assert.equal((await simulation.read()).flagAdditionProposal, undefined);

  const rules = await setup(() => proposal, "kairen");
  await assert.rejects(rules.harness.service.refreshFeatureFlags(OWNER, rules.project.slug), /analyze/);
  assert.deepEqual(rules.calls, [], "no model is called on Kairen's rules");

  const failing = await setup(() => {
    throw new Error("model unavailable (503)");
  });
  await assert.rejects(failing.harness.service.refreshFeatureFlags(OWNER, failing.project.slug), /flag analysis failed: model unavailable \(503\)/);
  assert.equal((await failing.read()).flagAdditionProposal, undefined);
  assert.deepEqual(failing.github.fileCommits, []);

  const off = await setup(() => ({ changes: [{ ...addExport, file: "package.json" }], rationale: "" }));
  await assert.rejects(off.harness.service.refreshFeatureFlags(OWNER, off.project.slug), /rejected/);
  assert.equal((await off.read()).flagAdditionProposal, undefined);
});

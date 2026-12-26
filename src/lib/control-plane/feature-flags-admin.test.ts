import assert from "node:assert/strict";
import test from "node:test";
import { FakeGitHub } from "./github/fake";
import { GitHubError } from "./github/port";
import type { FlagValue } from "./domain/flag-value";
import { featureFlagRows, featureFlagsRepositoryKey, flagRegistry, flagState, mergeFlags, parseFlagDetails, parseFlagFile, parseLegacyRegistryDetails, readBranchFlags, toggleCommitMessage, toggledFlagFile, toggledLegacyRegistry, toggledValue } from "./feature-flags-admin";
import { NotFoundError, ValidationError } from "./service";
import { createHarness, OWNER, simulationTeam } from "./test-harness";

/** The Flags page (Kairen Mission #273). */

/** A flag's value: the same in every environment, or `production` apart. */
const v = (qa: boolean, production = qa): FlagValue => ({ qa, production });

test("a flag's own file is on only with enabled: true, everywhere or per environment", () => {
  assert.deepEqual(parseFlagFile('{ "enabled": true }'), v(true));
  assert.deepEqual(parseFlagFile('{ "enabled": false, "owner": "ada" }'), v(false));
  assert.deepEqual(parseFlagFile('{ "enabled": "true" }'), v(false));
  assert.deepEqual(parseFlagFile("{}"), v(false));
  assert.deepEqual(parseFlagFile('{ "enabled": { "qa": true, "production": false } }'), v(true, false));
  assert.deepEqual(parseFlagFile('{ "enabled": { "production": true } }'), v(false, true));
  assert.throws(() => parseFlagFile("[1]", "feature-flags/x.json"), /feature-flags\/x\.json is not a JSON object/);
});

test("the legacy feature-flags.json lists each entry with its value", () => {
  const values = (content: string) => Object.fromEntries(Object.entries(parseLegacyRegistryDetails(content)).map(([name, { value }]) => [name, value]));
  assert.deepEqual(values('{ "a": { "enabled": true }, "b": { "enabled": false }, "c": {} }'), { a: v(true), b: v(false), c: v(false) });
  assert.deepEqual(values('{ "a": { "enabled": { "qa": true, "production": false } } }'), { a: v(true, false) });
  assert.throws(() => parseLegacyRegistryDetails("not json"), /feature-flags\.json is not valid JSON/);
});

test("own files and legacy entries merge sorted by name, an own file winning", () => {
  const flags = mergeFlags({ zeta: v(true, false), beta: v(false) }, { alpha: v(true), beta: v(true) });
  assert.deepEqual(flags, [
    { name: "alpha", value: v(true), subOptions: [], path: "feature-flags.json" },
    { name: "beta", value: v(false), subOptions: [], path: "feature-flags/beta.json" },
    { name: "zeta", value: v(true, false), subOptions: [], path: "feature-flags/zeta.json" },
  ]);
  assert.equal(flagState(flags, "alpha", "qa"), "on");
  assert.equal(flagState(flags, "beta", "qa"), "off");
  assert.equal(flagState(flags, "zeta", "qa"), "on");
  assert.equal(flagState(flags, "zeta", "production"), "off");
  assert.equal(flagState(flags, "missing", "production"), "absent");
});

test("turning an own flag file on and off writes exactly enabled flipped, every other field kept", () => {
  const off = '{\n  "enabled": false,\n  "description": "Footage editing"\n}\n';
  assert.equal(toggledFlagFile(off, v(true)), '{\n  "enabled": true,\n  "description": "Footage editing"\n}\n');
  assert.equal(toggledFlagFile('{ "description": "x", "enabled": true }', v(false)), '{\n  "description": "x",\n  "enabled": false\n}\n');
  assert.equal(toggleCommitMessage("footage-edit", true), "Turn footage-edit on");
  assert.equal(toggleCommitMessage("footage-edit", false), "Turn footage-edit off");
  assert.equal(toggleCommitMessage("footage-edit", true, "qa"), "Turn footage-edit on in QA");
  assert.equal(toggleCommitMessage("footage-edit", false, "production"), "Turn footage-edit off in production");
});

test("a toggle for one environment keeps the other's value, and environments that agree collapse back to a boolean", () => {
  assert.deepEqual(toggledValue(v(false), true, "qa"), v(true, false));
  assert.deepEqual(toggledValue(v(true, false), true, "production"), v(true));
  assert.deepEqual(toggledValue(v(true, false), false), v(false), "without an environment, every environment");
  assert.equal(toggledFlagFile('{ "enabled": false }', v(true, false)), '{\n  "enabled": {\n    "qa": true,\n    "production": false\n  }\n}\n');
  assert.equal(toggledFlagFile('{ "enabled": { "qa": true, "production": false } }', v(true)), '{\n  "enabled": true\n}\n');
  assert.equal(toggledLegacyRegistry('{ "a": { "enabled": true, "note": "keep" } }', "a", v(true, false)), '{\n  "a": {\n    "enabled": {\n      "qa": true,\n      "production": false\n    },\n    "note": "keep"\n  }\n}\n');
});

test("turning a legacy entry on and off changes only that entry's enabled", () => {
  const registry = '{ "a": { "enabled": false, "note": "keep" }, "b": { "enabled": true } }';
  assert.equal(toggledLegacyRegistry(registry, "a", v(true)), '{\n  "a": {\n    "enabled": true,\n    "note": "keep"\n  },\n  "b": {\n    "enabled": true\n  }\n}\n');
  assert.equal(toggledLegacyRegistry(registry, "b", v(false)), '{\n  "a": {\n    "enabled": false,\n    "note": "keep"\n  },\n  "b": {\n    "enabled": false\n  }\n}\n');
});

test("the Production column is Absent for a flag the production branch does not declare, and the row is pending release", () => {
  const qa = mergeFlags({ "footage-edit": v(true), shared: v(false) }, {});
  const production = mergeFlags({ shared: v(false) }, {});
  const rows = featureFlagRows(qa, production, [{ name: "Footage editor", releaseFlag: "footage-edit" }]);
  assert.deepEqual(rows, [
    { name: "footage-edit", qa: "on", production: "absent", plannedProduction: "on", deliverable: "Footage editor", pendingRelease: true, subOptions: [] },
    { name: "shared", qa: "off", production: "off", plannedProduction: "off", pendingRelease: false, subOptions: [] },
  ]);
  // Without a production branch there is no Production value, and nothing is pending.
  assert.deepEqual(featureFlagRows(qa, undefined, []).map((row) => [row.production, row.pendingRelease]), [
    [undefined, false],
    [undefined, false],
  ]);
});

test("readBranchFlags reads both formats on the branch and names the file a failed read was about", async () => {
  const github = new FakeGitHub();
  github.setFile("feature-flags/footage-edit.json", '{ "enabled": true }');
  github.setFile("feature-flags/README.md", "docs");
  github.setFile("feature-flags.json", '{ "legacy-one": { "enabled": false } }');
  assert.deepEqual(
    (await readBranchFlags(github, "main")).map((flag) => [flag.name, flag.value]),
    [
      ["footage-edit", v(true)],
      ["legacy-one", v(false)],
    ],
  );
  assert.deepEqual(await readBranchFlags(github, "production"), [], "a branch without flags declares none");

  github.getFile = async (path) => {
    throw new GitHubError(`GitHub GET ${path} failed: 500`, 500);
  };
  await assert.rejects(readBranchFlags(github, "main"), /Could not read feature-flags\/footage-edit\.json on main/);
});

async function flagsHarness() {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam());
  github.setFile("feature-flags/footage-edit.json", '{\n  "enabled": false,\n  "description": "Footage editing"\n}\n');
  github.setFile("feature-flags.json", '{ "legacy-one": { "enabled": true, "note": "keep" } }');
  return { github, harness, project };
}

test("featureFlags lists the default branch's flags, with the production branch's values when it is set", async () => {
  const { github, harness, project } = await flagsHarness();
  const view = await harness.service.featureFlags(OWNER, project.slug);
  assert.deepEqual(view, {
    status: "ok",
    repository: "acme/snapnotes@main",
    defaultBranch: "main",
    rows: [
      { name: "footage-edit", description: "Footage editing", qa: "off", pendingRelease: false, subOptions: [] },
      { name: "legacy-one", qa: "on", pendingRelease: false, subOptions: [] },
    ],
    groups: [],
    revision: project.revision,
  });

  const stored = (await harness.store.getProject(project.id))!;
  await harness.store.updateProject({ ...stored, settings: { ...stored.settings, productionBranch: "production" } });
  github.setFile("feature-flags.json", '{ "legacy-one": { "enabled": true } }', "production");
  const withProduction = await harness.service.featureFlags(OWNER, project.slug);
  assert.equal(withProduction.status, "ok");
  if (withProduction.status !== "ok") return;
  assert.equal(withProduction.productionBranch, "production");
  assert.deepEqual(
    withProduction.rows.map((row) => [row.name, row.qa, row.production, row.pendingRelease]),
    [
      ["footage-edit", "off", "absent", true],
      ["legacy-one", "on", "on", false],
    ],
  );
});

test("featureFlags without a repository, or when GitHub fails, is a message state", async () => {
  const plain = createHarness();
  const local = await plain.createProject({}, simulationTeam());
  assert.deepEqual(await plain.service.featureFlags(OWNER, local.slug), { status: "no-repository" });

  const { github, harness, project } = await flagsHarness();
  github.listDirectory = async () => {
    throw new GitHubError("GitHub GET contents failed: 403", 403);
  };
  const view = await harness.service.featureFlags(OWNER, project.slug);
  assert.equal(view.status, "error");
  assert.match(view.status === "error" ? view.message : "", /Could not read feature-flags\/ on main/);
});

test("toggleFeatureFlag commits the flag's own file, then its legacy entry, and records who did it", async () => {
  const { github, harness, project } = await flagsHarness();
  await harness.service.toggleFeatureFlag(OWNER, project.slug, "footage-edit", true, "Ada", featureFlagsRepositoryKey(project.repository!));
  assert.equal((await github.getFile("feature-flags/footage-edit.json", "main"))?.content, '{\n  "enabled": true,\n  "description": "Footage editing"\n}\n');
  assert.deepEqual(github.fileCommits.at(-1), { path: "feature-flags/footage-edit.json", branch: "main", message: "Turn footage-edit on" });

  await harness.service.toggleFeatureFlag(OWNER, project.slug, "legacy-one", false, "Ada");
  assert.equal((await github.getFile("feature-flags.json", "main"))?.content, '{\n  "legacy-one": {\n    "enabled": false,\n    "note": "keep"\n  }\n}\n');
  assert.deepEqual(github.fileCommits.at(-1), { path: "feature-flags.json", branch: "main", message: "Turn legacy-one off" });

  const view = await harness.service.featureFlags(OWNER, project.slug);
  assert.deepEqual(view.status === "ok" ? view.rows.map((row) => row.qa) : [], ["on", "off"], "after reload the QA column shows the new values");

  const messages = (await harness.store.listActivity([project.id])).map((activity) => activity.message);
  assert.ok(messages.includes("Turned footage-edit on — by Ada"));
  assert.ok(messages.includes("Turned legacy-one off — by Ada"));
});

test("toggleFeatureFlag refuses a stale page, an unknown flag and a project without a repository, committing nothing", async () => {
  const { github, harness, project } = await flagsHarness();
  const before = github.fileCommits.length;
  await assert.rejects(harness.service.toggleFeatureFlag(OWNER, project.slug, "footage-edit", false, "Ada"), ValidationError);
  await assert.rejects(harness.service.toggleFeatureFlag(OWNER, project.slug, "footage-edit", true, "Ada", "acme/other@main"), /repository was changed/);
  await assert.rejects(harness.service.toggleFeatureFlag(OWNER, project.slug, "nope", true, "Ada"), NotFoundError);
  assert.equal(github.fileCommits.length, before);

  const plain = createHarness();
  const local = await plain.createProject({}, simulationTeam());
  await assert.rejects(plain.service.toggleFeatureFlag(OWNER, local.slug, "footage-edit", true, "Ada"), /Connect a repository/);
});

test("with a production branch, a flag on in QA and off in production stays off in production after the next release", async () => {
  const { github, harness, project } = await flagsHarness();
  const stored = (await harness.store.getProject(project.id))!;
  await harness.store.updateProject({ ...stored, settings: { ...stored.settings, productionBranch: "production" } });
  github.setFile("feature-flags/footage-edit.json", '{\n  "enabled": false,\n  "description": "Footage editing"\n}\n', "production");

  await harness.service.toggleFeatureFlag(OWNER, project.slug, "footage-edit", true, "Ada", undefined, "qa");
  const qaOnly = '{\n  "enabled": {\n    "qa": true,\n    "production": false\n  },\n  "description": "Footage editing"\n}\n';
  assert.equal((await github.getFile("feature-flags/footage-edit.json", "main"))?.content, qaOnly);
  assert.deepEqual(github.fileCommits.at(-1), { path: "feature-flags/footage-edit.json", branch: "main", message: "Turn footage-edit on in QA" });
  const messages = (await harness.store.listActivity([project.id])).map((activity) => activity.message);
  assert.ok(messages.includes("Turned footage-edit on in QA — by Ada"));

  const row = async () => {
    const view = await harness.service.featureFlags(OWNER, project.slug);
    const found = view.status === "ok" ? view.rows.find((candidate) => candidate.name === "footage-edit") : undefined;
    return found && [found.qa, found.production, found.plannedProduction, found.pendingRelease];
  };
  // Production keeps off, so the next release changes nothing for it.
  assert.deepEqual(await row(), ["on", "off", "off", false]);
  // A release copies main to production: the file says off for production, so production stays off.
  github.setFile("feature-flags/footage-edit.json", qaOnly, "production");
  assert.deepEqual(await row(), ["on", "off", "off", false]);

  // Turning production on too is pending until the next release, and the file is a plain boolean again.
  await harness.service.toggleFeatureFlag(OWNER, project.slug, "footage-edit", true, "Ada", undefined, "production");
  assert.equal((await github.getFile("feature-flags/footage-edit.json", "main"))?.content, '{\n  "enabled": true,\n  "description": "Footage editing"\n}\n');
  assert.deepEqual(await row(), ["on", "off", "on", true]);
  await assert.rejects(harness.service.toggleFeatureFlag(OWNER, project.slug, "footage-edit", true, "Ada", undefined, "production"), /already on for production/);
});

test("without a production branch, a toggle for one environment is refused, and a plain toggle sets every environment", async () => {
  const { github, harness, project } = await flagsHarness();
  const before = github.fileCommits.length;
  await assert.rejects(harness.service.toggleFeatureFlag(OWNER, project.slug, "footage-edit", true, "Ada", undefined, "qa"), /one value for every environment/);
  assert.equal(github.fileCommits.length, before);

  github.setFile("feature-flags/footage-edit.json", '{ "enabled": { "qa": true, "production": false } }');
  await harness.service.toggleFeatureFlag(OWNER, project.slug, "footage-edit", true, "Ada");
  assert.equal((await github.getFile("feature-flags/footage-edit.json", "main"))?.content, '{\n  "enabled": true\n}\n');
});

test("a flag's entry declares its description and its sub-options, sorted by name, a sub-option with an invalid name left out", () => {
  assert.deepEqual(parseFlagDetails('{ "enabled": true, "description": " Invoices ", "subOptions": { "recurring-only": { "enabled": false, "description": "One-off invoices off" }, "auto-send": { "enabled": { "qa": true, "production": false } }, "Bad Name": { "enabled": true } } }'), {
    value: v(true),
    description: "Invoices",
    subOptions: [
      { name: "auto-send", value: v(true, false) },
      { name: "recurring-only", value: v(false), description: "One-off invoices off" },
    ],
  });
  assert.deepEqual(parseFlagDetails('{ "enabled": false, "subOptions": [1] }'), { value: v(false), subOptions: [] });
});

test("turning a sub-option on or off writes only its enabled, the flag's own and every other field kept", () => {
  const file = '{ "enabled": true, "subOptions": { "recurring-only": { "enabled": false, "description": "keep" }, "other": { "enabled": true } } }';
  assert.deepEqual(JSON.parse(toggledFlagFile(file, v(true), "recurring-only")), { enabled: true, subOptions: { "recurring-only": { enabled: true, description: "keep" }, other: { enabled: true } } });
  const registry = '{ "a": { "enabled": false, "subOptions": { "x": { "enabled": true } } }, "b": { "enabled": true } }';
  assert.deepEqual(JSON.parse(toggledLegacyRegistry(registry, "a", v(false), "x")), { a: { enabled: false, subOptions: { x: { enabled: false } } }, b: { enabled: true } });
});

test("sub-options get their own rows, Absent on a production branch whose flag lacks them", () => {
  const qa = mergeFlags({ billing: { value: v(true), subOptions: [{ name: "receipts", value: v(false) }, { name: "recurring-only", value: v(true, false) }] } }, {});
  const production = mergeFlags({ billing: { value: v(true), subOptions: [{ name: "recurring-only", value: v(false) }] } }, {});
  const [row] = featureFlagRows(qa, production, [], new Set(["billing"]));
  assert.equal(row.pendingActivation, true);
  assert.deepEqual(row.subOptions, [
    { name: "receipts", qa: "off", production: "absent", plannedProduction: "off", pendingRelease: true },
    { name: "recurring-only", qa: "on", production: "off", plannedProduction: "off", pendingRelease: false },
  ]);
  assert.deepEqual(featureFlagRows(qa, undefined, [])[0].subOptions.map((option) => [option.name, option.production, option.pendingRelease]), [
    ["receipts", undefined, false],
    ["recurring-only", undefined, false],
  ]);
});

test("the registry puts each group's declared flags in the group's order, then every other flag Ungrouped", () => {
  const rows = ["alpha", "beta", "gamma", "delta"].map((name) => ({ name, qa: "off" as const, pendingRelease: false, subOptions: [] }));
  const registry = flagRegistry(rows, [
    { id: "g2", name: "Second", order: 1, flags: ["gamma", "missing"] },
    { id: "g1", name: "First", order: 0, flags: ["delta", "alpha"] },
    { id: "g3", name: "Empty", order: 2, flags: [] },
  ]);
  assert.deepEqual(
    registry.groups.map(({ group, rows: members }) => [group.name, members.map((row) => row.name)]),
    [
      ["First", ["delta", "alpha"]],
      ["Second", ["gamma"]],
      ["Empty", []],
    ],
  );
  assert.deepEqual(registry.ungrouped.map((row) => row.name), ["beta"]);
});

test("turning a sub-option on commits only its enabled to the default branch, as 'Turn <flag>/<option> on', and the page shows it under its group", async () => {
  const { github, harness, project } = await flagsHarness();
  github.setFile("feature-flags/billing-invoicing.json", '{\n  "enabled": true,\n  "description": "Invoices",\n  "subOptions": {\n    "recurring-only": {\n      "enabled": false,\n      "description": "keep"\n    }\n  }\n}\n');
  let current = (await harness.store.getProject(project.id))!;
  current = await harness.service.createFlagGroup(OWNER, project.slug, "Billing & Invoicing", current.revision);
  current = await harness.service.moveFlagToGroup(OWNER, project.slug, "billing-invoicing", current.flagGroups![0].id, current.revision);

  const before = await harness.service.featureFlags(OWNER, project.slug);
  assert.equal(before.status, "ok");
  if (before.status !== "ok") return;
  assert.equal(before.revision, current.revision);
  assert.deepEqual(before.groups.map((group) => [group.name, group.flags]), [["Billing & Invoicing", ["billing-invoicing"]]]);
  assert.deepEqual(before.rows.find((row) => row.name === "billing-invoicing")?.subOptions, [{ name: "recurring-only", description: "keep", qa: "off", pendingRelease: false }]);

  await harness.service.toggleFeatureFlag(OWNER, project.slug, "billing-invoicing", true, "Ada", before.repository, undefined, "recurring-only");
  assert.deepEqual(github.fileCommits.at(-1), { path: "feature-flags/billing-invoicing.json", branch: "main", message: "Turn billing-invoicing/recurring-only on" });
  assert.equal(
    (await github.getFile("feature-flags/billing-invoicing.json", "main"))?.content,
    '{\n  "enabled": true,\n  "description": "Invoices",\n  "subOptions": {\n    "recurring-only": {\n      "enabled": true,\n      "description": "keep"\n    }\n  }\n}\n',
  );
  const messages = (await harness.store.listActivity([project.id])).map((activity) => activity.message);
  assert.ok(messages.includes("Turned billing-invoicing/recurring-only on — by Ada"));

  const commits = github.fileCommits.length;
  await assert.rejects(harness.service.toggleFeatureFlag(OWNER, project.slug, "billing-invoicing", true, "Ada", undefined, undefined, "recurring-only"), /already on/);
  await assert.rejects(harness.service.toggleFeatureFlag(OWNER, project.slug, "billing-invoicing", true, "Ada", undefined, undefined, "nope"), NotFoundError);
  assert.equal(github.fileCommits.length, commits, "a refused toggle commits nothing");
});

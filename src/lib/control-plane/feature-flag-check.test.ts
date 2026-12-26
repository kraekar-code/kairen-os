import assert from "node:assert/strict";
import test from "node:test";
import { diffTouchesFlagRegistry, featureFlagRemark, findFeatureFlagProblem, findHeadFeatureFlagProblem, missionFlagGate, UNREADABLE_AT_HEAD } from "./feature-flag-check";

const BREAKING = { breaking: true, flagName: "new-billing-api" };

test("a mission's flag gate is its breaking flag, else its deliverable's release flag, else none", () => {
  const spec = { summary: "", acceptanceCriteria: [], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [] };
  const deliverables = [
    { missionNumbers: [1, 2], releaseFlag: "export-flow" },
    { missionNumbers: [3] },
  ];
  assert.deepEqual(missionFlagGate({ number: 1, spec: { ...spec, breaking: true, flagName: "new-billing-api" } }, deliverables), { breaking: true, flagName: "new-billing-api" });
  assert.deepEqual(missionFlagGate({ number: 2, spec }, deliverables), { breaking: true, flagName: "export-flow" });
  assert.deepEqual(missionFlagGate({ number: 2, spec: { ...spec, breaking: false, flagName: "ignored" } }, deliverables), { breaking: true, flagName: "export-flow" });
  assert.equal(missionFlagGate({ number: 3, spec }, deliverables), undefined);
  assert.equal(missionFlagGate({ number: 4 }, deliverables), undefined);
});

const registered = (enabled: boolean) => ({
  filename: "feature-flags.json",
  patch: `@@ -1,3 +1,6 @@\n {\n   "old-flag": { "enabled": true },\n+  "new-billing-api": {\n+    "enabled": ${enabled}\n+  },\n   "other": { "enabled": false }\n }`,
});
const code = { filename: "src/billing.ts", patch: "@@ -1 +1 @@\n-old\n+new" };

test("a breaking pull request that registers its flag disabled passes", () => {
  assert.equal(findFeatureFlagProblem([code, registered(false)], BREAKING), undefined);
});

test("a breaking pull request without the flag entry, or without the file, is reported missing", () => {
  assert.deepEqual(findFeatureFlagProblem([code], BREAKING), { flagName: "new-billing-api", kind: "missing" });
  const other = { filename: "feature-flags.json", patch: '@@ -0,0 +1,3 @@\n+{\n+  "another-flag": { "enabled": false }\n+}' };
  assert.deepEqual(findFeatureFlagProblem([other], BREAKING), { flagName: "new-billing-api", kind: "missing" });
});

test("a breaking pull request that enables its flag is reported enabled", () => {
  assert.deepEqual(findFeatureFlagProblem([registered(true)], BREAKING), { flagName: "new-billing-api", kind: "enabled" });
});

const ownFile = (enabled: boolean) => ({ filename: "feature-flags/new-billing-api.json", patch: `@@ -0,0 +1,3 @@\n+{\n+  "enabled": ${enabled}\n+}` });

test("a breaking pull request that registers its flag in its own file passes, and fails when that file enables it", () => {
  assert.equal(findFeatureFlagProblem([code, ownFile(false)], BREAKING), undefined);
  assert.deepEqual(findFeatureFlagProblem([code, ownFile(true)], BREAKING), { flagName: "new-billing-api", kind: "enabled" });
  const otherFlag = { filename: "feature-flags/another-flag.json", patch: '@@ -0,0 +1 @@\n+{ "enabled": false }' };
  assert.deepEqual(findFeatureFlagProblem([otherFlag], BREAKING), { flagName: "new-billing-api", kind: "missing" });
});

test("every non-breaking pull request passes, flag or not", () => {
  assert.equal(findFeatureFlagProblem([code], {}), undefined);
  assert.equal(findFeatureFlagProblem([code], { breaking: false, flagName: "new-billing-api" }), undefined);
  assert.equal(findFeatureFlagProblem([registered(true)], { breaking: false }), undefined);
});

test("the remark names the flag", () => {
  assert.match(featureFlagRemark({ flagName: "new-billing-api", kind: "missing" }), /`new-billing-api` is not registered/);
  assert.match(featureFlagRemark({ flagName: "new-billing-api", kind: "enabled" }), /`new-billing-api` is enabled/);
});

const atHead = (entries: Record<string, unknown>) => JSON.stringify(entries, null, 2) + "\n";

test("a flag registered disabled in feature-flags.json at the pull request head passes", () => {
  assert.equal(findHeadFeatureFlagProblem(BREAKING, atHead({ "old-flag": { enabled: true }, "new-billing-api": { enabled: false } })), undefined);
});

test("a flag enabled in feature-flags.json at the pull request head gets the same remark as on the diff", () => {
  const problem = findHeadFeatureFlagProblem(BREAKING, atHead({ "new-billing-api": { enabled: true } }));
  assert.deepEqual(problem, findFeatureFlagProblem([registered(true)], BREAKING));
  assert.equal(featureFlagRemark(problem!), featureFlagRemark({ flagName: "new-billing-api", kind: "enabled" }));
  assert.deepEqual(findHeadFeatureFlagProblem(BREAKING, atHead({ "new-billing-api": {} })), { flagName: "new-billing-api", kind: "enabled" });
});

test("no entry, no feature-flags.json or malformed JSON at the pull request head is missing, as on the diff", () => {
  const missing = findFeatureFlagProblem([code], BREAKING);
  assert.deepEqual(findHeadFeatureFlagProblem(BREAKING, atHead({ "another-flag": { enabled: false } })), missing);
  assert.deepEqual(findHeadFeatureFlagProblem(BREAKING, undefined), missing);
  assert.deepEqual(findHeadFeatureFlagProblem(BREAKING, '{ "new-billing-api": { "enabled": false }'), missing);
  assert.deepEqual(findHeadFeatureFlagProblem(BREAKING, "[]"), missing);
  assert.deepEqual(findHeadFeatureFlagProblem(BREAKING, atHead({ "new-billing-api": false })), missing);
  assert.equal(featureFlagRemark(findHeadFeatureFlagProblem(BREAKING, undefined)!), featureFlagRemark({ flagName: "new-billing-api", kind: "missing" }));
});

test("the flag's own file at the pull request head decides first", () => {
  assert.equal(findHeadFeatureFlagProblem(BREAKING, undefined, '{ "enabled": false }\n'), undefined);
  assert.deepEqual(findHeadFeatureFlagProblem(BREAKING, atHead({ "new-billing-api": { enabled: false } }), '{ "enabled": true }\n'), { flagName: "new-billing-api", kind: "enabled" });
  assert.equal(findHeadFeatureFlagProblem(BREAKING, UNREADABLE_AT_HEAD, '{ "enabled": false }\n'), undefined);
  assert.equal(findHeadFeatureFlagProblem(BREAKING, atHead({ "new-billing-api": { enabled: false } }), undefined), undefined);
});

test("a registry that could not be read at the pull request head leaves the flag unverified, with its own remark", () => {
  const problem = findHeadFeatureFlagProblem(BREAKING, UNREADABLE_AT_HEAD);
  assert.deepEqual(problem, { flagName: "new-billing-api", kind: "unverified", at: "head" });
  assert.deepEqual(findHeadFeatureFlagProblem(BREAKING, undefined, UNREADABLE_AT_HEAD), problem);
  const remark = featureFlagRemark(problem!);
  assert.match(remark, /`new-billing-api` could not be verified: feature-flags\.json could not be read at the pull request head/);
  assert.notEqual(remark, featureFlagRemark({ flagName: "new-billing-api", kind: "unverified" }));
  assert.notEqual(remark, featureFlagRemark({ flagName: "new-billing-api", kind: "missing" }));
});

test("a pull request without a flag gate passes at the head too", () => {
  assert.equal(findHeadFeatureFlagProblem({}, UNREADABLE_AT_HEAD), undefined);
  assert.equal(findHeadFeatureFlagProblem({ breaking: false, flagName: "new-billing-api" }, undefined), undefined);
});

test("only a diff touching the flag's own file or feature-flags.json decides on its own", () => {
  assert.equal(diffTouchesFlagRegistry([code], "new-billing-api"), false);
  assert.equal(diffTouchesFlagRegistry([code, { filename: "feature-flags/another-flag.json" }], "new-billing-api"), false);
  assert.equal(diffTouchesFlagRegistry([code, registered(false)], "new-billing-api"), true);
  assert.equal(diffTouchesFlagRegistry([ownFile(false)], "new-billing-api"), true);
});

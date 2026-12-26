import assert from "node:assert/strict";
import test from "node:test";
import { atLeastMinor, completingDeliverables, darkMissionGroups, enableFeatureFlags, fitReleaseNotes, isMajorRelease, pendingBreakingFlags, publicReleaseNotes, releaseFlagActivation, releaseFlagPlan, renderReleaseNotes, withDeliverableSections } from "./release";
import type { Deliverable, Mission } from "./types";

function deliverable(id: string, name: string, missionNumbers: number[], releaseFlag?: string): Deliverable {
  return { id, projectId: "p", name, summary: `${name} summary.`, missionNumbers, source: "owner", ...(releaseFlag ? { releaseFlag } : {}), createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
}

function titled(number: number, status: string): Mission {
  return { id: `m${number}`, number, status, type: "feature", title: `Mission ${number} title` } as unknown as Mission;
}

test("a flagged deliverable completes once every known mission is integrated, cancelled ones aside, and only until its flag is activated", () => {
  const deliverables = [deliverable("a", "Export", [1, 2], "new-export"), deliverable("b", "Import", [3, 4], "new-import"), deliverable("c", "Search", [5]), deliverable("d", "Share", [6, 7], "share")];
  const missions = [titled(1, "released"), titled(2, "merged"), titled(3, "merged"), titled(4, "in_progress"), titled(5, "merged"), titled(6, "merged"), titled(7, "cancelled")];
  assert.deepEqual(completingDeliverables(missions, deliverables, []).map((entry) => entry.releaseFlag), ["new-export", "share"]);
  assert.deepEqual(completingDeliverables(missions, deliverables, [{ activatedFlags: ["new-export"] }]).map((entry) => entry.releaseFlag), ["share"]);
  // A member Kairen does not know yet keeps the deliverable incomplete, as does having no live mission at all.
  assert.deepEqual(completingDeliverables([titled(1, "merged")], [deliverable("a", "Export", [1, 2], "new-export")], []), []);
  assert.deepEqual(completingDeliverables([titled(1, "cancelled")], [deliverable("a", "Export", [1], "new-export")], []), []);
});

test("a deliverable with an unknown member is dark in every release, its known missions grouped without a gap, until the member is integrated", () => {
  const deliverables = [deliverable("a", "Export", [1, 9, 2], "new-export")];
  const release = { missionIds: ["m1", "m2"] };
  const known = [titled(1, "merged"), titled(2, "merged")];
  assert.deepEqual(completingDeliverables(known, deliverables, []), []);
  assert.deepEqual(darkMissionGroups(release, known, deliverables, []).map((group) => group.missions.map((mission) => mission.number)), [[1, 2]]);
  const done = [...known, titled(9, "merged")];
  assert.equal(completingDeliverables(done, deliverables, []).length, 1);
  assert.deepEqual(darkMissionGroups(release, done, deliverables, []), []);
});

test("a release's dark missions are those of incomplete flagged deliverables, grouped by flag", () => {
  const deliverables = [deliverable("a", "Export", [1, 2], "new-export"), deliverable("b", "Import", [3, 4], "new-import"), deliverable("c", "Search", [5])];
  const missions = [titled(1, "merged"), titled(2, "merged"), titled(3, "merged"), titled(4, "in_progress"), titled(5, "merged"), titled(6, "merged")];
  const release = { missionIds: ["m1", "m2", "m3", "m5", "m6"] };
  const dark = darkMissionGroups(release, missions, deliverables, []);
  assert.deepEqual(dark.map((group) => [group.flag, group.deliverableName, group.missions.map((mission) => mission.number)]), [["new-import", "Import", [3]]]);
  assert.deepEqual(darkMissionGroups(release, missions, deliverables, [{ activatedFlags: ["new-import"] }]), []);
});

test("a release's flag plan publishes its missions in release order, dark and cancelled ones aside, ignoring the release's own record", () => {
  const deliverables = [deliverable("a", "Export", [1], "new-export"), deliverable("b", "Import", [3, 4], "new-import")];
  const missions = [titled(1, "merged"), titled(2, "merged"), titled(3, "merged"), titled(5, "cancelled")];
  const release = { id: "r", missionIds: ["m3", "m2", "m5", "m1"], activatedFlags: ["new-export"] };
  const plan = releaseFlagPlan(release, missions, deliverables, [release]);
  assert.deepEqual(plan.published.map((mission) => mission.number), [2, 1]);
  assert.deepEqual(plan.dark.map((group) => group.missions.map((mission) => mission.number)), [[3]]);
  assert.deepEqual(plan.completing.map((entry) => entry.releaseFlag), ["new-export"]);
  assert.equal(fitReleaseNotes("- Mission 3 title\n- Mission 2 title", plan), "- Mission 2 title\n\n## Export\n\nExport summary.");
});

test("notes leave dark missions out and announce a completing deliverable by name", () => {
  const deliverables = [deliverable("a", "Export", [1], "new-export"), deliverable("b", "Import", [3, 4], "new-import")];
  const missions = [titled(1, "released"), titled(2, "merged"), titled(3, "merged")];
  const dark = darkMissionGroups({ missionIds: ["m2", "m3"] }, missions, deliverables, []);
  const completing = completingDeliverables(missions, deliverables, []);
  const notes = renderReleaseNotes({ name: "Kairen" }, { version: "0.3.0", missionIds: ["m2", "m3"] }, [titled(2, "merged")], deliverables, completing.map((entry) => entry.id));
  assert.match(notes, /^## Export$/m);
  assert.ok(notes.includes("Mission 2 title") && !notes.includes("Mission 3 title") && !notes.includes("Import"));
  assert.equal(publicReleaseNotes(notes, dark, completing), notes);
  assert.match(withDeliverableSections("# Kairen 0.3.0\n\n- Something", completing), /- Something\n\n## Export\n\nExport summary\.$/);
  assert.equal(withDeliverableSections(notes, completing), notes);
});

test("public notes drop whatever names a dark mission or deliverable and add the completing deliverable, whoever wrote them", () => {
  const deliverables = [deliverable("a", "Export", [1], "new-export"), deliverable("b", "Import", [3, 4], "new-import")];
  const missions = [titled(1, "released"), titled(2, "merged"), titled(3, "merged")];
  const dark = darkMissionGroups({ missionIds: ["m2", "m3"] }, missions, deliverables, []);
  const completing = completingDeliverables(missions, deliverables, []);
  const written = ["# Kairen 0.3.0", "", "## Import", "", "Import summary.", "", "### Details", "- More on import", "", "## Features", "", "- Mission 2 title", "- Mission 3 title (#3)", "", "## Fixes", "- A fix"].join("\n");
  const notes = publicReleaseNotes(written, dark, completing);
  assert.equal(notes, ["# Kairen 0.3.0", "", "## Features", "", "- Mission 2 title", "", "## Fixes", "- A fix", "", "## Export", "", "Export summary."].join("\n"));
  assert.equal(publicReleaseNotes(notes, dark, completing), notes);
});

test("notes of a release with no dark mission keep what was written, and with no flagged deliverable stay untouched", () => {
  const written = ["# Kairen 0.3.0", "", "", "", "## Export", "", "Hand-written prose.", "- Mission 2 title", ""].join("\n");
  const deliverables = [deliverable("a", "Search", [2])];
  const missions = [titled(2, "merged")];
  const plan = releaseFlagPlan({ id: "r", missionIds: ["m2"] }, missions, deliverables, []);
  assert.deepEqual([plan.dark, plan.completing], [[], []]);
  assert.equal(fitReleaseNotes(written, plan), written);
  // A completing deliverable already titled leaves the notes as written; one not titled yet is appended.
  const completing = [deliverable("b", "Export", [1], "new-export")];
  assert.equal(publicReleaseNotes(written, [], completing), written);
  assert.equal(publicReleaseNotes("- Mission 2 title", [], completing), "- Mission 2 title\n\n## Export\n\nExport summary.");
});

test("a version below the next minor is raised to it; a minor or a major is kept", () => {
  assert.equal(atLeastMinor("0.2.0", "0.2.1"), "0.3.0");
  assert.equal(atLeastMinor("0.2.0", "0.3.0"), "0.3.0");
  assert.equal(atLeastMinor("0.2.0", "0.4.0"), "0.4.0");
  assert.equal(atLeastMinor("0.2.0", "1.0.0"), "1.0.0");
});

test("a release activating only release flags has no pending breaking flag: it is not major", () => {
  const missions = [titled(1, "merged")];
  assert.equal(completingDeliverables(missions, [deliverable("a", "Export", [1], "new-export")], []).length, 1);
  assert.equal(isMajorRelease(pendingBreakingFlags(missions, [], { missionIds: ["m1"] })), false);
});

function mission(number: number, status: string, flagName?: string): Mission {
  return { id: `m${number}`, number, status, ...(flagName ? { spec: { breaking: true, flagName } } : {}) } as unknown as Mission;
}

test("a release's flag activation splits breaking from release flags and records only the flags it activates itself", () => {
  const completing = [deliverable("a", "Export", [1], "new-export"), deliverable("b", "Import", [2], "new-import"), deliverable("c", "Share", [3], "breaking-share")];
  const releases = [
    { id: "r1", activatedFlags: ["new-import", "old-breaking"] },
    { id: "r2", activatedFlags: ["stale-self"] },
  ];
  const activation = releaseFlagActivation({ id: "r2" }, ["old-breaking", "breaking-share", "new-breaking", "new-breaking"], completing, releases);
  assert.deepEqual(activation.breaking, ["breaking-share", "new-breaking"]);
  assert.deepEqual(activation.release, ["new-export"]);
  assert.deepEqual(activation.activated, ["breaking-share", "new-breaking", "new-export"]);
  // A release completing a deliverable without a breaking flag records its release flag alone, and is not major.
  const releaseOnly = releaseFlagActivation({ id: "r3" }, [], [deliverable("a", "Export", [1], "new-export")], releases);
  assert.deepEqual(releaseOnly, { breaking: [], release: ["new-export"], activated: ["new-export"] });
  assert.equal(isMajorRelease(releaseOnly.breaking), false);
});

test("pending flags are the merged breaking missions' flags that no release activated", () => {
  const missions = [mission(1, "merged", "a"), mission(2, "in_progress", "b"), mission(3, "released", "c"), mission(4, "merged"), mission(5, "ready_for_release", "d")];
  assert.deepEqual(pendingBreakingFlags(missions, [{ activatedFlags: ["c"] }]), ["a", "d"]);
  assert.deepEqual(pendingBreakingFlags(missions, [], { missionIds: ["m5", "m4"] }), ["d"]);
  assert.deepEqual(pendingBreakingFlags(missions, [{ activatedFlags: ["a", "c", "d"] }]), []);
});

test("a release is major exactly when a flag is pending", () => {
  assert.equal(isMajorRelease(["a"]), true);
  assert.equal(isMajorRelease([]), false);
});

test("enabling flags leaves the other entries untouched, adds missing ones and skips enabled ones", () => {
  const before = '{ "a": { "enabled": false }, "b": { "enabled": false, "x": 1 } }';
  assert.deepEqual(JSON.parse(enableFeatureFlags(before, ["a", "c"])!), { a: { enabled: true }, b: { enabled: false, x: 1 }, c: { enabled: true } });
  assert.equal(enableFeatureFlags('{ "a": { "enabled": true } }', ["a"]), undefined);
  assert.deepEqual(JSON.parse(enableFeatureFlags(undefined, ["a"])!), { a: { enabled: true } });
  assert.throws(() => enableFeatureFlags("[1]", ["a"]));
});

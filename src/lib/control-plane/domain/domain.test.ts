import assert from "node:assert/strict";
import test from "node:test";
import { at, makeMission, makePullRequest, makeProject } from "../testing";
import { classifyRequest, draftTitle, findSimilar, similarity } from "./intake";
import { planMerges } from "./merge-planner";
import { applyEvent, canApply, InvalidTransitionError, isBeforeDevelopment, missionTimeline, nextStatus } from "./mission-machine";
import { buildReleaseNotes, bumpVersion, completedReleaseDeliverables, isValidVersion, releaseReadiness, renderReleaseNotes } from "./release";
import { newestFirst, normalizeArea, overlappingAreas, planDevelopmentStarts, schedulingCheck } from "./scheduling";
import type { Mission } from "./types";

// ----- state machine --------------------------------------------------------

test("the happy path walks every status from request to release", () => {
  let mission = makeMission(1);
  const path = [
    ["start_refinement", "refining"],
    ["refined", "ready"],
    ["start_development", "in_progress"],
    ["pull_request_opened", "testing"],
    ["qa_passed", "review"],
    ["review_approved", "ready_to_merge"],
    ["merged", "merged"],
    ["added_to_release", "ready_for_release"],
    ["released", "released"],
  ] as const;
  path.forEach(([type, expected], index) => {
    mission = applyEvent(mission, { type, reason: type }, at(index + 1));
    assert.equal(mission.status, expected);
  });
  assert.equal(mission.history.length, path.length + 1);
  assert.deepEqual(mission.history.at(-1), { from: "ready_for_release", to: "released", at: at(path.length), reason: "released", event: "released" });
  assert.deepEqual(mission.history.map((change) => change.event), [undefined, ...path.map(([type]) => type)]);
});

test("illegal events are rejected and the input is never mutated", () => {
  const mission = makeMission(1, { status: "ready" });
  assert.throws(() => applyEvent(mission, { type: "merged", reason: "x" }, at(1)), InvalidTransitionError);
  assert.equal(nextStatus(mission, "qa_passed"), undefined);
  const moved = applyEvent(mission, { type: "start_development", reason: "go" }, at(1));
  assert.equal(mission.status, "ready");
  assert.equal(moved.status, "in_progress");
});

test("corrections loop back to development; new commits send a validated PR back to QA", () => {
  const testing = makeMission(1, { status: "testing" });
  assert.equal(applyEvent(testing, { type: "qa_failed", reason: "x" }, at(1)).status, "in_progress");
  const review = makeMission(1, { status: "review" });
  assert.equal(applyEvent(review, { type: "changes_requested", reason: "x" }, at(1)).status, "in_progress");
  const queued = makeMission(1, { status: "ready_to_merge" });
  assert.equal(applyEvent(queued, { type: "pull_request_updated", reason: "x" }, at(1)).status, "testing");
});

test("a blocked mission resumes in the status it was blocked from", () => {
  const refining = makeMission(1, { status: "refining", waiting: { reason: "capacity", message: "busy", relatedMissionIds: [] } });
  const blocked = applyEvent(refining, { type: "block", reason: "question", blocker: { kind: "decision", message: "Which provider?", decisionId: "d1" } }, at(1));
  assert.equal(blocked.status, "blocked");
  assert.deepEqual(blocked.blocker, { kind: "decision", message: "Which provider?", decisionId: "d1", since: at(1), resumeStatus: "refining" });
  assert.equal(blocked.waiting, undefined);
  assert.equal(canApply(blocked, "block"), false);
  const resumed = applyEvent(blocked, { type: "resume", reason: "answered" }, at(2));
  assert.equal(resumed.status, "refining");
  assert.equal(resumed.blocker, undefined);
});

test("development has not begun while a mission is refined or waits for a slot, blocked or not", () => {
  for (const status of ["inbox", "refining", "ready"] as const) assert.equal(isBeforeDevelopment(makeMission(1, { status })), true, status);
  for (const status of ["in_progress", "testing", "review", "ready_to_merge", "merged", "ready_for_release", "released", "cancelled"] as const) assert.equal(isBeforeDevelopment(makeMission(1, { status })), false, status);
  const blocked = (resumeStatus: Mission["status"]) => makeMission(1, { status: "blocked", blocker: { kind: "decision", message: "?", since: at(1), resumeStatus } });
  assert.equal(isBeforeDevelopment(blocked("ready")), true);
  assert.equal(isBeforeDevelopment(blocked("review")), false);
});

test("a PR merged on GitHub before validation finished still moves the mission to merged", () => {
  for (const status of ["in_progress", "testing", "review", "ready_to_merge"] as const) {
    assert.equal(nextStatus(makeMission(1, { status }), "merged"), "merged");
  }
  assert.equal(nextStatus(makeMission(1, { status: "ready" }), "merged"), undefined);
});

test("terminal missions cannot be cancelled or blocked", () => {
  assert.equal(canApply(makeMission(1, { status: "released" }), "cancel"), false);
  assert.equal(canApply(makeMission(1, { status: "cancelled" }), "cancel"), false);
  assert.equal(canApply(makeMission(1, { status: "merged" }), "block"), false);
  assert.equal(nextStatus(makeMission(1, { status: "merged" }), "cancel"), "cancelled");
});

test("the timeline mirrors the brief: done steps, the current one, then pending", () => {
  const mission = makeMission(42, { status: "testing", pullRequest: makePullRequest(128) });
  const steps = missionTimeline(mission, "Claude Code");
  assert.deepEqual(
    steps.map((step) => [step.label, step.state]),
    [
      ["Request received", "done"],
      ["Product refinement", "done"],
      ["Specification ready", "done"],
      ["Assigned to Claude Code", "done"],
      ["Development completed", "done"],
      ["PR #128 created", "done"],
      ["QA validation", "current"],
      ["Code review", "pending"],
      ["Ready to merge", "pending"],
      ["Merged", "pending"],
      ["Released", "pending"],
    ],
  );
});

test("the timeline marks the blocked step and skips the rest of a cancelled mission", () => {
  const blocked = makeMission(1, { status: "blocked", blocker: { kind: "decision", message: "?", since: at(1), resumeStatus: "refining" } });
  assert.equal(missionTimeline(blocked).find((step) => step.id === "refinement")?.state, "blocked");

  let cancelled = makeMission(2, { status: "ready" });
  cancelled = applyEvent(cancelled, { type: "cancel", reason: "duplicate" }, at(1));
  const steps = missionTimeline(cancelled);
  assert.equal(steps.find((step) => step.id === "specified")?.state, "done");
  assert.equal(steps.find((step) => step.id === "assigned")?.state, "skipped");
  assert.equal(steps.find((step) => step.id === "release")?.state, "skipped");
});

// ----- scheduling -----------------------------------------------------------

test("areas normalise paths and globs conservatively", () => {
  assert.equal(normalizeArea("./src/app/**"), "src/app/");
  assert.equal(normalizeArea("src/auth*"), "src/");
  assert.equal(normalizeArea("**/*.ts"), undefined);
  assert.equal(normalizeArea("/README.md"), "README.md");
  assert.deepEqual(overlappingAreas(["src/auth/"], ["src/auth/login.ts", "src/app/page.tsx"]), ["src/auth/login.ts"]);
  assert.deepEqual(overlappingAreas(["src/auth"], ["src/authz.ts"]), []);
  assert.deepEqual(overlappingAreas(["src/upload/**"], ["src/upload/queue.ts"]), ["src/upload/queue.ts"]);
  assert.deepEqual(overlappingAreas([], ["src/"]), []);
});

function specced(number: number, areas: string[], overrides: Partial<Mission> = {}): Mission {
  return makeMission(number, {
    status: "ready",
    spec: { summary: "", acceptanceCriteria: [], impactedAreas: areas, designRequired: false, strategy: "", outOfScope: [] },
    ...overrides,
  });
}

test("dependencies hold a mission until they are merged; cancelled ones stop holding", () => {
  const a = specced(1, ["src/auth/"], { status: "in_progress" });
  const c = specced(3, ["src/billing/"], { dependsOn: [a.id] });
  const decision = schedulingCheck(c, [a, c], { maxParallelDevelopment: 3 });
  assert.equal(decision.ok, false);
  assert.equal(!decision.ok && decision.waiting.reason, "dependency");
  assert.match(!decision.ok ? decision.waiting.message : "", /#1/);

  assert.equal(schedulingCheck(c, [{ ...a, status: "merged" }, c], { maxParallelDevelopment: 3 }).ok, true);
  assert.equal(schedulingCheck(c, [{ ...a, status: "cancelled" }, c], { maxParallelDevelopment: 3 }).ok, true);
});

test("a mission touching an area already in development waits instead of conflicting later", () => {
  const a = specced(1, ["src/auth/"], { status: "in_progress" });
  const d = specced(4, ["src/auth/session.ts"]);
  const b = specced(2, ["src/upload/"]);
  const conflict = schedulingCheck(d, [a, b, d], { maxParallelDevelopment: 3 });
  assert.equal(!conflict.ok && conflict.waiting.reason, "conflict");
  assert.match(!conflict.ok ? conflict.waiting.message : "", /#1 is already changing src\/auth\/session\.ts/);
  assert.equal(schedulingCheck(b, [a, b, d], { maxParallelDevelopment: 3 }).ok, true);
});

test("a PR's real files replace the predicted areas once they exist", () => {
  const a = specced(1, ["src/auth/"], { status: "testing", pullRequest: makePullRequest(10, { files: ["src/lib/session.ts"] }) });
  const d = specced(4, ["src/auth/"]);
  assert.equal(schedulingCheck(d, [a, d], { maxParallelDevelopment: 3 }).ok, true);
});

test("capacity limits parallel development; ready_to_merge no longer occupies a developer", () => {
  const busy = [specced(1, ["a/"], { status: "in_progress" }), specced(2, ["b/"], { status: "review" })];
  const next = specced(3, ["c/"]);
  const decision = schedulingCheck(next, [...busy, next], { maxParallelDevelopment: 2 });
  assert.equal(!decision.ok && decision.waiting.reason, "capacity");
  assert.equal(schedulingCheck(next, [busy[0], { ...busy[1], status: "ready_to_merge" }, next], { maxParallelDevelopment: 2 }).ok, true);
});

test("two ready missions on the same area never start in the same pass; priority goes first", () => {
  const low = specced(1, ["src/nav/"], { priority: "low" });
  const urgent = specced(2, ["src/nav/menu.tsx"], { priority: "urgent" });
  const other = specced(3, ["src/settings/"]);
  const plan = planDevelopmentStarts([low, urgent, other], { maxParallelDevelopment: 5 });
  assert.deepEqual(plan.start.map((mission) => mission.number), [2, 3]);
  assert.deepEqual(plan.waiting.map(({ mission, waiting }) => [mission.number, waiting.reason]), [[1, "conflict"]]);
});

// ----- intake ---------------------------------------------------------------

test("requests are routed and given a provisional type, priority and title", () => {
  assert.deepEqual(classifyRequest("There is a bug when users upload several screenshots."), {
    kind: "mission",
    type: "bug",
    priority: "high",
    title: "There is a bug when users upload several screenshots",
  });
  assert.equal(classifyRequest("The mobile navigation is confusing. I want Home, Projects and Settings.").type, "design");
  assert.equal(classifyRequest("The dashboard is too slow.").type, "improvement");
  assert.equal(classifyRequest("Add dark mode.").type, "feature");
  assert.equal(classifyRequest("I want to prepare the next production release.").kind, "release");
  assert.equal(classifyRequest("Prepare version 1.4 for production").kind, "release");
  assert.equal(classifyRequest("Release v0.9").kind, "release");
  assert.equal(classifyRequest("Add a release notes page to the docs site").kind, "mission");
  assert.equal(classifyRequest("URGENT: login is broken").priority, "urgent");
});

test("only a short, one-sentence command is a release request", () => {
  assert.equal(classifyRequest("prepare the next release").kind, "release");
  assert.equal(classifyRequest("release v1.2.0").kind, "release");
  assert.equal(classifyRequest("ship it").kind, "release");
  assert.equal(classifyRequest("deploy to production").kind, "release");

  const detailed = [
    "Ship incomplete deliverables dark behind a release flag",
    "",
    "When a mission is merged before the rest of its feature is ready, its code reaches production with the next release.",
    "Wrap such a deliverable in a release flag that stays off until every part of the feature is merged.",
    "The Release Manager turns the flag on in the release that completes the feature and lists it in the release notes.",
  ].join("\n");
  assert.ok(detailed.length > 300);
  assert.deepEqual(classifyRequest(detailed), {
    kind: "mission",
    type: "feature",
    priority: "normal",
    title: "Ship incomplete deliverables dark behind a release flag",
  });

  // Longer than one line allows, or more than one sentence.
  const atLimit = "Prepare the next release ".padEnd(120, "x");
  assert.equal(classifyRequest(atLimit).kind, "release");
  assert.equal(classifyRequest(`${atLimit}x`).kind, "mission");
  assert.equal(classifyRequest("Ship it. Then tell the team on Slack.").kind, "mission");
  assert.equal(classifyRequest("Prepare the next release\nwith the login fix").kind, "mission");
});

test("titles are the first sentence, trimmed on a word boundary", () => {
  assert.equal(draftTitle("  add dark mode.  Also make it follow the OS setting."), "Add dark mode");
  const long = draftTitle("Users should be able to upload several screenshots at once from the gallery and from the clipboard without waiting");
  assert.ok(long.length <= 81);
  assert.ok(long.endsWith("…"));
});

test("similar requests are found despite plurals and filler words", () => {
  assert.ok(similarity("Users cannot upload several screenshots", "Support uploading multiple screenshot files") > 0.1);
  const matches = findSimilar(
    "Allow uploading several screenshots at once",
    [
      { text: "Upload several screenshots at once", item: 7 },
      { text: "Add dark mode", item: 8 },
    ],
    0.4,
  );
  assert.deepEqual(matches.map((match) => match.item), [7]);
});

// ----- merge planner ---------------------------------------------------------

function queued(number: number, pr: number, files: string[], overrides: Partial<Mission> = {}): Mission {
  return makeMission(number, {
    status: "ready_to_merge",
    title: `Mission ${number}`,
    pullRequest: makePullRequest(pr, { files }),
    history: [{ from: "review", to: "ready_to_merge", at: at(10), reason: "approved" }],
    ...overrides,
  });
}

test("the brief's example: the independent PR first, the overlapping one updated after its sibling", () => {
  const nav = queued(31, 141, ["src/components/Nav.tsx", "src/app/layout.tsx"]);
  const settings = queued(34, 143, ["src/app/settings/page.tsx"]);
  const upload = queued(39, 145, ["src/app/layout.tsx", "src/lib/upload.ts"]);
  const plan = planMerges([upload, nav, settings]);
  assert.deepEqual(
    plan.steps.map((step) => [step.prNumber, step.kind]),
    [
      [143, "merge"],
      [141, "merge"],
      [145, "update_then_merge"],
    ],
  );
  assert.equal(plan.steps[2].reasons[0], "PR #145 modifies files changed by #141 (src/app/layout.tsx). Merge #141 first and revalidate #145.");
  assert.deepEqual(plan.steps[2].after, [141]);
  assert.match(plan.steps[0].reasons[0], /Independent/);
});

test("dependencies order the sequence, and a dependency outside the queue holds the PR", () => {
  const auth = queued(1, 201, ["src/auth/a.ts"]);
  const usesAuth = queued(2, 200, ["src/profile/p.ts"], { dependsOn: [auth.id] });
  const plan = planMerges([usesAuth, auth]);
  assert.deepEqual(plan.steps.map((step) => step.prNumber), [201, 200]);
  assert.match(plan.steps[1].reasons.join(" "), /Depends on Mission #1/);

  const inReview = makeMission(3, { status: "review", pullRequest: makePullRequest(202) });
  const waiting = queued(4, 203, ["x.ts"], { dependsOn: [inReview.id] });
  const held = planMerges([inReview, waiting]);
  assert.equal(held.steps.length, 0);
  assert.deepEqual(held.held.map((entry) => [entry.prNumber, entry.reason]), [[203, "dependency"]]);
});

test("failing CI, conflicts, pending CI and drafts are held with a reason", () => {
  const plan = planMerges([
    queued(1, 11, ["a"], { pullRequest: makePullRequest(11, { checks: "failing" }) }),
    queued(2, 12, ["b"], { pullRequest: makePullRequest(12, { mergeable: false }) }),
    queued(3, 13, ["c"], { pullRequest: makePullRequest(13, { checks: "pending" }) }),
    queued(4, 14, ["d"], { pullRequest: makePullRequest(14, { draft: true }) }),
    queued(5, 15, ["e"]),
  ]);
  assert.deepEqual(plan.steps.map((step) => step.prNumber), [15]);
  assert.deepEqual(plan.held.map((entry) => entry.reason), ["checks_failing", "conflict", "checks_pending", "draft"]);
});

test("a PR validated before an overlapping merge landed must be updated first", () => {
  const merged = makeMission(1, {
    status: "merged",
    pullRequest: makePullRequest(141, { state: "merged", files: ["src/app/layout.tsx"] }),
    history: [{ from: "ready_to_merge", to: "merged", at: at(20), reason: "merged" }],
  });
  const stale = queued(2, 145, ["src/app/layout.tsx"]);
  const plan = planMerges([merged, stale]);
  assert.equal(plan.steps[0].kind, "update_then_merge");
  assert.match(plan.steps[0].reasons[0], /merged after it was validated/);

  const revalidated = queued(2, 145, ["src/app/layout.tsx"], { history: [{ from: "review", to: "ready_to_merge", at: at(30), reason: "again" }] });
  assert.equal(planMerges([merged, revalidated]).steps[0].kind, "merge");
});

test("a part merged on its feature branch after the feature's PR was validated does not send that PR back to update", () => {
  const part = makeMission(2, {
    status: "merged",
    baseBranch: "feature/mission-1-client-area",
    pullRequest: makePullRequest(142, { state: "merged", files: ["src/app/layout.tsx"] }),
    history: [{ from: "ready_to_merge", to: "merged", at: at(20), reason: "merged" }],
  });
  const feature = queued(1, 141, ["src/app/layout.tsx"]);
  assert.equal(planMerges([part, feature]).steps[0].kind, "merge");
});

test("PRs still in validation are listed with the queued PRs they overlap", () => {
  const plan = planMerges([queued(1, 141, ["src/nav.tsx"]), makeMission(2, { status: "testing", pullRequest: makePullRequest(150, { files: ["src/nav.tsx"] }) })]);
  assert.deepEqual(plan.upcoming.map((entry) => [entry.prNumber, entry.overlapsWith]), [[150, [141]]]);
});

// ----- releases ----------------------------------------------------------------

test("versions bump from loose inputs", () => {
  assert.equal(bumpVersion("0.8"), "0.9.0");
  assert.equal(bumpVersion("v1.4.2", "patch"), "1.4.3");
  assert.equal(bumpVersion("1.4.2-beta", "major"), "2.0.0");
  assert.equal(bumpVersion("garbage"), "0.1.0");
  assert.ok(isValidVersion("0.9.0"));
  assert.ok(!isValidVersion("0.9"));
});

test("readiness counts merged missions and explains the rest", () => {
  const missions = [
    makeMission(31, { status: "ready_for_release" }),
    makeMission(34, { status: "merged" }),
    makeMission(42, { status: "testing" }),
  ];
  const readiness = releaseReadiness({ missionIds: missions.map((mission) => mission.id) }, missions);
  assert.equal(readiness.total, 3);
  assert.equal(readiness.ready, 2);
  assert.deepEqual(readiness.blockers, [{ missionId: "mission-42", missionNumber: 42, message: "Mission #42 requires QA validation" }]);
  assert.equal(readiness.canApprove, false);
  assert.equal(releaseReadiness({ missionIds: [] }, missions).canApprove, false);
});

test("release notes group missions by type and link real PRs only", () => {
  const missions = [
    makeMission(2, { type: "bug", title: "Fix multi-screenshot upload", pullRequest: makePullRequest(128) }),
    makeMission(1, { type: "feature", title: "Dark mode", pullRequest: makePullRequest(120, { simulated: true }) }),
  ];
  const notes = renderReleaseNotes(makeProject(), { version: "0.9.0", missionIds: ["mission-1", "mission-2"] }, missions);
  assert.equal(notes, ["# Snapnotes 0.9.0", "", "## New", "", "- Dark mode", "", "## Fixes", "", "- Fix multi-screenshot upload (#128)"].join("\n"));
});

test("release notes open with one section per included deliverable, before the type sections", () => {
  const missions = [
    makeMission(1, { type: "feature", title: "Dark mode" }),
    makeMission(2, { type: "bug", title: "Fix contrast" }),
    makeMission(3, { type: "bug", title: "Fix upload" }),
    makeMission(4, { type: "feature", title: "Not in the release" }),
  ];
  const stamp = "2026-01-01T00:00:00.000Z";
  const deliverables = [
    { id: "d1", projectId: "p", name: "Theming", summary: "Dark mode.", missionNumbers: [1, 2], source: "mission" as const, createdAt: stamp, updatedAt: stamp },
    { id: "d2", projectId: "p", name: "Other", summary: "", missionNumbers: [4], source: "mission" as const, createdAt: stamp, updatedAt: stamp },
  ];
  const notes = renderReleaseNotes(makeProject(), { version: "0.9.0", missionIds: ["mission-1", "mission-2", "mission-3"] }, missions, deliverables);
  assert.equal(notes, ["# Snapnotes 0.9.0", "", "## Theming", "", "Dark mode.", "", "## New", "", "- Dark mode", "", "## Fixes", "", "- Fix contrast", "- Fix upload"].join("\n"));
});

// ----- user-facing release notes (Mission #201) ------------------------------------

const NOTES_STAMP = "2026-01-01T00:00:00.000Z";
const deliverable = (id: string, name: string, summary: string, missionNumbers: number[], releaseFlag?: string) => ({ id, projectId: "p", name, summary, missionNumbers, source: "mission" as const, createdAt: NOTES_STAMP, updatedAt: NOTES_STAMP, ...(releaseFlag ? { releaseFlag } : {}) });

test("grouped release notes open with a section per completed deliverable, then Improvements, Fixes and the maintenance count", () => {
  const missions = [
    makeMission(1, { type: "feature", title: "Dark mode", status: "merged" }),
    makeMission(2, { type: "bug", title: "Fix contrast", status: "merged" }),
    makeMission(3, { type: "improvement", title: "Faster search", status: "merged" }),
    makeMission(4, { type: "design", title: "New icons", status: "merged" }),
    makeMission(5, { type: "bug", title: "Fix upload", status: "merged", pullRequest: makePullRequest(128) }),
    makeMission(6, { type: "chore", title: "Bump eslint", status: "merged" }),
    makeMission(7, { type: "chore", title: "Rename a helper", status: "merged" }),
  ];
  const notes = buildReleaseNotes(makeProject(), { version: "1.0.0", missionIds: missions.map((mission) => mission.id) }, missions, [deliverable("d1", "Theming", "Switch the app to a dark theme.", [1, 2])]);
  assert.equal(
    notes,
    ["# Snapnotes 1.0.0", "", "## Theming", "", "Switch the app to a dark theme.", "", "## Improvements", "", "- Faster search", "- New icons", "", "## Fixes", "", "- Fix upload (#128)", "", "Plus 2 maintenance changes."].join("\n"),
  );
  assert.doesNotMatch(notes, /Bump eslint|Rename a helper/);
});

test("grouped release notes leave the maintenance line out without chores, and list no chore title", () => {
  const missions = [makeMission(1, { type: "bug", title: "Fix upload" }), makeMission(2, { type: "chore", title: "Bump eslint" })];
  const without = buildReleaseNotes(makeProject(), { version: "1.0.1", missionIds: ["mission-1"] }, missions);
  assert.equal(without, ["# Snapnotes 1.0.1", "", "## Fixes", "", "- Fix upload"].join("\n"));
  assert.doesNotMatch(without, /maintenance/);
  const only = buildReleaseNotes(makeProject(), { version: "1.0.2", missionIds: ["mission-2"] }, missions);
  assert.equal(only, ["# Snapnotes 1.0.2", "", "Plus 1 maintenance changes."].join("\n"));
});

test("only deliverables the release completes get a section: one with a mission still open is left out", () => {
  const missions = [
    makeMission(1, { type: "feature", title: "Dark mode", status: "merged" }),
    makeMission(2, { type: "feature", title: "Theme picker", status: "in_progress" }),
    makeMission(3, { type: "feature", title: "Export", status: "merged" }),
    makeMission(4, { type: "feature", title: "Old work", status: "released" }),
  ];
  const deliverables = [deliverable("d1", "Theming", "", [1, 2]), deliverable("d2", "Export", "Export notes.", [3]), deliverable("d3", "Old", "", [4]), deliverable("d4", "Flagged", "", [3], "flag")];
  const release = { missionIds: ["mission-1", "mission-3"] };
  assert.deepEqual(completedReleaseDeliverables(release, missions, deliverables).map((completed) => completed.name), ["Export"]);
  assert.deepEqual(completedReleaseDeliverables(release, missions, deliverables, [deliverables[3]]).map((completed) => completed.name), ["Export", "Flagged"]);
});

// ----- default list order (Mission #43) ------------------------------------------

test("mission lists run newest first by the timestamp given, ties by number, the same for any input order", () => {
  const missions = [
    makeMission(1, { priority: "high", createdAt: at(1), updatedAt: at(40) }),
    makeMission(15, { priority: "high", createdAt: at(15), updatedAt: at(20) }),
    makeMission(16, { priority: "urgent", createdAt: at(15), updatedAt: at(30) }),
    makeMission(32, { priority: "low", createdAt: at(32), updatedAt: at(10) }),
  ];
  const numbers = (list: Mission[]) => list.map((mission) => mission.number);
  assert.deepEqual(numbers([...missions].sort(newestFirst("createdAt"))), [32, 16, 15, 1], "the latest created first, whatever the priority");
  assert.deepEqual(numbers([...missions].reverse().sort(newestFirst("createdAt"))), [32, 16, 15, 1], "stable for the same data");
  assert.deepEqual(numbers([...missions].sort(newestFirst("updatedAt"))), [1, 16, 15, 32]);
});

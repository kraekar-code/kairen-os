import assert from "node:assert/strict";
import test from "node:test";
import { planMerges } from "./domain/merge-planner";
import type { Mission, MissionStatus, ReviewVerdict, ValidationVerdict } from "./domain/types";
import { lastSendBack, missionNotices, sentBackReason, type MissionNotice, type MissionNoticeInput } from "./mission-notices";
import { at, makeMission, makeProject, makePullRequest } from "./testing";

const project = makeProject({ slug: "kairen", repository: { owner: "acme", name: "kairen", defaultBranch: "main" }, settings: { mergePolicy: "manual", maxParallelDevelopment: 2, maxCorrectionRounds: 2 } });

const qaFail = (minutes: number, findings: string[]): ValidationVerdict => ({ verdict: "fail", summary: "Missing explanation", findings, agentId: "gpt-qa", at: at(minutes) });
const ciFail = (minutes: number): ValidationVerdict => ({ verdict: "fail", summary: "CI is failing", findings: ["CI is failing on PR #187: make every check pass.", 'Check "Lint, test and build" failure'], agentId: "kairen", at: at(minutes) });
const qaPass = (minutes: number): ValidationVerdict => ({ verdict: "pass", summary: "All criteria met", findings: [], agentId: "gpt-qa", at: at(minutes) });
const changes = (minutes: number, findings: string[]): ReviewVerdict => ({ verdict: "changes_requested", summary: "Two issues", findings, agentId: "claude-review", at: at(minutes) });
const approve = (minutes: number): ReviewVerdict => ({ verdict: "approve", summary: "Looks good", findings: [], agentId: "claude-review", at: at(minutes) });

function mission(status: MissionStatus, overrides: Partial<Mission> = {}): Mission {
  return makeMission(16, { status, title: "Add Needs your attention", pullRequest: makePullRequest(187), ...overrides });
}

function notices(overrides: Partial<MissionNoticeInput> & { mission: Mission }): MissionNotice[] {
  return missionNotices({ project, developerLabel: "Claude Code", ...overrides });
}

function only(list: MissionNotice[]): MissionNotice {
  assert.equal(list.length, 1, `one banner, got ${list.map((notice) => notice.id).join(", ") || "none"}`);
  return list[0];
}

// ----- sent back to the developer ------------------------------------------------------

test("a pull request QA sent back says who sent it back, which round it is and what the developer has to fix", () => {
  const asked = ["Give every attention item a concise explanation, with a fallback when decision.context is empty."];
  const current = mission("in_progress", {
    corrections: 1,
    qa: qaFail(10, asked),
    feedback: [],
    dispatch: { round: 1, at: at(11), mode: "external", feedback: asked },
    history: [{ from: "testing", to: "in_progress", at: at(10), reason: "QA failed on PR #187" }],
  });
  const notice = only(notices({ mission: current }));
  assert.equal(notice.id, "correction");
  assert.equal(notice.tone, "warning");
  assert.equal(notice.title, "Sent back to Claude Code — correction round 1 of 2");
  assert.match(notice.body!, /^QA found 1 blocking problem on PR #187\. Claude Code pushes the fixes to the pull request; CI, QA and code review then check them again/);
  assert.match(notice.body!, /GitHub can show the pull request as ready to merge meanwhile: Kairen's validation is a step of its own\./);
  assert.doesNotMatch(notice.body!, /last round/);
  assert.equal(notice.at, at(10));
  assert.deepEqual(notice.asked, { label: "What it has to fix", items: asked, open: true });
});

test("before its hand-over, a correction round shows what the mission carries for it", () => {
  const current = mission("in_progress", { corrections: 1, qa: qaFail(10, ["Fix A"]), feedback: ["Fix A"], dispatch: { round: 0, at: at(1), mode: "external" } });
  assert.deepEqual(only(notices({ mission: current })).asked?.items, ["Fix A"]);
});

test("a round handed over without its corrections falls back on the verdict's findings", () => {
  const current = mission("in_progress", { corrections: 1, review: changes(10, ["Rename x", "Add a test"]), dispatch: { round: 1, at: at(11), mode: "external" } });
  const notice = only(notices({ mission: current }));
  assert.match(notice.body!, /^Code review asked for 2 changes on PR #187\./);
  assert.deepEqual(notice.asked?.items, ["Rename x", "Add a test"]);
});

test("the verdict that failed last is the one that sent it back", () => {
  // QA sent it back first; the fixes passed QA, then code review asked for changes.
  const later = { qa: qaPass(20), review: changes(21, ["Rename x"]) };
  assert.equal(lastSendBack(later)?.by, "review");
  // Code review sent it back first; the fixes then failed QA.
  const again = { qa: qaFail(30, ["Broken"]), review: changes(21, ["Rename x"]) };
  assert.equal(lastSendBack(again)?.by, "qa");
  assert.equal(lastSendBack({ qa: ciFail(5) })?.by, "ci", "a failing CI is Kairen's own QA verdict");
  assert.equal(lastSendBack({ qa: qaPass(5), review: approve(6) }), undefined);
});

test("a mission back in development says why: QA passed, then code review asked for changes", () => {
  const asked = ["Rename x", "Add a test"];
  const current = mission("in_progress", {
    corrections: 1,
    qa: qaPass(10),
    review: changes(11, asked),
    dispatch: { round: 1, at: at(12), mode: "external", feedback: asked },
    history: [
      { from: "ready", to: "in_progress", at: at(1), reason: "Development started", event: "start_development" },
      { from: "review", to: "in_progress", at: at(11), reason: "Changes requested on PR #187", event: "changes_requested" },
    ],
  });
  assert.deepEqual(sentBackReason(current), { by: "review", headline: "Code review asked for 2 changes on PR #187", at: at(11), asked, round: 1 });
});

test("a first pass in development, or a mission past it, has no send-back reason", () => {
  const first = mission("in_progress", { history: [{ from: "ready", to: "in_progress", at: at(1), reason: "Development started", event: "start_development" }] });
  assert.equal(sentBackReason(first), undefined);
  assert.equal(sentBackReason(mission("review")), undefined);
});

test("a conflict names the base branch and asks for no list", () => {
  const current = mission("in_progress", {
    corrections: 1,
    history: [{ from: "ready_to_merge", to: "in_progress", at: at(5), reason: "PR #187 conflicts with main", event: "merge_conflict" }],
    conflict: { baseBranch: "main", files: ["a.ts"], causedBy: [12], detectedAt: at(5) },
  });
  const reason = sentBackReason(current);
  assert.equal(reason?.by, "conflict");
  assert.equal(reason?.headline, "PR #187 conflicts with main");
  assert.deepEqual(reason?.asked, []);
});

test("CI failures and a major concern you sent back say so", () => {
  const ci = only(notices({ mission: mission("in_progress", { corrections: 1, qa: ciFail(10), dispatch: { round: 1, at: at(11), mode: "external", feedback: ciFail(10).findings } }) }));
  assert.match(ci.body!, /^CI failed on PR #187\./);
  const concern = { ...approve(10), majorConcern: "The store is read on every render" };
  const sent = only(notices({ mission: mission("in_progress", { corrections: 1, review: concern, feedback: ["The store is read on every render"] }) }));
  assert.match(sent.body!, /^Code review raised a major concern on PR #187, and you sent it back\./);
});

test("the last round before Kairen asks you says so, and a round you granted past the limit counts in it", () => {
  const last = only(notices({ mission: mission("in_progress", { corrections: 2, qa: qaFail(10, ["Fix A"]) }) }));
  assert.equal(last.title, "Sent back to Claude Code — correction round 2 of 2");
  assert.match(last.body!, /This is the last round: if it still fails, Kairen asks you what to do\./);
  const granted = only(notices({ mission: mission("in_progress", { corrections: 3, correctionAllowance: 1, qa: qaFail(10, ["Fix A"]) }) }));
  assert.equal(granted.title, "Sent back to Claude Code — correction round 3 of 3");
});

test("the first development round, and one restarting after its pull request was closed, have no correction banner", () => {
  assert.deepEqual(notices({ mission: mission("in_progress", { pullRequest: undefined }) }), []);
  assert.deepEqual(notices({ mission: mission("in_progress", { corrections: 1, qa: qaFail(10, ["Fix A"]), pullRequest: undefined }) }), []);
});

test("a conflict with the base branch keeps its own banner instead", () => {
  const current = mission("in_progress", {
    corrections: 1,
    conflict: { baseBranch: "main", files: ["src/app/page.tsx"], causedBy: [185], detectedAt: at(10) },
    feedback: ["Merge conflict: PR #187 no longer merges into main after #185 merged."],
  });
  const notice = only(notices({ mission: current }));
  assert.equal(notice.id, "conflict");
  assert.equal(notice.title, "PR #187 conflicts with main after #185 merged");
  assert.equal(notice.body, "Sent back to Claude Code to resolve (src/app/page.tsx). Kairen revalidates it with QA and review before it goes back into the merge queue.");
});

// ----- validated again ------------------------------------------------------------------

test("corrections pushed to the pull request are validated again, with what the round asked a click away", () => {
  const asked = ["Fix A"];
  const base = { corrections: 1, qa: qaFail(10, asked), dispatch: { round: 1, at: at(11), mode: "external" as const, feedback: asked }, history: [{ from: "in_progress" as const, to: "testing" as const, at: at(20), reason: "Corrections pushed to PR #187" }] };
  const ci = only(notices({ mission: mission("testing", { ...base, pullRequest: makePullRequest(187, { checks: "pending" }) }) }));
  assert.equal(ci.id, "revalidating");
  assert.equal(ci.tone, "info");
  assert.equal(ci.title, "Round 1 pushed to PR #187 — Kairen validates it again");
  assert.equal(ci.body, "CI runs on the new commits, then QA and code review check them, making sure what round 1 asked for is fixed, before it goes to the merge queue.");
  assert.equal(ci.at, at(20));
  assert.deepEqual(ci.asked, { label: "What round 1 asked for", items: asked, open: false });
  assert.match(only(notices({ mission: mission("testing", base) })).body!, /^QA checks it now, then code review,/);
  assert.match(only(notices({ mission: mission("review", { ...base, qa: qaPass(21) }) })).body!, /^QA passed; code review checks it now,/);
});

test("a pull request that changed after it was validated says it is validated again", () => {
  const pullRequest = makePullRequest(187, { headSha: "new", validatedSha: "old", checks: "pending" });
  const notice = only(notices({ mission: mission("testing", { pullRequest, review: approve(10) }) }));
  assert.equal(notice.title, "PR #187 changed after it was validated — Kairen validates it again");
  assert.match(notice.body!, /^New commits arrived after QA and code review approved it: an update from main before merging, or a push to its branch\. CI runs on the new commits/);
  // Its corrections were approved after the round's hand-over: what changed since is not the round's.
  const corrected = { corrections: 1, dispatch: { round: 1, at: at(5), mode: "external" as const, feedback: ["Fix A"] } };
  assert.equal(only(notices({ mission: mission("testing", { ...corrected, pullRequest, review: approve(10) }) })).title, "PR #187 changed after it was validated — Kairen validates it again");
});

test("the first validation of a pull request has no banner: the timeline shows it", () => {
  assert.deepEqual(notices({ mission: mission("testing", { pullRequest: makePullRequest(187, { checks: "pending" }) }) }), []);
  assert.deepEqual(notices({ mission: mission("review", { qa: qaPass(5) }) }), []);
});

// ----- merge ----------------------------------------------------------------------------

test("a validated pull request first in the queue waits for your approval, or for the Merge Agent", () => {
  const current = mission("ready_to_merge", { qa: qaPass(5), review: approve(6) });
  const manual = only(notices({ mission: current, mergeQueue: { step: { position: 1, kind: "merge", after: [] } } }));
  assert.equal(manual.id, "merge");
  assert.equal(manual.tone, "success");
  assert.equal(manual.title, "Ready to merge — waiting for your approval");
  assert.equal(manual.body, "QA and code review approved PR #187. It is first in the merge queue: merge it here or from the merge queue. Kairen merges validated pull requests one at a time, in a safe order.");
  assert.equal(manual.at, at(6));
  assert.deepEqual(manual.link, { label: "Open the merge queue", href: "/projects/kairen/merge-queue" });
  const auto = only(notices({ mission: current, project: { ...project, settings: { ...project.settings, mergePolicy: "auto" } }, mergeQueue: { step: { position: 1, kind: "merge", after: [] } } }));
  assert.equal(auto.title, "Ready to merge — merging next");
  assert.match(auto.body!, /the Merge Agent merges it on its next pass/);
});

test("the merge banner says when the pull request is updated first, waits behind another one, or is held back", () => {
  const current = mission("ready_to_merge", { review: approve(6) });
  const update = only(notices({ mission: current, mergeQueue: { step: { position: 1, kind: "update_then_merge", after: [185] } } }));
  assert.equal(update.title, "Ready to merge — first update it, on your approval");
  assert.match(update.body!, /shares files with #185 merged since: Kairen updates it from main and validates it again before merging\. Update the branch here or from the merge queue\./);
  const second = only(notices({ mission: current, mergeQueue: { step: { position: 2, kind: "merge", after: [] }, first: { prNumber: 186, missionNumber: 15 } } }));
  assert.equal(second.title, "Validated — position 2 in the merge queue");
  assert.equal(second.body, "QA and code review approved PR #187. PR #186 (Mission #15) merges first; each merge waits for your approval.");
  const held = only(notices({ mission: current, mergeQueue: { held: { message: "Waiting for CI on PR #187" } } }));
  assert.equal(held.tone, "warning");
  assert.equal(held.title, "Validated, but held back from the merge queue");
  assert.equal(held.body, "QA and code review approved PR #187. Waiting for CI on PR #187: it joins the queue once that clears.");
  assert.equal(held.link?.href, "/projects/kairen/merge-queue");
});

test("a pull request held back by an unmerged dependency links to that mission's page", () => {
  const blocker = makeMission(42, { status: "review", pullRequest: makePullRequest(190) });
  const current = mission("ready_to_merge", { review: approve(6), dependsOn: [blocker.id] });
  const plan = planMerges([blocker, current]);
  const entry = plan.held.find((other) => other.missionId === current.id);
  assert.deepEqual(entry?.blockedBy, { missionNumber: 42, status: "review" });
  const held = only(notices({ mission: current, mergeQueue: { held: entry } }));
  assert.equal(held.title, "Validated, but held back from the merge queue");
  assert.match(held.body!, /Waiting for Mission #42 \(review\) — it must be merged first/);
  assert.deepEqual(held.link, { label: "Open Mission #42", href: "/projects/kairen/missions/42" });
});

test("a pull request whose dependency is merged says it waits for the base branch, not for that mission", () => {
  const current = mission("ready_to_merge", { review: approve(6) });
  const held = only(notices({ mission: current, mergeQueue: { held: { message: "Waiting for Mission #42 (merged) — it must be merged first", blockedBy: { missionNumber: 42, status: "merged" } } } }));
  assert.equal(held.title, "Mission #42 is merged — waiting for main to be refreshed");
  assert.equal(held.body, "QA and code review approved PR #187. The mission it depended on is merged; Kairen updates PR #187 from main and validates it again before it joins the queue.");
  assert.equal(held.link?.href, "/projects/kairen/merge-queue");
});

// ----- after the merge --------------------------------------------------------------------

test("a merged mission says it waits for its release", () => {
  const history = [{ from: "ready_to_merge" as const, to: "merged" as const, at: at(30), reason: "Merged PR #187" }];
  const planned = only(notices({ mission: mission("merged", { history }) }));
  assert.equal(planned.id, "merged");
  assert.equal(planned.title, "PR #187 merged into main");
  assert.equal(planned.body, "It ships with the next release. Production already runs it; the release tags it.");
  assert.deepEqual(planned.link, { label: "Open the releases", href: "/projects/kairen/releases" });
  const inRelease = only(notices({ mission: mission("ready_for_release", { history }), release: { version: "0.3.0", status: "ready" } }));
  assert.equal(inRelease.body, "It ships with v0.3.0, ready to release. Production already runs it; the release tags it.");
  assert.deepEqual(notices({ mission: mission("released", { history }) }), []);
});

test("a pull request merged on GitHub before Kairen finished validating it is flagged", () => {
  const history = [{ from: "testing" as const, to: "merged" as const, at: at(30), reason: "Merged on GitHub" }];
  const notice = only(notices({ mission: mission("merged", { history }) }));
  assert.equal(notice.id, "merged_early");
  assert.equal(notice.tone, "warning");
  assert.equal(notice.title, "PR #187 was merged on GitHub before Kairen finished validating it");
  assert.match(notice.body!, /^It was merged while the mission was still in QA: QA and code review had not approved this version\. Check it before it goes to production\./);
  const inReview = only(notices({ mission: mission("merged", { history: [{ from: "review", to: "merged", at: at(30), reason: "Merged on GitHub" }] }) }));
  assert.match(inReview.body!, /QA passed, but code review had not approved it/);
});

// ----- before development, and cancelled ----------------------------------------------------

test("a mission waiting to start says what it waits for and that it starts on its own", () => {
  const dependency = only(notices({ mission: mission("ready", { pullRequest: undefined, waiting: { reason: "dependency", message: "Waiting for #15 to be merged first", relatedMissionIds: ["mission-15"] } }) }));
  assert.equal(dependency.id, "waiting_to_start");
  assert.equal(dependency.title, "Waiting for #15 to be merged first");
  assert.equal(dependency.body, "Kairen starts it on its own once they are merged.");
  const capacity = only(notices({ mission: mission("ready", { pullRequest: undefined, waiting: { reason: "capacity", message: "2 missions already in development (limit 2)", relatedMissionIds: [] } }) }));
  assert.equal(capacity.body, "The project develops at most 2 missions at a time: Kairen starts this one when one of them is done.");
  assert.deepEqual(notices({ mission: mission("ready", { pullRequest: undefined }) }), []);
});

test("a mission waiting for a red base branch names the shared checks and the base run, instead of the revalidation banner", () => {
  const baseRed = { baseBranch: "main", sha: "abcdef1234567", url: "https://github.com/acme/kairen/commit/abcdef1234567", shared: ["e2e (tests/graph.spec.ts:45)"], since: at(20) };
  const current = mission("testing", {
    pullRequest: makePullRequest(187, { checks: "failing" }),
    waiting: { reason: "base_red", message: "CI on PR #187 fails only on checks already red on main", relatedMissionIds: [], baseRed },
  });
  const notice = only(notices({ mission: current }));
  assert.equal(notice.id, "base_red");
  assert.equal(notice.title, "CI on PR #187 fails only on checks already red on main");
  assert.match(notice.body ?? "", /commit abcdef1, https:\/\/github\.com\/acme\/kairen\/commit\/abcdef1234567/);
  assert.match(notice.body ?? "", /no correction round and adds no cost/);
  assert.deepEqual(notice.asked, { label: "Already red on main", items: ["e2e (tests/graph.spec.ts:45)"], open: true });
  assert.equal(notice.at, at(20));
});

test("a cancelled mission says why, and that its pull request is still open on GitHub", () => {
  const history = [{ from: "in_progress" as const, to: "cancelled" as const, at: at(40), reason: "Cancelled by you" }];
  const notice = only(notices({ mission: mission("cancelled", { history }) }));
  assert.equal(notice.id, "cancelled");
  assert.equal(notice.title, "Cancelled by you");
  assert.equal(notice.body, "PR #187 is still open on GitHub: close it there if its changes should not be merged.");
  const split = only(notices({ mission: mission("cancelled", { pullRequest: undefined, history: [{ from: "blocked", to: "cancelled", at: at(40), reason: "Split into #20 and #21" }] }) }));
  assert.equal(split.title, "Cancelled — split into #20 and #21");
  assert.equal(split.body, undefined);
});

test("a mission at work for the first time, or waiting on your decision, has no banner", () => {
  for (const status of ["inbox", "refining", "blocked", "released"] as const) assert.deepEqual(notices({ mission: mission(status, { pullRequest: undefined }) }), [], status);
});

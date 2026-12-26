import assert from "node:assert/strict";
import test from "node:test";
import { AUTOPILOT_ANSWER_LIMITS, AUTOPILOT_CLARIFICATION, autoUnblockActivity, autoUnblockPlanRefusal, autoUnblockRefusal, automaticBump, autopilotAnswer, baseRepairTitle, mergesAutomatically, modeChangeRefusal, overCostLimit, releasesAutomatically, REPAIR_BASE_AUTOMATICALLY_DEFAULT, repairsBaseAutomatically, selfHealingState, trackFor } from "./autopilot";
import { RevisionConflictError } from "./store/store";
import { UNBLOCK_ACTIONS, UNBLOCK_CONFIDENCES } from "./unblock-plan";
import type { Decision, Mission, Project, PullRequestRef } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import { ValidationError, type ProjectSettingsInput } from "./service";
import { createHarness, OWNER, simulationTeam, type Harness } from "./test-harness";
import { makeMission, makeProject } from "./testing";

/** The Autopilot track. */

async function mission(harness: Harness, project: Project, number: number): Promise<Mission> {
  const found = await harness.store.getMissionByNumber(project.id, number);
  assert.ok(found, `Mission #${number} exists`);
  return found;
}

async function openDecisions(harness: Harness, project: Project): Promise<Decision[]> {
  return harness.store.listDecisions([project.id], { status: "open" });
}

/** The project's settings form, saved with `changes`. */
async function saveSettings(harness: Harness, project: Project, changes: Partial<ProjectSettingsInput>): Promise<Project> {
  const current = (await harness.store.getProject(project.id))!;
  const repository = current.repository ? `${current.repository.owner}/${current.repository.name}` : "";
  return harness.service.updateProject(OWNER, current.slug, { ...current, repository, previewUrl: "", productionUrl: "", techStack: "", ...changes });
}

/** A project whose new requests start on Autopilot. */
async function autopilotProject(harness: Harness, team = simulationTeam()): Promise<Project> {
  return saveSettings(harness, await harness.createProject({}, team), { defaultTrack: "autopilot" });
}

// ----- the rules ------------------------------------------------------------------------

test("the track a request starts on: the one asked for, none when refused, else the project's default", () => {
  const plain = makeProject();
  const autopilot = makeProject({ settings: { ...plain.settings, defaultTrack: "autopilot" } });
  assert.equal(trackFor(plain, undefined), undefined);
  assert.equal(trackFor(plain, "autopilot"), "autopilot");
  assert.equal(trackFor(autopilot, undefined), "autopilot");
  assert.equal(trackFor(autopilot, null), undefined);
});

test("who merges on its own: Autopilot missions, any mission under the auto policy, nobody while the breaker holds", () => {
  const manual = makeProject();
  const auto = makeProject({ settings: { ...manual.settings, mergePolicy: "auto" } });
  const suspended = { reason: "CI failed on main", since: "2026-09-29T10:00:00.000Z", decisionId: "d1" };
  assert.equal(mergesAutomatically(manual, {}), false);
  assert.equal(mergesAutomatically(manual, { track: "autopilot" }), true);
  assert.equal(mergesAutomatically(auto, {}), true);
  assert.equal(mergesAutomatically({ ...manual, autopilot: { suspended } }, { track: "autopilot" }), false);
  assert.equal(mergesAutomatically({ ...auto, autopilot: { suspended } }, {}), false);
});

test("who releases on its own: the auto policy, or a release that ships Autopilot missions only", () => {
  const manual = makeProject();
  assert.equal(releasesAutomatically(manual, [{ track: "autopilot" }, { track: "autopilot" }]), true);
  assert.equal(releasesAutomatically(manual, [{ track: "autopilot" }, {}]), false);
  assert.equal(releasesAutomatically(manual, []), false);
  assert.equal(releasesAutomatically(makeProject({ settings: { ...manual.settings, releasePolicy: "auto" } }), [{}]), true);
});

test("an automatic release is a minor when it completes a feature, a patch otherwise", () => {
  const bug = makeMission(1, { type: "bug", status: "merged" });
  const feature = makeMission(2, { type: "feature", status: "merged" });
  assert.equal(automaticBump([bug], [bug]), "patch");
  assert.equal(automaticBump([bug, feature], [bug, feature]), "minor");
  // Parts of a split: a patch while another part is left, a minor with the last one.
  const parent = { id: "mission-9", number: 9 };
  const first = makeMission(10, { type: "feature", status: "merged", splitFrom: parent });
  const second = makeMission(11, { type: "feature", status: "in_progress", splitFrom: parent });
  assert.equal(automaticBump([first], [first, second]), "patch");
  const done = { ...second, status: "merged" as const };
  assert.equal(automaticBump([done], [first, done]), "minor");
  assert.equal(automaticBump([first], [first, { ...second, status: "cancelled" }]), "minor");
});

test("Autopilot accepts a pull request blocked on uncited or drifting findings when its CI is green, and retries otherwise", () => {
  const decision = { kind: "correction_limit" as const, options: ["retry", "accept", "cancel"].map((id) => ({ id, label: id })) };
  const blocked = (message: string, checks: "passing" | "failing") => ({ blocker: { kind: "decision" as const, message, since: "2026-10-05T00:00:00.000Z", resumeStatus: "testing" as const }, pullRequest: { checks } as Mission["pullRequest"] });
  assert.deepEqual(autopilotAnswer(decision, [], blocked("Uncited findings on green CI", "passing")), { optionId: "accept" });
  assert.deepEqual(autopilotAnswer(decision, [], blocked("Drifting review", "passing")), { optionId: "accept" });
  assert.deepEqual(autopilotAnswer(decision, [], blocked("Drifting review", "failing")), { optionId: "retry" });
  assert.deepEqual(autopilotAnswer(decision, [], blocked("Correction limit reached", "passing")), { optionId: "retry" });
  assert.deepEqual(autopilotAnswer({ ...decision, options: decision.options.filter((option) => option.id !== "accept") }, [], blocked("Drifting review", "passing")), { optionId: "retry" });
});

test("Autopilot answers what it may, as often as it may, and leaves the rest to the human", () => {
  const decision = (kind: Decision["kind"], options: string[] = []) => ({ kind, options: options.map((id) => ({ id, label: id })) });
  assert.deepEqual(autopilotAnswer(decision("clarification"), []), { text: AUTOPILOT_CLARIFICATION });
  assert.deepEqual(autopilotAnswer(decision("duplicate", ["cancel", "continue"]), []), { optionId: "continue" });
  assert.deepEqual(autopilotAnswer(decision("split", ["split", "keep"]), []), { optionId: "split" });
  assert.deepEqual(autopilotAnswer(decision("correction_limit", ["retry", "cancel"]), []), { optionId: "retry" });
  assert.deepEqual(autopilotAnswer(decision("architecture", ["accept", "changes", "cancel"]), []), { optionId: "changes" });
  for (const kind of ["agent_failure", "stalled_development", "pull_request_closed", "release_approval", "autopilot_suspended", "cost_limit"] as const) {
    assert.equal(autopilotAnswer(decision(kind, ["retry", "resume", "more"]), []), undefined, kind);
  }
  // Past its limit, the next one goes to the human; the human's own answers do not count.
  const answered = Array.from({ length: AUTOPILOT_ANSWER_LIMITS.clarification! }, () => ({ kind: "clarification" as const, answeredBy: "autopilot" as const }));
  assert.equal(autopilotAnswer(decision("clarification"), answered), undefined);
  assert.deepEqual(autopilotAnswer(decision("correction_limit", ["retry"]), [{ kind: "correction_limit" }]), { optionId: "retry" });
  assert.equal(autopilotAnswer(decision("correction_limit", ["retry"]), [{ kind: "correction_limit", answeredBy: "autopilot" }]), undefined);
});

test("the cost ceiling: none by default, reached at the limit plus what the human granted", () => {
  const plain = makeProject();
  const capped = makeProject({ settings: { ...plain.settings, missionCostLimitUsd: 5 } });
  assert.equal(overCostLimit(plain, 1_000), false);
  assert.equal(overCostLimit(capped, 4.99), false);
  assert.equal(overCostLimit(capped, 5), true);
  assert.equal(overCostLimit(capped, 7, 5), false);
});

test("a launched mission switches between Guided and Autopilot until it is released, and in or out of Pair only before development", () => {
  const blocked = (resumeStatus: Mission["status"]) => makeMission(1, { status: "blocked", blocker: { kind: "decision", message: "?", since: "2026-10-01T00:00:00.000Z", resumeStatus } });
  assert.equal(modeChangeRefusal(makeMission(1, { status: "ready_to_merge" }), "autopilot"), undefined);
  assert.equal(modeChangeRefusal(makeMission(1, { status: "in_progress", track: "autopilot" }), "guided"), undefined);
  assert.equal(modeChangeRefusal(makeMission(1, { status: "merged" }), "autopilot"), undefined);
  assert.equal(modeChangeRefusal(blocked("review"), "autopilot"), undefined);
  assert.match(modeChangeRefusal(makeMission(1, { status: "released" }), "autopilot") ?? "", /is released: its mode no longer changes/);
  assert.match(modeChangeRefusal(makeMission(1, { status: "cancelled" }), "guided") ?? "", /is cancelled/);
  // Pair: before development only, and not while the Product Owner works on it.
  assert.equal(modeChangeRefusal(makeMission(1, { status: "ready" }), "pair"), undefined);
  assert.equal(modeChangeRefusal(blocked("refining"), "pair"), undefined);
  assert.equal(modeChangeRefusal(makeMission(1, { status: "ready", track: "pair" }), "autopilot"), undefined);
  assert.equal(modeChangeRefusal(makeMission(1, { status: "in_progress" }), "pair"), "Pair can only be chosen before development starts");
  assert.match(modeChangeRefusal(makeMission(1, { status: "testing", track: "pair" }), "guided") ?? "", /keeps its mode once its development started/);
  assert.ok(modeChangeRefusal(blocked("in_progress"), "pair"));
  assert.ok(modeChangeRefusal(makeMission(1, { status: "refining", activeRun: { runId: "run-1", role: "product_owner", startedAt: "2026-10-01T00:00:00.000Z" } }), "pair"));
});

// ----- end to end -----------------------------------------------------------------------

test("an Autopilot mission goes from request to released with no human step, as a patch for a fix", async () => {
  const harness = createHarness();
  const project = await autopilotProject(harness);
  const number = await harness.request(project, "Users cannot upload several screenshots. Fix this and make sure image processing stays efficient.");

  const current = await mission(harness, project, number);
  assert.equal(current.track, "autopilot");
  assert.equal(current.status, "released");
  assert.deepEqual(await openDecisions(harness, project), []);
  const [release] = (await harness.store.listReleases(project.id)).filter((candidate) => candidate.status === "released");
  assert.equal(release.version, "0.1.1");
  assert.equal(release.approvedBy, "release_manager");
  assert.equal((await harness.store.getProject(project.id))?.currentVersion, "0.1.1");
  const activity = (await harness.store.listActivity([project.id])).map((entry) => entry.message);
  assert.ok(activity.some((message) => /^Merged PR #\d+ — Mission #1$/.test(message)));
  assert.ok(activity.some((message) => message === "Released v0.1.1 automatically (1 mission)"));
});

test("a mission off Autopilot keeps asking: the merge waits for the click, the release for its approval", async () => {
  const harness = createHarness();
  const project = await autopilotProject(harness);
  const { result } = await harness.service.submitRequest(OWNER, project.slug, "Users cannot upload several screenshots. Fix this and make sure image processing stays efficient.", [], null);
  assert.ok(result.kind === "mission");
  assert.equal(result.mission.track, undefined);
  await harness.settle(project);
  const current = await mission(harness, project, result.mission.number);
  assert.equal(current.status, "ready_to_merge");
  assert.match(current.waiting?.message ?? "", /merges on your approval/);
});

test("a new feature on Autopilot is released as a minor version", async () => {
  const harness = createHarness();
  const project = await autopilotProject(harness);
  const number = await harness.request(project, "Add an export of notes to Markdown files");
  assert.equal((await mission(harness, project, number)).type, "feature");
  assert.equal((await harness.store.getProject(project.id))?.currentVersion, "0.2.0");
});

test("Autopilot answers the Product Owner's question itself, and the answer is on the record", async () => {
  const harness = createHarness();
  const project = await autopilotProject(harness);
  const number = await harness.request(project, "Improve it");
  const current = await mission(harness, project, number);
  assert.notEqual(current.status, "blocked");
  const [answered] = (await harness.store.listDecisions([project.id], { missionId: current.id })).filter((decision) => decision.kind === "clarification");
  assert.equal(answered.status, "resolved");
  assert.equal(answered.answeredBy, "autopilot");
  assert.equal(answered.answer?.text, AUTOPILOT_CLARIFICATION);
  const activity = (await harness.store.listActivity([project.id])).map((entry) => entry.message);
  assert.ok(activity.some((message) => message.startsWith(`Autopilot answered for Mission #${number}:`)));
});

test("the cost ceiling stops an Autopilot mission before the next agent, and the human can grant more", async () => {
  const harness = createHarness();
  const created = await autopilotProject(harness);
  const project = await saveSettings(harness, created, { missionCostLimitUsd: 2 });
  assert.equal(project.settings.missionCostLimitUsd, 2);
  const { result } = await harness.service.submitRequest(OWNER, project.slug, "Users cannot upload several screenshots. Fix this and make sure image processing stays efficient.");
  assert.ok(result.kind === "mission");
  // What the mission already spent, as its runs recorded it.
  await harness.store.saveRun({
    id: "run-earlier",
    projectId: project.id,
    missionId: result.mission.id,
    role: "product_owner",
    agentId: "claude",
    status: "succeeded",
    activity: "Refining requirements",
    startedAt: "2026-09-29T09:00:00.000Z",
    usage: { calls: 1, inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0, unpricedCalls: 0, costUsd: 2.5 },
  });
  await harness.settle(project);

  let current = await mission(harness, project, result.mission.number);
  assert.equal(current.status, "blocked");
  const [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "cost_limit");
  assert.match(decision.question, /spent about \$2\.50, past its ceiling of \$2\.00/);

  await harness.service.answerDecision(OWNER, decision.id, { optionId: "more" });
  await harness.settle(project);
  current = await mission(harness, project, result.mission.number);
  assert.equal(current.costAllowanceUsd, 2);
  assert.equal(current.status, "released");
});

test("a mission past its cost ceiling with green CI and a QA verdict can be accepted as it is, without another round", async () => {
  const harness = createHarness();
  const created = await autopilotProject(harness);
  const project = await saveSettings(harness, created, { missionCostLimitUsd: 2 });
  const { result } = await harness.service.submitRequest(OWNER, project.slug, "Users cannot upload several screenshots. Fix this and make sure image processing stays efficient.");
  assert.ok(result.kind === "mission");
  // Sent back by QA on a green pull request: the developer's round is next.
  const before = await mission(harness, project, result.mission.number);
  await harness.store.updateMission({
    ...before,
    status: "in_progress",
    corrections: 1,
    feedback: ["CI is still failing on PR #1001"],
    pullRequest: { number: 1001, url: "", branch: "b", title: "t", headSha: "sim-1", state: "open", draft: false, mergeable: true, behind: false, checks: "passing", files: [], simulated: true },
    qa: { verdict: "fail", summary: "CI is still failing", findings: ["CI is still failing on PR #1001"], agentId: "claude", at: "2026-09-29T09:00:00.000Z" },
  });
  await harness.store.saveRun({
    id: "run-earlier",
    projectId: project.id,
    missionId: result.mission.id,
    role: "developer",
    agentId: "claude",
    status: "succeeded",
    activity: "Developing",
    startedAt: "2026-09-29T09:00:00.000Z",
    usage: { calls: 1, inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0, unpricedCalls: 0, costUsd: 2.5 },
  });
  await harness.settle(project);
  assert.equal((await mission(harness, project, result.mission.number)).status, "blocked");
  const [decision] = await openDecisions(harness, project);
  assert.equal(decision.kind, "cost_limit");
  assert.ok(decision.options.some((option) => option.id === "accept"));

  await harness.service.answerDecision(OWNER, decision.id, { optionId: "accept" });
  const accepted = await mission(harness, project, result.mission.number);
  assert.equal(accepted.status, "ready_to_merge");
  assert.equal(accepted.qa?.verdict, "pass");
  assert.equal(accepted.corrections, 1);
  assert.equal(accepted.costAllowanceUsd, undefined);
});

test("the settings keep, set and clear the Autopilot rules", async () => {
  const harness = createHarness();
  const created = await harness.createProject();
  assert.equal(created.settings.defaultTrack, undefined);
  const set = await saveSettings(harness, created, { defaultTrack: "autopilot", releasePolicy: "auto", missionCostLimitUsd: 12.345 });
  assert.deepEqual([set.settings.defaultTrack, set.settings.releasePolicy, set.settings.missionCostLimitUsd], ["autopilot", "auto", 12.35]);
  const kept = await saveSettings(harness, created, { name: "Snapnotes 2" });
  assert.deepEqual([kept.settings.defaultTrack, kept.settings.releasePolicy, kept.settings.missionCostLimitUsd], ["autopilot", "auto", 12.35]);
  const cleared = await saveSettings(harness, created, { defaultTrack: "none", releasePolicy: "manual", missionCostLimitUsd: null });
  assert.deepEqual([cleared.settings.defaultTrack, cleared.settings.releasePolicy, cleared.settings.missionCostLimitUsd], [undefined, "manual", undefined]);
});

test("repairing the base branch automatically: on by default, unless the project says", () => {
  const plain = makeProject();
  const autopilot = makeProject({ settings: { ...plain.settings, defaultTrack: "autopilot" } });
  assert.equal(REPAIR_BASE_AUTOMATICALLY_DEFAULT, true);
  assert.equal(repairsBaseAutomatically(plain), true);
  assert.equal(repairsBaseAutomatically(autopilot), true);
  assert.equal(repairsBaseAutomatically(makeProject({ settings: { ...autopilot.settings, repairBaseAutomatically: false } })), false);
  assert.equal(repairsBaseAutomatically(makeProject({ settings: { ...plain.settings, repairBaseAutomatically: true } })), true);
});

test("the self-healing state of a suspension: the revert PR under way, else the repair mission, else waiting for the human", () => {
  const base = { reason: "CI failed", since: "2026-10-27T10:00:00.000Z", decisionId: "d1" };
  assert.deepEqual(selfHealingState(base), { state: "waiting", repairMissionCount: 0, revertPrCount: 0 });
  const repairing = { ...base, repairMissionCount: 1, repairMission: { missionId: "m2", missionNumber: 12 } };
  assert.deepEqual(selfHealingState(repairing), { state: "repair", repairMissionNumber: 12, repairMissionCount: 1, revertPrCount: 0 });
  const reverting = { ...repairing, revertPrCount: 1, revert: { requestedAt: base.since, prNumber: 40, url: "https://github.test/pull/40" } };
  assert.deepEqual(selfHealingState(reverting), { state: "revert", revertPrNumber: 40, revertUrl: "https://github.test/pull/40", repairMissionCount: 1, revertPrCount: 1 });
  const capped = selfHealingState({ ...base, costLimitReached: { at: base.since, spentUsd: 6, limitUsd: 5 } });
  assert.equal(capped.state, "waiting");
  assert.match(capped.stopped ?? "", /cost limit of \$5\.00 was exceeded/);
  const external = selfHealingState({ ...base, breakingCommit: { sha: "abcdef1234", author: "jane" } });
  assert.match(external.stopped ?? "", /commit abcdef1 by jane: it repairs, never reverts it/);
});

test("the repair setting is saved, kept by a save that leaves it out, and refused at a stale revision", async () => {
  const harness = createHarness();
  const created = await harness.createProject();
  assert.equal(created.settings.repairBaseAutomatically, undefined);
  const on = await saveSettings(harness, created, { repairBaseAutomatically: true });
  assert.equal((await harness.store.getProject(created.id))!.settings.repairBaseAutomatically, true);
  const kept = await saveSettings(harness, on, { name: "Snapnotes 3" });
  assert.equal(kept.settings.repairBaseAutomatically, true);
  const off = await saveSettings(harness, kept, { repairBaseAutomatically: false });
  assert.equal(off.settings.repairBaseAutomatically, false);
  await assert.rejects(saveSettings(harness, off, { repairBaseAutomatically: true, expectedRevision: created.revision }), RevisionConflictError);
});

test("a project with a production branch never releases on its own, whatever its policy or tracks", () => {
  const gated = makeProject({ settings: { ...makeProject().settings, releasePolicy: "auto", productionBranch: "production" } });
  assert.equal(releasesAutomatically(gated, [{}]), false);
  assert.equal(releasesAutomatically(gated, [{ track: "autopilot" }]), false);
});

test("the settings set, keep and clear the production branch, and refuse the base branch or an invalid name", async () => {
  const harness = createHarness();
  const created = await saveSettings(harness, await harness.createProject(), { repository: "snapnotes/app", defaultBranch: "main" });
  assert.equal(created.settings.productionBranch, undefined);
  assert.equal((await saveSettings(harness, created, { productionBranch: " production " })).settings.productionBranch, "production");
  assert.equal((await saveSettings(harness, created, { name: "Snapnotes 2" })).settings.productionBranch, "production");
  await assert.rejects(saveSettings(harness, created, { productionBranch: "main" }), (error: Error & { field?: string }) => error.field === "productionBranch");
  await assert.rejects(saveSettings(harness, created, { productionBranch: "two words" }), (error: Error & { field?: string }) => error.field === "productionBranch");
  await assert.rejects(saveSettings(harness, created, { productionBranch: "a..b" }), (error: Error & { field?: string }) => error.field === "productionBranch");
  assert.equal((await saveSettings(harness, created, { productionBranch: "" })).settings.productionBranch, undefined);
});

test("behind a production branch, an Autopilot merge waits for approval, and approving moves the branch to the release's tag", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await saveSettings(harness, await autopilotProject(harness, simulationTeam({ developer: "claude-code" })), { productionBranch: "production" });

  const shipped = await mergedOnGitHub(harness, github, project, "Fix the crash when a screenshot is empty", "fix-empty");
  assert.deepEqual(github.merges, [shipped.pr]);
  // Merged (on QA), not released: nothing reached production.
  assert.equal((await mission(harness, project, shipped.number)).status, "ready_for_release");
  assert.equal(github.releases.length, 0);
  assert.equal(github.fastForwards.length, 0);

  const decision = (await harness.store.listDecisions([project.id], { status: "open" })).find((open) => open.kind === "release_approval");
  assert.ok(decision, "the release waits for the human's approval");
  // A production branch that diverged refuses the approval, which can be given again.
  github.notFastForward = true;
  await assert.rejects(harness.service.answerDecision(OWNER, decision.id, { optionId: "approve" }), /production has commits that are not on main/);
  assert.equal((await mission(harness, project, shipped.number)).status, "ready_for_release");

  github.notFastForward = false;
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "approve" });
  const tag = github.releases.at(-1)!.tag;
  assert.deepEqual(github.fastForwards, [{ branch: "production", tag }]);
  assert.equal((await mission(harness, project, shipped.number)).status, "released");
  const activity = await harness.store.listActivity([project.id]);
  assert.ok(activity.some((entry) => entry.message.includes(`production moved to ${tag} for production`)));
});

test("behind a production branch, commits on main production lacks (a flag toggled) ship as a patch release with no mission", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await saveSettings(harness, await harness.createProject({}, simulationTeam({ developer: "claude-code" })), { productionBranch: "production" });
  github.branches.set("production", []);
  const release = await harness.orchestrator.ensureNextRelease(project);
  assert.equal(release.missionIds.length, 0);

  // Nothing on main that production lacks: still nothing to publish.
  assert.deepEqual((await harness.service.unreleasedCommits(OWNER, project.slug))?.commits, []);
  await assert.rejects(harness.service.approveRelease(OWNER, project.slug, release.id), /nothing is included/);

  github.addCommit("main", "Turn motion-launch-batch-review on", "2026-10-14T09:00:00.000Z");
  const unreleased = await harness.service.unreleasedCommits(OWNER, project.slug);
  assert.deepEqual(unreleased?.commits.map((commit) => commit.message), ["Turn motion-launch-batch-review on"]);
  assert.equal(unreleased?.productionBranch, "production");

  const { release: published } = await harness.service.approveRelease(OWNER, project.slug, release.id);
  const version = (await harness.store.getProject(project.id))!.currentVersion;
  assert.equal(published.version, version);
  assert.equal(published.status, "released");
  assert.match(published.notes ?? "", /- Turn motion-launch-batch-review on/);
  assert.deepEqual(github.releases.map((entry) => entry.tag), [`v${version}`]);
  assert.deepEqual(github.fastForwards, [{ branch: "production", tag: `v${version}` }]);
  assert.match(version, /^\d+\.\d+\.[1-9]\d*$/, "a patch version");

  // Production caught up: the next release has nothing to ship again.
  assert.deepEqual((await harness.service.unreleasedCommits(OWNER, project.slug))?.commits, []);
});

test("without a production branch, a release with no mission still has nothing to publish", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  github.addCommit("main", "A hand edit", "2026-10-14T09:00:00.000Z");
  const release = await harness.orchestrator.ensureNextRelease(project);
  assert.equal(await harness.service.unreleasedCommits(OWNER, project.slug), undefined);
  await assert.rejects(harness.service.approveRelease(OWNER, project.slug, release.id), /nothing is included/);
  assert.equal(github.releases.length, 0);
});

// ----- with GitHub: the circuit breaker, refused merges, red CI after validation ------------

/** An Autopilot mission handed to Claude Code, its PR opened with green CI: settled, it merges on its own. */
async function mergedOnGitHub(harness: Harness, github: FakeGitHub, project: Project, request: string, branch: string): Promise<{ number: number; pr: number }> {
  const number = await harness.request(project, request);
  const issue = (await mission(harness, project, number)).issue!.number;
  const pr = github.openPullRequest({ title: request, body: `Closes #${issue}`, branch, files: [`src/${branch}.ts`] });
  await harness.settle(project);
  return { number, pr };
}

test("after an automatic merge, a red CI on the base branch pauses automatic merges until the human resumes them", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await autopilotProject(harness, simulationTeam({ developer: "claude-code" }));

  const first = await mergedOnGitHub(harness, github, project, "Fix the crash when a screenshot is empty", "fix-empty");
  assert.equal((await mission(harness, project, first.number)).status, "released");
  assert.deepEqual(github.merges, [first.pr]);
  assert.equal((await mission(harness, project, first.number)).pullRequest?.mergeSha, `merge-${first.pr}`);
  // Tagged on the exact commit the merge made.
  assert.equal(github.releases.at(-1)?.target, `merge-${first.pr}`);
  assert.equal((await harness.store.getProject(project.id))?.autopilot?.watch?.sha, `merge-${first.pr}`);

  // The next one waits while main's CI on that merge is running.
  const second = await mergedOnGitHub(harness, github, project, "Fix the typo in the empty state", "fix-typo");
  let current = await mission(harness, project, second.number);
  assert.equal(current.status, "ready_to_merge");
  assert.match(current.waiting?.message ?? "", new RegExp(`Waiting for CI on main after #${first.pr} merged`));

  // Red: automatic merges stop, and the human is asked once.
  github.setRefChecks(`merge-${first.pr}`, "failing");
  await harness.settle(project);
  await harness.settle(project);
  const paused = await harness.store.getProject(project.id);
  assert.match(paused?.autopilot?.suspended?.reason ?? "", new RegExp(`CI failed on main after Kairen merged PR #${first.pr} \\(Mission #${first.number}\\)`));
  const decisions = await openDecisions(harness, project);
  assert.deepEqual(decisions.map((decision) => decision.kind), ["autopilot_suspended"]);
  assert.deepEqual(github.merges, [first.pr]);
  current = await mission(harness, project, second.number);
  assert.match(current.waiting?.message ?? "", /automatic merges are paused/);

  // Resumed: the queue moves again.
  await harness.service.answerDecision(OWNER, decisions[0].id, { optionId: "resume" });
  await harness.settle(project);
  assert.equal((await harness.store.getProject(project.id))?.autopilot?.suspended, undefined);
  assert.deepEqual(github.merges, [first.pr, second.pr]);
});

test("automatic merges paused by a red CI on main open the repair mission, naming the checks, the commit and the merge that broke it", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await autopilotProject(harness, simulationTeam({ developer: "claude-code" }));
  const first = await mergedOnGitHub(harness, github, project, "Fix the crash when a screenshot is empty", "fix-empty");
  github.setRefChecks(`merge-${first.pr}`, "failing");
  github.setBranchRun("main", `merge-${first.pr}`, [{ name: "verify", conclusion: "failure", url: "", annotations: [] }]);
  await harness.settle(project);
  await harness.settle(project);
  assert.ok((await harness.store.getProject(project.id))?.autopilot?.suspended);
  const repairs = (await harness.store.listMissions(project.id)).filter((other) => other.title === baseRepairTitle("main"));
  assert.equal(repairs.length, 1);
  assert.match(repairs[0].request, /verify/);
  assert.match(repairs[0].request, new RegExp(`commit merge-${first.pr}`));
  assert.match(repairs[0].request, new RegExp(`PR #${first.pr} \\(Mission #${first.number}\\)`));
  assert.deepEqual((await openDecisions(harness, project)).map((decision) => decision.kind), ["autopilot_suspended"]);
});

test("automatic merges paused with the base repair setting off open no repair mission", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await saveSettings(harness, await autopilotProject(harness, simulationTeam({ developer: "claude-code" })), { defaultTrack: "autopilot", repairBaseAutomatically: false });
  assert.equal(project.settings.defaultTrack, "autopilot");
  assert.equal(project.settings.repairBaseAutomatically, false);
  const first = await mergedOnGitHub(harness, github, project, "Fix the crash when a screenshot is empty", "fix-empty");
  github.setRefChecks(`merge-${first.pr}`, "failing");
  await harness.settle(project);
  assert.ok((await harness.store.getProject(project.id))?.autopilot?.suspended);
  assert.equal((await harness.store.listMissions(project.id)).filter((other) => other.title === baseRepairTitle("main")).length, 0);
});

test("automatic merges paused by a red CI on main resume on their own once main's CI is green again", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await autopilotProject(harness, simulationTeam({ developer: "claude-code" }));
  const first = await mergedOnGitHub(harness, github, project, "Fix the crash when a screenshot is empty", "fix-empty");
  const second = await mergedOnGitHub(harness, github, project, "Fix the typo in the empty state", "fix-typo");
  github.setRefChecks(`merge-${first.pr}`, "failing");
  github.setBranchRun("main", `merge-${first.pr}`, [{ name: "verify", conclusion: "failure", url: "", annotations: [] }]);
  await harness.settle(project);
  await harness.settle(project);
  assert.ok((await harness.store.getProject(project.id))?.autopilot?.suspended);
  assert.deepEqual(github.merges, [first.pr]);

  // A fix lands on main and its CI completes green: the pause lifts, the decision is answered, the queue moves.
  github.setBranchRun("main", "fix-sha");
  await harness.settle(project);
  await harness.settle(project);
  assert.equal((await harness.store.getProject(project.id))?.autopilot?.suspended, undefined);
  assert.deepEqual((await openDecisions(harness, project)).map((decision) => decision.kind), []);
  assert.deepEqual(github.merges, [first.pr, second.pr]);
});

test("the base repair merges on its own while merges are paused, and the queue resumes once main is green", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await autopilotProject(harness, simulationTeam({ developer: "claude-code" }));
  const first = await mergedOnGitHub(harness, github, project, "Fix the crash when a screenshot is empty", "fix-empty");
  const second = await mergedOnGitHub(harness, github, project, "Fix the typo in the empty state", "fix-typo");

  // Main goes red on the first merge: merges pause, and the second mission waits.
  github.setRefChecks(`merge-${first.pr}`, "failing");
  github.setBranchRun("main", `merge-${first.pr}`, [{ name: "verify", conclusion: "failure", url: "", annotations: [] }]);
  await harness.settle(project);
  await harness.settle(project);
  const paused = await harness.store.getProject(project.id);
  assert.deepEqual(paused?.autopilot?.suspended?.failingChecks, ["verify"]);
  assert.equal(paused?.autopilot?.suspended?.baseRepairTitle, baseRepairTitle("main"));
  assert.deepEqual(github.merges, [first.pr]);

  // The repair mission opens its PR, green on the check main fails: it merges although merges are paused, ahead of the waiting mission.
  const title = baseRepairTitle("main");
  await harness.orchestrator.submitRequest(project, `${title}\n\nmain is red.`, OWNER, [], { title, type: "bug" });
  await harness.settle(project);
  const repair = (await harness.store.listMissions(project.id)).find((other) => other.request.startsWith(title))!;
  const pr = github.openPullRequest({ title, body: `Closes #${repair.issue!.number}`, branch: "repair-main", files: ["src/repair.ts"] });
  github.pulls.get(pr)!.passed = ["verify"];
  await harness.settle(project);
  assert.deepEqual(github.merges, [first.pr, pr]);
  const activity = (await harness.store.listActivity([project.id])).map((entry) => entry.message);
  assert.ok(activity.includes("Merged the base repair while automatic merges were paused"));
  assert.ok((await harness.store.getProject(project.id))?.autopilot?.suspended, "still paused: main is not green yet");
  assert.equal((await mission(harness, project, second.number)).status, "ready_to_merge");

  // Main's CI turns green: the pause lifts without a human, and the queued mission merges.
  github.setBranchRun("main", `merge-${pr}`);
  await harness.settle(project);
  await harness.settle(project);
  assert.equal((await harness.store.getProject(project.id))?.autopilot?.suspended, undefined);
  assert.deepEqual(github.merges, [first.pr, pr, second.pr]);
});

test("a base repair whose CI does not cover the checks failing on main stays queued for approval", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await autopilotProject(harness, simulationTeam({ developer: "claude-code" }));
  const first = await mergedOnGitHub(harness, github, project, "Fix the crash when a screenshot is empty", "fix-empty");
  github.setRefChecks(`merge-${first.pr}`, "failing");
  github.setBranchRun("main", `merge-${first.pr}`, [
    { name: "verify", conclusion: "failure", url: "", annotations: [] },
    { name: "e2e", conclusion: "failure", url: "", annotations: [] },
  ]);
  await harness.settle(project);
  await harness.settle(project);
  assert.deepEqual((await harness.store.getProject(project.id))?.autopilot?.suspended?.failingChecks, ["verify", "e2e"]);

  const title = baseRepairTitle("main");
  await harness.orchestrator.submitRequest(project, `${title}\n\nmain is red.`, OWNER, [], { title, type: "bug" });
  await harness.settle(project);
  const repair = (await harness.store.listMissions(project.id)).find((other) => other.request.startsWith(title))!;
  const pr = github.openPullRequest({ title, body: `Closes #${repair.issue!.number}`, branch: "repair-main", files: ["src/repair.ts"] });
  github.pulls.get(pr)!.passed = ["verify"];
  await harness.settle(project);
  assert.deepEqual(github.merges, [first.pr]);
  assert.equal((await mission(harness, project, repair.number)).status, "ready_to_merge");
});

test("while merges are paused only a validated, mergeable, green base repair that passed every failing check merges on its own", () => {
  const auto = makeProject({ settings: { ...makeProject().settings, mergePolicy: "auto" } });
  const title = baseRepairTitle("main");
  const suspended = { reason: "CI failed on main", since: "2026-09-29T10:00:00.000Z", decisionId: "d1", baseRepairTitle: title, failingChecks: ["verify", "e2e"] };
  const paused = { ...auto, autopilot: { suspended } };
  const pullRequest: PullRequestRef = { number: 7, url: "", branch: "repair", title, headSha: "abc", validatedSha: "abc", state: "open", draft: false, mergeable: true, behind: false, checks: "passing", files: [] };
  const repair = { title, request: `${title}\n\nmain is red.`, pullRequest };
  assert.equal(mergesAutomatically(paused, repair, ["verify", "e2e", "lint"]), true);
  assert.equal(mergesAutomatically(paused, { ...repair, title: "Retitled" }, ["verify", "e2e"]), true, "its request still names it");
  assert.equal(mergesAutomatically(paused, repair, ["verify"]), false, "e2e is not covered");
  assert.equal(mergesAutomatically(paused, repair), false, "no passed checks known");
  assert.equal(mergesAutomatically(paused, { ...repair, pullRequest: { ...pullRequest, validatedSha: "old" } }, ["verify", "e2e"]), false);
  assert.equal(mergesAutomatically(paused, { ...repair, pullRequest: { ...pullRequest, mergeable: null } }, ["verify", "e2e"]), false);
  assert.equal(mergesAutomatically(paused, { ...repair, pullRequest: { ...pullRequest, checks: "pending" } }, ["verify", "e2e"]), false);
  assert.equal(mergesAutomatically({ ...auto, autopilot: { suspended: { ...suspended, failingChecks: [] } } }, repair, ["verify"]), false, "no failing checks recorded");
  assert.equal(mergesAutomatically(paused, { title: "Fix the typo", request: "Fix the typo", pullRequest }, ["verify", "e2e"]), false);
  assert.equal(mergesAutomatically(paused, { ...repair, track: "pair" }, ["verify", "e2e"]), false);
});

test("a green CI on the base branch ends the watch, and the next Autopilot mission merges", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await autopilotProject(harness, simulationTeam({ developer: "claude-code" }));
  const first = await mergedOnGitHub(harness, github, project, "Fix the crash when a screenshot is empty", "fix-empty");
  const second = await mergedOnGitHub(harness, github, project, "Fix the typo in the empty state", "fix-typo");
  assert.deepEqual(github.merges, [first.pr]);
  github.setRefChecks(`merge-${first.pr}`, "passing");
  await harness.settle(project);
  assert.deepEqual(github.merges, [first.pr, second.pr]);
  assert.equal((await mission(harness, project, second.number)).status, "released");
});

test("the follow-up pass after a merge advances only the projects waiting on the base branch's CI, and merges the next one once it is green", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await autopilotProject(harness, simulationTeam({ developer: "claude-code" }));
  const first = await mergedOnGitHub(harness, github, project, "Fix the crash when a screenshot is empty", "fix-empty");
  const second = await mergedOnGitHub(harness, github, project, "Fix the typo in the empty state", "fix-typo");
  // main's CI still running: the project is advanced, nothing merges.
  assert.deepEqual(await harness.service.advanceProjectsAfterMerge(), { advanced: 1, failed: 0 });
  assert.deepEqual(github.merges, [first.pr]);
  github.setRefChecks(`merge-${first.pr}`, "passing");
  assert.deepEqual(await harness.service.advanceProjectsAfterMerge(), { advanced: 1, failed: 0 });
  assert.deepEqual(github.merges, [first.pr, second.pr]);
  // Nothing left in the queue: nothing to follow up.
  github.setRefChecks(`merge-${second.pr}`, "passing");
  await harness.settle(project);
  assert.deepEqual(await harness.service.advanceProjectsAfterMerge(), { advanced: 0, failed: 0 });
});

test("a merge GitHub refuses is not asked again on every pass", async () => {
  let time = Date.parse("2026-09-29T10:00:00.000Z");
  const github = new FakeGitHub();
  const harness = createHarness({ github, now: () => new Date(time) });
  const project = await autopilotProject(harness, simulationTeam({ developer: "claude-code" }));
  github.refuseMerges = "Required status check \"deploy\" is expected";
  const { number } = await mergedOnGitHub(harness, github, project, "Fix the crash when a screenshot is empty", "fix-empty");
  const refusals = async () => (await harness.store.listActivity([project.id])).filter((entry) => entry.message.startsWith("GitHub refused to merge")).length;
  const current = await mission(harness, project, number);
  assert.equal(current.status, "ready_to_merge");
  assert.ok(current.mergeRetryAt);
  const before = await refusals();
  await harness.settle(project);
  assert.equal(await refusals(), before);

  github.refuseMerges = undefined;
  time += 16 * 60_000;
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).status, "released");
});

test("a CI that turns red after validation sends the mission back instead of holding the queue", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Fix the crash when a screenshot is empty");
  const issue = (await mission(harness, project, number)).issue!.number;
  const pr = github.openPullRequest({ title: "Fix", body: `Closes #${issue}`, branch: "fix-empty", files: ["src/fix.ts"] });
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).status, "ready_to_merge");

  github.setChecks(pr, "failing");
  await harness.settle(project);
  const current = await mission(harness, project, number);
  assert.equal(current.status, "in_progress");
  assert.equal(current.corrections, 1);
  assert.ok((await harness.store.listActivity([project.id])).some((entry) => entry.message === `CI turned red on PR #${pr} after it was validated — back to validation`));
});

test("a major release is the human's: the next major version, published now, even with nothing new in it", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await autopilotProject(harness, simulationTeam({ developer: "claude-code" }));
  await mergedOnGitHub(harness, github, project, "Fix the crash when a screenshot is empty", "fix-empty");
  assert.equal((await harness.store.getProject(project.id))?.currentVersion, "0.1.1");

  const { release } = await harness.service.publishMajorRelease(OWNER, project.slug);
  assert.equal(release.version, "1.0.0");
  assert.equal(release.status, "released");
  assert.equal((await harness.store.getProject(project.id))?.currentVersion, "1.0.0");
  assert.equal(github.releases.at(-1)?.tag, "v1.0.0");
  assert.equal(github.releases.at(-1)?.target, "main");
});

test("publishing a release whose tag GitHub already has is not an error: an earlier attempt published it", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await autopilotProject(harness, simulationTeam({ developer: "claude-code" }));
  await github.createRelease({ tag: "v0.1.1", name: "Snapnotes v0.1.1", body: "", target: "main" });
  const { number } = await mergedOnGitHub(harness, github, project, "Fix the crash when a screenshot is empty", "fix-empty");
  assert.equal((await mission(harness, project, number)).status, "released");
  const [release] = (await harness.store.listReleases(project.id)).filter((candidate) => candidate.status === "released");
  assert.equal(release.githubUrl, "https://github.com/acme/snapnotes/releases/tag/v0.1.1");
});

test("a base branch without CI does not hold automatic merges for long", async () => {
  let time = Date.parse("2026-09-29T10:00:00.000Z");
  const github = new FakeGitHub();
  const harness = createHarness({ github, now: () => new Date(time) });
  const project = await autopilotProject(harness, simulationTeam({ developer: "claude-code" }));
  const first = await mergedOnGitHub(harness, github, project, "Fix the crash when a screenshot is empty", "fix-empty");
  const second = await mergedOnGitHub(harness, github, project, "Fix the typo in the empty state", "fix-typo");
  assert.deepEqual(github.merges, [first.pr]);
  time += 11 * 60_000;
  await harness.settle(project);
  assert.deepEqual(github.merges, [first.pr, second.pr]);
});

test("a Guided mission waiting for its merge, switched to Autopilot, is merged and released on its own", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const number = await harness.request(project, "Users cannot upload several screenshots. Fix this and make sure image processing stays efficient.");
  assert.equal((await mission(harness, project, number)).status, "ready_to_merge");

  const { result } = await harness.service.setMissionMode(OWNER, project.slug, number, "autopilot");
  assert.deepEqual(result, { ok: true, message: `Mission #${number} now runs in Autopilot` });
  await harness.settle(project);

  const current = await mission(harness, project, number);
  assert.equal(current.track, "autopilot");
  assert.equal(current.status, "released");
  assert.deepEqual(await openDecisions(harness, project), []);
  const activity = (await harness.store.listActivity([project.id])).map((entry) => entry.message);
  assert.ok(activity.includes(`Mission #${number} switched from Guided to Autopilot`));
});

test("a Guided mission blocked on a question, switched to Autopilot, has it answered by Autopilot and is taken all the way", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const number = await harness.request(project, "Improve it");
  assert.equal((await mission(harness, project, number)).status, "blocked");
  const [question] = await openDecisions(harness, project);
  assert.equal(question.kind, "clarification");

  await harness.service.setMissionMode(OWNER, project.slug, number, "autopilot");
  await harness.settle(project);
  assert.equal((await mission(harness, project, number)).status, "released");
  const answered = await harness.store.getDecision(question.id);
  assert.equal(answered?.status, "resolved");
  assert.equal(answered?.answeredBy, "autopilot");
});

test("switching modes refuses Pair once development started, an unknown mode, and a released mission", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const number = await harness.request(project, "Users cannot upload several screenshots. Fix this and make sure image processing stays efficient.");

  const pair = await harness.service.setMissionMode(OWNER, project.slug, number, "pair");
  assert.deepEqual(pair.result, { ok: false, message: "Pair can only be chosen before development starts" });
  assert.equal((await mission(harness, project, number)).track, undefined);
  await assert.rejects(harness.service.setMissionMode(OWNER, project.slug, number, "marathon"), ValidationError);
  const same = await harness.service.setMissionMode(OWNER, project.slug, number, "guided");
  assert.deepEqual(same.result, { ok: true, message: `Mission #${number} already runs in Guided` });

  await harness.service.setMissionMode(OWNER, project.slug, number, "autopilot");
  await harness.settle(project);
  const released = await harness.service.setMissionMode(OWNER, project.slug, number, "guided");
  assert.deepEqual(released.result, { ok: false, message: `Mission #${number} is released: its mode no longer changes` });
});

test("a mission switched to Pair before development is built from its issue, with how to deliver", async () => {
  const github = new FakeGitHub();
  const harness = createHarness({ github });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Improve it");
  const [question] = await openDecisions(harness, project);

  const { result } = await harness.service.setMissionMode(OWNER, project.slug, number, "pair");
  assert.equal(result.ok, true);
  await harness.service.answerDecision(OWNER, question.id, { text: "Make the upload page faster" });
  await harness.settle(project);

  const current = await mission(harness, project, number);
  assert.equal(current.track, "pair");
  assert.equal(current.status, "in_progress");
  assert.equal(current.dispatch?.mode, "human");
  assert.match(github.issues.get(current.issue!.number)?.body ?? "", /## How to deliver/);
});

test("autoUnblockRefusal: only an Autopilot mission's open correction_limit or agent_failure decision, and only the first attempt", () => {
  const open = { kind: "correction_limit", status: "open" } as const;
  assert.equal(autoUnblockRefusal({ track: "autopilot" }, open), undefined);
  assert.equal(autoUnblockRefusal({ track: "autopilot" }, { ...open, kind: "agent_failure" }), undefined);
  assert.match(autoUnblockRefusal({ track: undefined }, open) ?? "", /not an Autopilot mission/, "Guided");
  assert.match(autoUnblockRefusal({ track: "pair" }, open) ?? "", /not an Autopilot mission/, "Pair");
  assert.match(autoUnblockRefusal({ track: "autopilot" }, { ...open, status: "resolved" }) ?? "", /resolved/);
  for (const kind of ["pull_request_closed", "clarification", "cost_limit", "stalled_development", "release_approval"] as const) {
    assert.match(autoUnblockRefusal({ track: "autopilot" }, { ...open, kind }) ?? "", /owner's/, kind);
  }
  assert.match(autoUnblockRefusal({ track: "autopilot" }, { ...open, autoUnblock: { at: "2026-10-05T10:00:00.000Z" } }) ?? "", /already tried/, "the attempt marker blocks a retry");
});

test("autoUnblockPlanRefusal: only another_round, refresh_base or retry_agent, with high confidence", () => {
  for (const action of UNBLOCK_ACTIONS) {
    for (const confidence of UNBLOCK_CONFIDENCES) {
      const allowed = ["another_round", "refresh_base", "retry_agent"].includes(action) && confidence === "high";
      assert.equal(autoUnblockPlanRefusal({ action, confidence }) === undefined, allowed, `${action} ${confidence}`);
    }
  }
  assert.match(autoUnblockPlanRefusal({ action: "merge_as_is", confidence: "high" }) ?? "", /merge_as_is action is the owner's/);
  assert.match(autoUnblockPlanRefusal({ action: "retry_agent", confidence: "medium" }) ?? "", /confidence is medium/);
});

test("autoUnblockActivity starts with 'Automatically unblocked: '", () => {
  assert.match(autoUnblockActivity({ action: "retry_agent" }, 3), /^Automatically unblocked: agent retried \(diagnosis from exploration #3, high confidence\)$/);
});

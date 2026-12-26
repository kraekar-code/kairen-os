import assert from "node:assert/strict";
import test from "node:test";
import { withHandOverNote } from "./agents/github-coding-agent";
import type { Project } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import type { DevelopmentObservation } from "./github/observe";
import { activeHandOvers, ciRoundWithoutCommit, contestedCorrection } from "./orchestrator";
import { neverGotARunner } from "./github/observe";
import { INFRASTRUCTURE_HAND_OVERS, RUNNER_BOUND_MS, superviseHandOver, type SupervisionContext } from "./supervision";
import { createHarness, OWNER, simulationTeam, type Harness } from "./test-harness";
import { at, makeMission, makePullRequest, T0 } from "./testing";

// ----- the policy -------------------------------------------------------------------------

function observation(overrides: Partial<DevelopmentObservation> = {}): DevelopmentObservation {
  return { observedAt: at(0), since: at(0), health: "unknown", headline: "No sign yet", actionsVisible: false, commits: [], errors: [], ...overrides };
}

function context(minutes: number, overrides: Partial<SupervisionContext> = {}): SupervisionContext {
  return { now: new Date(at(minutes)), agentLabel: "Claude Code", attempt: 1, hasPullRequest: false, ...overrides };
}

const RUN = { id: 1, name: "Claude Code", event: "issue_comment", status: "in_progress", conclusion: null, url: "r", createdAt: at(1), updatedAt: at(1) };
const COMMIT = { sha: "a", message: "Export notes", url: "u", at: at(8) };

test("an agent at work, or starting, is left alone", () => {
  assert.equal(superviseHandOver(observation({ health: "working" }), context(200)).kind, "wait");
  assert.equal(superviseHandOver(observation({ health: "starting" }), context(200)).kind, "wait");
});

test("an agent that never showed a sign is handed the task again once, then the human is asked", () => {
  assert.equal(superviseHandOver(observation(), context(20)).kind, "wait");
  const again = superviseHandOver(observation(), context(35));
  assert.equal(again.kind, "hand_over_again");
  assert.match(again.kind === "hand_over_again" ? again.reason : "", /No sign of Claude Code 35 min after the hand-over/);
  assert.equal(superviseHandOver(observation(), context(35, { attempt: 2 })).kind, "ask");
  // Actions visible and no run at all: the same, after the same wait.
  assert.equal(superviseHandOver(observation({ health: "not_started", actionsVisible: true }), context(10)).kind, "wait");
  assert.equal(superviseHandOver(observation({ health: "not_started", actionsVisible: true }), context(40)).kind, "hand_over_again");
});

test("a failed run is handed over again at once; a skipped one goes straight to the human", () => {
  assert.equal(superviseHandOver(observation({ health: "failed", run: { ...RUN, status: "completed", conclusion: "failure" } }), context(6)).kind, "hand_over_again");
  // The workflow refuses Kairen's mention: a new mention would be skipped too.
  const skipped = superviseHandOver(observation({ health: "not_started", run: { ...RUN, status: "completed", conclusion: "skipped" } }), context(6));
  assert.equal(skipped.kind, "ask");
});

const job = (name: string, conclusion: string, steps = 1) => ({ id: steps, name, status: "completed", conclusion, url: "j", steps: Array.from({ length: steps }, (_, index) => ({ name: `step ${index}`, status: "completed", conclusion, number: index + 1 })) });

test("a run whose job never got a machine is told apart from a failed run", () => {
  assert.equal(neverGotARunner([job("Prepare the hand-over", "cancelled", 0), job("Claude Code", "skipped", 0)]), true);
  assert.equal(neverGotARunner([job("Prepare the hand-over", "success"), job("Claude Code", "success"), job("Deliver the work", "cancelled", 0)]), true);
  assert.equal(neverGotARunner([job("Prepare the hand-over", "cancelled", 3)]), false, "cancelled while running steps");
  assert.equal(neverGotARunner([job("Claude Code", "failure"), job("Deliver the work", "cancelled", 0)]), false, "a job failed on its own");
  assert.equal(neverGotARunner(undefined), false);
});

test("a run that never got a machine is handed over again after a pause, without counting as an attempt, up to a limit", () => {
  const starved = observation({ health: "failed", run: { ...RUN, status: "completed", conclusion: "failure", updatedAt: at(15) }, jobs: [job("Prepare the hand-over", "cancelled", 0)] });
  assert.equal(superviseHandOver(starved, context(20, { attempt: 2 })).kind, "wait", "too soon after the run ended");
  const again = superviseHandOver(starved, context(30, { attempt: 2 }));
  assert.deepEqual(again.kind === "hand_over_again" ? again.infrastructure : undefined, true, "even past the automatic hand-overs");
  assert.equal(superviseHandOver(starved, context(30, { infrastructureRetries: INFRASTRUCTURE_HAND_OVERS })).kind, "ask");
});

test("hand-overs under way count toward the cap until they arrive, are handed over again, stall or outlive the runner", () => {
  const now = Date.parse(at(60));
  const dispatched = (number: number, overrides: Record<string, unknown> = {}) =>
    makeMission(number, { id: `m${number}`, status: "in_progress", dispatch: { round: 0, at: at(30), mode: "external", ...overrides } });
  const missions = [
    dispatched(1),
    dispatched(2),
    dispatched(3, { again: { reason: "failed", by: "coordinator" } }),
    dispatched(4, { supervision: { checkedAt: at(50), message: "stuck", decisionId: "d" } }),
    dispatched(5, { at: new Date(now - RUNNER_BOUND_MS - 1).toISOString() }),
    makeMission(6, { id: "m6", status: "testing", dispatch: { round: 0, at: at(30), mode: "external" } }),
  ];
  assert.equal(activeHandOvers(missions, "m9", now), 2);
  assert.equal(activeHandOvers(missions, "m1", now), 1, "the mission itself is not counted");
});

test("work pushed without a pull request gets its pull request", () => {
  const finished = observation({ health: "finished", branch: "claude/issue-1-x", commits: [COMMIT] });
  assert.deepEqual(superviseHandOver(finished, context(10)), { kind: "open_pull_request", branch: "claude/issue-1-x", reason: "Claude Code finished its work on claude/issue-1-x without opening the pull request" });
  // On a correction round the commits land on the pull request itself: the sync picks them up.
  assert.equal(superviseHandOver({ ...finished, branch: "kairen/pr-2" }, context(10, { hasPullRequest: true })).kind, "wait");
  // Finished with nothing pushed.
  assert.equal(superviseHandOver(observation({ health: "finished" }), context(10)).kind, "hand_over_again");
  // Stopped midway in the project's repository (its spending limit): what it pushed is validated, not paid for again.
  const stopped = observation({ health: "failed", branch: "claude/issue-1-x", commits: [COMMIT] });
  assert.equal(superviseHandOver(stopped, context(10)).kind, "open_pull_request");
  assert.equal(superviseHandOver({ ...stopped, runner: "acme/kairen" }, context(10)).kind, "hand_over_again");
  // Out of automatic hand-overs, the question offers the branch.
  const failed = superviseHandOver(observation({ health: "failed", branch: "claude/issue-1-x", commits: [COMMIT] }), context(10, { attempt: 2 }));
  assert.deepEqual(failed.kind === "ask" ? failed.branch : undefined, "claude/issue-1-x");
});

test("an agent gone quiet is given an hour; a run still going is never doubled", () => {
  const quiet = (minutes: number, run?: typeof RUN) => superviseHandOver(observation({ health: "quiet", lastSignAt: at(10), run }), context(minutes));
  assert.equal(quiet(50, RUN).kind, "wait");
  const running = quiet(75, RUN);
  assert.equal(running.kind, "ask");
  assert.match(running.kind === "ask" ? running.reason : "", /still going but has shown no progress for 65 min/);
  assert.equal(quiet(75).kind, "hand_over_again");
});

test("Kairen's runner is waited for while its runs cannot be read, up to the longest it can take; runs read without its run hand it over again", () => {
  // GitHub failed to list the runner's runs (a 502): the run Kairen started may well be going.
  const unread = observation({ runner: "acme/kairen", actionsVisible: true, errors: ["Workflow runs: GitHub GET /actions/runs failed: 502 Bad Gateway"] });
  assert.equal(superviseHandOver(unread, context(35)).kind, "wait");
  assert.equal(superviseHandOver(unread, context(200, { attempt: 2 })).kind, "wait");
  // Past its jobs' timeouts, the silence counts.
  const late = superviseHandOver(unread, context(RUNNER_BOUND_MS / 60_000 + 5));
  assert.equal(late.kind, "hand_over_again");
  assert.equal(late.kind === "hand_over_again" ? late.reason : "", "Kairen still could not see Claude Code's run on acme/kairen 4.1 h after the hand-over");
  // The runs were read, and none is this hand-over's: as for an agent that never picked up a mention.
  const none = observation({ runner: "acme/kairen", health: "not_started", actionsVisible: true });
  assert.equal(superviseHandOver(none, context(20)).kind, "wait");
  const again = superviseHandOver(none, context(35));
  assert.equal(again.kind, "hand_over_again");
  assert.match(again.kind === "hand_over_again" ? again.reason : "", /^No workflow run started for Claude Code 35 min after the hand-over/);
});

test("a developer answers a QA or review correction only by a finished run on it that pushed nothing and said why", () => {
  const pr = { ...makePullRequest(4), headSha: "head-1" };
  const answered = makeMission(1, {
    status: "in_progress",
    corrections: 1,
    pullRequest: pr,
    dispatch: { round: 1, at: at(0), mode: "external", baseSha: "head-1", feedback: ["Make the session name a Link"] },
    developerUsage: { reports: [{ commentId: 1, url: "u", at: at(5), inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, summary: "  It is a Link already.  " }] },
  });
  const done: Pick<DevelopmentObservation, "health" | "run" | "jobs" | "commits"> = {
    health: "finished",
    run: { ...RUN, status: "completed", conclusion: "success" },
    jobs: [{ id: 1, name: "Claude Code", status: "completed", conclusion: "success", url: "", steps: [] }],
    commits: [],
  };
  assert.equal(contestedCorrection(answered, done), "It is a Link already.");
  // A run whose delivery failed answers too, when Claude Code's own job succeeded.
  assert.equal(contestedCorrection(answered, { ...done, health: "failed", run: { ...done.run!, conclusion: "failure" } }), "It is a Link already.");

  const not = (mission: typeof answered, observation: Partial<DevelopmentObservation> = {}) => assert.equal(contestedCorrection(mission, { ...done, ...observation }), undefined);
  not(answered, { health: "working", run: { ...RUN } });
  not(answered, { commits: [COMMIT] });
  not(answered, { jobs: [{ ...done.jobs![0], conclusion: "failure" }] });
  not({ ...answered, pullRequest: { ...pr, headSha: "head-2" } }, {});
  not({ ...answered, developerUsage: { reports: [{ ...answered.developerUsage!.reports[0], at: at(-1) }] } });
  not({ ...answered, developerUsage: { reports: [{ ...answered.developerUsage!.reports[0], summary: undefined }] } });
  not({ ...answered, dispatch: { ...answered.dispatch!, feedback: ["CI is failing on PR #4: make every check pass."] } });
  not({ ...answered, conflict: { baseBranch: "main", files: [], causedBy: [], at: at(0) } as never });
  not({ ...answered, corrections: 0, dispatch: { ...answered.dispatch!, round: 0 } });
});

test("a CI round the developer changed nothing for is CI's to settle, with what the developer said", () => {
  const pr = { ...makePullRequest(4), headSha: "head-1", checks: "failing" as const };
  const ciRound = makeMission(1, {
    status: "in_progress",
    corrections: 1,
    pullRequest: pr,
    dispatch: { round: 1, at: at(0), mode: "external", baseSha: "head-1", feedback: ["CI is failing on PR #4: make every check pass.", 'Check "Vercel" failure: Deployment failed'] },
    developerUsage: { reports: [{ commentId: 1, url: "u", at: at(5), inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, summary: "The Vercel deployment failed before building (git_info_fail): nothing in this PR explains it." }] },
  });
  const done: Pick<DevelopmentObservation, "health" | "run" | "jobs" | "commits"> = {
    health: "finished",
    run: { ...RUN, status: "completed", conclusion: "success" },
    jobs: [{ id: 1, name: "Claude Code", status: "completed", conclusion: "success", url: "", steps: [] }],
    commits: [],
  };
  assert.deepEqual(ciRoundWithoutCommit(ciRound, done), { answer: "The Vercel deployment failed before building (git_info_fail): nothing in this PR explains it." });
  // A developer that said nothing still ends the round: CI decides either way.
  assert.deepEqual(ciRoundWithoutCommit({ ...ciRound, developerUsage: undefined }, done), {});
  // Never an answer to QA or review: CI rounds are not theirs.
  assert.equal(contestedCorrection(ciRound, done), undefined);

  const not = (mission: typeof ciRound, observation: Partial<DevelopmentObservation> = {}) => assert.equal(ciRoundWithoutCommit(mission, { ...done, ...observation }), undefined);
  not(ciRound, { health: "working", run: { ...RUN } });
  not(ciRound, { commits: [COMMIT] });
  not(ciRound, { jobs: [{ ...done.jobs![0], conclusion: "failure" }] });
  not({ ...ciRound, pullRequest: { ...pr, headSha: "head-2" } });
  // A QA or review round, or a conflict round, is not a CI round.
  not({ ...ciRound, dispatch: { ...ciRound.dispatch!, feedback: ["Make the session name a Link"] } });
  not({ ...ciRound, conflict: { baseBranch: "main", files: [], causedBy: [], at: at(0) } as never });
  not({ ...ciRound, corrections: 0, dispatch: { ...ciRound.dispatch!, round: 0 } });
});

test("a task handed over again says so right after the mention", () => {
  const text = withHandOverNote("@claude Please implement **Mission #1**.\n\nSummary.", { attempt: 2, reason: "No sign of Claude Code 35 min after the hand-over" });
  assert.equal(text, "@claude Please implement **Mission #1**.\n\n_Handed over again (attempt 2): No sign of Claude Code 35 min after the hand-over. Start from this comment._\n\nSummary.");
  assert.equal(withHandOverNote("@claude Go.", undefined), "@claude Go.");
});

// ----- the Coordinator at work --------------------------------------------------------------

async function mission(harness: Harness, project: Project, number: number) {
  const found = await harness.store.getMissionByNumber(project.id, number);
  assert.ok(found, `Mission #${number} exists`);
  return found;
}

async function openDecisions(harness: Harness, project: Project) {
  return harness.store.listDecisions([project.id], { status: "open" });
}

/** A project whose developer is Claude Code on a fake GitHub, with a clock the test moves. */
async function stalling(configure: (github: FakeGitHub) => void = () => {}) {
  let nowMs = Date.parse(T0);
  const clock = () => new Date(nowMs);
  const github = new FakeGitHub();
  github.now = clock;
  configure(github);
  const harness = createHarness({ github, now: clock });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  const later = async (minutes: number) => {
    nowMs += minutes * 60_000;
    await harness.settle(project);
    return mission(harness, project, number);
  };
  return { github, harness, project, number, later };
}

test("a silent agent is handed the task again, then the human is asked, and the pull request still moves the mission on", async () => {
  const { github, harness, project, number, later } = await stalling((github) => (github.actionsForbidden = true));
  assert.equal(github.comments.length, 1);

  let current = await later(10);
  assert.equal(github.comments.length, 1, "too early to worry");

  current = await later(25);
  assert.equal(github.comments.length, 2);
  assert.match(github.comments[1].body, /^@claude Please implement \*\*Kairen Mission #1/);
  assert.match(github.comments[1].body, /_Handed over again \(attempt 2\): No sign of Claude Code 35 min after the hand-over: no comment, no commit\. Start from this comment\._/);
  assert.equal(current.status, "in_progress");
  assert.equal(current.dispatch?.attempt, 2);
  const runs = (await harness.store.listRuns(project.id, { missionId: current.id })).filter((run) => run.role === "developer");
  assert.deepEqual(runs.map((run) => run.status).sort(), ["dispatched", "failed"]);
  assert.match(runs.find((run) => run.status === "failed")?.error ?? "", /handed over again$/);
  const activity = await harness.store.listActivity([project.id], { missionId: current.id });
  assert.ok(activity.some((entry) => entry.actor === "coordinator" && /handing the task over to Claude Code again/.test(entry.message)));

  // Still nothing from the second hand-over: the Coordinator asks, and does not hand over a third time on its own.
  current = await later(20);
  assert.equal((await openDecisions(harness, project)).length, 0);
  current = await later(15);
  const [decision, ...others] = await openDecisions(harness, project);
  assert.equal(others.length, 0);
  assert.equal(decision.kind, "stalled_development");
  assert.equal(decision.question, "Claude Code is stuck on Mission #1");
  assert.deepEqual(decision.options.map((option) => option.id), ["hand_over", "wait", "cancel"]);
  assert.match(decision.context ?? "", /Handed over 2 times for this task/);
  assert.equal(current.status, "in_progress", "the mission keeps waiting for its agent");
  await later(10);
  assert.equal((await openDecisions(harness, project)).length, 1, "asked once");
  assert.equal(github.comments.length, 2);

  // The agent opens its pull request after all: the mission moves on and the question closes itself.
  github.openPullRequest({ title: "Export notes as Markdown", body: "Closes #1", branch: "claude/issue-1-20260901", files: ["src/export/markdown.ts"] });
  current = await later(1);
  assert.notEqual(current.status, "in_progress");
  assert.equal((await openDecisions(harness, project)).length, 0);
  assert.match((await harness.store.getDecision(decision.id))?.answer?.text ?? "", /^PR #\d+ arrived$/);
  assert.equal(number, current.number);
});

test("an agent that pushed its work without opening the pull request gets it opened by the Coordinator", async () => {
  const { github, harness, project, number, later } = await stalling();
  const branch = "claude/issue-1-20260901-0901";
  github.addCommit(branch, "Export notes as Markdown", at(3));
  github.addComment(1, `**Claude finished @kairen-app[bot]'s task in 4m** —— [Create PR ➔](https://github.com/acme/snapnotes/compare/main...${branch})`, { at: at(4) });

  const current = await later(6);
  const opened = [...github.pulls.values()].find((pr) => pr.branch === branch);
  assert.ok(opened, "a pull request from the agent's branch");
  assert.match(opened.body, /Closes #1/);
  assert.match(opened.body, new RegExp(`Kairen-Mission: ${current.id}`));
  assert.equal(current.pullRequest?.number, opened.number);
  assert.notEqual(current.status, "in_progress");
  const activity = await harness.store.listActivity([project.id], { missionId: current.id });
  assert.ok(activity.some((entry) => entry.actor === "coordinator" && entry.message === `Claude Code finished its work on ${branch} without opening the pull request — opened PR #${opened.number} for it`));
  assert.equal(github.comments.filter((comment) => /^@claude/.test(comment.body)).length, 1, "no second hand-over");
  assert.equal(number, current.number);
});

test("you decide on a stuck agent: keep waiting, hand it over again, or do it from the mission screen", async () => {
  // The workflow skips Kairen's mentions: handing over again cannot help, so the Coordinator asks at once.
  const { github, harness, project, number, later } = await stalling((github) => github.addWorkflowRun({ createdAt: at(0.5), status: "completed", conclusion: "skipped", updatedAt: at(0.6) }));
  let current = await later(6);
  let [decision] = await openDecisions(harness, project);
  assert.equal(decision?.kind, "stalled_development");
  assert.match(decision.context ?? "", /skipped the job: its conditions did not match Kairen's mention \(check allowed_bots\)/);

  // Keep waiting: the Coordinator leaves the agent alone for an hour, then asks again.
  const waited = await harness.service.answerDecision(OWNER, decision.id, { optionId: "wait" });
  assert.equal(waited.result.message, "The Coordinator leaves Claude Code alone for an hour");
  current = await later(30);
  assert.equal((await openDecisions(harness, project)).length, 0);
  assert.equal(current.status, "in_progress");
  await later(35);
  [decision] = await openDecisions(harness, project);
  assert.equal(decision?.kind, "stalled_development");

  // Hand it over again: a new mention on the issue.
  const answered = await harness.service.answerDecision(OWNER, decision.id, { optionId: "hand_over" });
  assert.equal(answered.result.ok, true);
  current = await later(1);
  assert.equal(current.dispatch?.attempt, 2);
  assert.match(github.comments.at(-1)!.body, /_Handed over again \(attempt 2\): Asked by you\. Start from this comment\._/);
  const second = current.dispatch!.at;

  // Not while that hand-over is starting: a second run would only work beside it, on the same branch.
  const early = await harness.service.unblockDevelopment(OWNER, project.slug, number, "hand_over", second);
  assert.equal(early.result.ok, false);
  assert.match(early.result.message, /^Waiting for Claude Code to pick up the task\. A second hand-over would only run beside it: cancel that run on GitHub first to start over\.$/);
  current = await later(5);
  assert.equal(current.dispatch?.attempt, 2);

  // From the mission screen, whatever the Coordinator thinks, once nothing is running.
  const manual = await harness.service.unblockDevelopment(OWNER, project.slug, number, "hand_over", second);
  assert.equal(manual.result.message, "Mission #1 is handed over to Claude Code again");
  current = await later(1);
  assert.equal(current.dispatch?.attempt, 3);

  // A click from a screen that still showed hand-over 2: a new one was made meanwhile, and no run starts beside it.
  const comments = github.comments.length;
  const stale = await harness.service.unblockDevelopment(OWNER, project.slug, number, "hand_over", second);
  assert.deepEqual(stale.result, { ok: false, message: "Kairen made a new hand-over of Mission #1 to Claude Code meanwhile: it is under way, and another would only run beside it" });
  current = await later(1);
  assert.equal(current.dispatch?.attempt, 3);
  assert.equal(current.dispatch?.again, undefined);
  assert.equal(github.comments.length, comments);
  const noBranch = await harness.service.unblockDevelopment(OWNER, project.slug, number, "open_pull_request");
  assert.deepEqual(noBranch.result, { ok: false, message: "No branch with the agent's work since the hand-over was found" });

  // With work on a branch, the pull request is opened from it, and an open question is closed.
  const branch = "claude/issue-1-20260901-1100";
  github.addCommit(branch, "Export notes", github.now().toISOString());
  const opened = await harness.service.unblockDevelopment(OWNER, project.slug, number, "open_pull_request");
  assert.equal(opened.result.ok, true);
  current = await later(1);
  assert.equal(current.pullRequest?.branch, branch);
  assert.notEqual(current.status, "in_progress");
  const activity = await harness.store.listActivity([project.id], { missionId: current.id });
  assert.ok(activity.some((entry) => entry.actor === "human" && /^Opened PR #\d+ from Claude Code's branch claude\/issue-1-20260901-1100$/.test(entry.message)));
});

test("work merged through a pull request Kairen never attached is recorded from the mission screen, once GitHub shows it merged", async () => {
  // The agent is stuck and you are asked; meanwhile the work went in through a PR of its own, on another branch.
  const { github, harness, project, number, later } = await stalling((github) => github.addWorkflowRun({ createdAt: at(0.5), status: "completed", conclusion: "skipped", updatedAt: at(0.6) }));
  let current = await later(6);
  const [stall] = await openDecisions(harness, project);
  assert.equal(stall?.kind, "stalled_development");
  const record = (pr: number) => harness.service.recordMergedPullRequest(OWNER, project.slug, number, pr);

  const pr = github.openPullRequest({ title: "Export notes as Markdown", body: "Recovered from the runner", branch: "claude/new-session-x", files: ["src/export/markdown.ts"] });
  assert.equal((await later(1)).pullRequest, undefined, "nothing ties it to the mission: the sync leaves it alone");
  assert.deepEqual((await record(pr)).result, { ok: false, message: `PR #${pr} is open, not merged: record it once it is merged` });
  assert.deepEqual((await record(999)).result, { ok: false, message: "PR #999 was not found on GitHub" });
  const elsewhere = github.openPullRequest({ title: "Same work, on a release branch", body: "", branch: "claude/other", files: [] });
  Object.assign(github.pulls.get(elsewhere)!, { state: "merged", baseBranch: "release/1.x" });
  assert.deepEqual((await record(elsewhere)).result, { ok: false, message: `PR #${elsewhere} was merged into release/1.x, not into main` });
  await assert.rejects(record(0), /Enter the number of the merged pull request/);

  // Merged into main: the mission follows it and is merged, the question is closed, and so is the issue.
  github.pulls.get(pr)!.state = "merged";
  const recorded = await record(pr);
  assert.deepEqual(recorded.result, { ok: true, message: `Mission #${number} is merged in PR #${pr}` });
  current = await mission(harness, project, number);
  assert.equal(current.status, "merged");
  assert.equal(current.pullRequest?.number, pr);
  assert.equal(current.pullRequest?.branch, "claude/new-session-x");
  assert.equal((await harness.store.getDecision(stall.id))?.status, "resolved");
  const issue = github.issues.get(current.issue!.number)!;
  assert.equal(issue.state, "closed");
  assert.equal(github.comments.at(-1)?.body, `Merged in #${pr}, as recorded in Kairen.`);
  const activity = await harness.store.listActivity([project.id], { missionId: current.id });
  assert.ok(activity.some((entry) => entry.actor === "human" && entry.message === `Recorded Mission #${number} as merged in PR #${pr}: “Export notes as Markdown”`));

  // Once merged, there is nothing left to record.
  assert.deepEqual((await record(pr)).result, { ok: false, message: `Mission #${number} is not in development` });
});

test("a stuck-developer question closes itself once the mission has moved on some other way", async () => {
  const { harness, project, number, later } = await stalling((github) => github.addWorkflowRun({ createdAt: at(0.5), status: "completed", conclusion: "skipped", updatedAt: at(0.6) }));
  await later(6);
  const [stall] = await openDecisions(harness, project);
  assert.equal(stall?.kind, "stalled_development");
  // Its pull request was merged by hand: the mission is past development.
  const current = await mission(harness, project, number);
  await harness.store.updateMission({ ...current, status: "ready_for_release" });
  await later(1);
  const settled = await harness.store.getDecision(stall.id);
  assert.equal(settled?.status, "resolved");
  assert.match(settled?.answer?.text ?? "", /^Mission #\d+ moved on \(ready for release\): no developer to wait for$/);
});

test("a correction round handed over again carries its corrections, on the pull request", async () => {
  const { github, harness, project, later } = await stalling((github) => (github.actionsForbidden = true));
  const pr = github.openPullRequest({ title: "Export notes as Markdown", body: "Closes #1", branch: "claude/issue-1-20260901", files: ["src/export/markdown.ts"], checks: "failing" });
  github.setChecks(pr, "failing", [
    { name: "ci / test", conclusion: "failure", url: "https://github.com/acme/snapnotes/runs/1", title: "1 test failed", annotations: ["test/export.test.js:12: Expected 2 notes, got 1"] },
    { name: "ci / build", conclusion: "timed_out", url: "", annotations: [] },
  ]);
  let current = await later(1);
  assert.equal(current.corrections, 1);
  const first = github.comments.at(-1)!.body;
  assert.match(first, /^@claude Kairen's validation requested corrections/);
  // The agent cannot read CI: it is told which checks failed and what they said, and that the base may have fixed it.
  assert.match(first, /- CI is failing on PR #\d+: make every check pass\. When a failure does not come from this pull request's changes, merge main into the branch first: it may be fixed there already\./);
  assert.match(first, /- Check "ci \/ test" failure: 1 test failed — test\/export\.test\.js:12: Expected 2 notes, got 1 \(https:\/\/github\.com\/acme\/snapnotes\/runs\/1\)/);
  assert.match(first, /- Check "ci \/ build" timed out\n/);

  // Meanwhile the test passes and the build fails with nothing but its log: the hand-over describes the checks as they are now.
  github.setChecks(pr, "failing", [{ name: "ci / build", conclusion: "failure", url: "https://github.com/acme/snapnotes/actions/runs/2/job/3", annotations: [], log: "Run npm run build\nError: NEXT_PUBLIC_API_URL is not set" }]);
  current = await later(35);
  const last = github.comments.at(-1)!;
  assert.equal(last.number, pr);
  assert.match(last.body, /^@claude Kairen's validation requested corrections/);
  assert.match(last.body, /_Handed over again \(attempt 2\)/);
  assert.match(last.body, /CI is failing on PR #\d+: make every check pass\./);
  assert.match(last.body, /- Check "ci \/ build" failure \(https:\/\/github\.com\/acme\/snapnotes\/actions\/runs\/2\/job\/3\)\n  The end of its log, up to the error:\n  ```\n  Run npm run build\n  Error: NEXT_PUBLIC_API_URL is not set\n  ```/);
  assert.doesNotMatch(last.body, /ci \/ test/);
  assert.match(current.dispatch?.feedback?.at(-1) ?? "", /NEXT_PUBLIC_API_URL is not set/);
  assert.equal(current.dispatch?.attempt, 2);
  assert.equal(current.status, "in_progress");
  assert.ok(project);
  assert.equal((await openDecisions(harness, project)).length, 0);
});

test("cancelling from the question closes the mission", async () => {
  const { harness, project, later } = await stalling((github) => github.addWorkflowRun({ createdAt: at(0.5), status: "completed", conclusion: "skipped" }));
  await later(6);
  const [decision] = await openDecisions(harness, project);
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "cancel" });
  const current = await later(1);
  assert.equal(current.status, "cancelled");
});

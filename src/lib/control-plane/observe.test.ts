import assert from "node:assert/strict";
import test from "node:test";
import type { Activity, AgentRun } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import { GitHubError } from "./github/port";
import { assessDevelopment, commitsSince, handOverComment, observeDevelopment, parseAgentComment, runPosition, workSteps } from "./github/observe";
import type { GitHubWorkflowJob } from "./github/port";
import { RestGitHubClient } from "./github/rest-client";
import { RUNNER_WORKFLOW } from "./github/runner";
import { superviseHandOver } from "./supervision";
import { at, makeMission, makePullRequest } from "./testing";
import { timelineDetails } from "./views";

const CLAUDE_COMMENT = [
  "**Claude is working on @kairen-app[bot]'s task** —— [View job](https://github.com/acme/snapnotes/actions/runs/4242)",
  "",
  "---",
  "### Todo List:",
  "- [x] Read the repository layout",
  "- [x] Add the exercise library page",
  "- [ ] Run the tests",
  "- [ ] Open the pull request",
  "",
  "```",
  "npm test",
  "```",
  "Working on `src/app/library/page.tsx`.",
].join("\n");

async function handedOver(github: FakeGitHub, minutesAgo: number) {
  const issue = await github.createIssue({ title: "Mission 1", body: "…" });
  const { url } = await github.comment(issue.number, "@claude Please implement **Kairen Mission #1: Library**.");
  const mission = makeMission(1, {
    status: "in_progress",
    issue,
    dispatch: { round: 0, at: at(0), mode: "external", externalUrl: url },
  });
  return { mission, issue, now: new Date(Date.parse(at(minutesAgo))) };
}

test("the agent's progress comment is read as a headline, a checklist and its links", () => {
  const parsed = parseAgentComment({ id: 2, author: "claude[bot]", authorIsBot: true, body: CLAUDE_COMMENT, url: "c2", createdAt: at(1), updatedAt: at(5) });
  assert.equal(parsed.headline, "Claude is working on @kairen-app[bot]'s task — View job");
  assert.deepEqual(parsed.tasks, [
    { text: "Read the repository layout", done: true },
    { text: "Add the exercise library page", done: true },
    { text: "Run the tests", done: false },
    { text: "Open the pull request", done: false },
  ]);
  assert.deepEqual(parsed.lines, ["Todo List:", "Working on src/app/library/page.tsx."]);
  assert.deepEqual(parsed.links, [{ text: "View job", url: "https://github.com/acme/snapnotes/actions/runs/4242" }]);
});

test("the hand-over comment's thread and id come from its URL", () => {
  assert.deepEqual(handOverComment("https://github.com/acme/snapnotes/issues/12#issuecomment-987"), { number: 12, commentId: 987 });
  assert.deepEqual(handOverComment("https://github.com/acme/snapnotes/pull/13#issuecomment-5"), { number: 13, commentId: 5 });
  assert.equal(handOverComment(undefined), undefined);
});

test("a running agent with recent progress is working; one silent for long is quiet", () => {
  const run = { id: 1, name: "Claude Code", event: "issue_comment", status: "in_progress", conclusion: null, url: "r", createdAt: at(1), updatedAt: at(1) };
  const base = { since: at(0), agentLabel: "Claude Code", run, actionsVisible: true, commits: [] };
  assert.equal(assessDevelopment({ ...base, now: new Date(at(10)) }).health, "working");
  const quiet = assessDevelopment({ ...base, now: new Date(at(40)) });
  assert.equal(quiet.health, "quiet");
  assert.match(quiet.headline, /no progress for 39 min/);
  // A commit is a sign of life.
  assert.equal(assessDevelopment({ ...base, now: new Date(at(40)), commits: [{ sha: "a", message: "m", url: "u", at: at(35) }] }).health, "working");
});

test("a failed or finished run without a pull request says so", () => {
  const run = { id: 1, name: "Claude Code", event: "issue_comment", status: "completed", conclusion: "failure", url: "r", createdAt: at(1), updatedAt: at(3) };
  const base = { now: new Date(at(10)), since: at(0), agentLabel: "Claude Code", actionsVisible: true, commits: [] };
  assert.equal(assessDevelopment({ ...base, run }).health, "failed");
  assert.equal(assessDevelopment({ ...base, run: { ...run, conclusion: "skipped" } }).health, "not_started");
  const comment = parseAgentComment({ id: 2, author: "claude[bot]", authorIsBot: true, body: "**Claude finished the task** —— [Create PR ➔](https://github.com/acme/snapnotes/compare/main...claude/issue-1-x)", url: "c", createdAt: at(1), updatedAt: at(3) });
  const finished = assessDevelopment({ ...base, run: { ...run, conclusion: "success" }, comment });
  assert.equal(finished.health, "finished");
  assert.match(finished.headline, /Create PR/);
});

test("on a correction round, a finished run is waited on for its new commits on the pull request, not for a pull request", () => {
  const run = { id: 1, name: "Kairen developer", event: "workflow_dispatch", status: "completed", conclusion: "success", url: "r", createdAt: at(1), updatedAt: at(3) };
  const base = { now: new Date(at(10)), since: at(0), agentLabel: "Claude Code", actionsVisible: true, commits: [], run, runner: "acme/kairen" };
  assert.equal(assessDevelopment(base).headline, "Claude Code's run finished, but Kairen has not found its pull request.");
  assert.equal(assessDevelopment({ ...base, pullRequest: 187 }).headline, "Claude Code's run finished, but Kairen has not found its new commits on PR #187.");
  // The headline says what was found: the commits it pushed, when there are some.
  const one = [{ sha: "a", message: "Fix the check", url: "u", at: at(2) }];
  const two = [{ sha: "b", message: "Merge main", url: "u", at: at(2.5) }, ...one];
  assert.equal(assessDevelopment({ ...base, pullRequest: 187, commits: one }).headline, "Claude Code's run finished and pushed 1 commit to PR #187: the next sync picks it up.");
  assert.equal(assessDevelopment({ ...base, pullRequest: 187, commits: two }).headline, "Claude Code's run finished and pushed 2 commits to PR #187: the next sync picks them up.");
  assert.equal(assessDevelopment({ ...base, commits: one }).headline, "Claude Code's run finished and pushed 1 commit, but Kairen has not found its pull request.");
});

test("the branch's head at the hand-over, and what came before it, are not the agent's commits", () => {
  const commits = [
    { sha: "c", message: "Newest", url: "u", at: at(3) },
    { sha: "b", message: "Base", url: "u", at: at(-0.5) },
    { sha: "a", message: "Older", url: "u", at: at(-1) },
  ];
  assert.deepEqual(commitsSince(commits, "b").map((commit) => commit.sha), ["c"]);
  assert.deepEqual(commitsSince(commits, "c"), []);
  // A base older than the window, or no base (a first round): everything listed is the agent's.
  assert.deepEqual(commitsSince(commits, "z").map((commit) => commit.sha), ["c", "b", "a"]);
  assert.deepEqual(commitsSince(commits, undefined).map((commit) => commit.sha), ["c", "b", "a"]);
});

/** A CI correction round handed to Kairen's runner 40 seconds after the pull request's only commit, its run finished with success. */
async function correctionRoundOnFreshHead() {
  const github = new FakeGitHub();
  const runner = new FakeGitHub({ owner: "acme", name: "kairen", defaultBranch: "main" });
  const branch = "kairen/mission-33-vercel";
  github.addCommit(branch, "Add the mission screen", at(-40 / 60));
  const head = github.branches.get(branch)![0].sha;
  const pullRequest = makePullRequest(64, { branch, headSha: head, checks: "failing" });
  const dispatchId = "m33-8b26b929";
  const mission = makeMission(33, {
    status: "in_progress",
    corrections: 1,
    branch,
    pullRequest,
    dispatch: {
      round: 1,
      at: at(0),
      mode: "external",
      externalUrl: "https://github.com/acme/snapnotes/pull/64#issuecomment-1",
      baseSha: head,
      feedback: ["CI is failing on PR #64: make every check pass."],
      runner: { repository: "acme/kairen", workflow: RUNNER_WORKFLOW, ref: "main", dispatchId, branch },
    },
  });
  runner.addWorkflowRun({ id: 21, name: "Kairen developer", title: `Kairen developer · acme/snapnotes · ${dispatchId}`, path: `.github/workflows/${RUNNER_WORKFLOW}`, event: "workflow_dispatch", status: "completed", conclusion: "success", createdAt: at(0.3), updatedAt: at(4) });
  const observe = (minutes: number) => observeDevelopment(github, mission, { agentLabel: "Claude Code", now: new Date(at(minutes)), runner });
  return { github, branch, observe };
}

test("a correction round dispatched seconds after the pull request's head commit sees no commit of the agent's, and the round is handed over again", async () => {
  const { github, branch, observe } = await correctionRoundOnFreshHead();
  const context = { now: new Date(at(10)), agentLabel: "Claude Code", attempt: 1, hasPullRequest: true };

  // The head commit falls in the window Kairen reads, but it was there when the round started: nothing new.
  const observation = await observe(10);
  assert.ok(observation);
  assert.equal(observation.health, "finished");
  assert.equal(observation.run?.id, 21);
  assert.deepEqual(observation.commits, []);
  assert.deepEqual(observation.errors, []);
  assert.equal(observation.headline, "Claude Code's run finished, but Kairen has not found its new commits on PR #64.");
  assert.deepEqual(superviseHandOver(observation, context), { kind: "hand_over_again", reason: "Claude Code finished without pushing any change" });

  // A commit pushed after the head is the agent's: the headline says so, and the sync picks it up.
  github.addCommit(branch, "Merge main into the branch", at(3));
  const pushed = await observe(10);
  assert.deepEqual(pushed?.commits.map((commit) => commit.message), ["Merge main into the branch"]);
  assert.equal(pushed?.headline, "Claude Code's run finished and pushed 1 commit to PR #64: the next sync picks it up.");
  assert.equal(superviseHandOver(pushed!, context).kind, "wait");
});

test("a correction round answered by a mention in the repository tells the agent's commits from the head it started on too", async () => {
  const github = new FakeGitHub();
  const branch = "kairen/mission-33-vercel";
  github.addCommit(branch, "Add the mission screen", at(-40 / 60));
  const head = github.branches.get(branch)![0].sha;
  const number = github.openPullRequest({ title: "Mission 33", body: "…", branch, files: ["src/a.ts"] });
  const { url } = await github.comment(number, "@claude CI is failing on PR #64: make every check pass.");
  github.addComment(number, "**Claude finished @kairen-app[bot]'s task in 3m**", { at: at(4) });
  const mission = makeMission(33, {
    status: "in_progress",
    corrections: 1,
    branch,
    pullRequest: makePullRequest(number, { branch, headSha: head }),
    dispatch: { round: 1, at: at(0), mode: "external", externalUrl: url, baseSha: head },
  });
  const observation = await observeDevelopment(github, mission, { agentLabel: "Claude Code", now: new Date(at(10)) });
  assert.equal(observation?.health, "finished");
  assert.equal(observation?.branch, branch);
  assert.deepEqual(observation?.commits, []);
  assert.equal(observation?.headline, `Claude Code says it finished, but Kairen has not found its new commits on PR #${number}.`);
  assert.equal(superviseHandOver(observation!, { now: new Date(at(10)), agentLabel: "Claude Code", attempt: 1, hasPullRequest: true }).kind, "hand_over_again");
});

test("no run after the hand-over is reported, and told apart from not being able to see runs", () => {
  const base = { since: at(0), agentLabel: "Claude Code", commits: [] };
  assert.equal(assessDevelopment({ ...base, now: new Date(at(2)), actionsVisible: true }).health, "starting");
  assert.equal(assessDevelopment({ ...base, now: new Date(at(20)), actionsVisible: true }).health, "not_started");
  assert.equal(assessDevelopment({ ...base, now: new Date(at(20)), actionsVisible: false }).health, "unknown");
});

test("observing a hand-over reads the agent's comment, its linked run and its commits", async () => {
  const github = new FakeGitHub();
  const { mission, issue, now } = await handedOver(github, 12);
  github.addComment(issue.number, "@claude please also check the mobile layout", { author: "someone", bot: false, at: at(2) });
  github.addComment(issue.number, CLAUDE_COMMENT, { at: at(9) });
  github.addWorkflowRun({ id: 4242, createdAt: at(1) });
  github.addWorkflowRun({ id: 5000, name: "CI", event: "push", createdAt: at(4) });
  github.addCommit(`claude/issue-${issue.number}-20260901-0900`, "Add the library page", at(8));

  const observation = await observeDevelopment(github, mission, { agentLabel: "Claude Code", now });
  assert.ok(observation);
  assert.equal(observation.health, "working");
  assert.equal(observation.run?.id, 4242);
  assert.equal(observation.comment?.author, "claude[bot]");
  assert.equal(observation.comment?.tasks.length, 4);
  assert.equal(observation.branch, `claude/issue-${issue.number}-20260901-0900`);
  assert.deepEqual(
    observation.commits.map((commit) => commit.message),
    ["Add the library page"],
  );
  assert.equal(observation.lastSignAt, at(9));
  assert.deepEqual(observation.errors, []);
});

test("without its comment, the first agent run started after the hand-over is the one observed", async () => {
  const github = new FakeGitHub();
  const { mission, now } = await handedOver(github, 10);
  github.addWorkflowRun({ id: 1, createdAt: at(-20), status: "completed", conclusion: "success" });
  github.addWorkflowRun({ id: 2, createdAt: at(0.2), status: "completed", conclusion: "failure", updatedAt: at(1) });
  github.addWorkflowRun({ id: 3, createdAt: at(6) });
  const observation = await observeDevelopment(github, mission, { agentLabel: "Claude Code", now });
  assert.equal(observation?.run?.id, 2);
  assert.equal(observation?.health, "failed");
});

test("a repository that hides its Actions runs still gives the comment and commits", async () => {
  const github = new FakeGitHub();
  github.actionsForbidden = true;
  const { mission, now } = await handedOver(github, 30);
  const observation = await observeDevelopment(github, mission, { agentLabel: "Claude Code", now });
  assert.equal(observation?.actionsVisible, false);
  assert.equal(observation?.health, "unknown");
  assert.deepEqual(observation?.errors, []);
});

test("a mission not handed to an external agent has nothing to observe", async () => {
  const github = new FakeGitHub();
  assert.equal(await observeDevelopment(github, makeMission(1, { status: "in_progress" }), { agentLabel: "Claude Code", now: new Date(at(1)) }), undefined);
});

test("the REST client reads comments, runs, branches and commits", async () => {
  const requested: string[] = [];
  const routes: Record<string, unknown> = {
    "/repos/acme/snapnotes/issues/4/comments?per_page=100&page=1&since=2026-09-01T09%3A00%3A00.000Z": [
      { id: 7, user: { login: "claude[bot]", type: "Bot" }, body: "hi", html_url: "c7", created_at: at(1), updated_at: at(2) },
    ],
    "/repos/acme/snapnotes/actions/runs?per_page=30&created=%3E%3D2026-09-01T09%3A00%3A00.000Z": {
      workflow_runs: [{ id: 9, name: "Claude Code", event: "issue_comment", status: "in_progress", conclusion: null, html_url: "r9", created_at: at(1), updated_at: at(1) }],
    },
    "/repos/acme/snapnotes/git/matching-refs/heads/claude/issue-4-": [{ ref: "refs/heads/claude/issue-4-20260901" }],
    "/repos/acme/snapnotes/commits?sha=claude%2Fissue-4-20260901&per_page=5": [{ sha: "abc", html_url: "u", commit: { message: "First line\n\nBody", committer: { date: at(3) }, author: null } }],
  };
  const client = new RestGitHubClient({ owner: "acme", name: "snapnotes", defaultBranch: "main" }, "t", (async (input: string | URL | Request) => {
    const path = String(input).replace("https://api.github.com", "");
    requested.push(path);
    return path in routes ? new Response(JSON.stringify(routes[path])) : new Response("{}", { status: 404 });
  }) as typeof fetch);
  assert.deepEqual(await client.listComments(4, at(0)), [{ id: 7, author: "claude[bot]", authorIsBot: true, body: "hi", url: "c7", createdAt: at(1), updatedAt: at(2) }]);
  assert.equal((await client.listWorkflowRuns(at(0)))[0].status, "in_progress");
  assert.deepEqual(await client.listBranches("claude/issue-4-"), ["claude/issue-4-20260901"]);
  assert.deepEqual(await client.listCommits("claude/issue-4-20260901", undefined, 5), [{ sha: "abc", message: "First line", url: "u", at: at(3) }]);
});

// ----- the run's jobs and steps ------------------------------------------------------

function step(number: number, name: string, status: string, conclusion: string | null = status === "completed" ? "success" : null) {
  return { number, name, status, conclusion, ...(status !== "queued" ? { startedAt: at(number) } : {}), ...(status === "completed" ? { completedAt: at(number + 0.5) } : {}) };
}

/** Kairen's runner, mid-way: the hand-over prepared, Claude Code at work, the delivery waiting. */
const RUNNER_JOBS: GitHubWorkflowJob[] = [
  { id: 1, name: "Prepare the hand-over", status: "completed", conclusion: "success", url: "j1", startedAt: at(0), completedAt: at(0.5), steps: [step(1, "Set up job", "completed"), step(2, "Prepare", "completed"), step(3, "Complete job", "completed")] },
  {
    id: 2,
    name: "Claude Code",
    status: "in_progress",
    conclusion: null,
    url: "j2",
    startedAt: at(1),
    steps: [step(1, "Set up job", "completed"), step(2, "Take the hand-over", "completed"), step(3, "Claude Code", "in_progress"), step(4, "Pack the work", "queued"), step(5, "Post Run actions/setup-node@v4", "queued")],
  },
  { id: 3, name: "Deliver", status: "queued", conclusion: null, url: "j3", steps: [] },
];

test("the run's position is the step at work, else the step that failed, else the job waiting next", () => {
  const running = runPosition(RUNNER_JOBS);
  assert.equal(running?.state, "running");
  assert.equal(running?.job.name, "Claude Code");
  assert.equal(running?.step?.name, "Claude Code");
  // GitHub's own set-up and clean-up steps are not the work.
  assert.deepEqual(workSteps(RUNNER_JOBS[1]).map((entry) => entry.name), ["Prepare the machine", "Claude Code", "Pack the work"]);

  const failedJob: GitHubWorkflowJob = { ...RUNNER_JOBS[1], status: "completed", conclusion: "failure", steps: [step(2, "Take the hand-over", "completed"), step(3, "Claude Code", "completed", "failure"), step(4, "Pack the work", "completed", "skipped")] };
  const failed = runPosition([RUNNER_JOBS[0], failedJob, { ...RUNNER_JOBS[2], status: "completed", conclusion: "skipped" }]);
  assert.equal(failed?.state, "failed");
  assert.equal(failed?.step?.name, "Claude Code");

  assert.equal(runPosition([RUNNER_JOBS[0], RUNNER_JOBS[2]])?.state, "queued");
  assert.equal(runPosition([RUNNER_JOBS[0]])?.state, "done");
  assert.equal(runPosition([]), undefined);
});

test("the runner's plumbing shows as a few stages, without the steps skipped", () => {
  const job = (steps: ReturnType<typeof step>[], status = "in_progress"): GitHubWorkflowJob => ({ id: 9, name: "Claude Code", status, conclusion: null, url: "j9", steps });
  const claude = job([
    step(1, "Set up job", "completed"),
    step(2, "Take the hand-over", "completed"),
    step(3, "Check the Claude credential", "completed"),
    step(4, "Run actions/setup-node@v4", "completed"),
    step(5, "Resolve the Claude Code version", "completed"),
    step(6, "Restore Claude Code", "completed"),
    step(7, "Install Claude Code", "completed", "skipped"),
    step(8, "Keep Claude Code for the next runs", "completed", "skipped"),
    step(9, "Put Claude Code on the path", "completed"),
    step(10, "Check out the work branch", "completed"),
    step(11, "Restore the dependencies' cache", "completed"),
    step(12, "Install the dependencies", "completed"),
    step(13, "Keep the dependencies' cache", "completed", "skipped"),
    step(14, "Claude Code", "in_progress"),
    step(15, "Pack the work", "queued"),
    step(16, "Hand over to the deliver job", "queued"),
    step(17, "Keep the reason of the failure", "queued"),
  ]);
  const stages = workSteps(claude);
  assert.deepEqual(stages.map((entry) => [entry.name, entry.status]), [
    ["Prepare the machine", "completed"],
    ["Check out and install the project", "completed"],
    ["Claude Code", "in_progress"],
    ["Pack the work", "queued"],
    ["Keep the reason of the failure", "queued"],
  ]);
  assert.equal(stages[0].startedAt, at(2));
  assert.equal(stages[0].completedAt, at(9.5));
  assert.equal(runPosition([claude])?.step?.name, "Claude Code");

  // A stage at work, or failed, names the step inside it.
  const installing = workSteps(job([step(2, "Take the hand-over", "completed"), step(3, "Install Claude Code", "in_progress"), step(4, "Put Claude Code on the path", "queued")]));
  assert.deepEqual(installing.map((entry) => [entry.name, entry.status, entry.detail]), [["Prepare the machine", "in_progress", "Install Claude Code"]]);
  const broken = job([step(2, "Take the hand-over", "completed"), step(3, "Install Claude Code", "completed", "failure"), step(4, "Claude Code", "completed", "skipped")], "completed");
  const failed = runPosition([{ ...broken, conclusion: "failure" }]);
  assert.equal(failed?.state, "failed");
  assert.equal(failed?.step?.name, "Prepare the machine");
  assert.equal(failed?.step?.detail, "Install Claude Code");

  // Every job's scripts, key and token join the stage beside them.
  const prepare = job([step(1, "Check out the runner scripts", "completed"), step(2, "Validate the hand-over", "completed"), step(3, "Check the runner's GitHub credentials", "completed"), step(4, "Read the App's private key", "completed"), step(5, "Token for the project repository (read)", "completed"), step(6, "Check the App can deliver (write)", "completed"), step(7, "Check the delivery credentials", "completed"), step(8, "Read the task and the work branch", "completed"), step(9, "Hand over to the claude job", "completed")], "completed");
  assert.deepEqual(workSteps(prepare).map((entry) => entry.name), ["Check the hand-over and the credentials", "Read the task and the work branch"]);
  const deliver = job([step(1, "Check out the runner scripts", "completed"), step(2, "Take the claude job's work", "completed"), step(3, "Read the App's private key", "completed"), step(4, "Token for the project repository (write)", "completed"), step(5, "Push and open the pull request", "in_progress")]);
  assert.deepEqual(workSteps(deliver).map((entry) => entry.name), ["Take the work and the credentials", "Push and open the pull request"]);
});

test("observing a hand-over reads its run's jobs and steps, and does without them when GitHub refuses", async () => {
  const github = new FakeGitHub();
  const { mission, now } = await handedOver(github, 10);
  github.addWorkflowRun({ id: 7, createdAt: at(1) });
  github.runJobs.set(7, RUNNER_JOBS);
  const observation = await observeDevelopment(github, mission, { agentLabel: "Claude Code", now });
  assert.deepEqual(observation?.jobs?.map((job) => job.name), ["Prepare the hand-over", "Claude Code", "Deliver"]);
  assert.deepEqual(observation?.errors, []);

  const refusing = new FakeGitHub();
  const handed = await handedOver(refusing, 10);
  refusing.addWorkflowRun({ id: 7, createdAt: at(1) });
  refusing.listRunJobs = async () => {
    throw new GitHubError("403", 403);
  };
  const without = await observeDevelopment(refusing, handed.mission, { agentLabel: "Claude Code", now: handed.now });
  assert.equal(without?.run?.id, 7);
  assert.equal(without?.jobs, undefined);
  assert.deepEqual(without?.errors, []);
});

test("the REST client reads a run's jobs and their steps", async () => {
  const client = new RestGitHubClient({ owner: "acme", name: "runner", defaultBranch: "main" }, "t", (async (input: string | URL | Request) => {
    const path = String(input).replace("https://api.github.com", "");
    if (path !== "/repos/acme/runner/actions/runs/9/jobs?per_page=100") return new Response("{}", { status: 404 });
    return new Response(
      JSON.stringify({
        jobs: [
          {
            id: 5,
            name: "Claude Code",
            status: "in_progress",
            conclusion: null,
            html_url: "j5",
            started_at: at(1),
            completed_at: null,
            steps: [
              { number: 1, name: "Set up job", status: "completed", conclusion: "success", started_at: at(1), completed_at: at(1.1) },
              { number: 2, name: "Claude Code", status: "in_progress", conclusion: null, started_at: at(2), completed_at: null },
            ],
          },
        ],
      }),
    );
  }) as typeof fetch);
  assert.deepEqual(await client.listRunJobs(9), [
    {
      id: 5,
      name: "Claude Code",
      status: "in_progress",
      conclusion: null,
      url: "j5",
      startedAt: at(1),
      steps: [
        { number: 1, name: "Set up job", status: "completed", conclusion: "success", startedAt: at(1), completedAt: at(1.1) },
        { number: 2, name: "Claude Code", status: "in_progress", conclusion: null, startedAt: at(2) },
      ],
    },
  ]);
});

// ----- timeline steps ---------------------------------------------------------------

test("activity and runs are sorted into the timeline step they belong to", () => {
  const mission = makeMission(1, {
    status: "testing",
    history: [
      { from: null, to: "inbox", at: at(0), reason: "" },
      { from: "inbox", to: "refining", at: at(1), reason: "" },
      { from: "refining", to: "ready", at: at(3), reason: "" },
      { from: "ready", to: "in_progress", at: at(4), reason: "" },
      { from: "in_progress", to: "blocked", at: at(6), reason: "" },
      { from: "blocked", to: "in_progress", at: at(8), reason: "" },
      { from: "in_progress", to: "testing", at: at(30), reason: "" },
    ],
  });
  const entry = (id: string, actor: Activity["actor"], minutes: number, message = id): Activity => ({ id, projectId: "p", missionId: mission.id, actor, message, tone: "info", at: at(minutes) });
  const activity = [
    entry("request", "human", 0, "New request: “Export notes”"),
    entry("spec", "product_owner", 2.5),
    entry("assigned", "kairen", 4),
    entry("handed", "developer", 4.1),
    entry("decision", "human", 7),
    entry("pr", "github", 29, "PR #5 opened for Mission #1"),
    entry("qa", "qa", 31),
  ];
  const run = (id: string, role: AgentRun["role"], minutes: number): AgentRun => ({ id, projectId: "p", missionId: mission.id, role, agentId: "a", status: "succeeded", activity: id, startedAt: at(minutes) });
  const details = timelineDetails(mission, activity, [run("refine", "product_owner", 1), run("develop", "developer", 4), run("coordinate", "coordinator", 5)]);

  // The request is the first step's, though the mission was already in the inbox when it was recorded.
  assert.deepEqual(details.received.activity.map((a) => a.id), ["request"]);
  assert.deepEqual(details.refinement.activity.map((a) => a.id), ["spec"]);
  assert.deepEqual(details.refinement.runs.map((r) => r.id), ["refine"]);
  // Kairen assigned it while it was in progress; the human answered while it was blocked in development.
  assert.deepEqual(details.developed.activity.map((a) => a.id), ["decision", "handed", "assigned"]);
  assert.deepEqual(details.developed.runs.map((r) => r.id), ["coordinate", "develop"]);
  assert.deepEqual(details.pull_request.activity.map((a) => a.id), ["pr"]);
  assert.deepEqual(details.qa.activity.map((a) => a.id), ["qa"]);
});

test("a run that failed without a word points to the repository's setup; a cancelled one does not", async () => {
  const github = new FakeGitHub();
  const { mission, now } = await handedOver(github, 10);
  const run = github.addWorkflowRun({ createdAt: at(1), name: "Claude Code", event: "issue_comment", status: "completed", conclusion: "failure" });
  const look = async () => (await observeDevelopment(github, mission, { agentLabel: "Claude Code", now }))!;
  assert.match((await look()).headline, /Claude GitHub App is installed/);
  run.conclusion = "cancelled";
  assert.doesNotMatch((await look()).headline, /Claude GitHub App/);
});

test("a finished run is placed on the job that worked, not on the setup check it skipped", () => {
  const job = (name: string, conclusion: string) => ({ id: 1, name, status: "completed", conclusion, url: "u", steps: [] }) as unknown as GitHubWorkflowJob;
  assert.equal(runPosition([job("Claude Code", "success"), job("Check the setup", "skipped")])?.job.name, "Claude Code");
});

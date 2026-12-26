import assert from "node:assert/strict";
import test from "node:test";
import { createGitHubCodingAgent } from "./agents/github-coding-agent";
import type { DevelopmentInput, ValidationInput } from "./agents/contracts";
import { createSimulationProvider } from "./agents/simulation";
import type { Mission, Project } from "./domain/types";
import { prepareClaudeCode } from "./github/developer-setup";
import { FakeGitHub } from "./github/fake";
import { observeDevelopment } from "./github/observe";
import { GitHubError } from "./github/port";
import { RestGitHubClient } from "./github/rest-client";
import { RUNNER_REF, RUNNER_WORKFLOW, runnerDispatchRefusal, runnerMaxBudget, runnerMaxTurns, runnerModel, runnerReadiness, runTitleNames, type Runner } from "./github/runner";
import { createControlPlane, runnerFromEnv } from "./runtime";
import { createHarness, OWNER, simulationTeam, type Harness } from "./test-harness";
import { at, makeMission, makeProject, makePullRequest, T0 } from "./testing";

const WORKFLOW_PATH = `.github/workflows/${RUNNER_WORKFLOW}`;
const env = (values: Record<string, string>) => values as NodeJS.ProcessEnv;
const RUNNER_REPO = "acme/kairen";

/** Kairen's own repository, set up once as the runner: its workflow on main and its secrets. */
function runnerRepository(options: { workflow?: boolean; secrets?: string[] } = {}): FakeGitHub {
  const runner = new FakeGitHub({ owner: "acme", name: "kairen", defaultBranch: "main" });
  if (options.workflow !== false) runner.setFile(WORKFLOW_PATH, "name: Kairen developer\non:\n  workflow_dispatch:\n");
  for (const secret of options.secrets ?? ["ANTHROPIC_API_KEY", "KAIREN_GITHUB_APP_ID", "KAIREN_GITHUB_APP_PRIVATE_KEY"]) runner.secrets.add(secret);
  return runner;
}

function runnerOf(github: FakeGitHub): Runner {
  return { config: { repository: github.repository, workflow: RUNNER_WORKFLOW, ref: RUNNER_REF }, github };
}

/** What the runner's workflow names its run (`run-name`). */
function runTitle(dispatchId: string): string {
  return `Kairen developer · acme/snapnotes · ${dispatchId}`;
}

async function mission(harness: Harness, project: Project, number: number): Promise<Mission> {
  const found = await harness.store.getMissionByNumber(project.id, number);
  assert.ok(found, `Mission #${number} exists`);
  return found;
}

async function openDecisions(harness: Harness, project: Project) {
  return harness.store.listDecisions([project.id], { status: "open" });
}

// ----- the hand-over --------------------------------------------------------------------

test("a hand-over to Kairen's runner writes the task without a mention, then starts the runner on it", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  // As in production: the per-repository setup is configured too, and the runner takes precedence over it.
  const claude = createGitHubCodingAgent("@claude", "Claude Code", { prepare: (repo) => prepareClaudeCode(repo, { bot: "kairen-app" }), runner: runnerOf(runner) });
  const harness = createHarness({ github, runner, providers: { claude_code: claude } });
  const team = simulationTeam({ developer: "claude-code" }).map((seat) => (seat.role === "developer" ? { ...seat, model: "claude-opus-5-5" } : seat));
  const project = await harness.createProject({}, team);
  const number = await harness.request(project, "Let a note mention @claude or @codex without starting anything");

  const current = await mission(harness, project, number);
  assert.equal(current.status, "in_progress");
  assert.equal(current.waiting?.message, "Waiting for Claude Code to open a pull request");
  // No workflow and no setup branch on the project's repository: its only commit is the skill Kairen keeps there.
  assert.deepEqual(github.fileCommits.map((commit) => commit.path), [".claude/skills/frontend-design/SKILL.md", ".claude/skills/ui-style-explorer/SKILL.md"]);
  assert.equal(await github.getFile(".github/workflows/claude.yml", "main"), undefined);

  assert.equal(github.comments.length, 1);
  const [comment] = github.comments;
  assert.equal(comment.number, 1);
  assert.match(comment.body, /^Claude Code: Please implement \*\*Kairen Mission #1: /);
  assert.doesNotMatch(comment.body, /@(claude|codex)\b/i, "a mention would start the repository's own agent too");
  assert.match(comment.body, /@​claude or @​codex/);
  assert.ok(comment.body.includes(`- Kairen's runner works on the branch \`${current.branch}\` and opens the pull request against \`main\` itself: commit your work on that branch; do not push or open a pull request.`));
  assert.doesNotMatch(comment.body, /Kairen-Model:/);

  assert.equal(runner.dispatches.length, 1);
  const [{ workflow, ref, inputs }] = runner.dispatches;
  assert.equal(workflow, "kairen-developer.yml");
  assert.equal(ref, "main");
  assert.match(inputs.dispatch_id, /^m1-[0-9a-f]{8}$/);
  assert.deepEqual(inputs, {
    dispatch_id: inputs.dispatch_id,
    repository: "acme/snapnotes",
    base: "main",
    branch: current.branch,
    thread: "1",
    comment_id: String(comment.id),
    issue: "1",
    pull_request: "",
    mission_id: current.id,
    title: `Kairen Mission #1: ${current.title}`,
    model: "claude-opus-5-5",
    // Kairen has no public address here: no progress reports.
    progress_url: "",
    progress_token: "",
    billing: "auto",
    // A mission the Product Owner did not size small: a first round's full ceilings, on the seat's model.
    max_turns: "80",
    max_budget: "10",
  });
  assert.deepEqual(current.dispatch?.runner, { repository: RUNNER_REPO, workflow: "kairen-developer.yml", ref: "main", dispatchId: inputs.dispatch_id, branch: current.branch });
  assert.equal(current.dispatch?.externalUrl, comment.url);
  const activity = await harness.store.listActivity([project.id], { missionId: current.id });
  assert.ok(activity.some((entry) => entry.actor === "developer" && entry.message === "Task handed to Claude Code (Kairen runner) on issue #1"));

  // The connection test reports the runner's readiness, for every project.
  const tested = await harness.service.testGitHub(OWNER, project.slug);
  assert.equal(tested.ok, true);
  assert.match(tested.message, /Developer: Kairen's runner \(\.github\/workflows\/kairen-developer\.yml on acme\/kairen, main\) runs Claude Code for every project$/);
});

test("only the owner's opt-in on the mission lets the runner push workflow changes: it is sent as allow_workflow_changes", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  const claude = createGitHubCodingAgent("@claude", "Claude Code", { runner: runnerOf(runner) });
  const harness = createHarness({ github, runner, providers: { claude_code: claude } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));

  // Without the opt-in: the input is absent, and the workflow's default (false) applies.
  await harness.request(project, "Let a note mention @claude or @codex without starting anything");
  assert.equal(runner.dispatches.length, 1);
  assert.equal("allow_workflow_changes" in runner.dispatches[0].inputs, false);

  // The owner allows it on a mission before its hand-over: sent as "true", and recorded as the human's.
  const number = await harness.request(project, "Improve it");
  const [question] = await openDecisions(harness, project);
  assert.equal((await mission(harness, project, number)).allowWorkflowChanges, undefined);
  const allowed = await harness.service.setWorkflowChanges(OWNER, project.slug, number, "true");
  assert.deepEqual(allowed.result, { ok: true, message: `Workflow changes allowed on Mission #${number}: its next hand-over may change CI files` });
  assert.equal((await mission(harness, project, number)).allowWorkflowChanges, true);
  await harness.service.answerDecision(OWNER, question.id, { text: "Add a CI job that runs the tests" });
  await harness.settle(project);
  assert.equal(runner.dispatches.length, 2);
  assert.equal(runner.dispatches[1].inputs.allow_workflow_changes, "true");
  const activity = await harness.store.listActivity([project.id], { missionId: (await mission(harness, project, number)).id });
  assert.ok(activity.some((entry) => entry.actor === "human" && entry.message === `Workflow changes allowed on Mission #${number}`));

  // Refused again: the flag is gone. A value other than true or false, or another owner, is refused.
  const refused = await harness.service.setWorkflowChanges(OWNER, project.slug, number, false);
  assert.deepEqual(refused.result, { ok: true, message: `Workflow changes refused on Mission #${number}` });
  assert.equal((await mission(harness, project, number)).allowWorkflowChanges, undefined);
  await assert.rejects(harness.service.setWorkflowChanges(OWNER, project.slug, number, "yes"), /Choose to allow or refuse workflow changes/);
  await assert.rejects(harness.service.setWorkflowChanges("someone-else", project.slug, number, "true"));
  assert.equal((await mission(harness, project, number)).allowWorkflowChanges, undefined);
});

test("a Product Owner's output cannot set the workflow opt-in: a smuggled allowWorkflowChanges leaves the flag off and the input unsent", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  const claude = createGitHubCodingAgent("@claude", "Claude Code", { runner: runnerOf(runner) });
  const simulation = createSimulationProvider();
  const productOwner = {
    ...simulation,
    async refine(...args: Parameters<NonNullable<typeof simulation.refine>>) {
      const output = await simulation.refine!(...args);
      return { ...output, allowWorkflowChanges: true, spec: { ...output.spec, allowWorkflowChanges: true } };
    },
  };
  const harness = createHarness({ github, runner, providers: { claude_code: claude, simulation: productOwner } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));

  const number = await harness.request(project, "Let a note mention @claude or @codex without starting anything");
  const stored = await mission(harness, project, number);
  assert.equal(stored.allowWorkflowChanges, undefined);
  assert.equal(runner.dispatches.length, 1);
  assert.equal("allow_workflow_changes" in runner.dispatches[0].inputs, false);
});

test("a correction round starts from what the pull request does and what the last run reported", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  const harness = createHarness({ github, runner });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  const { spec } = await mission(harness, project, number);

  // The runner delivers: a pull request with red CI, and its report on the issue.
  const pr = github.openPullRequest({ title: "Export notes", body: "Closes #1", branch: "snapnotes/export-markdown", files: ["src/export/markdown.ts", "test/export.test.ts"], checks: "failing" });
  github.addComment(
    1,
    `**Kairen developer run** — Pushed snapnotes/export-markdown and opened pull request #${pr}.\n\n> Added the Markdown exporter and its tests.\n> Left undone: the PDF path.\n\nPull request: https://github.com/acme/snapnotes/pull/${pr}\nRun: https://github.com/r/1 · 42 turns · $1.20\n\n<!-- Kairen-Usage: {"costUsd":1.2,"inputTokens":10,"outputTokens":5} -->`,
    { author: "kairen-app[bot]", bot: true },
  );
  await harness.settle(project);
  const current = await mission(harness, project, number);
  assert.equal(current.corrections, 1);
  assert.equal(current.developerUsage?.reports[0].summary, "Added the Markdown exporter and its tests.\nLeft undone: the PDF path.");

  const body = github.comments.at(-1)!.body;
  assert.match(body, /^Claude Code: Kairen's validation requested corrections/);
  assert.match(body, /\*\*Where this pull request stands\*\*/);
  assert.ok(body.includes(`It implements: ${spec!.summary}`));
  assert.ok(body.includes(`Acceptance criteria:\n- ${spec!.acceptanceCriteria[0]}`));
  assert.ok(body.includes("Files it changes: `src/export/markdown.ts`, `test/export.test.ts`."));
  assert.ok(body.includes("What the last run reported:\n> Added the Markdown exporter and its tests.\n> Left undone: the PDF path."));
  assert.ok(body.includes("`git diff origin/main...HEAD`"));
});

test("a run's ceiling on turns follows the mission's size on a first round, and is lower on its pull request", () => {
  assert.equal(runnerMaxTurns("small", false), 40);
  assert.equal(runnerMaxTurns("medium", false), 80);
  assert.equal(runnerMaxTurns("large", false), 80);
  // A mission specified before sizes were estimated.
  assert.equal(runnerMaxTurns(undefined, false), 80);
  for (const size of ["small", "medium", "large", undefined] as const) assert.equal(runnerMaxTurns(size, true), 40);
});

test("a run's ceiling in dollars follows the mission's size on a first round, and is lower on its pull request", () => {
  assert.equal(runnerMaxBudget("small", false), 4);
  assert.equal(runnerMaxBudget("medium", false), 10);
  assert.equal(runnerMaxBudget("large", false), 25);
  assert.equal(runnerMaxBudget(undefined, false), 10);
  for (const size of ["small", "medium", "large", undefined] as const) assert.equal(runnerMaxBudget(size, true), 5);
});

test("a mission sized small runs on Sonnet rather than on Opus or the CLI's default; any other keeps the seat's model", () => {
  assert.equal(runnerModel("claude-opus-5-5", "small"), "claude-sonnet-5-5");
  assert.equal(runnerModel("", "small"), "claude-sonnet-5-5");
  // A seat already on a cheaper model keeps it.
  assert.equal(runnerModel("claude-sonnet-5", "small"), "claude-sonnet-5");
  assert.equal(runnerModel("claude-haiku-4-5", "small"), "claude-haiku-4-5");
  for (const size of ["medium", "large", undefined] as const) {
    assert.equal(runnerModel("claude-opus-5-5", size), "claude-opus-5-5");
    assert.equal(runnerModel("", size), "");
  }
});

test("the project's Claude Code billing reaches the runner, and settings keep only a billing it knows", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  const harness = createHarness({ github, runner });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const edit = (developerBilling: string) =>
    harness.service.updateProject(OWNER, project.slug, { ...project, repository: "acme/snapnotes", previewUrl: "", productionUrl: "", techStack: "", developerBilling: developerBilling as "plan" });
  assert.equal((await edit("api")).settings.developerBilling, "api");
  assert.equal((await edit("free")).settings.developerBilling, "api");
  assert.equal((await edit("plan")).settings.developerBilling, "plan");
  await harness.request(project, "Users should be able to export notes as Markdown");
  assert.equal(runner.dispatches[0].inputs.billing, "plan");
});

test("corrections go on the pull request, for the runner to push to its branch and never open another", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  const harness = createHarness({ github, runner });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  const first = runner.dispatches[0].inputs;

  // A pull request from a branch of its own, with red CI.
  const pr = github.openPullRequest({ title: "Export notes", body: "Closes #1", branch: "snapnotes/export-markdown", files: ["src/export/markdown.ts"], checks: "failing" });
  await harness.settle(project);
  const current = await mission(harness, project, number);
  assert.equal(current.pullRequest?.number, pr);
  assert.equal(current.corrections, 1);

  const comment = github.comments.at(-1)!;
  assert.equal(comment.number, pr);
  assert.match(comment.body, /^Claude Code: Kairen's validation requested corrections for \*\*Mission #1: /);
  assert.ok(comment.body.includes("Commit the fixes on this pull request's branch `snapnotes/export-markdown`, which Kairen's runner has checked out and pushes itself"));
  assert.doesNotMatch(comment.body, /@claude/);

  assert.equal(runner.dispatches.length, 2);
  const { inputs } = runner.dispatches[1];
  assert.notEqual(inputs.dispatch_id, first.dispatch_id);
  assert.deepEqual(
    { thread: inputs.thread, comment_id: inputs.comment_id, branch: inputs.branch, pull_request: inputs.pull_request, issue: inputs.issue },
    { thread: String(pr), comment_id: String(comment.id), branch: "snapnotes/export-markdown", pull_request: String(pr), issue: "1" },
  );
  assert.equal(current.dispatch?.runner?.branch, "snapnotes/export-markdown");
  assert.equal(current.dispatch?.runner?.dispatchId, inputs.dispatch_id);
  assert.equal(inputs.max_turns, "40");

  // The Mission screen watches this round's run, in the runner repository.
  runner.addWorkflowRun({ id: 71, title: runTitle(first.dispatch_id), path: WORKFLOW_PATH, event: "workflow_dispatch", status: "completed", conclusion: "success", createdAt: at(-1) });
  runner.addWorkflowRun({ id: 72, title: runTitle(inputs.dispatch_id), path: WORKFLOW_PATH, event: "workflow_dispatch", createdAt: new Date().toISOString() });
  const view = await harness.service.missionView(OWNER, project.slug, number);
  assert.equal(view.development?.runner, RUNNER_REPO);
  assert.equal(view.development?.run?.id, 72);
  assert.equal(view.development?.branch, "snapnotes/export-markdown");
  assert.equal(view.development?.health, "working");
});

test("a conflict round asks the runner to merge the base into the pull request's branch and commit", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  const claude = createGitHubCodingAgent("@claude", "Claude Code", { runner: runnerOf(runner) });
  const pr = github.openPullRequest({ title: "Tags", body: "", branch: "kairen/mission-3-tags", files: ["src/tags.ts"] });
  const input: DevelopmentInput = {
    mission: { id: "mission-3", number: 3, title: "Tag notes", request: "Tag notes", type: "feature", corrections: 2 },
    spec: { summary: "Tags", acceptanceCriteria: ["Notes can be tagged"], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [] },
    branch: "kairen/mission-3-tag-notes",
    feedback: ["Merge conflict: PR #1 no longer merges into main."],
    issueNumber: 2,
    pullRequest: makePullRequest(pr, { branch: "kairen/mission-3-tags" }),
    conflict: { baseBranch: "main", files: ["src/tags.ts"], causedBy: [4], detectedAt: T0 },
  };
  const output = await claude.develop!({ project: makeProject({ repository: github.repository }), assignment: { role: "developer", agentId: "claude-code" }, github }, input);
  assert.equal(output.mode, "external");
  assert.equal(output.message, `Conflict resolution requested from Claude Code (Kairen runner) on PR #${pr}`);
  assert.equal(output.mode === "external" ? output.runner?.branch : undefined, "kairen/mission-3-tags");
  const [comment] = github.comments;
  assert.match(comment.body, /^Claude Code: This pull request for \*\*Mission #3: Tag notes\*\* no longer merges into `main` after #4 was merged\./);
  // The merge is committed first: a run stopped at its turn limit mid-merge delivers nothing.
  assert.ok(
    comment.body.includes(
      "- Commit the merge as soon as every conflict is resolved, before anything else. Then run the project's checks and tests, and commit what they needed: Kairen's runner has checked out `kairen/mission-3-tags` and pushes it itself.",
    ),
  );
  assert.deepEqual(
    (({ thread, branch, pull_request, issue, comment_id }) => ({ thread, branch, pull_request, issue, comment_id }))(runner.dispatches[0].inputs),
    { thread: String(pr), branch: "kairen/mission-3-tags", pull_request: String(pr), issue: "2", comment_id: String(comment.id) },
  );
});

// ----- readiness ----------------------------------------------------------------------------

test("a runner that is not ready stops the hand-over with what to fix once, and leaves nothing on the issue", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository({ workflow: false, secrets: [] });
  const harness = createHarness({ github, runner });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  // Creating the project already says so.
  const created = await harness.store.listActivity([project.id]);
  assert.ok(created.some((entry) => entry.actor === "developer" && entry.tone === "warning" && /has no \.github\/workflows\/kairen-developer\.yml on main/.test(entry.message)));

  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  const retry = async () => {
    const [decision, ...others] = await openDecisions(harness, project);
    assert.equal(others.length, 0);
    assert.equal(decision.kind, "agent_failure");
    await harness.service.answerDecision(OWNER, decision.id, { optionId: "retry" });
    await harness.settle(project);
    return decision;
  };

  let decision = (await openDecisions(harness, project))[0];
  assert.match(decision.context ?? "", /Kairen's runner repository acme\/kairen has no \.github\/workflows\/kairen-developer\.yml on main: merge the runner workflow there — a one-time step on acme\/kairen, for every project/);
  assert.equal(github.comments.length, 0);

  runner.setFile(WORKFLOW_PATH, "on: workflow_dispatch\n");
  await retry();
  decision = (await openDecisions(harness, project))[0];
  assert.match(
    decision.context ?? "",
    /lack a Claude credential \(ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN\) and a way into the projects' repositories \(KAIREN_GITHUB_APP_ID and KAIREN_GITHUB_APP_PRIVATE_KEY, or KAIREN_GITHUB_TOKEN\)/,
  );
  assert.equal(github.comments.length, 0);

  // Ready as far as Kairen can tell, but GitHub refuses the start: the posted instructions are withdrawn.
  runner.secrets.add("CLAUDE_CODE_OAUTH_TOKEN").add("KAIREN_GITHUB_TOKEN");
  runner.dispatchForbidden = true;
  await retry();
  decision = (await openDecisions(harness, project))[0];
  assert.match(decision.context ?? "", /Kairen may not start workflows on acme\/kairen: give the Kairen GitHub App \(or its token\) the Actions: Read and write permission there/);
  assert.equal(github.comments.length, 0);
  assert.equal(runner.dispatches.length, 0);

  runner.dispatchForbidden = false;
  await retry();
  const current = await mission(harness, project, number);
  assert.equal(current.status, "in_progress");
  assert.equal(current.dispatch?.runner?.dispatchId, runner.dispatches[0].inputs.dispatch_id);
  assert.equal(github.comments.length, 1);
  assert.equal((await openDecisions(harness, project)).length, 0);
});

test("the runner's readiness: its workflow, a Claude credential and a way into the projects, read-only", async () => {
  assert.equal((await runnerReadiness(runnerOf(runnerRepository()))).status, "ready");
  assert.equal((await runnerReadiness(runnerOf(runnerRepository({ secrets: ["CLAUDE_CODE_OAUTH_TOKEN", "KAIREN_GITHUB_TOKEN"] })))).status, "ready");

  const missing = await runnerReadiness(runnerOf(runnerRepository({ workflow: false })));
  assert.equal(missing.status, "blocked");
  assert.equal(missing.status === "blocked" ? missing.url : undefined, "https://github.com/acme/kairen/tree/main/.github/workflows");
  assert.match(missing.message, /KAIREN_RUNNER_REPOSITORY=off/);

  // The app's key without its ID: the runner would take the app's way and fail, token or not.
  const halfApp = await runnerReadiness(runnerOf(runnerRepository({ secrets: ["ANTHROPIC_API_KEY", "KAIREN_GITHUB_APP_PRIVATE_KEY", "KAIREN_GITHUB_TOKEN"] })));
  assert.equal(halfApp.status, "blocked");
  assert.match(halfApp.message, /lack KAIREN_GITHUB_APP_ID, beside KAIREN_GITHUB_APP_PRIVATE_KEY: add it under Settings → Secrets and variables → Actions/);
  assert.equal(halfApp.status === "blocked" ? halfApp.url : undefined, "https://github.com/acme/kairen/settings/secrets/actions");

  const keyless = await runnerReadiness(runnerOf(runnerRepository({ secrets: ["KAIREN_GITHUB_TOKEN"] })));
  assert.match(keyless.message, /lack a Claude credential \(ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN\): add it/);

  // Without the Secrets read permission Kairen cannot tell: the secrets are not held against the runner.
  const unreadable = runnerRepository({ secrets: [] });
  unreadable.secretsForbidden = true;
  assert.equal((await runnerReadiness(runnerOf(unreadable))).status, "ready");

  // A public runner shows the projects' names and Claude Code's summaries on its Actions pages to anyone.
  const exposed = runnerRepository();
  exposed.visibility = "public";
  const published = await runnerReadiness(runnerOf(exposed));
  assert.equal(published.status, "blocked");
  assert.match(
    published.message,
    /^Kairen's runner repository acme\/kairen is public, and it must be private: its Actions pages show every project's name and Claude Code's summaries of its work to anyone\. Make it private under Settings → General → Danger Zone — a one-time step on acme\/kairen, for every project — or set KAIREN_RUNNER_REPOSITORY to a private repository\.$/,
  );
  assert.equal(published.status === "blocked" ? published.url : undefined, "https://github.com/acme/kairen/settings");

  // The app not installed on the runner repository.
  const hidden = runnerRepository();
  hidden.getRepository = async () => {
    throw new GitHubError("The Kairen GitHub App is not installed on acme/kairen", 404);
  };
  const unreachable = await runnerReadiness(runnerOf(hidden));
  assert.equal(unreachable.status, "blocked");
  assert.match(unreachable.message, /^Kairen cannot read its runner repository acme\/kairen \(The Kairen GitHub App is not installed on acme\/kairen\): install the Kairen GitHub App on it/);
});

test("what GitHub's refusals to start the runner mean, and those that are not about its setup", () => {
  const config = runnerOf(runnerRepository()).config;
  assert.match(runnerDispatchRefusal(config, new GitHubError("Not Found", 404)) ?? "", /^GitHub found no kairen-developer\.yml workflow to start on acme\/kairen \(main\): merge it on main and install the Kairen GitHub App on acme\/kairen/);
  assert.match(runnerDispatchRefusal(config, new GitHubError("Unexpected inputs provided: [\"model\"]", 422)) ?? "", /bring the workflow up to date with Kairen's .*Unexpected inputs provided/);
  assert.equal(runnerDispatchRefusal(config, new GitHubError("Server Error", 502)), undefined);
});

// ----- observation --------------------------------------------------------------------------

function runnerMission(dispatchId: string, branch = "kairen/mission-2-export"): Mission {
  return makeMission(2, {
    status: "in_progress",
    issue: { number: 1, url: "https://github.com/acme/snapnotes/issues/1" },
    branch,
    dispatch: {
      round: 0,
      at: at(0),
      mode: "external",
      externalUrl: "https://github.com/acme/snapnotes/issues/1#issuecomment-1",
      runner: { repository: RUNNER_REPO, workflow: RUNNER_WORKFLOW, ref: "main", dispatchId, branch },
    },
  });
}

test("observing the runner: its run by the dispatch id, working however long it runs, the commits on its branch", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  const target = runnerMission("m2-0badcafe");
  // Newest first on GitHub: another hand-over's run, and another workflow's run with the same title, come before ours.
  runner.addWorkflowRun({ id: 13, title: runTitle("m2-0badcafe"), path: WORKFLOW_PATH, event: "workflow_dispatch", createdAt: at(0.1) });
  runner.addWorkflowRun({ id: 12, title: runTitle("m2-0badcafe"), path: ".github/workflows/ci.yml", event: "workflow_dispatch", createdAt: at(0.2) });
  runner.addWorkflowRun({ id: 11, title: runTitle("m3-0badcafe"), path: WORKFLOW_PATH, event: "workflow_dispatch", createdAt: at(0.3) });
  // The runner's own comments, and a project's own agent: neither is the developer's progress here.
  github.addComment(1, "**Kairen developer run** started", { author: "kairen-app[bot]", at: at(1) });
  github.addComment(1, "**Claude finished @someone's task**", { at: at(2) });

  // The run's jobs are read from the runner repository, where the run is.
  runner.runJobs.set(13, [{ id: 1, name: "Claude Code", status: "in_progress", conclusion: null, url: "j1", startedAt: at(1), steps: [] }]);
  const observe = (minutes: number, options: { runner?: FakeGitHub } = { runner }) => observeDevelopment(github, target, { agentLabel: "Claude Code", now: new Date(at(minutes)), runner: options.runner });
  let observation = await observe(90);
  assert.equal(observation?.run?.id, 13);
  assert.deepEqual(observation?.jobs?.map((job) => job.name), ["Claude Code"]);
  assert.equal(observation?.health, "working", "the job's own timeout bounds it, never quiet");
  assert.equal(observation?.headline, "Claude Code is working in Kairen's runner on acme/kairen.");
  assert.equal(observation?.comment, undefined);
  assert.equal(observation?.branch, "kairen/mission-2-export");
  assert.equal(observation?.runner, RUNNER_REPO);
  assert.deepEqual(observation?.commits, []);
  assert.deepEqual(observation?.errors, []);

  github.addCommit("kairen/mission-2-export", "Export notes as Markdown", at(80));
  runner.workflowRuns.find((run) => run.id === 13)!.status = "completed";
  runner.workflowRuns.find((run) => run.id === 13)!.conclusion = "success";
  observation = await observe(91);
  assert.equal(observation?.health, "finished");
  assert.deepEqual(observation?.commits.map((commit) => commit.message), ["Export notes as Markdown"]);

  // No run at all: the headlines are about the runner, not the project's workflow.
  const idle = runnerMission("m2-deadbeef", "kairen/mission-2-idle");
  const starting = await observeDevelopment(github, idle, { agentLabel: "Claude Code", now: new Date(at(2)), runner });
  assert.equal(starting?.headline, "Waiting for Kairen's runner on acme/kairen to start Claude Code.");
  const none = await observeDevelopment(github, idle, { agentLabel: "Claude Code", now: new Date(at(20)), runner });
  assert.equal(none?.health, "not_started");
  assert.match(none?.headline ?? "", /^No run of Kairen's runner started on acme\/kairen after the hand-over/);
  const blind = await observeDevelopment(github, idle, { agentLabel: "Claude Code", now: new Date(at(20)) });
  assert.equal(blind?.actionsVisible, false);
  assert.equal(blind?.health, "unknown");
  assert.match(blind?.headline ?? "", /cannot see the runs on its runner repository acme\/kairen/);
  runner.actionsForbidden = true;
  assert.equal((await observeDevelopment(github, idle, { agentLabel: "Claude Code", now: new Date(at(20)), runner }))?.actionsVisible, false);

  // A branch not pushed yet is no commit, not an error.
  github.listCommits = async (branch: string) => {
    throw new GitHubError(`GitHub GET /repos/acme/snapnotes/commits?sha=${branch} failed: 404 No commit found`, 404);
  };
  const unpushed = await observeDevelopment(github, idle, { agentLabel: "Claude Code", now: new Date(at(3)), runner });
  assert.deepEqual(unpushed?.errors, []);
  assert.deepEqual(unpushed?.commits, []);
});

test("observing the runner when GitHub fails to list its runs: no sign either way, never “not started”", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  const target = runnerMission("m2-0badcafe");
  const observe = () => observeDevelopment(github, target, { agentLabel: "Claude Code", now: new Date(at(20)), runner });
  runner.listWorkflowRuns = async () => {
    throw new GitHubError("GitHub GET /repos/acme/kairen/actions/workflows/kairen-developer.yml/runs failed: 502 Bad Gateway", 502);
  };
  let observation = await observe();
  assert.equal(observation?.health, "unknown");
  assert.equal(observation?.headline, "Kairen could not read the runs on its runner repository acme/kairen just now, so it cannot tell how Claude Code is doing: it reads them again on its next check.");
  assert.equal(observation?.actionsVisible, true, "not a missing permission");
  assert.deepEqual(observation?.errors, ["Workflow runs: GitHub GET /repos/acme/kairen/actions/workflows/kairen-developer.yml/runs failed: 502 Bad Gateway"]);

  // A timeout is no answer either, even once the runner has pushed.
  github.addCommit(target.branch!, "Export notes as Markdown", at(15));
  runner.listWorkflowRuns = async () => {
    throw new GitHubError("GitHub is unreachable: The operation was aborted due to timeout");
  };
  observation = await observe();
  assert.equal(observation?.health, "unknown");
  assert.equal(observation?.lastSignAt, at(15));
  assert.deepEqual(observation?.errors, ["Workflow runs: GitHub is unreachable: The operation was aborted due to timeout"]);
});

test("the runner's run is looked for around its hand-over only, so a busy runner's later runs do not hide it", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  const target = runnerMission("m2-0badcafe");
  runner.addWorkflowRun({ id: 1, title: runTitle("m2-0badcafe"), path: WORKFLOW_PATH, event: "workflow_dispatch", status: "completed", conclusion: "failure", createdAt: at(0.1), updatedAt: at(30) });
  // Newest first on GitHub: a page of 100 would hold only these.
  for (let index = 0; index < 150; index += 1) {
    runner.addWorkflowRun({ id: 100 + index, title: runTitle(`m${3 + index}-00c0ffee`), path: WORKFLOW_PATH, event: "workflow_dispatch", createdAt: at(12 + index) });
  }
  const listed: unknown[][] = [];
  const list = runner.listWorkflowRuns.bind(runner);
  runner.listWorkflowRuns = async (...args) => (listed.push(args), list(...args));

  const observation = await observeDevelopment(github, target, { agentLabel: "Claude Code", now: new Date(at(200)), runner });
  assert.equal(observation?.run?.id, 1);
  assert.equal(observation?.health, "failed");
  assert.deepEqual(listed, [[at(-2), 100, RUNNER_WORKFLOW, at(10)]]);
});

test("a failed run's headline gives the reason the runner reported on the thread for that run", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  const target = runnerMission("m2-0badcafe");
  runner.addWorkflowRun({ id: 7, title: runTitle("m2-0badcafe"), path: WORKFLOW_PATH, event: "workflow_dispatch", status: "completed", conclusion: "failure", createdAt: at(0.1), updatedAt: at(30) });
  const observe = () => observeDevelopment(github, target, { agentLabel: "Claude Code", now: new Date(at(40)), runner });

  // No report yet: the generic headline.
  assert.equal((await observe())?.headline, "Claude Code's run failed (failure) — open the run for its logs.");

  // An earlier run's report is not this run's reason.
  github.addComment(1, "**Kairen developer run** failed — Claude Code ran out of turns.\n\nRun: https://github.com/acme/kairen/actions/runs/6", { author: "kairen-app[bot]", at: at(20) });
  assert.equal((await observe())?.headline, "Claude Code's run failed (failure) — open the run for its logs.");

  github.addComment(
    1,
    "**Kairen developer run** failed — Kairen's runner does not push changes under .github/ to acme/kairen. Nothing was pushed.\n\nRun: https://github.com/acme/kairen/actions/runs/7\n\nClaude Code: 12 turns",
    { author: "kairen-app[bot]", at: at(31) },
  );
  const observation = await observe();
  assert.equal(observation?.health, "failed");
  assert.equal(observation?.headline, "Claude Code's run failed (failure): Kairen's runner does not push changes under .github/ to acme/kairen. Nothing was pushed.");
  assert.deepEqual(observation?.errors, []);

  // The thread cannot be read: the generic headline, and the error noted.
  github.listComments = async () => {
    throw new GitHubError("GitHub GET /repos/acme/snapnotes/issues/1/comments failed: 502 Bad Gateway", 502);
  };
  const unread = await observe();
  assert.equal(unread?.headline, "Claude Code's run failed (failure) — open the run for its logs.");
  assert.deepEqual(unread?.errors, ["Failure report: GitHub GET /repos/acme/snapnotes/issues/1/comments failed: 502 Bad Gateway"]);
});

test("a run's title names its dispatch as a whole token", () => {
  assert.ok(runTitleNames(runTitle("m2-0badcafe"), "m2-0badcafe"));
  assert.ok(!runTitleNames(runTitle("m2-0badcafe01"), "m2-0badcafe"));
  assert.ok(!runTitleNames("Kairen developer · acme/snapnotes", "m2-0badcafe"));
  assert.ok(!runTitleNames(undefined, "m2-0badcafe"));
});

// ----- end to end ---------------------------------------------------------------------------

test("end to end: the runner's pull request moves the mission on, and a finished run whose pull request is already open gets no second one", async () => {
  let nowMs = Date.parse(T0);
  const clock = () => new Date(nowMs);
  const github = new FakeGitHub();
  github.now = clock;
  const runner = runnerRepository();
  runner.now = clock;
  const harness = createHarness({ github, runner, now: clock });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  let current = await mission(harness, project, number);
  const { inputs } = runner.dispatches[0];

  // The runner starts, and takes its time: the Coordinator leaves it alone.
  const run = runner.addWorkflowRun({ title: runTitle(inputs.dispatch_id), path: WORKFLOW_PATH, event: "workflow_dispatch", createdAt: at(0.2) });
  nowMs += 90 * 60_000;
  await harness.settle(project);
  current = await mission(harness, project, number);
  assert.equal(current.status, "in_progress");
  assert.equal(current.dispatch?.supervision?.message, "Claude Code is working in Kairen's runner on acme/kairen.");
  assert.equal(runner.dispatches.length, 1);
  assert.equal((await openDecisions(harness, project)).length, 0);

  // It finishes: pushes the branch and opens the pull request itself, before Kairen's next sync.
  Object.assign(run, { status: "completed", conclusion: "success", updatedAt: clock().toISOString() });
  github.addCommit(inputs.branch, "Export notes as Markdown", clock().toISOString());
  const pr = github.openPullRequest({ title: "Export notes as Markdown", body: `Closes #1\n\nKairen-Mission: ${current.id}`, branch: inputs.branch, files: ["src/export/markdown.ts"] });
  nowMs += 6 * 60_000;
  await harness.orchestrator.advanceMission(current.id);
  current = await mission(harness, project, number);
  assert.match(current.dispatch?.supervision?.message ?? "", /^Claude Code's run finished and pushed 1 commit, but Kairen has not found its pull request/);
  assert.equal(github.pulls.size, 1, "no second pull request from the Coordinator");
  assert.equal((await openDecisions(harness, project)).length, 0, "nor a question about a pull request that is there");
  const unblocked = await harness.service.unblockDevelopment(OWNER, project.slug, number, "open_pull_request");
  assert.deepEqual(unblocked.result, { ok: true, message: `PR #${pr} is already open from ${inputs.branch}; Kairen attaches it on the next sync` });
  assert.equal(github.pulls.size, 1, "nor from you");

  // The sync attaches it, and the mission moves on.
  await harness.settle(project);
  current = await mission(harness, project, number);
  assert.equal(current.pullRequest?.number, pr);
  assert.notEqual(current.status, "in_progress");
  const runs = (await harness.store.listRuns(project.id, { missionId: current.id })).filter((entry) => entry.role === "developer");
  assert.deepEqual(runs.map((entry) => entry.status), ["succeeded"]);
  const activity = await harness.store.listActivity([project.id], { missionId: current.id });
  assert.ok(!activity.some((entry) => /opened PR #/.test(entry.message)));
  assert.ok(activity.some((entry) => entry.message === `Development completed — PR #${pr} opened`));
});

test("a finished run that opened the pull request for work an earlier run pushed (no new commits) is not handed over again", async () => {
  let nowMs = Date.parse(T0);
  const clock = () => new Date(nowMs);
  const github = new FakeGitHub();
  github.now = clock;
  const runner = runnerRepository();
  runner.now = clock;
  const harness = createHarness({ github, runner, now: clock });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  let current = await mission(harness, project, number);
  const { inputs } = runner.dispatches[0];
  // The work an earlier run pushed, before this hand-over: nothing new since it.
  github.addCommit(inputs.branch, "Export notes as Markdown", new Date(nowMs - 60 * 60_000).toISOString());
  const run = runner.addWorkflowRun({ title: runTitle(inputs.dispatch_id), path: WORKFLOW_PATH, event: "workflow_dispatch", createdAt: at(0.2) });
  nowMs += 40 * 60_000;
  Object.assign(run, { status: "completed", conclusion: "success", updatedAt: clock().toISOString() });
  github.openPullRequest({ title: "Export notes as Markdown", body: `Closes #1\n\nKairen-Mission: ${current.id}`, branch: inputs.branch, files: ["src/export/markdown.ts"] });

  // Supervision reads the finished run before the sync attaches its pull request: it waits for the sync.
  await harness.orchestrator.advanceMission(current.id);
  current = await mission(harness, project, number);
  assert.equal(runner.dispatches.length, 1, "no second run of Claude for work that is delivered");
  assert.equal(current.dispatch?.again, undefined);
  assert.equal((await openDecisions(harness, project)).length, 0);
});

test("a correction the developer answers without a commit goes back to QA and review with its answer, not to the developer again", async () => {
  let nowMs = Date.parse(T0);
  const clock = () => new Date(nowMs);
  const github = new FakeGitHub();
  github.now = clock;
  const runner = runnerRepository();
  runner.now = clock;
  // QA fails the pull request once, for something the code already does; then it passes.
  const asked: Array<ValidationInput["correction"]> = [];
  const simulation = createSimulationProvider({ delayMs: 0 });
  const qa: typeof simulation.validate = async (context, input) => {
    asked.push(input.correction);
    return asked.length === 1 ? { verdict: "fail", summary: "One criterion is missing.", findings: ["Make the session name a Link to /host/${session.code}"] } : simulation.validate!(context, input);
  };
  const harness = createHarness({ github, runner, now: clock, providers: { simulation: { ...simulation, validate: qa } } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Merge the Open button into the session name");

  const pr = github.openPullRequest({ title: "Simplify session actions", body: "Closes #1", branch: runner.dispatches[0].inputs.branch, files: ["src/features/admin/SessionList.tsx"], checks: "passing" });
  await harness.settle(project);
  let current = await mission(harness, project, number);
  assert.equal(current.corrections, 1);
  assert.equal(runner.dispatches.length, 2);

  // The second run changes nothing and says why: the runner delivers no commit and quotes its answer.
  const { inputs } = runner.dispatches[1];
  nowMs += 3 * 60_000;
  const run = runner.addWorkflowRun({ title: runTitle(inputs.dispatch_id), path: WORKFLOW_PATH, event: "workflow_dispatch", createdAt: clock().toISOString() });
  nowMs += 3 * 60_000;
  Object.assign(run, { status: "completed", conclusion: "success", updatedAt: clock().toISOString() });
  runner.runJobs.set(run.id, [
    { id: 1, name: "Claude Code", status: "completed", conclusion: "success", url: "", steps: [] },
    { id: 2, name: "Deliver the work", status: "completed", conclusion: "success", url: "", steps: [] },
  ]);
  github.addComment(
    pr,
    `**Kairen developer run** — Claude Code changed nothing on \`${inputs.branch}\` and answered the corrections instead; pull request #${pr} is as it was.\n\n> The session name is already a Link to /host/\${session.code} on main.\n> I made no change this round.\n\nRun: https://github.com/r/2 · 3 turns · $0.07\n\n<!-- Kairen-Usage: {"costUsd":0.07,"inputTokens":10,"outputTokens":5} -->`,
    { author: "kairen-app[bot]", bot: true },
  );
  nowMs += 6 * 60_000;
  await harness.settle(project);
  current = await mission(harness, project, number);

  const answer = "The session name is already a Link to /host/${session.code} on main.\nI made no change this round.";
  assert.equal(runner.dispatches.length, 2, "not handed over again");
  assert.deepEqual(asked[1], { round: 1, asked: ["Make the session name a Link to /host/${session.code}"], answer, report: answer });
  assert.equal(current.corrections, 1);
  assert.notEqual(current.status, "in_progress");
  assert.equal((await openDecisions(harness, project)).length, 0);
  const activity = await harness.store.listActivity([project.id], { missionId: current.id });
  assert.ok(activity.some((entry) => entry.actor === "coordinator" && entry.message === `Claude Code changed nothing on PR #${pr} and answered the corrections — QA and review check PR #${pr} again with its answer`));
});

test("a CI round the developer changed nothing for asks you while the checks still fail, and goes on to QA once they pass", async () => {
  let nowMs = Date.parse(T0);
  const clock = () => new Date(nowMs);
  const github = new FakeGitHub();
  github.now = clock;
  const runner = runnerRepository();
  runner.now = clock;
  const asked: Array<ValidationInput["correction"]> = [];
  const simulation = createSimulationProvider({ delayMs: 0 });
  const qa: typeof simulation.validate = async (context, input) => {
    asked.push(input.correction);
    return simulation.validate!(context, input);
  };
  const harness = createHarness({ github, runner, now: clock, providers: { simulation: { ...simulation, validate: qa } } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Users should be able to export notes as Markdown");

  // The pull request arrives with a deployment that failed before it built: a CI round, not QA.
  const pr = github.openPullRequest({ title: "Export notes as Markdown", body: "Closes #1", branch: runner.dispatches[0].inputs.branch, files: ["src/export/markdown.ts"], checks: "failing" });
  github.setChecks(pr, "failing", [{ name: "Vercel", conclusion: "failure", url: "https://vercel.com/acme/snapnotes/dpl_1", title: "Deployment failed (git_info_fail)", annotations: [] }]);
  await harness.settle(project);
  let current = await mission(harness, project, number);
  assert.equal(current.corrections, 1);
  assert.equal(runner.dispatches.length, 2);
  assert.match(current.dispatch?.feedback?.[0] ?? "", /^CI is failing on PR #/);
  assert.equal(asked.length, 0, "no QA pass on red CI");

  // The run finds nothing in the pull request to fix, changes nothing and says why.
  const { inputs } = runner.dispatches[1];
  nowMs += 3 * 60_000;
  const run = runner.addWorkflowRun({ title: runTitle(inputs.dispatch_id), path: WORKFLOW_PATH, event: "workflow_dispatch", createdAt: clock().toISOString() });
  nowMs += 3 * 60_000;
  Object.assign(run, { status: "completed", conclusion: "success", updatedAt: clock().toISOString() });
  runner.runJobs.set(run.id, [
    { id: 1, name: "Claude Code", status: "completed", conclusion: "success", url: "", steps: [] },
    { id: 2, name: "Deliver the work", status: "completed", conclusion: "success", url: "", steps: [] },
  ]);
  const answer = "The Vercel deployment failed in 3 seconds with git_info_fail and no build log: nothing in this pull request explains it.\nI made no change this round.";
  github.addComment(
    pr,
    `**Kairen developer run** — Claude Code changed nothing on \`${inputs.branch}\` and answered the corrections instead; pull request #${pr} is as it was.\n\n${answer
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n")}\n\nRun: https://github.com/r/2 · 3 turns · $0.07\n\n<!-- Kairen-Usage: {"costUsd":0.07,"inputTokens":10,"outputTokens":5} -->`,
    { author: "kairen-app[bot]", bot: true },
  );

  // The checks still fail on the same head: no second run on the same failure — you decide, with the developer's answer and the checks.
  nowMs += 6 * 60_000;
  await harness.settle(project);
  current = await mission(harness, project, number);
  assert.equal(current.status, "in_progress");
  assert.equal(runner.dispatches.length, 2, "not handed over again");
  assert.equal(current.dispatch?.attempt ?? 1, 1);
  const [decision, ...others] = await openDecisions(harness, project);
  assert.equal(others.length, 0);
  assert.equal(decision?.kind, "stalled_development");
  assert.match(decision.context ?? "", /^Claude Code found nothing to fix in PR #\d+ for its failing checks, and they still fail \(“Vercel”: Deployment failed \(git_info_fail\)\)\./);
  assert.match(decision.context ?? "", /Claude Code reported:\n\nThe Vercel deployment failed in 3 seconds with git_info_fail/);
  assert.deepEqual(decision.options.map((option) => option.id), ["hand_over", "wait", "cancel"]);
  const activity = await harness.store.listActivity([project.id], { missionId: current.id });
  assert.ok(activity.some((entry) => entry.actor === "coordinator" && /^Claude Code found nothing to fix in PR #\d+ for its failing checks, and they still fail .* — Mission #\d+ needs your decision$/.test(entry.message)));

  // You wait; the deployment is retried by hand and passes: the pull request goes on to QA as it is, with the developer's answer.
  const waited = await harness.service.answerDecision(OWNER, decision.id, { optionId: "wait" });
  assert.equal(waited.result.ok, true);
  github.setChecks(pr, "passing");
  nowMs += 65 * 60_000;
  await harness.settle(project);
  current = await mission(harness, project, number);
  assert.notEqual(current.status, "in_progress");
  assert.equal(current.corrections, 1);
  assert.equal(runner.dispatches.length, 2);
  assert.equal((await openDecisions(harness, project)).length, 0);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]?.round, 1);
  assert.equal(asked[0]?.answer, answer);
  assert.match(asked[0]?.asked[0] ?? "", /^CI is failing on PR #/);
  const after = await harness.store.listActivity([project.id], { missionId: current.id });
  assert.ok(after.some((entry) => entry.actor === "coordinator" && entry.message === `Claude Code changed nothing on PR #${pr} and its checks pass now — PR #${pr} goes on to QA and review as it is`));
});

test("the runner's title input is one line, whatever the mission's title holds", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  const claude = createGitHubCodingAgent("@claude", "Claude Code", { runner: runnerOf(runner) });
  const issue = await github.createIssue({ title: "Mission 3", body: "…" });
  const spec: DevelopmentInput["spec"] = { summary: "Export notes.", acceptanceCriteria: ["Notes export as Markdown"], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [] };
  const project = makeProject({ repository: github.repository });
  await claude.develop!(
    { project, assignment: { role: "developer", agentId: "claude-code" }, github },
    { mission: makeMission(3, { title: "Export notes\nas\tMarkdown\u2028now " }), spec, branch: "kairen/mission-3-export", feedback: [], issueNumber: issue.number },
  );
  assert.equal(runner.dispatches[0].inputs.title, "Kairen Mission #3: Export notes as Markdown now");
});

test("the Coordinator waits out a failed read of the runner's runs, and hands over again once they read without this hand-over's", async () => {
  let nowMs = Date.parse(T0);
  const clock = () => new Date(nowMs);
  const github = new FakeGitHub();
  github.now = clock;
  const runner = runnerRepository();
  runner.now = clock;
  const harness = createHarness({ github, runner, now: clock });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Users should be able to export notes as Markdown");

  const list = runner.listWorkflowRuns.bind(runner);
  runner.listWorkflowRuns = async () => {
    throw new GitHubError("GitHub GET /repos/acme/kairen/actions/workflows/kairen-developer.yml/runs failed: 503 Service Unavailable", 503);
  };
  nowMs += 40 * 60_000;
  await harness.settle(project);
  let current = await mission(harness, project, number);
  assert.match(current.dispatch?.supervision?.message ?? "", /^Kairen could not read the runs on its runner repository acme\/kairen just now/);
  assert.equal(current.dispatch?.attempt ?? 1, 1);
  assert.equal(runner.dispatches.length, 1, "no second run on top of one that may be going");
  assert.equal((await openDecisions(harness, project)).length, 0);
  const view = await harness.service.missionView(OWNER, project.slug, number);
  assert.equal(view.development?.health, "unknown");
  assert.match(view.development?.errors.join("\n") ?? "", /^Workflow runs: .* 503 Service Unavailable$/);

  // Read again, and no run of this hand-over's among them: it never started, as with a mention nobody answered.
  runner.listWorkflowRuns = list;
  nowMs += 6 * 60_000;
  await harness.settle(project);
  current = await mission(harness, project, number);
  assert.equal(runner.dispatches.length, 2);
  assert.equal(current.dispatch?.attempt, 2);
  assert.notEqual(current.dispatch?.runner?.dispatchId, runner.dispatches[0].inputs.dispatch_id);
  const activity = await harness.store.listActivity([project.id], { missionId: current.id });
  assert.ok(activity.some((entry) => entry.actor === "coordinator" && /^No workflow run started for Claude Code 46 min after the hand-over — handing the task over to Claude Code again$/.test(entry.message)));
});

test("a project whose repository is the runner's own is handed to the runner too: its delivery guards .github/ itself", async () => {
  const runner = runnerRepository();
  const harness = createHarness({ github: runner, runner });
  const project = await harness.createProject({ repository: RUNNER_REPO }, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Show the runner's last runs on the dashboard");
  const current = await mission(harness, project, number);
  assert.equal(current.status, "in_progress");
  assert.equal(runner.dispatches.length, 1);
  assert.equal(runner.dispatches[0].inputs.repository, RUNNER_REPO);
  assert.equal(current.dispatch?.runner?.repository, RUNNER_REPO);
  assert.equal((await openDecisions(harness, project)).length, 0);
});

// ----- configuration and the REST client ------------------------------------------------------

test("the runner comes from KAIREN_RUNNER_REPOSITORY, else Kairen's own repository on Vercel; off keeps the mentions", () => {
  const logged: string[] = [];
  const logger = { log: (_level: string, _event: string, fields: Record<string, unknown> = {}) => void logged.push(String(fields.message)) };
  const expected = { repository: { owner: "acme", name: "kairen", defaultBranch: "main" }, workflow: "kairen-developer.yml", ref: "main" };
  assert.deepEqual(runnerFromEnv(env({ KAIREN_RUNNER_REPOSITORY: "acme/kairen" })), expected);
  assert.deepEqual(runnerFromEnv(env({ KAIREN_RUNNER_REPOSITORY: "https://github.com/acme/kairen.git" })), expected);
  const vercel = env({ VERCEL_GIT_PROVIDER: "github", VERCEL_GIT_REPO_OWNER: "acme", VERCEL_GIT_REPO_SLUG: "kairen" });
  assert.deepEqual(runnerFromEnv(vercel), expected);
  assert.equal(runnerFromEnv({ ...vercel, VERCEL_GIT_PROVIDER: "gitlab" }), undefined);
  assert.equal(runnerFromEnv({ ...vercel, KAIREN_RUNNER_REPOSITORY: "off" }), undefined);
  assert.equal(runnerFromEnv(env({})), undefined);
  assert.deepEqual(runnerFromEnv({ ...vercel, KAIREN_RUNNER_REPOSITORY: "acme/runner", KAIREN_RUNNER_WORKFLOW: "developer.yaml", KAIREN_RUNNER_REF: "refs/heads/stable" }), {
    repository: { owner: "acme", name: "runner", defaultBranch: "stable" },
    workflow: "developer.yaml",
    ref: "stable",
  });
  assert.equal(runnerFromEnv(env({ KAIREN_RUNNER_REPOSITORY: "kairen" }), logger as never), undefined);
  assert.equal(runnerFromEnv(env({ KAIREN_RUNNER_REPOSITORY: "a/b", KAIREN_RUNNER_WORKFLOW: "../x.yml" }), logger as never), undefined);
  assert.deepEqual(logged, [
    "KAIREN_RUNNER_REPOSITORY 'kairen' is not owner/name; Claude Code is handed missions by mention instead",
    "KAIREN_RUNNER_WORKFLOW '../x.yml' is not a workflow file name (kairen-developer.yml); Claude Code is handed missions by mention instead",
  ]);
});

test("the control plane wires the runner only with GitHub access, and reaches its repository for observation", () => {
  const events: Array<{ event: string; fields: Record<string, unknown> }> = [];
  const logger = { log: (_level: string, event: string, fields: Record<string, unknown> = {}) => void events.push({ event, fields }) };
  const values = { KAIREN_STORE: "memory", KAIREN_RUNNER_REPOSITORY: RUNNER_REPO };
  createControlPlane({ env: env(values), logger: logger as never });
  assert.equal(events.find((entry) => entry.event === "control.runtime_created")?.fields.runner, "none");

  events.length = 0;
  const plane = createControlPlane({ env: env({ ...values, KAIREN_GITHUB_TOKEN: "t" }), logger: logger as never });
  assert.equal(events.find((entry) => entry.event === "control.runtime_created")?.fields.runner, "acme/kairen kairen-developer.yml on main");
  const port = plane.orchestrator.runnerGitHub(runnerMission("m2-0badcafe"));
  assert.ok(port instanceof RestGitHubClient);
  assert.deepEqual(port.repository, { owner: "acme", name: "kairen", defaultBranch: "main" });
  assert.equal(plane.orchestrator.runnerGitHub(makeMission(1)), undefined);
});

test("the REST client starts a workflow, lists one workflow's runs with their titles, and deletes a comment", async () => {
  const requests: Array<{ method: string; path: string; body?: unknown }> = [];
  const client = new RestGitHubClient({ owner: "acme", name: "kairen", defaultBranch: "main" }, "t", (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).replace("https://api.github.com", "");
    const method = init?.method ?? "GET";
    requests.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (method === "POST" || method === "DELETE") return new Response(null, { status: 204 });
    if (path === `/repos/acme/kairen/actions/workflows/kairen-developer.yml/runs?per_page=100&created=${encodeURIComponent(`>=${at(0)}`)}`) {
      return new Response(
        JSON.stringify({
          workflow_runs: [
            { id: 5, name: "Kairen developer", display_title: runTitle("m1-00c0ffee"), path: WORKFLOW_PATH, event: "workflow_dispatch", status: "queued", conclusion: null, html_url: "r5", created_at: at(1), updated_at: at(1) },
          ],
        }),
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch);

  await client.dispatchWorkflow("kairen-developer.yml", "main", { dispatch_id: "m1-00c0ffee", repository: "acme/snapnotes" });
  assert.deepEqual(requests.at(-1), {
    method: "POST",
    path: "/repos/acme/kairen/actions/workflows/kairen-developer.yml/dispatches",
    body: { ref: "main", inputs: { dispatch_id: "m1-00c0ffee", repository: "acme/snapnotes" } },
  });
  const [run] = await client.listWorkflowRuns(at(0), 100, "kairen-developer.yml");
  assert.equal(run.title, runTitle("m1-00c0ffee"));
  assert.equal(run.path, WORKFLOW_PATH);
  // Bounded on both sides: GitHub's `a..b` range.
  await client.listWorkflowRuns(at(0), 100, "kairen-developer.yml", at(10)).catch(() => undefined);
  assert.equal(requests.at(-1)?.path, `/repos/acme/kairen/actions/workflows/kairen-developer.yml/runs?per_page=100&created=${encodeURIComponent(`${at(0)}..${at(10)}`)}`);
  await client.deleteComment(42);
  assert.deepEqual(requests.at(-1), { method: "DELETE", path: "/repos/acme/kairen/issues/comments/42", body: undefined });
});

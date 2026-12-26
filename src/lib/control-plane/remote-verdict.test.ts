import assert from "node:assert/strict";
import test from "node:test";
import { AGENT_DEFINITIONS } from "./agents/catalog";
import { ANALYSIS_WORKFLOW } from "./github/runner";
import { FakeGitHub } from "./github/fake";
import { parseVerdictReport, verdictBrief, verdictUrl, VERDICT_WINDOW_MS } from "./remote-verdict";
import { createHarness, OWNER, simulationTeam } from "./test-harness";
import type { Mission, Project } from "./domain/types";
import type { ValidationInput } from "./agents/contracts";

const ANALYSIS_URL = "https://kairen.example/api/runner/analysis";

function runnerRepository(): FakeGitHub {
  const runner = new FakeGitHub({ owner: "acme", name: "kairen", defaultBranch: "main" });
  runner.setFile(`.github/workflows/${ANALYSIS_WORKFLOW}`, "name: Kairen analysis\non:\n  workflow_dispatch:\n");
  for (const secret of ["CLAUDE_CODE_OAUTH_TOKEN", "KAIREN_GITHUB_APP_ID", "KAIREN_GITHUB_APP_PRIVATE_KEY"]) runner.secrets.add(secret);
  return runner;
}

const INPUT: ValidationInput = {
  mission: { id: "m-1", number: 7, title: "Export notes", request: "Export notes as Markdown", type: "feature" } as ValidationInput["mission"],
  spec: { summary: "Export notes to Markdown", acceptanceCriteria: ["A Markdown file downloads"], impactedAreas: [], designRequired: false, strategy: "", outOfScope: ["PDF"] } as ValidationInput["spec"],
  pullRequest: { number: 12, url: "", branch: "kairen/7", title: "Export notes", headSha: "abc", state: "open", draft: false, mergeable: true, behind: false, checks: "passing", files: ["src/export.ts"] },
  diff: "diff --git a/src/export.ts",
};

test("Claude Code may sit on QA and Code Review", () => {
  const claudeCode = AGENT_DEFINITIONS.find((agent) => agent.id === "claude-code")!;
  assert.ok(claudeCode.roles.includes("qa") && claudeCode.roles.includes("code_review"));
});

test("the brief carries the seat's instructions, how to read the change in the checkout, the mission and the JSON to write", () => {
  const brief = verdictBrief("qa", INPUT, "main");
  assert.match(brief, /You are the QA agent of Kairen/);
  assert.match(brief, /git diff origin\/main\.\.\.HEAD/);
  assert.match(brief, /AC1: A Markdown file downloads/);
  assert.match(brief, /"enum":\["pass","fail"\]/);
  assert.match(brief, /\/tmp\/kairen-analysis-report\.md/);
  assert.doesNotMatch(brief, /diff --git a\/src\/export\.ts/, "Claude Code reads the diff itself");
  assert.match(verdictBrief("code_review", INPUT, "develop"), /You are the Code Review agent of Kairen[\s\S]*origin\/develop/);
});

test("a report is read as the seat's verdict: a fenced block, or the object alone; anything else is refused", () => {
  assert.deepEqual(parseVerdictReport("qa", 'Done.\n```json\n{"verdict":"fail","summary":"AC1 is not met.","findings":["[AC1] No download"],"notes":[]}\n```'), {
    verdict: "fail",
    summary: "AC1 is not met.",
    findings: ["[AC1] No download"],
    notes: [],
  });
  assert.equal(parseVerdictReport("code_review", '{"verdict":"approve","summary":"Clean.","findings":[],"notes":["Rename x"],"majorConcern":""}').verdict, "approve");
  assert.throws(() => parseVerdictReport("qa", "Looks good to me."), /no JSON verdict/);
  assert.throws(() => parseVerdictReport("qa", '{"verdict":"approve","summary":"x","findings":[],"notes":[]}'), /pass or fail/);
});

test("the verdict endpoint sits beside the analyses'", () => {
  assert.equal(verdictUrl(ANALYSIS_URL), "https://kairen.example/api/runner/verdict");
});

async function setup(options: { now?: () => Date } = {}) {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  const harness = createHarness({ github, runner, analysisUrl: ANALYSIS_URL, ...(options.now ? { now: options.now } : {}) });
  const created = await harness.createProject({}, simulationTeam({ qa: "claude-code", code_review: "claude-code" }));
  return { harness, runner, project: created };
}

async function missionOf(harness: Awaited<ReturnType<typeof setup>>["harness"], project: Project, number: number): Promise<Mission> {
  const found = await harness.store.getMissionByNumber(project.id, number);
  assert.ok(found);
  return found;
}

/** What the runner does: fetch the task with the dispatch's token, then post the verdict. */
async function answer(harness: Awaited<ReturnType<typeof setup>>["harness"], runner: FakeGitHub, report: string) {
  const dispatch = runner.dispatches.at(-1)!;
  const task = await harness.service.runnerVerdictTask(dispatch.inputs.progress_token, dispatch.inputs.exploration_id, dispatch.inputs.dispatch_id);
  assert.equal(task.outcome, "ok");
  return harness.service.recordVerdictReport(dispatch.inputs.progress_token, {
    exploration_id: dispatch.inputs.exploration_id,
    dispatch_id: dispatch.inputs.dispatch_id,
    outcome: "succeeded",
    report,
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0, model: "claude-sonnet-5-5" },
    run_url: "https://github.com/acme/kairen/actions/runs/1",
  });
}

test("QA and Code Review on Claude Code: each dispatched read-only on the PR's head, the mission waits, and each verdict is applied as the API seat's", async () => {
  const { harness, runner, project } = await setup();
  const number = await harness.request(project, "Users should be able to export notes as Markdown");

  let current = await missionOf(harness, project, number);
  assert.equal(current.status, "testing");
  assert.equal(current.waiting?.reason, "verdict");
  assert.equal(current.pendingVerdict?.role, "qa");
  const qa = runner.dispatches.at(-1)!;
  assert.equal(qa.workflow, ANALYSIS_WORKFLOW);
  assert.equal(qa.inputs.analysis_url, "https://kairen.example/api/runner/verdict");
  assert.equal(qa.inputs.exploration_id, current.id);
  assert.equal(qa.inputs.pull_request, String(current.pullRequest!.number));
  assert.equal(qa.inputs.head_sha, current.pullRequest!.headSha);
  assert.equal(qa.inputs.billing, "auto");
  assert.match(qa.inputs.dispatch_id, /^q\d+-[0-9a-f]{8}$/);

  // Another pass while it runs dispatches nothing more.
  await harness.settle(project);
  assert.equal(runner.dispatches.length, 1);

  // A wrong token, or another dispatch, is refused.
  assert.equal((await harness.service.runnerVerdictTask("x".repeat(32), qa.inputs.exploration_id, qa.inputs.dispatch_id)).outcome, "unauthorized");
  assert.equal((await harness.service.runnerVerdictTask(qa.inputs.progress_token, qa.inputs.exploration_id, "q1-00000000")).outcome, "gone");

  assert.equal(await answer(harness, runner, '```json\n{"verdict":"pass","summary":"AC1 met in src/export.ts.","findings":[],"notes":[]}\n```'), "accepted");
  await harness.settle(project);
  current = await missionOf(harness, project, number);
  assert.equal(current.qa?.verdict, "pass");
  assert.equal(current.qa?.agentId, "claude-code");
  assert.equal(current.status, "review");
  assert.equal(current.pendingVerdict?.role, "code_review");
  const review = runner.dispatches.at(-1)!;
  assert.match(review.inputs.dispatch_id, /^r\d+-[0-9a-f]{8}$/);

  // The same report twice is taken once.
  assert.equal(await answer(harness, runner, '{"verdict":"approve","summary":"Clean change.","findings":[],"notes":[],"majorConcern":""}'), "accepted");
  await harness.settle(project);
  current = await missionOf(harness, project, number);
  assert.equal(current.status, "ready_to_merge");
  assert.equal(current.review?.verdict, "approve");
  assert.equal(current.pendingVerdict, undefined);
  assert.notEqual(current.waiting?.reason, "verdict");

  const runs = (await harness.store.listRuns(project.id, { missionId: current.id })).filter((run) => run.agentId === "claude-code");
  assert.deepEqual(runs.map((run) => [run.role, run.status]).sort(), [["code_review", "succeeded"], ["qa", "succeeded"]]);
  assert.ok(runs.every((run) => run.usage && run.usage.calls === 1), "each run carries what Claude Code spent");
});

test("a report without a usable verdict, or one that never comes, blocks the mission on a decision", async () => {
  let now = Date.parse("2026-11-01T10:00:00.000Z");
  const { harness, runner, project } = await setup({ now: () => new Date(now) });
  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  assert.equal(await answer(harness, runner, "Looks fine to me."), "accepted");
  await harness.settle(project);
  let current = await missionOf(harness, project, number);
  assert.equal(current.status, "blocked");
  assert.match(current.blocker?.message ?? "", /no usable verdict/);
  assert.equal(current.pendingVerdict, undefined);

  // Retried: dispatched again, and this time the runner never reports.
  const [decision] = (await harness.store.listDecisions([project.id])).filter((entry) => entry.status === "open");
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "retry" });
  await harness.settle(project);
  assert.equal(runner.dispatches.length, 2);
  now += VERDICT_WINDOW_MS + 60_000;
  await harness.settle(project);
  current = await missionOf(harness, project, number);
  assert.equal(current.status, "blocked");
  assert.match(current.blocker?.message ?? "", /did not report the verdict/);
});

import assert from "node:assert/strict";
import test from "node:test";
import { FakeGitHub } from "./github/fake";
import { ANALYSIS_WORKFLOW, OVERFLOW_TITLE_SUFFIX, RUNNER_REF, RUNNER_WORKFLOW, runnerChoice, runnerFull, runnerLoad, type Runner } from "./github/runner";
import { runnerFromEnv, runnerLimitsFromEnv } from "./runtime";
import { createHarness, OWNER, simulationTeam, type Harness } from "./test-harness";

const env = (values: Record<string, string>) => values as NodeJS.ProcessEnv;
const WORKFLOWS = [RUNNER_WORKFLOW, ANALYSIS_WORKFLOW];

function runnerRepository(): FakeGitHub {
  const runner = new FakeGitHub({ owner: "acme", name: "kairen", defaultBranch: "main" });
  for (const workflow of WORKFLOWS) runner.setFile(`.github/workflows/${workflow}`, "on:\n  workflow_dispatch:\n");
  for (const secret of ["ANTHROPIC_API_KEY", "KAIREN_GITHUB_APP_ID", "KAIREN_GITHUB_APP_PRIVATE_KEY"]) runner.secrets.add(secret);
  return runner;
}

/** A run of the runner's, `minutesAgo` before now: developer by default, still in flight unless `status` says otherwise. */
function addRun(runner: FakeGitHub, options: { dispatchId: string; minutesAgo?: number; workflow?: string; status?: string; overflow?: boolean }) {
  const workflow = options.workflow ?? RUNNER_WORKFLOW;
  const kind = workflow === ANALYSIS_WORKFLOW ? "analysis" : "developer";
  return runner.addWorkflowRun({
    title: `Kairen ${kind} · acme/snapnotes · ${options.dispatchId}${options.overflow ? OVERFLOW_TITLE_SUFFIX : ""}`,
    path: `.github/workflows/${workflow}`,
    event: "workflow_dispatch",
    status: options.status ?? "in_progress",
    createdAt: new Date(Date.now() - (options.minutesAgo ?? 5) * 60_000).toISOString(),
  });
}

function limited(runner: FakeGitHub, limits: { maxRuns?: number; primaryRuns?: number }): Runner {
  return { config: { repository: runner.repository, workflow: RUNNER_WORKFLOW, ref: RUNNER_REF }, github: runner, limits: { workflows: WORKFLOWS, ...limits } };
}

async function claudeProject(harness: Harness) {
  return harness.createProject({}, simulationTeam({ developer: "claude-code" }));
}

// ----- configuration --------------------------------------------------------------------

test("the runner's limits come from KAIREN_RUNNER_MAX_RUNS and KAIREN_RUNNER_PRIMARY_RUNS, and a value that is not a whole number is left out", () => {
  const logged: string[] = [];
  const logger = { log: (_level: string, _event: string, fields: Record<string, unknown> = {}) => void logged.push(String(fields.message)) };
  assert.equal(runnerLimitsFromEnv(env({}), WORKFLOWS), undefined);
  assert.deepEqual(runnerLimitsFromEnv(env({ KAIREN_RUNNER_MAX_RUNS: "8" }), WORKFLOWS), { workflows: WORKFLOWS, maxRuns: 8 });
  assert.deepEqual(runnerLimitsFromEnv(env({ KAIREN_RUNNER_MAX_RUNS: " 8 ", KAIREN_RUNNER_PRIMARY_RUNS: "4" }), WORKFLOWS), { workflows: WORKFLOWS, maxRuns: 8, primaryRuns: 4 });
  assert.equal(runnerLimitsFromEnv(env({ KAIREN_RUNNER_MAX_RUNS: "0", KAIREN_RUNNER_PRIMARY_RUNS: "four" }), WORKFLOWS, logger as never), undefined);
  assert.deepEqual(runnerLimitsFromEnv(env({ KAIREN_RUNNER_MAX_RUNS: "1001", KAIREN_RUNNER_PRIMARY_RUNS: "2.5" }), WORKFLOWS, logger as never), undefined);
  assert.deepEqual(logged, [
    "KAIREN_RUNNER_MAX_RUNS '0' is not a whole number from 1 to 1000; hand-overs start however many runs are in flight",
    "KAIREN_RUNNER_PRIMARY_RUNS 'four' is not a whole number from 1 to 1000; every run goes to the primary runner",
    "KAIREN_RUNNER_MAX_RUNS '1001' is not a whole number from 1 to 1000; hand-overs start however many runs are in flight",
    "KAIREN_RUNNER_PRIMARY_RUNS '2.5' is not a whole number from 1 to 1000; every run goes to the primary runner",
  ]);
  // The runner's own configuration is unchanged by them.
  assert.deepEqual(runnerFromEnv(env({ KAIREN_RUNNER_REPOSITORY: "acme/kairen", KAIREN_RUNNER_MAX_RUNS: "8" })), {
    repository: { owner: "acme", name: "kairen", defaultBranch: "main" },
    workflow: RUNNER_WORKFLOW,
    ref: RUNNER_REF,
  });
});

// ----- counting the runs ----------------------------------------------------------------

test("the runs in flight are the developer's and the analysis's runs not completed, those on the overflow runner counted apart", async () => {
  const repo = runnerRepository();
  addRun(repo, { dispatchId: "m1-00000001" });
  addRun(repo, { dispatchId: "m2-00000002", status: "queued" });
  addRun(repo, { dispatchId: "m3-00000003", overflow: true });
  addRun(repo, { dispatchId: "a1-00000004", workflow: ANALYSIS_WORKFLOW });
  addRun(repo, { dispatchId: "m4-00000005", status: "completed" });
  // CI and the other workflows of the runner repository take none of these counts.
  repo.addWorkflowRun({ title: "CI", path: ".github/workflows/ci.yml", status: "in_progress", createdAt: new Date().toISOString() });
  // Past the window, a run left "in progress" is not looked for.
  addRun(repo, { dispatchId: "m5-00000006", minutesAgo: 7 * 60 });

  const runner = limited(repo, { maxRuns: 5, primaryRuns: 3 });
  const load = await runnerLoad(runner, Date.now());
  assert.deepEqual(load, { inFlight: 4, onPrimary: 3 });
  assert.equal(runnerFull(runner, load), undefined);
  assert.equal(runnerChoice(runner, load), "overflow");

  // A hand-over GitHub does not list yet counts, on the runner it was sent to, for two minutes.
  const recent = new Map([
    ["m6-00000007", { at: Date.now() - 30_000, overflow: false }],
    ["m7-00000008", { at: Date.now() - 3 * 60_000, overflow: false }],
    ["m1-00000001", { at: Date.now() - 30_000, overflow: false }],
  ]);
  const withRecent = await runnerLoad(runner, Date.now(), recent);
  assert.deepEqual(withRecent, { inFlight: 5, onPrimary: 4 });
  assert.equal(runnerFull(runner, withRecent), "Waiting for a free runner: 5 runs already in flight on acme/kairen (limit 5)");

  // Without a bound, nothing is full and every run goes to the primary runner.
  const unbounded = limited(repo, {});
  assert.equal(runnerFull(unbounded, withRecent), undefined);
  assert.equal(runnerChoice(unbounded, withRecent), undefined);
});

// ----- the global limit -------------------------------------------------------------------

test("past KAIREN_RUNNER_MAX_RUNS runs in flight, a mission waits in Kairen for a free runner, and starts once one is", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  // Two runs of other projects, one of them an analysis: the limit is the runner's, across projects.
  const first = addRun(runner, { dispatchId: "m7-0000000a" });
  addRun(runner, { dispatchId: "a3-0000000b", workflow: ANALYSIS_WORKFLOW });
  const harness = createHarness({ github, runner, runnerLimits: { maxRuns: 2 } });
  const project = await claudeProject(harness);
  const number = await harness.request(project, "Export notes as Markdown");

  const waiting = await harness.store.getMissionByNumber(project.id, number);
  assert.equal(waiting?.status, "in_progress");
  assert.equal(waiting?.waiting?.reason, "capacity");
  assert.equal(waiting?.waiting?.message, "Waiting for a free runner: 2 runs already in flight on acme/kairen (limit 2)");
  assert.equal(runner.dispatches.length, 0);
  // Nothing written on the issue for a run that did not start.
  assert.equal(github.comments.length, 0);

  first.status = "completed";
  await harness.settle(project);
  const started = await harness.store.getMissionByNumber(project.id, number);
  assert.equal(runner.dispatches.length, 1);
  assert.equal(started?.waiting?.message, "Waiting for Claude Code to open a pull request");
  assert.equal("runner" in runner.dispatches[0].inputs, false);
});

test("a failed count of the runs lets the hand-over start, as without a limit", async () => {
  const runner = runnerRepository();
  runner.actionsForbidden = true;
  const harness = createHarness({ github: new FakeGitHub(), runner, runnerLimits: { maxRuns: 1, primaryRuns: 1 } });
  const project = await claudeProject(harness);
  await harness.request(project, "Export notes as Markdown");
  assert.equal(runner.dispatches.length, 1);
  assert.equal("runner" in runner.dispatches[0].inputs, false);
});

// ----- the overflow runner ----------------------------------------------------------------

test("past KAIREN_RUNNER_PRIMARY_RUNS runs on the primary runner, a hand-over goes to the overflow runner and says so", async () => {
  const github = new FakeGitHub();
  const runner = runnerRepository();
  // An overflow run does not take the primary runner's place.
  addRun(runner, { dispatchId: "m8-0000000c", overflow: true });
  const harness = createHarness({ github, runner, runnerLimits: { primaryRuns: 1 } });
  const project = await claudeProject(harness);
  await harness.request(project, "Export notes as Markdown");
  assert.equal(runner.dispatches.length, 1);
  assert.equal("runner" in runner.dispatches[0].inputs, false, "the primary runner is free: no input, as for a workflow that predates it");

  // The first hand-over is not listed by GitHub yet, and still holds the primary runner.
  await harness.request(project, "Import notes from Markdown");
  assert.equal(runner.dispatches.length, 2);
  assert.equal(runner.dispatches[1].inputs.runner, "overflow");
  const activity = await harness.store.listActivity([project.id], {});
  assert.ok(activity.some((entry) => entry.actor === "developer" && /^Task handed to Claude Code \(Kairen runner\) on issue #\d+, on the overflow runner$/.test(entry.message)));
});

test("a deep analysis goes to the overflow runner too when the primary one is full", async () => {
  const runner = runnerRepository();
  addRun(runner, { dispatchId: "m9-0000000d" });
  const harness = createHarness({ github: new FakeGitHub(), runner, analysisUrl: "https://kairen.example/api/runner/analysis", runnerLimits: { primaryRuns: 1 } });
  const project = await harness.createProject();
  await harness.service.startExploration(OWNER, project.slug, "Could notes sync offline?");
  await harness.service.answerExploration(OWNER, project.slug, 1);
  await harness.service.launchExplorationAnalysis(OWNER, project.slug, 1, { question: "Should notes sync offline first?", angles: ["Map the sync engine"] });
  const dispatch = runner.dispatches.at(-1)!;
  assert.equal(dispatch.workflow, ANALYSIS_WORKFLOW);
  assert.equal(dispatch.inputs.runner, "overflow");
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  ANALYSIS_REPORT_FILE,
  ANALYSIS_REPORT_MIN_CHARS,
  ANALYSIS_REPORT_SECTIONS,
  ANALYSIS_WINDOW_MS,
  AnalysisError,
  analysisBrief,
  analysisEstimate,
  diagnosisProposal,
  invalidReportReason,
  isAnalysisRun,
  missingReportSections,
  parseAnalysisReport,
  reportUnblockPlanJson,
} from "./analyses";
import type { AnalysisExtension } from "@/extensions/host";
import type { AgentProvider } from "./agents/contracts";
import { createSimulationProvider } from "./agents/simulation";
import { blockerDossier } from "./blocker-dossier";
import type { Decision, Exploration, Mission, Project } from "./domain/types";
import { makeMission } from "./testing";
import { UNBLOCK_PLAN_FIELDS } from "./unblock-plan";
import { FakeGitHub } from "./github/fake";
import { ANALYSIS_WORKFLOW } from "./github/runner";
import { ValidationError } from "./service";
import { createHarness, OWNER, type Harness } from "./test-harness";
import { BUILT_IN_PRICES } from "./usage";

const ANALYSIS_URL = "https://kairen.example/api/runner/analysis";
const PROGRESS_URL = "https://kairen.example/api/runner/progress";
const RUN_URL = "https://github.com/acme/kairen/actions/runs/4242";

/** A report with every section analysisBrief asks for, long enough to be one. */
const VALID_REPORT = ANALYSIS_REPORT_SECTIONS.map((section, index) => `## ${index + 1}. ${section.name}\nKeep the server as the source of truth (\`src/sync.ts\`), because ${"the sync engine reads it first and the store follows.".repeat(3)}`).join("\n\n");

/** Kairen's own repository as the runner, with its analysis workflow on main and its secrets. */
function runnerRepository(options: { workflow?: boolean } = {}): FakeGitHub {
  const runner = new FakeGitHub({ owner: "acme", name: "kairen", defaultBranch: "main" });
  if (options.workflow !== false) runner.setFile(`.github/workflows/${ANALYSIS_WORKFLOW}`, "name: Kairen analysis\non:\n  workflow_dispatch:\n");
  for (const secret of ["ANTHROPIC_API_KEY", "KAIREN_GITHUB_APP_ID", "KAIREN_GITHUB_APP_PRIVATE_KEY"]) runner.secrets.add(secret);
  return runner;
}

/** The Explorer, proposing an analysis whenever it may. */
function proposingExplorer(): AgentProvider {
  return {
    ...createSimulationProvider(),
    async explore(_context, input) {
      return {
        answer: "It touches the sync engine and the store.",
        files: [],
        ...(input.canAnalyze ? { analysis: { question: "Should notes sync offline first?", angles: ["- Map the sync engine", "Compare CRDTs with last-write-wins", ""] } } : {}),
      };
    },
  };
}

interface Setup {
  harness: Harness;
  runner: FakeGitHub;
  project: Project;
  clock: { now: Date };
}

async function setup(options: { runner?: FakeGitHub; analysisUrl?: string | null; explorer?: AgentProvider } = {}): Promise<Setup> {
  const clock = { now: new Date("2026-09-29T10:00:00.000Z") };
  const runner = options.runner ?? runnerRepository();
  const harness = createHarness({
    github: new FakeGitHub(),
    runner,
    progressUrl: PROGRESS_URL,
    analysisUrl: options.analysisUrl === null ? undefined : (options.analysisUrl ?? ANALYSIS_URL),
    now: () => clock.now,
    providers: { simulation: options.explorer ?? proposingExplorer() },
  });
  const project = await harness.createProject();
  await harness.service.startExploration(OWNER, project.slug, "Could notes sync offline?");
  await harness.service.answerExploration(OWNER, project.slug, 1);
  return { harness, runner, project, clock };
}

async function exploration(harness: Harness, project: Project): Promise<Exploration> {
  return (await harness.service.exploration(OWNER, project.slug, 1)).exploration;
}

async function launch(s: Setup, request: Partial<Parameters<Harness["service"]["launchExplorationAnalysis"]>[3]> = {}) {
  await s.harness.service.launchExplorationAnalysis(OWNER, s.project.slug, 1, { question: "Should notes sync offline first?", angles: ["Map the sync engine"], ...request });
  const dispatch = s.runner.dispatches.at(-1)!;
  return { dispatch, token: dispatch.inputs.progress_token, explorationId: dispatch.inputs.exploration_id, dispatchId: dispatch.inputs.dispatch_id };
}

// ----- the proposal ---------------------------------------------------------------

test("the Explorer proposes a deep analysis only where one can run, and the human declines or launches it", async () => {
  const s = await setup();
  const [, answer] = (await exploration(s.harness, s.project)).messages;
  assert.deepEqual(answer.proposal, { question: "Should notes sync offline first?", angles: ["Map the sync engine", "Compare CRDTs with last-write-wins"] });

  const declined = await s.harness.service.declineExplorationAnalysis(OWNER, s.project.slug, 1, answer.id);
  assert.equal(declined.exploration.messages[1].proposal?.outcome, "declined");
  await assert.rejects(s.harness.service.declineExplorationAnalysis(OWNER, s.project.slug, 1, declined.exploration.messages[0].id), ValidationError);

  // Without the runner's analysis address, the Explorer is never asked for one.
  const none = await setup({ analysisUrl: null });
  const [, plain] = (await exploration(none.harness, none.project)).messages;
  assert.equal(plain.proposal, undefined);
  const view = await none.harness.service.exploration(OWNER, none.project.slug, 1);
  assert.deepEqual(view.analysis, { canLaunch: false, label: "Deep analysis" });
});

// ----- the launch -----------------------------------------------------------------

test("launching an analysis holds it on the exploration, then starts the runner's analysis workflow with the ceilings the human agreed to", async () => {
  const s = await setup();
  const view = await s.harness.service.exploration(OWNER, s.project.slug, 1);
  assert.equal(view.analysis.canLaunch, true);
  assert.equal(view.analysis.model, "claude-sonnet-5-5", "Kairen's default for Claude Code, the Developer being simulated");
  const proposal = view.exploration.messages[1].id;

  const { dispatch, token } = await launch(s, { model: "claude-opus-5-5", maxBudgetUsd: 30, proposal, angles: ["Map the sync engine", "  ", "- Compare CRDTs"] });
  assert.equal(dispatch.workflow, ANALYSIS_WORKFLOW);
  assert.equal(dispatch.ref, "main");
  assert.match(dispatch.inputs.dispatch_id, /^a1-[0-9a-f]{8}$/);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const current = await exploration(s.harness, s.project);
  assert.deepEqual(dispatch.inputs, {
    dispatch_id: dispatch.inputs.dispatch_id,
    repository: "acme/snapnotes",
    base: "main",
    exploration_id: current.id,
    analysis_url: ANALYSIS_URL,
    model: "claude-opus-5-5",
    progress_url: PROGRESS_URL,
    progress_token: token,
    billing: "auto",
    max_turns: "120",
    max_budget: "30",
  });

  const analysis = current.analysis!;
  assert.deepEqual(
    { status: analysis.status, question: analysis.question, angles: analysis.angles, model: analysis.model, maxBudgetUsd: analysis.maxBudgetUsd, maxTurns: analysis.maxTurns, requestedBy: analysis.requestedBy },
    { status: "running", question: "Should notes sync offline first?", angles: ["Map the sync engine", "Compare CRDTs"], model: "claude-opus-5-5", maxBudgetUsd: 30, maxTurns: 120, requestedBy: OWNER },
  );
  assert.notEqual(analysis.tokenHash, token, "only the token's hash is kept");
  assert.equal(current.messages[1].proposal?.outcome, "launched");
  const [run] = (await s.harness.store.listRuns(s.project.id)).filter((item) => item.id === analysis.id);
  assert.deepEqual([run.role, run.agentId, run.status, run.explorationId, run.model], ["explorer", "claude-code", "dispatched", current.id, "claude-opus-5-5"]);
  assert.ok(isAnalysisRun(run));

  // One at a time: a second launch is refused while the first runs, and the view offers none.
  await assert.rejects(launch(s), (error: Error) => error instanceof ValidationError && /already running/.test(error.message));
  assert.equal(s.runner.dispatches.length, 1);
  const running = await s.harness.service.exploration(OWNER, s.project.slug, 1);
  assert.equal(running.analysis.canLaunch, false);
});

test("an analysis is refused before anything is written when it cannot run, and a runner that refuses to start it leaves nothing waiting", async () => {
  // No analysis runner in this deployment.
  const off = await setup({ analysisUrl: null });
  await assert.rejects(launch(off), /which this deployment does not have/);

  // The runner repository lacks the analysis workflow: readiness says what to merge.
  const bare = await setup({ runner: runnerRepository({ workflow: false }) });
  await assert.rejects(launch(bare), /has no \.github\/workflows\/kairen-analysis\.yml on main, which runs deep analyses/);
  assert.equal((await exploration(bare.harness, bare.project)).analysis, undefined);

  // Bad input.
  const s = await setup();
  await assert.rejects(launch(s, { question: "  " }), /Say what the analysis should find out/);
  await assert.rejects(launch(s, { maxBudgetUsd: 500 }), /Set a ceiling from \$1 to \$200/);
  await assert.rejects(launch(s, { model: "claude opus; rm -rf" }), /not a model id/);
  assert.equal(s.runner.dispatches.length, 0);

  // GitHub refuses the dispatch: the analysis failed, the proposal can be launched again.
  const proposal = (await exploration(s.harness, s.project)).messages[1].id;
  s.runner.dispatchForbidden = true;
  await assert.rejects(launch(s, { proposal }), /Kairen could not start the analysis: Kairen may not start workflows/);
  const after = await exploration(s.harness, s.project);
  assert.equal(after.analysis?.status, "failed");
  assert.equal(after.messages[1].proposal?.outcome, undefined);
  assert.equal(after.messages.length, 2, "nothing said in the conversation: the human saw the error");
  const [run] = (await s.harness.store.listRuns(s.project.id)).filter((item) => item.id === after.analysis!.id);
  assert.equal(run.status, "failed");
  s.runner.dispatchForbidden = false;
  await launch(s, { proposal });
  assert.equal((await exploration(s.harness, s.project)).analysis?.status, "running");

  // Not on an exploration set aside.
  const archived = await setup();
  await archived.harness.service.archiveExploration(OWNER, archived.project.slug, 1);
  await assert.rejects(launch(archived), /is archived; reopen it/);
});

// ----- the runner's side ----------------------------------------------------------

test("the runner fetches the task with the dispatch's token: the question, what to cover, the conversation and the report to write", async () => {
  const s = await setup();
  const { token, explorationId, dispatchId } = await launch(s, { angles: ["Map the sync engine", "Compare CRDTs"] });
  const task = await s.harness.service.runnerAnalysisTask(token, explorationId, dispatchId);
  assert.equal(task.outcome, "ok");
  const brief = task.outcome === "ok" ? task.brief : "";
  assert.match(brief, /^# Deep analysis for Exploration #1: /);
  assert.match(brief, /Project: Snapnotes \(acme\/snapnotes\)\.\n\nSnapnotes turns screenshots into searchable notes\./);
  assert.match(brief, /## The question\nShould notes sync offline first\?/);
  assert.match(brief, /## What to cover\n- Map the sync engine\n- Compare CRDTs/);
  assert.match(brief, /### The human\nCould notes sync offline\?\n\n### The Explorer\nIt touches the sync engine/);
  assert.match(brief, /\*\*Recommendation\*\*[\s\S]*\*\*Next check\*\*/);

  assert.deepEqual(await s.harness.service.runnerAnalysisTask("x".repeat(43), explorationId, dispatchId), { outcome: "unauthorized" });
  assert.deepEqual(await s.harness.service.runnerAnalysisTask(token, explorationId, "a1-00000000"), { outcome: "gone" });
  assert.deepEqual(await s.harness.service.runnerAnalysisTask(token, "no-such-exploration", dispatchId), { outcome: "gone" });
  assert.deepEqual(await s.harness.service.runnerAnalysisTask(token, "../x", dispatchId), { outcome: "invalid" });
});

test("Claude Code's progress on an analysis is kept as the exploration's, and the exploration shows it while it runs", async () => {
  const s = await setup();
  const { token, explorationId, dispatchId } = await launch(s);
  const batch = { exploration_id: explorationId, dispatch_id: dispatchId, from: 0, to: 2, events: [{ l: 0, t: "init", model: "claude-opus-5-5" }, { l: 1, t: "tool", id: "t1", name: "Agent", input: { description: "Map the sync engine" } }] };
  assert.equal(await s.harness.service.recordRunnerProgress(token, batch), "accepted");
  assert.equal(await s.harness.service.recordRunnerProgress("y".repeat(43), batch), "unauthorized");
  assert.equal(await s.harness.service.recordRunnerProgress(token, { ...batch, dispatch_id: "a1-00000000" }), "gone");
  assert.equal(await s.harness.service.recordRunnerProgress(token, { ...batch, mission_id: "m1" }), "invalid", "one owner per batch");

  const view = await s.harness.service.exploration(OWNER, s.project.slug, 1);
  assert.equal(view.analysis.progress?.explorationId, explorationId);
  assert.deepEqual(view.analysis.progress?.recent.map((action) => action.text), ["Delegating: Map the sync engine"]);
  assert.equal(view.analysis.progress?.model, "claude-opus-5-5");
});

test("the report lands in the conversation once, with what it cost on the analysis's run, and later analyses are estimated from it", async () => {
  const s = await setup();
  const { token, explorationId, dispatchId } = await launch(s);
  const report = VALID_REPORT;
  const body = { exploration_id: explorationId, dispatch_id: dispatchId, outcome: "succeeded", report, run_url: RUN_URL, usage: { costUsd: 4.2, model: "claude-sonnet-5", inputTokens: 1000, outputTokens: 500, cacheReadTokens: 90_000, cacheWriteTokens: 0, billing: "api" } };
  assert.equal(await s.harness.service.recordAnalysisReport("z".repeat(43), body), "unauthorized");
  assert.equal(await s.harness.service.recordAnalysisReport(token, { ...body, outcome: "maybe" }), "invalid");
  assert.equal(await s.harness.service.recordAnalysisReport(token, body), "accepted");
  assert.equal(await s.harness.service.recordAnalysisReport(token, body), "gone", "once only");

  const current = await exploration(s.harness, s.project);
  const last = current.messages.at(-1)!;
  assert.deepEqual([last.author, last.content], ["explorer", report]);
  assert.deepEqual(last.analysis, { id: current.analysis!.id, question: "Should notes sync offline first?", costUsd: 4.2, runUrl: RUN_URL });
  assert.deepEqual([current.analysis?.status, current.analysis?.runUrl], ["succeeded", RUN_URL]);
  const [run] = (await s.harness.store.listRuns(s.project.id)).filter((item) => item.id === current.analysis!.id);
  assert.deepEqual([run.status, run.usage?.costUsd, run.usage?.cacheReadTokens, run.externalUrl], ["succeeded", 4.2, 90_000, RUN_URL]);
  const activity = await s.harness.store.listActivity([s.project.id]);
  assert.ok(activity.some((entry) => entry.message === "Deep analysis reported in Exploration #1"));

  // The next launch's estimate is what the project's analyses cost.
  const view = await s.harness.service.exploration(OWNER, s.project.slug, 1);
  assert.deepEqual(view.analysis.estimate, { past: { medianUsd: 4.2, count: 1 } });
  // The conversation goes on: the next question is answered after the report.
  await s.harness.service.askExploration(OWNER, s.project.slug, 1, "So, CRDTs or not?");
  const answered = (await s.harness.service.answerExploration(OWNER, s.project.slug, 1)).exploration;
  assert.deepEqual(answered.messages.slice(-2).map((message) => message.author), ["human", "explorer"]);
});

test("a report that arrives while a question waits for its answer comes before it, and the question is still answered", async () => {
  const s = await setup();
  const { token, explorationId, dispatchId } = await launch(s);
  await s.harness.service.askExploration(OWNER, s.project.slug, 1, "Meanwhile, what about the web app?");
  assert.equal(await s.harness.service.recordAnalysisReport(token, { exploration_id: explorationId, dispatch_id: dispatchId, outcome: "failed", reason: "Claude Code failed (exit 1): API Error: 500" }), "accepted");
  const waiting = await exploration(s.harness, s.project);
  assert.deepEqual(waiting.messages.map((message) => [message.author, Boolean(message.analysis)]), [["human", false], ["explorer", false], ["explorer", true], ["human", false]]);
  assert.equal(waiting.messages[2].content, "The deep analysis could not finish: Claude Code failed (exit 1): API Error: 500");
  assert.deepEqual([waiting.analysis?.status, waiting.analysis?.failure], ["failed", "Claude Code failed (exit 1): API Error: 500"]);
  assert.ok(s.harness.orchestrator.explorations.awaitsAnswer(waiting));
  const answered = (await s.harness.service.answerExploration(OWNER, s.project.slug, 1)).exploration;
  assert.equal(answered.messages.at(-1)?.author, "explorer");
  assert.equal(answered.messages.length, 5);
});

test("an analysis that never reports is failed once any run would have ended, and says so in the conversation", async () => {
  const s = await setup();
  const { token, explorationId, dispatchId } = await launch(s);
  s.clock.now = new Date(s.clock.now.getTime() + ANALYSIS_WINDOW_MS - 60_000);
  assert.equal((await exploration(s.harness, s.project)).analysis?.status, "running");
  s.clock.now = new Date(s.clock.now.getTime() + 2 * 60_000);
  const settled = await exploration(s.harness, s.project);
  assert.equal(settled.analysis?.status, "failed");
  assert.match(settled.messages.at(-1)!.content, /^The deep analysis could not finish: Kairen's runner never reported back/);
  // The runner, late, is told to stop.
  assert.equal(await s.harness.service.recordAnalysisReport(token, { exploration_id: explorationId, dispatch_id: dispatchId, outcome: "succeeded", report: "Late." }), "gone");
  assert.deepEqual(await s.harness.service.runnerAnalysisTask(token, explorationId, dispatchId), { outcome: "gone" });
  // And a new one can be launched.
  assert.equal((await s.harness.service.exploration(OWNER, s.project.slug, 1)).analysis.canLaunch, true);
});

test("an analysis whose run ended without its report reaching Kairen is failed soon after, with the run's page", async () => {
  const s = await setup();
  const { dispatchId } = await launch(s);
  const at = (seconds: number) => new Date(Date.parse("2026-09-29T10:00:00.000Z") + seconds * 1000).toISOString();
  const path = `.github/workflows/${ANALYSIS_WORKFLOW}`;
  // Another analysis's run, ended: not this one's.
  s.runner.addWorkflowRun({ id: 4241, title: "Kairen analysis · acme/snapnotes · a1-0badcafe", path, status: "completed", conclusion: "failure", createdAt: at(5), updatedAt: at(20) });
  const run = s.runner.addWorkflowRun({ id: 4242, title: `Kairen analysis · acme/snapnotes · ${dispatchId}`, path, createdAt: at(5) });

  s.clock.now = new Date(at(30));
  assert.equal((await exploration(s.harness, s.project)).analysis?.status, "running");

  // Ended a moment ago: a report on its way may still land.
  Object.assign(run, { status: "completed", conclusion: "failure", updatedAt: at(60) });
  s.clock.now = new Date(at(90));
  assert.equal((await exploration(s.harness, s.project)).analysis?.status, "running");

  s.clock.now = new Date(at(240));
  const settled = await exploration(s.harness, s.project);
  assert.equal(settled.analysis?.status, "failed");
  assert.equal(settled.analysis?.runUrl, run.url);
  assert.match(settled.analysis?.failure ?? "", /^Kairen's runner ended its run \(failure\) and its report never reached Kairen/);
  assert.equal(settled.messages.at(-1)?.analysis?.runUrl, run.url);
  assert.equal((await s.harness.service.exploration(OWNER, s.project.slug, 1)).analysis.canLaunch, true);
});

test("Kairen asks GitHub about a running analysis's run at most once a minute, and one it cannot see keeps waiting", async () => {
  const s = await setup();
  const { dispatchId } = await launch(s);
  const run = s.runner.addWorkflowRun({ id: 4242, title: `Kairen analysis · acme/snapnotes · ${dispatchId}`, path: `.github/workflows/${ANALYSIS_WORKFLOW}`, createdAt: s.clock.now.toISOString() });
  let listed = 0;
  const list = s.runner.listWorkflowRuns.bind(s.runner);
  s.runner.listWorkflowRuns = (...args) => ((listed += 1), list(...args));
  const view = async (seconds: number) => {
    s.clock.now = new Date(Date.parse("2026-09-29T10:00:00.000Z") + seconds * 1000);
    return (await exploration(s.harness, s.project)).analysis?.status;
  };
  await view(10);
  await view(20);
  await view(69);
  assert.equal(listed, 1);
  await view(71);
  assert.equal(listed, 2);

  Object.assign(run, { status: "completed", conclusion: "success", updatedAt: new Date(Date.parse("2026-09-29T10:00:00.000Z") + 80_000).toISOString() });
  s.runner.actionsForbidden = true;
  assert.equal(await view(600), "running");
});

// ----- the pure parts -------------------------------------------------------------

test("the runner's report is checked and clipped: ids, outcome, a report or a reason, a run URL on GitHub only", () => {
  const base = { exploration_id: "e1", dispatch_id: "a1-0badcafe" };
  assert.deepEqual(parseAnalysisReport({ ...base, outcome: "succeeded", report: `  ${VALID_REPORT.replace(/\n/g, "\r\n")}\r\n`, run_url: RUN_URL, usage: { costUsd: 1 } }), {
    explorationId: "e1",
    dispatchId: "a1-0badcafe",
    outcome: "succeeded",
    report: VALID_REPORT,
    runUrl: RUN_URL,
    usage: { costUsd: 1 },
  });
  assert.deepEqual(parseAnalysisReport({ ...base, outcome: "failed", run_url: "https://evil.example/x" }), { explorationId: "e1", dispatchId: "a1-0badcafe", outcome: "failed", reason: "The runner gave no reason." });
  assert.equal(parseAnalysisReport({ ...base, outcome: "succeeded", report: `${VALID_REPORT}\n${"x".repeat(70_000)}` }).report?.length, 60_000);
  for (const bad of [null, [], { ...base }, { ...base, outcome: "succeeded", report: " " }, { ...base, dispatch_id: "short", outcome: "failed" }, { exploration_id: "a b", dispatch_id: "a1-0badcafe", outcome: "failed" }]) {
    assert.throws(() => parseAnalysisReport(bad), AnalysisError, JSON.stringify(bad));
  }
});

test("a report is valid with every requested section, trailing text included; a one-liner, a report without sections and a short one fail with a reason", () => {
  const base = { exploration_id: "e1", dispatch_id: "a1-0badcafe", outcome: "succeeded" };
  const trailing = parseAnalysisReport({ ...base, report: `${VALID_REPORT}\n\nMerci pour la minuterie de veille.` });
  assert.equal(trailing.outcome, "succeeded");
  assert.ok(trailing.report?.endsWith("Merci pour la minuterie de veille."));
  assert.equal(parseAnalysisReport({ ...base, report: VALID_REPORT.toLowerCase().replace(/^#+ \d+\. /gm, "**") }).outcome, "succeeded", "any marks and case");

  // The one-liner a late timer notification left in Exploration #39.
  const oneLiner = parseAnalysisReport({ ...base, report: "Merci, la minuterie de veille s'est déclenchée : rien à ajouter." });
  assert.deepEqual([oneLiner.outcome, oneLiner.report], ["failed", undefined]);
  assert.match(oneLiner.reason ?? "", /too short/);

  const noSections = parseAnalysisReport({ ...base, report: `${"A long text about sync without any of the headings. ".repeat(40)}` });
  assert.equal(noSections.outcome, "failed");
  assert.match(noSections.reason ?? "", /lacks the requested sections: Recommendation, Why,/);

  const oneMissing = parseAnalysisReport({ ...base, report: VALID_REPORT.replace(/Next check/g, "Afterwards") });
  assert.match(oneMissing.reason ?? "", /^The report lacks the requested sections: Next check\.$/);

  const short = parseAnalysisReport({ ...base, report: ANALYSIS_REPORT_SECTIONS.map((section) => `## ${section.name}\nok`).join("\n") });
  assert.ok((short.reason ?? "").includes(`at least ${ANALYSIS_REPORT_MIN_CHARS}`), short.reason);
});

test("the task asks for the report in the fixed file, under the sections validation checks", () => {
  const brief = analysisBrief({ name: "Snapnotes", brief: "", repository: undefined }, { number: 3, title: "" }, { question: "Why?", angles: [] }, []);
  assert.ok(brief.includes(`to the file ${ANALYSIS_REPORT_FILE}`));
  for (const section of ANALYSIS_REPORT_SECTIONS) assert.ok(brief.includes(`**${section.name}**`), section.name);
});

test("an invalid report fails the analysis with its reason and adds no analysis message to the conversation", async () => {
  const s = await setup();
  const { token, explorationId, dispatchId } = await launch(s);
  const before = (await exploration(s.harness, s.project)).messages.length;
  const outcome = await s.harness.service.recordAnalysisReport(token, { exploration_id: explorationId, dispatch_id: dispatchId, outcome: "succeeded", report: "Merci pour la minuterie de veille.", run_url: RUN_URL });
  assert.equal(outcome, "accepted");
  const current = await exploration(s.harness, s.project);
  assert.equal(current.analysis?.status, "failed");
  assert.match(current.analysis?.failure ?? "", /too short/);
  const added = current.messages.slice(before);
  assert.ok(added.every((message) => message.analysis?.failed === true), "only the failure notice");
  assert.ok(!current.messages.some((message) => message.content.includes("minuterie")));
});

test("an analysis's estimate is the median of the project's earlier ones, else a range from the model's price", () => {
  const run = (costUsd?: number, agentId = "claude-code") => ({ role: "explorer" as const, agentId, usage: costUsd === undefined ? undefined : { calls: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, unpricedCalls: 0 } });
  assert.deepEqual(analysisEstimate([run(2), run(9), run(4), run(100, "claude"), run()], "claude-opus-5-5", BUILT_IN_PRICES), { past: { medianUsd: 4, count: 3 } });
  assert.deepEqual(analysisEstimate([run(2), run(3)], "claude-opus-5-5", BUILT_IN_PRICES), { past: { medianUsd: 2.5, count: 2 } });
  const { range } = analysisEstimate([], "claude-opus-5-5", BUILT_IN_PRICES);
  assert.ok(range && range.lowUsd > 0 && range.highUsd === Math.round(range.lowUsd * 4 * 100) / 100, JSON.stringify(range));
  assert.deepEqual(analysisEstimate([], "claude-fable-5-1", BUILT_IN_PRICES), {}, "no price, no range");
});

test("the task keeps the conversation's most recent part, in order, and says when its beginning is left out", () => {
  const conversation = Array.from({ length: 12 }, (_, index) => ({ author: index % 2 ? ("explorer" as const) : ("human" as const), content: `${index}:${"w".repeat(5_000)}` }));
  const brief = analysisBrief({ name: "Snapnotes", brief: "", repository: undefined }, { number: 3, title: "" }, { question: "Why?", angles: [] }, conversation);
  assert.match(brief, /^# Deep analysis for Exploration #3\n\nProject: Snapnotes\.\n\n## The question\nWhy\?\n\n## The conversation it comes from\n\(its earlier part is left out\)/);
  assert.doesNotMatch(brief, /## What to cover/);
  const kept = [...brief.matchAll(/### The (?:human|Explorer)\n(\d+):/g)].map((match) => Number(match[1]));
  assert.ok(kept.length >= 5 && kept.length < 12, String(kept));
  assert.deepEqual(kept, kept.slice().sort((a, b) => a - b));
  assert.equal(kept.at(-1), 11);
});

// ----- a diagnosis's analysis (flag unblock-plan) ------------------------------------

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const FLAG = "FEATURE_FLAG_UNBLOCK_PLAN";
const T = "2026-09-29T09:00:00.000Z";
const PLAN = { rootCause: "The guard checks the wrong list.", evidence: ["src/sync.ts:4 reads plan.missions"], confidence: "high", action: "another_round", rationale: "One targeted fix closes the finding.", instructions: "Check the release list.", questions: [] };
const DIAGNOSIS_REPORT = `${VALID_REPORT}\n\n## 8. Unblock action\n\`\`\`json\n${JSON.stringify(PLAN, null, 2)}\n\`\`\`\n`;

function blockedMission(overrides: Partial<Mission> = {}): Mission {
  return {
    ...makeMission(1, { status: "blocked", id: "m-blocked" }),
    blocker: { kind: "decision", message: "Correction limit reached", since: T, resumeStatus: "review", decisionId: "d1" },
    pullRequest: { number: 543, url: "https://github.com/acme/snapnotes/pull/543", branch: "kairen/m1", title: "Fit notes", headSha: HEAD, state: "open", draft: false, mergeable: true, behind: false, checks: "failing", files: [] },
    correctionHistory: [{ findings: ["Notes are rewritten for ordinary releases"] }, { findings: ["Notes are rewritten for ordinary releases", "The guard reads plan.missions"] }],
    spec: { summary: "Fit notes", acceptanceCriteria: ["Ordinary releases keep their notes"], impactedAreas: ["src/lib/release/", "src/app/releases"], designRequired: false, strategy: "Guard the fitting", outOfScope: [] },
    ...overrides,
  };
}

const DECISION: Decision = {
  id: "d1",
  projectId: "project-1",
  missionId: "m-blocked",
  kind: "correction_limit",
  question: "What now?",
  options: [
    { id: "retry", label: "Give the developer another round" },
    { id: "cancel", label: "Cancel the mission" },
  ],
  allowFreeText: false,
  status: "open",
  createdAt: T,
};

test("diagnosisProposal asks why the mission is blocked at its PR head, from the last finding, the disputed reply, the failing check, the diff against impactedAreas and the rounds", () => {
  const mission = blockedMission();
  const dossier = blockerDossier({
    mission,
    decision: DECISION,
    failedChecks: [{ name: "verify", conclusion: "failure", summary: "release-notes.test.ts: expected 2 notes, got 3" }],
    pullRequest: {
      number: 543,
      body: "## Summary\nFit notes.\n\n## Correction round 2\nI disagree: the guard already skips ordinary releases.\n",
      files: [
        { filename: "src/lib/release/notes.ts", status: "modified", additions: 3, deletions: 1 },
        { filename: "src/lib/store.ts", status: "modified", additions: 1, deletions: 0 },
      ],
    },
  });
  const proposal = diagnosisProposal(mission, dossier);
  assert.deepEqual(proposal, {
    question: `Mission #1 est bloquée (correction_limit) sur PR #543 à ${HEAD}. Pourquoi, quelle cause racine, quel plus petit pas débloque ?`,
    angles: [
      "Dernier constat de revue non résolu : « The guard reads plan.missions ». Est-il réellement corrigé à la tête de la PR ?",
      "Réponse contestée du développeur (round 2) : « I disagree: the guard already skips ordinary releases. ». Le code lui donne-t-il raison ?",
      "Check CI en échec : verify (failure), « release-notes.test.ts: expected 2 notes, got 3 ». Quelle ligne du diff le casse ?",
      "impactedAreas face aux fichiers du diff : 2 fichier(s), 1 hors des zones prévues (src/lib/store.ts), 1 zone(s) non touchée(s) (src/app/releases).",
      "Convergence des rounds : 2 round(s) de correction, 2 constat(s) au dernier, dont 1 déjà au round précédent. La boucle converge-t-elle, ou tourne-t-elle sur le même point ?",
    ],
  });
  // Pure: the same input gives the same proposal.
  assert.deepEqual(diagnosisProposal(mission, dossier), proposal);

  // Only the angles the dossier holds; none without a pull request to analyse.
  const bare = blockedMission({ correctionHistory: undefined, spec: undefined });
  assert.deepEqual(diagnosisProposal(bare, blockerDossier({ mission: bare, decision: DECISION }))?.angles, []);
  const noPr = blockedMission({ pullRequest: undefined });
  assert.equal(diagnosisProposal(noPr, blockerDossier({ mission: noPr, decision: DECISION })), undefined);
});

test("a diagnosis's report needs the 'Unblock action' section, other reports validate as before, and its JSON is read from the section", () => {
  assert.equal(invalidReportReason(VALID_REPORT), undefined, "seven sections, as before");
  assert.deepEqual(missingReportSections(VALID_REPORT), []);
  assert.deepEqual(missingReportSections(VALID_REPORT, { diagnosis: true }), ["Unblock action"]);
  assert.match(invalidReportReason(VALID_REPORT, { diagnosis: true }) ?? "", /^The report lacks the requested sections: Unblock action\.$/);
  assert.equal(invalidReportReason(DIAGNOSIS_REPORT, { diagnosis: true }), undefined);
  assert.equal(parseAnalysisReport({ exploration_id: "e1", dispatch_id: "a1-0badcafe", outcome: "succeeded", report: VALID_REPORT }).outcome, "succeeded");

  assert.deepEqual(reportUnblockPlanJson(DIAGNOSIS_REPORT), PLAN);
  assert.deepEqual(reportUnblockPlanJson(`${VALID_REPORT}\n\n**Unblock action**\nThe plan: ${JSON.stringify(PLAN)}\n`), PLAN, "unfenced");
  assert.equal(reportUnblockPlanJson(`${VALID_REPORT}\n\n## Unblock action\n\`\`\`json\n{ "action": another_round }\n\`\`\`\n`), undefined, "invalid JSON");
  assert.equal(reportUnblockPlanJson(VALID_REPORT), undefined, "no section");

  // The task asks for the eighth section only for a diagnosis.
  const project = { name: "Snapnotes", brief: "", repository: undefined };
  const plain = analysisBrief(project, { number: 3, title: "" }, { question: "Why?", angles: [] }, []);
  assert.ok(!plain.includes("Unblock action"));
  assert.equal(plain, analysisBrief(project, { number: 3, title: "" }, { question: "Why?", angles: [], diagnosis: undefined }, []));
  const diagnosis = analysisBrief(project, { number: 3, title: "" }, { question: "Why?", angles: [], diagnosis: { pullRequest: { number: 543, headSha: HEAD } } }, []);
  assert.match(diagnosis, /8\. \*\*Unblock action\*\*: the unblock plan, as one fenced ```json block/);
  for (const field of UNBLOCK_PLAN_FIELDS) assert.ok(diagnosis.includes(field), field);
});

async function withFlag<R>(value: string | undefined, run: () => Promise<R>): Promise<R> {
  const previous = process.env[FLAG];
  if (value === undefined) delete process.env[FLAG];
  else process.env[FLAG] = value;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env[FLAG];
    else process.env[FLAG] = previous;
  }
}

/** A diagnosis exploration on a mission blocked at PR #543, answered once by an Explorer that proposes nothing. */
async function diagnosisSetup(): Promise<Setup> {
  const clock = { now: new Date("2026-09-29T10:00:00.000Z") };
  const runner = runnerRepository();
  const explorer: AgentProvider = { ...createSimulationProvider(), explore: async () => ({ answer: "The guard reads the wrong list.", files: [] }) };
  const harness = createHarness({ github: new FakeGitHub(), runner, progressUrl: PROGRESS_URL, analysisUrl: ANALYSIS_URL, now: () => clock.now, providers: { simulation: explorer } });
  const project = await harness.createProject();
  await harness.store.createMission(blockedMission({ projectId: project.id }));
  await harness.store.saveDecision({ ...DECISION, projectId: project.id });
  const { exploration: started } = await harness.service.diagnoseBlocker(OWNER, project.slug, "d1");
  await harness.service.answerExploration(OWNER, project.slug, started.number);
  return { harness, runner, project, clock };
}

test("flag on: a diagnosis's first answer offers the analysis on the PR head, launched only by the owner, with the pull request and its head", async () => {
  await withFlag("true", async () => {
    const s = await diagnosisSetup();
    const view = await s.harness.service.exploration(OWNER, s.project.slug, 1);
    const answer = view.exploration.messages[1];
    assert.equal(answer.author, "explorer");
    assert.equal(answer.proposal?.question, `Mission #1 est bloquée (correction_limit) sur PR #543 à ${HEAD}. Pourquoi, quelle cause racine, quel plus petit pas débloque ?`);
    assert.equal(answer.proposal?.outcome, undefined);
    // Offered, never started: the launch form shows the ceiling and the estimate.
    assert.equal(s.runner.dispatches.length, 0);
    assert.equal(view.analysis.canLaunch, true);
    assert.ok(view.analysis.estimate, "the estimate beside the ceiling");

    // A later answer does not offer it again.
    await s.harness.service.askExploration(OWNER, s.project.slug, 1, "And the CI?");
    const later = (await s.harness.service.answerExploration(OWNER, s.project.slug, 1)).exploration.messages.at(-1)!;
    assert.equal(later.proposal, undefined);

    const { dispatch, token, explorationId, dispatchId } = await launch(s, { question: answer.proposal!.question, angles: answer.proposal!.angles, proposal: answer.id });
    assert.equal(dispatch.inputs.pull_request, "543");
    assert.equal(dispatch.inputs.head_sha, HEAD);
    assert.equal(dispatch.inputs.base, "main");
    const current = await exploration(s.harness, s.project);
    assert.deepEqual(current.analysis?.diagnosis, { pullRequest: { number: 543, headSha: HEAD } });
    assert.equal(current.messages[1].proposal?.outcome, "launched");
    const task = await s.harness.service.runnerAnalysisTask(token, explorationId, dispatchId);
    assert.match(task.outcome === "ok" ? task.brief : "", /8\. \*\*Unblock action\*\*/);

    // Without its eighth section, the report fails and says why.
    assert.equal(await s.harness.service.recordAnalysisReport(token, { exploration_id: explorationId, dispatch_id: dispatchId, outcome: "succeeded", report: VALID_REPORT }), "accepted");
    const failed = await exploration(s.harness, s.project);
    assert.deepEqual([failed.analysis?.status, failed.analysis?.failure], ["failed", "The report lacks the requested sections: Unblock action."]);

    // With it, the report lands and its plan carries Appliquer.
    const second = await launch(s, { question: answer.proposal!.question });
    assert.equal(await s.harness.service.recordAnalysisReport(second.token, { exploration_id: second.explorationId, dispatch_id: second.dispatchId, outcome: "succeeded", report: DIAGNOSIS_REPORT }), "accepted");
    const reported = await s.harness.service.exploration(OWNER, s.project.slug, 1);
    const message = reported.exploration.messages.at(-1)!;
    assert.equal(message.content, DIAGNOSIS_REPORT.trim());
    const { questions: _questions, ...kept } = PLAN;
    assert.deepEqual(message.unblockPlan, { ...kept, decisionId: "d1", headSha: HEAD });
    assert.equal(reported.unblock?.messageId, message.id);

    // A plan whose JSON does not parse: the report still lands, without Appliquer.
    const third = await launch(s, { question: answer.proposal!.question });
    const broken = DIAGNOSIS_REPORT.replace('"another_round"', "another_round");
    assert.equal(await s.harness.service.recordAnalysisReport(third.token, { exploration_id: third.explorationId, dispatch_id: third.dispatchId, outcome: "succeeded", report: broken }), "accepted");
    const shown = await exploration(s.harness, s.project);
    assert.equal(shown.analysis?.status, "succeeded");
    assert.equal(shown.messages.at(-1)!.content, broken.trim());
    assert.equal(shown.messages.at(-1)!.unblockPlan, undefined);
  });
});

test("flag off: a diagnosis offers no analysis, and one launched by hand dispatches and validates as before", async () => {
  await withFlag("false", async () => {
    const s = await diagnosisSetup();
    const current = await exploration(s.harness, s.project);
    assert.equal(current.diagnosis?.proposal, undefined);
    assert.equal(current.messages[1].proposal, undefined);
    const { dispatch, token, explorationId, dispatchId } = await launch(s);
    assert.deepEqual(Object.keys(dispatch.inputs).sort(), ["analysis_url", "base", "billing", "dispatch_id", "exploration_id", "max_budget", "max_turns", "model", "progress_token", "progress_url", "repository"]);
    assert.equal((await exploration(s.harness, s.project)).analysis?.diagnosis, undefined);
    assert.equal(await s.harness.service.recordAnalysisReport(token, { exploration_id: explorationId, dispatch_id: dispatchId, outcome: "succeeded", report: VALID_REPORT }), "accepted");
    const reported = await exploration(s.harness, s.project);
    assert.equal(reported.analysis?.status, "succeeded");
    assert.equal(reported.messages.at(-1)!.unblockPlan, undefined);
  });
});

// ----- an extension's kinds ---------------------------------------------------------

/** A kind an extension could add: its report must name a Verdict. */
const AUDIT: AnalysisExtension = {
  kind: "audit",
  label: "Audit",
  limits: { defaultBudgetUsd: 9, maxTurns: 40 },
  sections: [{ name: "Verdict", about: "what to do" }],
  role: "explorer",
  brief: () => "# Audit\n\nSay what to do.",
  accept: (report) => (report.includes("REFUSE") ? { refused: "The verdict is missing." } : { report: "Shown instead", extra: {} }),
};

const auditRequest = () => ({ question: "What should change?", title: "Audit of the shop", note: "Audit asked" });

async function audit(kinds: readonly AnalysisExtension[] = [AUDIT]) {
  const runner = runnerRepository();
  const open = (store?: Harness["store"], added = kinds) => {
    const harness = createHarness({ github: new FakeGitHub(), runner, progressUrl: PROGRESS_URL, analysisUrl: ANALYSIS_URL, ...(store ? { store } : {}) });
    for (const kind of added) harness.orchestrator.explorations.addAnalysisKind(kind);
    return harness;
  };
  const harness = open();
  const project = await harness.createProject();
  const started = await harness.orchestrator.explorations.startExtensionAnalysis(project, "audit", auditRequest, "owner");
  const { progress_token: token, exploration_id, dispatch_id } = runner.dispatches.at(-1)!.inputs;
  const report = (target: Harness, text: string) => target.service.recordAnalysisReport(token, { exploration_id, dispatch_id, outcome: "succeeded", report: text });
  return { harness, project, started, runner, open, report };
}

const VERDICT = `## 1. Verdict\n${"Keep the server as the source of truth, because the store follows it. ".repeat(10)}`;

test("an extension's kind runs with its own limits, brief and label, and its report is what the extension accepts", async () => {
  const s = await audit();
  assert.deepEqual([s.started.analysis?.kind, s.started.analysis?.maxBudgetUsd, s.started.analysis?.maxTurns], ["audit", 9, 40]);
  assert.equal((await s.harness.service.exploration(OWNER, s.project.slug, s.started.number)).analysis.label, "Audit");
  assert.equal(await s.report(s.harness, VERDICT), "accepted");
  const { exploration: after } = await s.harness.service.exploration(OWNER, s.project.slug, s.started.number);
  assert.equal(after.analysis?.status, "succeeded");
  assert.equal(after.messages.at(-1)?.content, "Shown instead");
});

test("a report its extension refuses fails the analysis with the extension's reason", async () => {
  const s = await audit();
  assert.equal(await s.report(s.harness, `${VERDICT} REFUSE`), "accepted");
  const { exploration: after } = await s.harness.service.exploration(OWNER, s.project.slug, s.started.number);
  assert.deepEqual([after.analysis?.status, after.analysis?.failure], ["failed", "The verdict is missing."]);
});

test("launching an unknown kind is refused", async () => {
  const harness = createHarness({ github: new FakeGitHub(), runner: runnerRepository(), progressUrl: PROGRESS_URL, analysisUrl: ANALYSIS_URL });
  const project = await harness.createProject();
  await assert.rejects(harness.orchestrator.explorations.startExtensionAnalysis(project, "inventory", auditRequest, "owner"), /Unknown analysis kind: inventory/);
});

test("without the extension, a finished analysis of its kind still opens with its report, under a neutral label", async () => {
  const s = await audit();
  await s.report(s.harness, VERDICT);
  const without = s.open(s.harness.store, []);
  const view = await without.service.exploration(OWNER, s.project.slug, s.started.number);
  assert.equal(view.exploration.messages.at(-1)?.content, "Shown instead");
  assert.equal(view.analysis.label, "Deep analysis");
});

test("without the extension, a report of its kind is refused, never stored as a success", async () => {
  const s = await audit();
  const without = s.open(s.harness.store, []);
  assert.equal(await s.report(without, VERDICT), "accepted");
  const { exploration: after } = await without.service.exploration(OWNER, s.project.slug, s.started.number);
  assert.deepEqual([after.analysis?.status, after.analysis?.failure], ["failed", "This Kairen has no extension that reads this report (analysis kind: audit)."]);
});

test("two extensions cannot add the same kind", async () => {
  await assert.rejects(audit([AUDIT, AUDIT]), /Two extensions add the analysis kind audit/);
});

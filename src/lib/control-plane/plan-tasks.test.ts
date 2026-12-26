import assert from "node:assert/strict";
import test from "node:test";
import { createControlPlane } from "./runtime";
import { ModelCallError, ModelGateway, ModelRegistry, type ModelAdapter } from "@/lib/council/providers";
import { createLanguageModelProvider } from "./agents/language-model";
import type { AiMode, PlanCallRequest, PlanResume } from "./domain/ai";
import type { Mission, Project } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import { runnerBilling, type Runner, ANSWER_WORKFLOW, RUNNER_REF } from "./github/runner";
import { limitEnd, PlanDesk, PlanPendingError } from "./plan-tasks";
import { MemoryControlStore } from "./store/store";
import { createHarness, OWNER, simulationTeam } from "./test-harness";
import { makeMission } from "./testing";
import { makeProject } from "./testing";

const MODELS = [{ id: "anthropic.test", label: "Claude (test)", provider: "anthropic" as const, model: "claude-haiku-5-5", effort: true }];
const TASK_URL = "https://kairen.example/api/runner/task";
const KEY = { scope: "test:step", ownerId: "owner-1", projectId: "project-1", resume: { operation: "project", args: ["project-1"] } as PlanResume };

function runnerRepository(): FakeGitHub {
  const runner = new FakeGitHub({ owner: "acme", name: "kairen", defaultBranch: "main" });
  runner.setFile(`.github/workflows/${ANSWER_WORKFLOW}`, "name: Kairen answer\non:\n  workflow_dispatch:\n");
  runner.secrets.add("CLAUDE_CODE_OAUTH_TOKEN");
  return runner;
}

/** A desk on plan mode with a gateway that holds no key: an API call would throw. */
function setUp(options: { mode?: AiMode; adapters?: ModelAdapter[] } = {}) {
  const state = { mode: options.mode ?? ("plan" as AiMode), now: Date.parse("2026-12-25T09:00:00.000Z") };
  const store = new MemoryControlStore();
  const runner = runnerRepository();
  let ids = 0;
  const plan = new PlanDesk({
    store,
    mode: () => state.mode,
    runner: { config: { repository: runner.repository, workflow: ANSWER_WORKFLOW, ref: RUNNER_REF }, github: runner, taskUrl: TASK_URL },
    now: () => new Date(state.now),
    newId: () => `id-${String((ids += 1)).padStart(12, "0")}`,
  });
  const registry = new ModelRegistry([{ id: "anthropic.test", label: "Claude", provider: "anthropic", model: "claude-haiku-5-5", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }]);
  const gateway = new ModelGateway(registry, options.adapters ?? []);
  gateway.defer = (configured, request) => plan.defer(configured, request);
  const ask = (user: string, purpose = "question") => gateway.invoke<string>("anthropic.test", { system: "Answer.", user, trace: { purpose, role: "explorer" } }).then((response) => response.output);
  return { state, store, runner, plan, gateway, ask };
}

/** Kairen's runner, as scripts/runner/answer.sh drives it. */
function runnerOf(plan: PlanDesk, github: FakeGitHub, index = github.dispatches.length - 1) {
  const { task_id: task, progress_token: token } = github.dispatches[index].inputs;
  return {
    next: (leaving = false) => plan.next(token, task, leaving),
    post: async (body: Record<string, unknown>) => {
      const { outcome, resume } = await plan.answer(token, { task_id: task, ...body });
      await resume?.();
      return outcome;
    },
  };
}

test("a step stops at its first call, and gets the stored answers back in order when it runs again", async () => {
  const { store, runner, plan, ask } = setUp();
  await store.createProject(makeProject());
  const step = async () => (await plan.step(KEY)).run(async () => `${await ask("one")} ${await ask("two")}`);

  await assert.rejects(step(), PlanPendingError);
  assert.equal(runner.dispatches.length, 1);
  const { workflow, inputs } = runner.dispatches[0];
  assert.equal(workflow, ANSWER_WORKFLOW);
  assert.deepEqual(Object.keys(inputs).sort(), ["dispatch_id", "progress_token", "task_id", "task_url"]);
  assert.equal(inputs.task_url, TASK_URL);

  const claude = runnerOf(plan, runner);
  const first = await claude.next();
  assert.ok(first.outcome === "ok");
  assert.deepEqual([first.key, first.request.prompt, first.request.system, first.request.model], ["question#1", "one", "Answer.", "claude-haiku-5-5"]);
  assert.equal((await plan.step(KEY)).state, "waiting");
  await assert.rejects(step(), PlanPendingError);
  assert.equal(await claude.post({ key: "question#1", outcome: "succeeded", text: "Un" }), "accepted");
  assert.equal((await claude.next()).outcome, "wait");

  await assert.rejects(step(), PlanPendingError);
  const second = await claude.next();
  assert.ok(second.outcome === "ok");
  assert.equal(second.request.prompt, "two");
  assert.equal(await claude.post({ key: "question#2", outcome: "succeeded", text: "deux" }), "accepted");
  assert.equal((await plan.step(KEY)).state, "answered");
  assert.equal(await step(), "Un deux");

  // Both calls took one GitHub run, and the step is over: the runner is told so.
  assert.equal(runner.dispatches.length, 1);
  assert.deepEqual(await store.listPlanTasks(), []);
  assert.equal((await claude.next()).outcome, "gone");
});

test("two passes at once start one run, and one of them keeps the result", async () => {
  const { store, runner, plan, ask } = setUp();
  await store.createProject(makeProject());
  const step = async () => (await plan.step(KEY)).run(() => ask("one"));
  const both = await Promise.allSettled([step(), step()]);
  assert.ok(both.every((result) => result.status === "rejected" && result.reason instanceof PlanPendingError));
  assert.equal(runner.dispatches.length, 1);
  assert.equal((await store.listPlanTasks())[0].calls.length, 1);
  await runnerOf(plan, runner).post({ key: "question#1", outcome: "succeeded", text: "Un" });
  const results = await Promise.allSettled([step(), step()]);
  assert.deepEqual(results.map((result) => (result.status === "fulfilled" ? result.value : (result.reason as Error).name)).sort(), ["PlanPendingError", "Un"]);
});

test("calls made side by side are asked together, and what swallows errors does not swallow the wait", async () => {
  const { store, runner, plan, ask } = setUp();
  await store.createProject(makeProject());
  const step = async () => (await plan.step(KEY)).run(() => Promise.all([ask("one", "a").catch(() => "lost"), ask("two", "b").catch(() => "lost")]));
  await assert.rejects(step(), PlanPendingError);
  assert.deepEqual((await store.listPlanTasks())[0].calls.map((call) => call.key), ["a#1", "b#1"]);
  const claude = runnerOf(plan, runner);
  await claude.post({ key: "a#1", outcome: "succeeded", text: "A" });
  await claude.post({ key: "b#1", outcome: "failed", reason: "Claude Code gave no answer" });
  assert.deepEqual(await step(), ["A", "lost"]);
});

test("the runner proves its dispatch, and an answer counts once", async () => {
  const { store, runner, plan, ask } = setUp();
  await store.createProject(makeProject());
  let resumed = 0;
  plan.on("project", async () => (resumed += 1));
  await assert.rejects((await plan.step(KEY)).run(() => ask("one")), PlanPendingError);
  const task = runner.dispatches[0].inputs.task_id;
  assert.equal((await plan.next(undefined, task)).outcome, "unauthorized");
  assert.equal((await plan.next("x".repeat(43), task)).outcome, "unauthorized");
  assert.equal((await plan.answer("x".repeat(43), { task_id: task, key: "question#1", outcome: "succeeded", text: "No" })).outcome, "unauthorized");
  assert.equal((await plan.next("x".repeat(43), "unknown")).outcome, "gone");
  const claude = runnerOf(plan, runner);
  assert.equal(await claude.post({ key: "question#1", outcome: "succeeded", text: "  " }), "invalid");
  assert.equal(await claude.post({ key: "question#1", outcome: "succeeded", text: "Un" }), "accepted");
  assert.equal(await claude.post({ key: "question#1", outcome: "succeeded", text: "Another" }), "accepted");
  assert.equal(resumed, 1);
  assert.equal((await store.listPlanTasks())[0].calls[0].answer?.text, "Un");
});

test("a run that leaves takes a call that came meanwhile; after it left, the next call starts another run", async () => {
  const { store, runner, plan, ask } = setUp();
  await store.createProject(makeProject());
  const step = async () => (await plan.step(KEY)).run(async () => `${await ask("one")} ${await ask("two")}`);
  await assert.rejects(step(), PlanPendingError);
  const claude = runnerOf(plan, runner);
  await claude.post({ key: "question#1", outcome: "succeeded", text: "Un" });
  assert.equal((await claude.next(true)).outcome, "gone");
  await assert.rejects(step(), PlanPendingError);
  assert.equal(runner.dispatches.length, 2);
  assert.equal((await claude.next()).outcome, "unauthorized");
  assert.equal((await runnerOf(plan, runner).next(true)).outcome, "ok");
});

test("at the plan's limit the call waits, says until when, and starts again by itself", async () => {
  const { state, store, runner, plan, ask } = setUp();
  await store.createProject(makeProject());
  const step = async () => (await plan.step(KEY)).run(() => ask("one"));
  await assert.rejects(step(), PlanPendingError);
  assert.equal(await runnerOf(plan, runner).post({ key: "question#1", outcome: "limited", reason: "You've hit your limit" }), "accepted");
  const waiting = await plan.step(KEY);
  assert.deepEqual([waiting.state, waiting.message], ["waiting", "Your Claude plan reached its usage limit: this continues by itself after 2026-12-25 09:30 UTC"]);
  await assert.rejects(step(), PlanPendingError);
  await plan.sweep();
  assert.equal(runner.dispatches.length, 1);
  state.now += 31 * 60_000;
  await plan.sweep();
  assert.equal(runner.dispatches.length, 2);
  await runnerOf(plan, runner).post({ key: "question#1", outcome: "succeeded", text: "Un" });
  assert.equal(await step(), "Un");
});

test("a silent run is replaced once, then the call fails with the reason", async () => {
  const { state, store, runner, plan, ask } = setUp();
  await store.createProject(makeProject());
  const step = async () => (await plan.step(KEY)).run(() => ask("one"));
  await assert.rejects(step(), PlanPendingError);
  state.now += 30 * 60_000;
  await plan.sweep();
  assert.equal(runner.dispatches.length, 1);
  state.now += 60 * 60_000;
  await plan.sweep();
  assert.equal(runner.dispatches.length, 2);
  state.now += 90 * 60_000;
  await plan.sweep();
  assert.equal(runner.dispatches.length, 2);
  await assert.rejects(step(), (error: unknown) => error instanceof ModelCallError && error.retryable && /went silent twice/.test(error.message));
  assert.deepEqual(await store.listPlanTasks(), []);
});

test("an answered step nothing took up is run again by the scheduled pass, then forgotten", async () => {
  const { state, store, runner, plan, ask } = setUp();
  await store.createProject(makeProject());
  await assert.rejects((await plan.step(KEY)).run(() => ask("one")), PlanPendingError);
  await runnerOf(plan, runner).post({ key: "question#1", outcome: "succeeded", text: "Un" });
  const resumed: unknown[] = [];
  plan.on("project", async (...args) => resumed.push(args));
  await plan.sweep();
  assert.equal(resumed.length, 0);
  state.now += 5 * 60_000;
  await plan.sweep();
  assert.deepEqual(resumed, [["project-1"]]);
  state.now += 25 * 60 * 60_000;
  await plan.sweep();
  assert.deepEqual(await store.listPlanTasks(), []);
});

test("a runner that cannot answer refuses the step with what to fix, and leaves nothing open", async () => {
  const { store, runner, plan, ask } = setUp();
  await store.createProject(makeProject());
  runner.secrets.clear();
  runner.secrets.add("ANTHROPIC_API_KEY");
  await assert.rejects((await plan.step(KEY)).run(() => ask("one")), /CLAUDE_CODE_OAUTH_TOKEN, made with `claude setup-token`/);
  assert.deepEqual([runner.dispatches.length, (await store.listPlanTasks()).length], [0, 0]);
  assert.equal((await plan.readiness()).status, "blocked");
  runner.secrets.add("CLAUDE_CODE_OAUTH_TOKEN");
  assert.equal((await plan.readiness()).status, "ready");
});

test("on the plan no call of the missions reaches an API, even with a key there; Veqi's do", async () => {
  const calls: string[] = [];
  const adapter = { provider: "anthropic", invoke: async (request: { user: string }) => (calls.push(request.user), { output: "live", rawText: "live", provider: "anthropic", requestedModel: "m", model: "m", latencyMs: 1, usage: {} }) } as unknown as ModelAdapter;
  const { state, plan, store, gateway, ask } = setUp({ adapters: [adapter] });
  await store.createProject(makeProject());
  await assert.rejects(ask("outside a step"), /Settings, AI connection/);
  await assert.rejects((await plan.step(KEY)).run(() => ask("inside")), PlanPendingError);
  assert.deepEqual(calls, []);
  await gateway.invoke("anthropic.test", { system: "", user: "veqi", trace: { purpose: "assistant_turn", role: "assistant" } });
  assert.deepEqual(calls, ["veqi"]);
  // Back on API keys, the scheduled pass forgets what the plan was asked, and steps call the API.
  state.mode = "api";
  await plan.sweep();
  assert.deepEqual(await store.listPlanTasks(), []);
  assert.equal(await (await plan.step(KEY)).run(() => ask("api")), "live");
});

test("a limit's end is the CLI's when it gives one", () => {
  const now = new Date("2026-12-25T09:00:00.000Z");
  const at = Math.floor(now.getTime() / 1000);
  assert.equal(limitEnd(`Claude AI usage limit reached|${at + 7200}`, now).toISOString(), "2026-12-25T11:00:00.000Z");
  assert.equal(limitEnd(`Claude AI usage limit reached|${at - 60}`, now).toISOString(), "2026-12-25T09:30:00.000Z");
  assert.equal(limitEnd("You've hit your 5-hour limit · resets 4:19pm (UTC)", now).toISOString(), "2026-12-25T16:20:00.000Z");
  assert.equal(limitEnd("You've hit your 5-hour limit · resets 3am (UTC)", now).toISOString(), "2026-12-26T03:01:00.000Z");
  assert.equal(limitEnd("You've hit your weekly limit · resets Dec 28, 9am (UTC)", now).toISOString(), "2026-12-28T09:01:00.000Z");
  assert.equal(limitEnd("You've hit your weekly limit · resets Jan 1 at 12am (UTC)", now).toISOString(), "2027-01-01T00:01:00.000Z");
  assert.equal(limitEnd("limit reached", now).toISOString(), "2026-12-25T09:30:00.000Z");
});

// ----- the Product Owner, end to end --------------------------------------------------

const REFINED = {
  title: "Keyboard shortcuts in the notes list",
  type: "feature",
  priority: "normal",
  summary: "Move through the notes with the keyboard.",
  acceptanceCriteria: ["Pressing J selects the next note", "Pressing K selects the previous note", "Pressing Enter opens the selected note"],
  impactedAreas: [],
  designRequired: false,
  strategy: "A key handler on the list.",
  outOfScope: [],
  size: "small",
  questions: [],
  dependsOn: [],
  duplicateKind: "none",
  agreedCriteria: [],
};

function missionHarness() {
  const desk = setUp();
  const harness = createHarness({ store: desk.store, plan: desk.plan, models: MODELS, now: () => new Date(desk.state.now), providers: { anthropic: createLanguageModelProvider(desk.gateway), openai: createLanguageModelProvider(desk.gateway) } });
  const project = () => harness.createProject({}, simulationTeam({ product_owner: "claude" }));
  const mission = async (of: Project): Promise<Mission> => (await harness.store.getMissionByNumber(of.id, 1))!;
  return { ...desk, harness, project, mission };
}

test("without any API key, a request is specified on the plan: one run, one agent run, and the mission goes on", async () => {
  const { state, store, runner, plan, harness, project: create, mission } = missionHarness();
  const project = await create();
  await harness.request(project, "Add keyboard shortcuts to the notes list");
  let current = await mission(project);
  assert.deepEqual([current.status, current.waiting?.reason, current.activeRun?.role], ["refining", "plan", "product_owner"]);
  const { runId } = current.activeRun!;

  // Passes that come meanwhile, past the usual ten-minute lease included, start nothing.
  await harness.settle(project);
  state.now += 20 * 60_000;
  await harness.settle(project);
  assert.equal(runner.dispatches.length, 1);
  assert.equal((await mission(project)).activeRun?.runId, runId);

  const claude = runnerOf(plan, runner);
  const call = (await claude.next()) as { outcome: "ok"; key: string; request: PlanCallRequest };
  assert.match(call.request.prompt, /Add keyboard shortcuts to the notes list/);
  assert.ok(call.request.schema);
  const usage = { model: "claude-haiku-5-5", inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, billing: "plan" };
  // A vague criterion: the step asks a second time, on the same GitHub run.
  await claude.post({ key: call.key, outcome: "succeeded", usage, text: JSON.stringify({ ...REFINED, acceptanceCriteria: [...REFINED.acceptanceCriteria, "It works well"] }) });
  const again = (await claude.next()) as typeof call;
  assert.equal(again.outcome, "ok");
  assert.match(again.request.prompt, /It works well/);
  await claude.post({ key: again.key, outcome: "succeeded", usage, text: JSON.stringify(REFINED) });

  current = await mission(project);
  assert.equal(current.spec?.summary, REFINED.summary);
  assert.notEqual(current.status, "refining");
  assert.notEqual(current.waiting?.reason, "plan");
  assert.equal(runner.dispatches.length, 1);
  assert.deepEqual(await store.listPlanTasks(), []);
  const runs = (await harness.store.listRuns(project.id)).filter((run) => run.role === "product_owner");
  assert.deepEqual(runs.map((run) => [run.id, run.status, run.usage?.calls, run.usage?.outputTokens]), [[runId, "succeeded", 2, 400]]);
});

test("a mission cancelled meanwhile takes no answer, and its runner is told to stop", async () => {
  const { store, runner, plan, harness, project: create, mission } = missionHarness();
  const project = await create();
  await harness.request(project, "Add keyboard shortcuts to the notes list");
  await harness.service.cancelMission(OWNER, project.slug, 1);
  assert.equal((await runnerOf(plan, runner).next()).outcome, "gone");
  assert.deepEqual(await store.listPlanTasks(), []);
  assert.equal((await mission(project)).status, "cancelled");
});

test("Claude Code's failure blocks the mission on a decision, and Retry asks again", async () => {
  const { runner, plan, harness, project: create, mission } = missionHarness();
  const project = await create();
  await harness.request(project, "Add keyboard shortcuts to the notes list");
  await runnerOf(plan, runner).post({ key: "mission_refinement#1", outcome: "failed", reason: "Invalid bearer token" });
  const blocked = await mission(project);
  assert.equal(blocked.status, "blocked");
  assert.match(blocked.blocker?.message ?? "", /Invalid bearer token/);
  const [decision] = await harness.store.listDecisions([project.id], { missionId: blocked.id });
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "retry" });
  await harness.settle(project);
  assert.equal(runner.dispatches.length, 2);
  assert.equal((await mission(project)).waiting?.reason, "plan");
});

test("the plan's limit shows on the mission, without a decision", async () => {
  const { runner, plan, harness, project: create, mission } = missionHarness();
  const project = await create();
  await harness.request(project, "Add keyboard shortcuts to the notes list");
  await runnerOf(plan, runner).post({ key: "mission_refinement#1", outcome: "limited", reason: "weekly limit" });
  const waiting = await mission(project);
  assert.match(waiting.waiting?.message ?? "", /Claude plan reached its usage limit/);
  assert.deepEqual(await harness.store.listDecisions([project.id], { missionId: waiting.id }), []);
});

// ----- every other role ---------------------------------------------------------------

/** The smallest JSON a schema accepts: what a test does not script. */
function sample(schema: unknown): unknown {
  const node = (schema ?? {}) as { type?: string | string[]; enum?: unknown[]; properties?: Record<string, unknown>; anyOf?: unknown[] };
  if (node.enum) return node.enum[0];
  if (node.anyOf) return sample(node.anyOf[0]);
  const type = Array.isArray(node.type) ? node.type[0] : node.type;
  if (type === "object") return Object.fromEntries(Object.entries(node.properties ?? {}).map(([key, value]) => [key, sample(value)]));
  if (type === "array") return [];
  if (type === "boolean") return false;
  return type === "number" || type === "integer" ? 1 : "Text";
}

/** Claude Code on the runner, answering until nothing waits; the calls it was asked, by purpose. */
async function answerAll(desk: ReturnType<typeof setUp>, script: Record<string, unknown> = {}): Promise<string[]> {
  const asked: string[] = [];
  for (let progress = true; progress; ) {
    progress = false;
    for (let index = 0; index < desk.runner.dispatches.length; index += 1) {
      const claude = runnerOf(desk.plan, desk.runner, index);
      for (let next = await claude.next(); next.outcome === "ok"; next = await claude.next()) {
        progress = true;
        const purpose = next.key.split("#")[0];
        asked.push(purpose);
        const answer = purpose in script ? script[purpose] : next.request.schema ? sample(next.request.schema) : "Text";
        assert.equal(await claude.post({ key: next.key, outcome: "succeeded", text: typeof answer === "string" ? answer : JSON.stringify(answer) }), "accepted");
      }
    }
  }
  return asked;
}

test("without any API key a request goes all the way to a release ready to approve", async () => {
  const desk = missionHarness();
  const { harness, store } = desk;
  const project = await harness.createProject({}, simulationTeam({ coordinator: "claude", product_owner: "claude", product_design: "claude", release_manager: "claude" }));
  await harness.request(project, "Add keyboard shortcuts to the notes list");
  const asked: string[] = [];
  for (let pass = 0; pass < 8; pass += 1) {
    asked.push(...(await answerAll(desk, { mission_refinement: { ...REFINED, designRequired: true } })));
    await harness.settle(project);
    const [mission] = await store.listMissions(project.id);
    if (mission.status === "ready_to_merge") await harness.service.executeMerge(OWNER, project.slug, mission.id);
  }
  const [mission] = await store.listMissions(project.id);
  const [release] = await store.listReleases(project.id);
  assert.deepEqual([mission.status, release?.status, Boolean(release?.notes)], ["ready_for_release", "ready", true]);
  assert.ok(mission.spec?.designNotes);
  assert.ok((await store.getProject(project.id))?.coordination?.summary);
  assert.deepEqual([...new Set(asked)].sort(), ["coordination", "design_specification", "mission_refinement", "release_notes"]);
  // Nothing is asked twice, and no run is left open.
  assert.equal(asked.filter((purpose) => purpose === "mission_refinement").length, 1);
  assert.deepEqual((await store.listRuns(project.id)).filter((run) => run.status === "running"), []);
  assert.deepEqual(await store.listPlanTasks(), []);

  // Approved, its documentation review waits for the plan without counting as a failed attempt.
  const approval = (await store.listDecisions([project.id], { status: "open" })).find((decision) => decision.kind === "release_approval");
  await harness.service.answerDecision(OWNER, approval!.id, { optionId: "approve" });
  // Started in the background.
  for (let tries = 0; tries < 50 && (await store.listPlanTasks()).length === 0; tries += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual((await harness.service.planWork(project.id)).map((item) => item.label), ["Documentation review"]);
  const reviewed = await answerAll(desk);
  assert.deepEqual(reviewed.filter((purpose) => purpose === "documentation_review").length, 1);
  await harness.settle(project);
  assert.deepEqual(await harness.service.planWork(project.id), []);
  assert.equal((await store.listRuns(project.id)).filter((run) => run.role === "product_owner").length, 2);
});

test("the Explorer answers later, then drafts the mission the owner asked for", async () => {
  const desk = missionHarness();
  const { harness, store, plan } = desk;
  const project = await harness.createProject({}, simulationTeam({ explorer: "claude", product_design: "claude" }));
  const { exploration } = await harness.service.startExploration(OWNER, project.slug, "Could notes have shortcuts?");
  const open = () => harness.service.exploration(OWNER, project.slug, exploration.number);
  await harness.service.answerExploration(OWNER, project.slug, exploration.number);
  let view = await open();
  assert.deepEqual([view.answering, view.activity, view.waiting], [true, "answering", "Running on your Claude plan, on Kairen's runner"]);
  // Past the usual lease it is still being answered, and opening the page asks nothing more.
  desk.state.now += 30 * 60_000;
  await harness.service.answerExploration(OWNER, project.slug, exploration.number);
  assert.equal(desk.runner.dispatches.length, 1);
  const asked = await answerAll(desk);
  view = await open();
  assert.deepEqual([view.answering, view.exploration.failure], [false, undefined], asked.join());
  assert.equal(view.exploration.messages.at(-1)?.author, "explorer", asked.join());
  assert.equal(view.exploration.failure, undefined);

  await assert.rejects(harness.service.draftExplorationMission(OWNER, project.slug, exploration.number, "keep it small"), PlanPendingError);
  await assert.rejects(harness.service.draftExplorationMission(OWNER, project.slug, exploration.number, "keep it small"), PlanPendingError);
  assert.equal((await store.listPlanTasks()).length, 1);
  assert.equal((await open()).waiting, "Running on your Claude plan, on Kairen's runner");
  await answerAll(desk);
  view = await open();
  assert.ok(view.exploration.draft?.title);
  assert.equal(view.waiting, undefined);

  // Two different requests both count: the second does not vanish into the one that waits.
  for (const direction of ["for admins", "for guests"]) await assert.rejects(harness.service.draftExplorationMission(OWNER, project.slug, exploration.number, direction), PlanPendingError);
  assert.deepEqual((await store.listPlanTasks()).map((task) => task.resume.args.at(-1)).sort(), ["for admins", "for guests"]);
  await answerAll(desk);

  // A failure is said where the owner looks for the result, and the next try clears it.
  await assert.rejects(harness.service.saveIdea(OWNER, project.slug, exploration.number), PlanPendingError);
  await runnerOf(plan, desk.runner).post({ key: (await store.listPlanTasks())[0].calls[0].key, outcome: "failed", reason: "Invalid bearer token" });
  assert.match((await open()).exploration.notice ?? "", /Invalid bearer token/);
  await assert.rejects(harness.service.saveIdea(OWNER, project.slug, exploration.number), PlanPendingError);
  assert.equal((await open()).exploration.notice, undefined);
  await answerAll(desk);
  assert.equal((await store.listIdeas([project.id])).length, 1);
  const runs = await store.listRuns(project.id);
  assert.deepEqual(runs.filter((run) => run.status === "running"), []);
  assert.deepEqual(runs.map((run) => `${run.role} ${run.status}`).sort(), ["explorer failed", ...Array<string>(5).fill("explorer succeeded"), "product_design succeeded"]);
});

test("the coach, the audits, the backlog and the friction review write their result once answered", async () => {
  const desk = missionHarness();
  const { harness, store, state } = desk;
  const team = [...simulationTeam({ product_owner: "claude" }), ...(["business_coach", "ciso", "dpo"] as const).map((role) => ({ role, agentId: "claude" }))];
  const project = await harness.createProject({}, team);
  await assert.rejects(harness.service.runBusinessCoach(OWNER, project.slug), PlanPendingError);
  await assert.rejects(harness.service.runAudit(OWNER, project.slug, "ciso"), PlanPendingError);
  const asked = await answerAll(desk);
  assert.equal(asked.length, 2, asked.join());
  assert.equal((await store.listAuditRuns(project.id, { role: "ciso" })).length, 1);

  const { job } = await harness.orchestrator.startBacklogJob(project.id, { immediate: true });
  await harness.orchestrator.processDueBacklogJobs();
  const groomed = await answerAll(desk, { backlog_grooming: { summary: "One item", operations: [{ op: "create", id: "", title: "Sync notes", summary: "Sync notes across devices.", size: "small", files: [], priority: "P2" }] } });
  assert.equal((await store.getBacklogJob(job.id))?.status, "done", `${groomed.join()} ${(await store.getBacklogJob(job.id))?.lastError ?? ""}`);
  assert.equal((await store.getBacklogJob(job.id))?.attempts, 1);
  await store.createMission(makeMission(1, { projectId: project.id, corrections: 3, updatedAt: new Date(state.now).toISOString() }));
  await assert.rejects(harness.service.runFrictionReview(OWNER), PlanPendingError);
  state.now += 60 * 60_000;
  assert.equal((await harness.service.frictionReview(OWNER)).running, true);
  const lead = { title: "Lead", friction: "Sent back three times", signals: ["corrections"], improvement: "Ask first" };
  await answerAll(desk, { friction_review: { leads: [lead, { ...lead, title: "Two" }, { ...lead, title: "Three" }] } });
  const friction = await harness.service.frictionReview(OWNER);
  assert.deepEqual([friction.running, friction.latest?.leads.length], [false, 3]);
  const runs = await store.listRuns(project.id);
  assert.deepEqual(runs.filter((run) => run.status === "running"), []);
  assert.deepEqual(await store.listPlanTasks(), []);
});

test("a friction review the runner refused, or left waiting when the owner goes back to API keys, does not block the next one", async () => {
  const desk = missionHarness();
  const { harness, store, runner, state, plan } = desk;
  const project = await harness.createProject({}, simulationTeam({ product_owner: "claude" }));
  await store.createMission(makeMission(1, { projectId: project.id, corrections: 3, updatedAt: new Date(state.now).toISOString() }));
  const dispatch = runner.dispatchWorkflow;
  runner.dispatchWorkflow = async () => {
    throw new Error("GitHub is down");
  };
  await assert.rejects(harness.service.runFrictionReview(OWNER), /GitHub is down/);
  assert.equal((await harness.service.frictionReview(OWNER)).running, false);
  runner.dispatchWorkflow = dispatch;
  await assert.rejects(harness.service.runFrictionReview(OWNER), PlanPendingError);
  state.mode = "api";
  await plan.sweep();
  assert.deepEqual(await store.listPlanTasks(), []);
  // The test's gateway holds no key: the review ran, and said so, rather than find itself already running.
  await assert.rejects(harness.service.runFrictionReview(OWNER), (error: Error) => !/already running/.test(error.message));
});

test("back on API keys, a step whose pass is cut short is run again by a later one", async () => {
  const { state, store, plan } = setUp();
  const { step } = { step: () => plan.step({ scope: "audit:p", ownerId: OWNER, projectId: "p", resume: { operation: "command", args: [] } }) };
  await assert.rejects(step().then((opened) => opened.run(() => plan.defer({ id: "anthropic.test", provider: "anthropic", model: "m" } as never, { system: "s", user: "u", maxOutputTokens: 10 } as never))), PlanPendingError);
  state.mode = "api";
  let runs = 0;
  plan.on("command", () => ((runs += 1) === 1 ? new Promise(() => {}) : Promise.resolve()));
  void plan.sweep();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([runs, (await store.listPlanTasks()).length], [1, 1]);
  await plan.sweep();
  assert.equal(runs, 1);
  state.now += 10 * 60_000;
  await plan.sweep();
  assert.deepEqual([runs, (await store.listPlanTasks()).length], [2, 0]);
});

// ----- the team ----------------------------------------------------------------------

const GPT = { id: "openai.gpt-6-sol", label: "GPT-6 Sol", provider: "openai" as const, model: "gpt-6-sol", effort: true };

test("connecting a model fills the seats a deployment without one had left to the simulation, and no other", async () => {
  const { harness, store } = missionHarness();
  await harness.createProject({}, simulationTeam({ explorer: "claude" }));
  assert.ok((await harness.service.seatConnectedAgents(OWNER)) > 0);
  const team = (await store.getOwnerTeam(OWNER))!.team;
  const agentOf = (role: string) => team.find((seat) => seat.role === role)?.agentId;
  assert.deepEqual([agentOf("product_owner"), agentOf("explorer"), agentOf("assistant"), agentOf("release_manager")], ["claude", "claude", "claude", "kairen"]);
  assert.equal(await harness.service.seatConnectedAgents(OWNER), 0);
});

test("on the plan Veqi keeps its own models, and a team with seats that need a key can still be saved", async () => {
  const { harness } = missionHarness();
  await harness.createProject();
  const environment = harness.agents.environment as { models: unknown[]; liveModels?: unknown[]; plan?: boolean };
  const claude = environment.models;
  Object.assign(environment, { plan: false, models: [...claude, GPT] });
  const { team, revision } = await harness.service.ownerTeam(OWNER);
  await harness.service.updateTeam(OWNER, team.map((seat) => (seat.role === "qa" ? { ...seat, agentId: "openai", model: GPT.id } : seat)), revision);
  // Back on the plan, with an OpenAI key for Veqi only.
  Object.assign(environment, { plan: true, models: claude, liveModels: [GPT] });
  const saved = await harness.service.updateVeqiModel(OWNER, "openai", GPT.id, (await harness.service.ownerTeam(OWNER)).revision);
  assert.equal(saved.team.find((seat) => seat.role === "assistant")?.model, GPT.id);
  assert.equal(saved.team.find((seat) => seat.role === "qa")?.agentId, "openai");
  // Claude has no key for Veqi, and OpenAI cannot take a mission's seat.
  await assert.rejects(harness.service.updateVeqiModel(OWNER, "claude", "claude.haiku-5-5", saved.revision), /Claude is unavailable/);
  await assert.rejects(harness.service.updateTeam(OWNER, saved.team.map((seat) => (seat.role === "explorer" ? { ...seat, agentId: "openai", model: GPT.id } : seat)), saved.revision), /Claude plan/);
});

// ----- the deployment, as Kairen wires it -------------------------------------------------

/** A deployment with a runner; `calls`: the addresses it reached. */
async function deployment(mode: AiMode, keys: Record<string, string> = {}) {
  const store = new MemoryControlStore();
  await store.saveAiConnection({ mode, keys: {}, updatedAt: "2026-12-25T00:00:00.000Z" });
  const calls: string[] = [];
  const fetchImpl = (async (url: unknown) => {
    calls.push(String(url));
    return new Response("{}", { status: 400 });
  }) as typeof fetch;
  const env = { KAIREN_GITHUB_TOKEN: "test", KAIREN_RUNNER_REPOSITORY: "acme/runner", KAIREN_PUBLIC_URL: "https://kairen.example", AUTH_SECRET: "s".repeat(40), ...keys } as unknown as NodeJS.ProcessEnv;
  return { calls, plane: createControlPlane({ env, store, logger: { log() {} }, fetchImpl }) };
}

test("on the plan every runner Kairen starts is paid by the plan, the analyses' included, whatever the project's setting", async () => {
  const project = { settings: { developerBilling: "api" } } as unknown as Project;
  const { plane } = await deployment("plan");
  await plane.connection.refresh();
  const { analysisRunner } = plane.orchestrator as unknown as { analysisRunner: Runner };
  assert.equal(runnerBilling(analysisRunner, project), "plan");
  await plane.connection.setMode("api");
  assert.equal(runnerBilling(analysisRunner, project), "api");
});

test("an instance that has read nothing yet still refuses a call outside the plan, even with a key there", async () => {
  const { plane, calls } = await deployment("plan", { ANTHROPIC_API_KEY: "test-key" });
  const { id } = plane.gateway.registry.list().find((model) => model.provider === "anthropic")!;
  await assert.rejects(plane.gateway.invoke(id, { system: "s", user: "u", maxOutputTokens: 10, trace: { purpose: "idea_lab_analysis" } }), /runs on your Claude plan/);
  assert.deepEqual(calls, []);
});

test("a deployment without any key that takes the plan gets its agents, and Veqi waits for a key", async () => {
  const { plane } = await deployment("api");
  // Opened before anything is connected: the team is stored on the simulation.
  await plane.service.ownerTeam(OWNER);
  await plane.connection.setMode("plan");
  assert.ok((await plane.service.seatConnectedAgents(OWNER)) > 0);
  const agentOf = async (role: string) => (await plane.service.ownerTeam(OWNER)).team.find((seat) => seat.role === role)?.agentId;
  for (const role of ["product_owner", "explorer", "business_coach"]) assert.equal(await agentOf(role), "claude", role);
  assert.notEqual(await agentOf("assistant"), "claude");
});

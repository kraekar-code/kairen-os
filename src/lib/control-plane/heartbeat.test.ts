import assert from "node:assert/strict";
import test from "node:test";
import { ModelCallError } from "@/lib/council/providers";
import { advanceProjectsResponse } from "./advance-api";
import { AGENT_RETRY_DELAYS_MS, isTransientAgentError, nextAgentAttemptAt } from "./agent-retry";
import { createSimulationProvider } from "./agents/simulation";
import { explorationRequest } from "./explorations";
import { FakeGitHub } from "./github/fake";
import { GitHubError } from "./github/port";
import { RUNNER_WORKFLOW } from "./github/runner";
import { createHarness, OWNER, simulationTeam } from "./test-harness";

/** Phase 0 of the tracks plan: missions move while nobody has Kairen open. */

const T0 = "2026-09-29T22:00:00.000Z";

// ----- transient failures are retried, not blocked on -----------------------------------

test("transient agent errors: rate limits, overloads, server and network errors; not refusals", () => {
  assert.equal(isTransientAgentError(new ModelCallError("slow down", { code: "rate_limited" })), true);
  assert.equal(isTransientAgentError(new ModelCallError("overloaded", { code: "transient_provider_error" })), true);
  assert.equal(isTransientAgentError(new ModelCallError("took too long", { code: "timeout" })), true);
  assert.equal(isTransientAgentError(new ModelCallError("bad key", { code: "authentication" })), false);
  assert.equal(isTransientAgentError(new ModelCallError("bad request", { code: "invalid_request" })), false);
  assert.equal(isTransientAgentError(new GitHubError("GitHub GET failed: 502", 502)), true);
  assert.equal(isTransientAgentError(new GitHubError("API rate limit exceeded", 403)), true);
  assert.equal(isTransientAgentError(new GitHubError("Resource not accessible by integration", 403)), false);
  assert.equal(isTransientAgentError(new GitHubError("Not Found", 404)), false);
  assert.equal(isTransientAgentError(new Error("fetch failed")), true);
  assert.equal(isTransientAgentError(new Error("Anthropic API 529: Overloaded")), true);
  assert.equal(isTransientAgentError(new Error("The output did not match the schema")), false);

  const now = new Date(T0);
  assert.equal(nextAgentAttemptAt(1, now), new Date(Date.parse(T0) + AGENT_RETRY_DELAYS_MS[0]).toISOString());
  assert.equal(nextAgentAttemptAt(AGENT_RETRY_DELAYS_MS.length, now), new Date(Date.parse(T0) + AGENT_RETRY_DELAYS_MS.at(-1)!).toISOString());
  assert.equal(nextAgentAttemptAt(AGENT_RETRY_DELAYS_MS.length + 1, now), undefined);
});

test("a rate-limited agent is tried again after a delay instead of blocking its mission until someone answers", async () => {
  let time = Date.parse(T0);
  const simulation = createSimulationProvider();
  let failures = 2;
  const harness = createHarness({
    now: () => new Date(time),
    providers: {
      simulation: {
        ...simulation,
        async validate(context, input) {
          if (failures > 0) {
            failures -= 1;
            throw new ModelCallError("Rate limited by the provider", { code: "rate_limited", status: 429 });
          }
          return simulation.validate!(context, input);
        },
      },
    },
  });
  const project = await harness.createProject();
  const number = await harness.request(project, "Add a keyboard shortcut to archive a note");

  let mission = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(mission.status, "testing");
  assert.equal(mission.agentRetry?.role, "qa");
  assert.equal(mission.agentRetry?.attempts, 1);
  assert.equal(mission.activeRun, undefined);
  assert.equal((await harness.store.listDecisions([project.id], { status: "open" })).length, 0);
  const activity = await harness.store.listActivity([project.id]);
  assert.ok(activity.some((entry) => /trying again in 2 min, attempt 2 of 4/.test(entry.message)));

  // Before the delay is over, nothing is tried.
  await harness.settle(project);
  assert.equal((await harness.store.getMissionByNumber(project.id, number))?.agentRetry?.attempts, 1);

  time += AGENT_RETRY_DELAYS_MS[0];
  await harness.settle(project);
  mission = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(mission.agentRetry?.attempts, 2);

  time += AGENT_RETRY_DELAYS_MS[1];
  await harness.settle(project);
  mission = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(mission.status, "ready_to_merge");
  assert.equal(mission.agentRetry, undefined);
});

test("an agent still failing after its retries blocks on a decision, and the human's retry starts afresh", async () => {
  let time = Date.parse(T0);
  const simulation = createSimulationProvider();
  let failing = true;
  const harness = createHarness({
    now: () => new Date(time),
    providers: {
      simulation: {
        ...simulation,
        async validate(context, input) {
          if (failing) throw new ModelCallError("Overloaded", { code: "transient_provider_error", status: 529 });
          return simulation.validate!(context, input);
        },
      },
    },
  });
  const project = await harness.createProject();
  const number = await harness.request(project, "Add a keyboard shortcut to archive a note");
  for (const delay of AGENT_RETRY_DELAYS_MS) {
    time += delay;
    await harness.settle(project);
  }
  const mission = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(mission.status, "blocked");
  assert.equal(mission.agentRetry, undefined);
  const [decision] = await harness.store.listDecisions([project.id], { status: "open" });
  assert.equal(decision.kind, "agent_failure");

  failing = false;
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "retry" });
  await harness.settle(project);
  assert.equal((await harness.store.getMissionByNumber(project.id, number))?.status, "ready_to_merge");
});

// ----- the scheduled advance ------------------------------------------------------------

test("scheduled advance: refuses calls without the cron secret, advances only projects with work in flight", async () => {
  const harness = createHarness();
  const busy = await harness.createProject({ name: "Busy" });
  const idle = await harness.createProject({ name: "Idle" });
  const done = await harness.request(idle, "Add a footer with the version");
  await harness.service.executeMerge(OWNER, idle.slug, (await harness.store.getMissionByNumber(idle.id, done))!.id);
  await harness.settle(idle);
  assert.equal((await harness.store.getMissionByNumber(idle.id, done))?.status, "ready_for_release");
  const { result } = await harness.service.submitRequest(OWNER, busy.slug, "Add a keyboard shortcut to archive a note");
  assert.equal(result.kind, "mission");
  assert.equal(result.kind === "mission" && (await harness.store.getMission(result.mission.id))?.status, "inbox");

  const secret = "cron-secret-for-tests";
  assert.equal((await advanceProjectsResponse(harness.service, undefined, `Bearer ${secret}`)).status, 503);
  assert.equal((await advanceProjectsResponse(harness.service, secret, "Bearer wrong")).status, 401);
  assert.equal((await advanceProjectsResponse(harness.service, secret, null)).status, 401);

  const response = await advanceProjectsResponse(harness.service, secret, `Bearer ${secret}`);
  assert.equal(response.status, 200);
  // The idle project's only mission waits for the release approval: nothing there for the advance.
  assert.deepEqual(await response.json(), { advanced: 1, failed: 0, skipped: 0 });
  assert.ok(result.kind === "mission");
  assert.notEqual((await harness.store.getMission(result.mission.id))?.status, "inbox");
});

test("scheduled advance: stops starting projects once its time budget is spent", async () => {
  let time = Date.parse(T0);
  const harness = createHarness({ now: () => new Date(time) });
  for (const name of ["One", "Two", "Three"]) {
    const project = await harness.createProject({ name });
    await harness.service.submitRequest(OWNER, project.slug, `Add a ${name} badge to the header`);
  }
  const original = harness.service.advance.bind(harness.service);
  harness.service.advance = async (projectId, options) => {
    time += 100_000;
    await original(projectId, options);
  };
  assert.deepEqual(await harness.service.advanceProjectsInFlight({ budgetMs: 150_000 }), { advanced: 2, failed: 0, skipped: 1 });
});

// ----- the runner says its run is over --------------------------------------------------

test("the runner's end-of-run notice needs the hand-over's token and names the project to advance", async () => {
  const now = new Date(Date.parse(T0));
  const github = new FakeGitHub();
  const runner = new FakeGitHub({ owner: "acme", name: "kairen", defaultBranch: "main" });
  runner.setFile(`.github/workflows/${RUNNER_WORKFLOW}`, "name: Kairen developer\n");
  for (const secret of ["ANTHROPIC_API_KEY", "KAIREN_GITHUB_APP_ID", "KAIREN_GITHUB_APP_PRIVATE_KEY"]) runner.secrets.add(secret);
  const harness = createHarness({ github, runner, progressUrl: "https://kairen.example/api/runner/progress", now: () => now });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Export notes as Markdown");
  const [{ inputs }] = runner.dispatches;
  const mission = (await harness.store.getMissionByNumber(project.id, number))!;
  const body = { mission_id: mission.id, dispatch_id: inputs.dispatch_id, outcome: "delivered" };

  const done = (token: string | undefined, payload: unknown) => harness.service.recordRunnerDone(token, payload);
  assert.deepEqual(await done(inputs.progress_token, { nonsense: true }), { outcome: "invalid" });
  assert.deepEqual(await done("x".repeat(43), body), { outcome: "unauthorized" });
  assert.deepEqual(await done(undefined, body), { outcome: "unauthorized" });
  assert.deepEqual(await done(inputs.progress_token, { ...body, dispatch_id: "m1-00000000" }), { outcome: "gone" });
  assert.deepEqual(await done(inputs.progress_token, body), { outcome: "accepted", projectId: project.id });
});

// ----- exploration requests stay whole --------------------------------------------------

test("an exploration's request keeps the request and the agreed lists whole, however long", () => {
  const draft = {
    title: "Export",
    request: "x".repeat(20_000),
    acceptanceCriteria: Array.from({ length: 12 }, (_, index) => `Criterion ${index + 1}: the export keeps every note's formatting and attachments`),
    impactedAreas: ["src/export/", "src/app/notes/"],
    outOfScope: ["PDF export", "Sharing links"],
  };
  const request = explorationRequest({ number: 4 }, draft);
  assert.ok(request.startsWith(`${"x".repeat(20_000)}\n\nAcceptance criteria agreed in Exploration #4:`));
  assert.match(request, /Criterion 12: the export keeps every note's formatting and attachments/);
  assert.match(request, /Out of scope:\n- PDF export\n- Sharing links$/);

  const short = explorationRequest({ number: 4 }, { ...draft, request: "Export notes as Markdown" });
  assert.match(short, /^Export notes as Markdown\n\nAcceptance criteria/);
});

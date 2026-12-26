import assert from "node:assert/strict";
import test from "node:test";
import { FakeGitHub } from "./github/fake";
import { NO_RUN_AFTER_MS } from "./github/observe";
import { RUNNER_WORKFLOW } from "./github/runner";
import {
  currentPlanItem,
  describeTool,
  foldProgress,
  hashProgressToken,
  latestAction,
  parseProgressBatch,
  ProgressBatchError,
  progressToken,
  progressTokenMatches,
  PROGRESS_WINDOW_MS,
  type ProgressBatch,
} from "./runner-progress";
import { progressUrlFromEnv } from "./runtime";
import { createHarness, OWNER, simulationTeam } from "./test-harness";
import { at, T0 } from "./testing";

const MISSION = "mission-1";
const DISPATCH = "m1-0badcafe";

function batch(from: number, to: number, events: unknown[], dispatch = DISPATCH): ProgressBatch {
  return parseProgressBatch({ mission_id: MISSION, dispatch_id: dispatch, from, to, events });
}

// ----- the runner's batches ---------------------------------------------------------

test("a batch is checked and clipped: its ids, its line range, each event's fields", () => {
  const parsed = parseProgressBatch({
    mission_id: MISSION,
    dispatch_id: DISPATCH,
    from: 10,
    to: 14,
    events: [
      { l: 10, t: "tool", id: "t1", name: "Edit", input: { path: "src/a.ts", old_string: "never kept", content: "nor this" } },
      { l: 11, t: "text", text: `${"x".repeat(500)}` },
      { l: 12, t: "tool", id: "t2", name: "rm -rf /", input: {} },
      { l: 3, t: "text", text: "outside the batch's lines" },
      { l: 13, t: "surprise" },
      { l: 13, t: "end", turns: 4, cost: -1, error: "yes" },
    ],
  });
  assert.deepEqual(parsed.events[0], { l: 10, t: "tool", id: "t1", name: "Edit", input: { path: "src/a.ts" } });
  assert.equal(parsed.events[1].t === "text" && parsed.events[1].text.length, 400);
  assert.deepEqual(parsed.events[2], { l: 13, t: "end", turns: 4 });
  assert.equal(parsed.events.length, 3);

  for (const body of [
    undefined,
    { mission_id: MISSION, dispatch_id: "short", from: 0, to: 1, events: [] },
    { mission_id: "a b", dispatch_id: DISPATCH, from: 0, to: 1, events: [] },
    { mission_id: MISSION, dispatch_id: DISPATCH, from: 5, to: 4, events: [] },
    { mission_id: MISSION, dispatch_id: DISPATCH, from: 0, to: 1, events: "no" },
    { mission_id: MISSION, dispatch_id: DISPATCH, from: 0, to: 1, events: new Array(1001).fill({}) },
  ]) {
    assert.throws(() => parseProgressBatch(body), ProgressBatchError, JSON.stringify(body)?.slice(0, 80));
  }
});

test("a tool call reads as what Claude is doing", () => {
  assert.deepEqual(describeTool("Edit", { path: "src/app/page.tsx" }), { kind: "edit", text: "Editing src/app/page.tsx" });
  assert.deepEqual(describeTool("Write", { path: "README.md" }), { kind: "edit", text: "Writing README.md" });
  assert.deepEqual(describeTool("Read", { path: "package.json" }), { kind: "read", text: "Reading package.json" });
  assert.deepEqual(describeTool("Bash", { command: "npm test\nnpm run lint", description: "Run the tests" }), { kind: "command", text: "Run the tests" });
  assert.deepEqual(describeTool("Bash", { command: "npm test\nnpm run lint" }), { kind: "command", text: "Running npm test" });
  assert.deepEqual(describeTool("Grep", { pattern: "useSession" }), { kind: "search", text: "Searching the code for “useSession”" });
  assert.deepEqual(describeTool("Agent", { description: "Explore the auth code" }), { kind: "agent", text: "Delegating: Explore the auth code" });
  assert.deepEqual(describeTool("mcp__github__get_file", {}), { kind: "other", text: "Using github › get_file" });
});

// ----- folding ----------------------------------------------------------------------

test("folding keeps the plan, the latest calls with their outcome, the counts and Claude's latest words", () => {
  let progress = foldProgress(
    undefined,
    batch(0, 4, [
      { l: 0, t: "init", model: "claude-opus-5-5" },
      { l: 1, t: "text", text: "Let me look at the layout first." },
      { l: 1, t: "tool", id: "t1", name: "TodoWrite", input: { todos: [{ content: "Add the page", status: "in_progress", activeForm: "Adding the page" }, { content: "Run the tests", status: "pending" }] } },
      { l: 2, t: "tool", id: "t2", name: "Edit", input: { path: "src/page.tsx" } },
      { l: 3, t: "tool", id: "t3", name: "Bash", input: { command: "npm test" } },
    ]),
    at(1),
  );
  assert.equal(progress.model, "claude-opus-5-5");
  assert.equal(currentPlanItem(progress)?.active, "Adding the page");
  assert.deepEqual(progress.plan.map((item) => item.status), ["in_progress", "pending"]);
  assert.equal(latestAction(progress)?.text, "Running npm test");
  assert.equal(latestAction(progress)?.running, true);
  assert.deepEqual(progress.note, { text: "Let me look at the layout first.", at: at(1) });

  progress = foldProgress(
    progress,
    batch(4, 7, [
      { l: 4, t: "result", id: "t2", error: false },
      { l: 5, t: "result", id: "t3", error: true },
      { l: 6, t: "tool", id: "t4", name: "Edit", input: { path: "src/page.tsx" } },
      { l: 6, t: "tool", id: "t5", name: "Read", input: { path: "README.md" }, sub: true },
    ]),
    at(2),
  );
  assert.deepEqual(progress.counts, { tools: 5, commands: 1, failedCommands: 1, files: ["src/page.tsx"] });
  assert.equal(progress.recent.find((action) => action.id === "t3")?.error, true);
  // The main agent's call running beats a sub-agent's.
  assert.equal(latestAction(progress)?.id, "t4");
  assert.equal(progress.lines, 7);
  assert.equal(progress.startedAt, at(1));
  assert.equal(progress.updatedAt, at(2));

  // A batch sent again (a retry) is folded once; a partly new one adds only its new lines.
  const again = foldProgress(progress, batch(4, 8, [{ l: 5, t: "result", id: "t3", error: true }, { l: 7, t: "tool", id: "t6", name: "Bash", input: { command: "npm run lint" } }]), at(3));
  assert.equal(again.counts.failedCommands, 1);
  assert.equal(again.counts.commands, 2);

  const ended = foldProgress(again, batch(8, 9, [{ l: 8, t: "end", subtype: "success", turns: 9, cost: 1.5 }]), at(4));
  assert.deepEqual(ended.end, { at: at(4), error: false, subtype: "success", turns: 9, cost: 1.5 });
  assert.ok(ended.recent.every((action) => !action.running));

  // Another hand-over starts afresh.
  const next = foldProgress(ended, batch(0, 1, [{ l: 0, t: "init" }], "m1-feedf00d"), at(5));
  assert.equal(next.dispatchId, "m1-feedf00d");
  assert.deepEqual(next.plan, []);
  assert.equal(next.counts.tools, 0);
  assert.equal(next.startedAt, at(5));
});

test("a plan kept with tasks follows their creation, their ids and their updates", () => {
  let progress = foldProgress(
    undefined,
    batch(0, 3, [
      { l: 0, t: "tool", id: "c1", name: "TaskCreate", input: { subject: "Read the code", activeForm: "Reading the code" } },
      { l: 0, t: "tool", id: "c2", name: "TaskCreate", input: { subject: "Add the page" } },
      { l: 1, t: "result", id: "c1", error: false, task: "7" },
      { l: 1, t: "result", id: "c2", error: false },
      { l: 2, t: "tool", id: "u1", name: "TaskUpdate", input: { taskId: "7", status: "in_progress" } },
    ]),
    at(1),
  );
  assert.deepEqual(progress.plan, [
    { id: "7", text: "Read the code", status: "in_progress", active: "Reading the code" },
    { id: "2", text: "Add the page", status: "pending" },
  ]);
  // Plan calls are the plan, not the list of what Claude did.
  assert.deepEqual(progress.recent, []);
  progress = foldProgress(
    progress,
    batch(3, 4, [
      { l: 3, t: "tool", id: "u2", name: "TaskUpdate", input: { taskId: "7", status: "completed" } },
      { l: 3, t: "tool", id: "u3", name: "TaskUpdate", input: { taskId: "2", status: "deleted" } },
    ]),
    at(2),
  );
  assert.deepEqual(progress.plan.map((item) => [item.text, item.status]), [["Read the code", "completed"]]);
  assert.deepEqual(progress.creating, {});
});

test("the recent calls and the edited files stay bounded however long Claude works", () => {
  const events = Array.from({ length: 400 }, (_, i) => ({ l: i, t: "tool", id: `t${i}`, name: "Write", input: { path: `src/file-${i}.ts` } }));
  const progress = foldProgress(undefined, batch(0, 400, events), at(1));
  assert.equal(progress.recent.length, 30);
  assert.equal(progress.recent.at(-1)?.id, "t399");
  assert.equal(progress.counts.files.length, 200);
  assert.equal(progress.counts.tools, 400);
});

// ----- the token --------------------------------------------------------------------

test("the progress token is random, and only its hash is kept and compared", () => {
  const first = progressToken();
  const second = progressToken();
  assert.notEqual(first.token, second.token);
  assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(first.hash, hashProgressToken(first.token));
  assert.ok(progressTokenMatches(first.token, first.hash));
  assert.ok(!progressTokenMatches(second.token, first.hash));
  assert.ok(!progressTokenMatches(first.token, "not-a-hash"));
});

test("the progress URL is Kairen's public https address, else its Vercel production domain", () => {
  const env = (values: Record<string, string>) => values as NodeJS.ProcessEnv;
  const logged: string[] = [];
  const logger = { log: (_level: string, _event: string, fields: Record<string, unknown> = {}) => void logged.push(String(fields.message)) };
  assert.equal(progressUrlFromEnv(env({ KAIREN_PUBLIC_URL: "https://kairen.example.com/" })), "https://kairen.example.com/api/runner/progress");
  assert.equal(progressUrlFromEnv(env({ VERCEL_PROJECT_PRODUCTION_URL: "kairen-snapnotes.vercel.app" })), "https://kairen-snapnotes.vercel.app/api/runner/progress");
  assert.equal(progressUrlFromEnv(env({ KAIREN_PUBLIC_URL: "https://kairen.example.com", VERCEL_PROJECT_PRODUCTION_URL: "other.vercel.app" })), "https://kairen.example.com/api/runner/progress");
  assert.equal(progressUrlFromEnv(env({})), undefined);
  assert.equal(progressUrlFromEnv(env({ KAIREN_PUBLIC_URL: "http://localhost:3000" }), logger as never), undefined);
  assert.equal(logged.length, 1);
});

// ----- end to end -------------------------------------------------------------------

test("a hand-over gives the runner a token for its progress; Kairen takes the batches of that hand-over only, while it can run", async () => {
  let now = new Date(Date.parse(T0));
  const github = new FakeGitHub();
  const runner = new FakeGitHub({ owner: "acme", name: "kairen", defaultBranch: "main" });
  runner.setFile(`.github/workflows/${RUNNER_WORKFLOW}`, "name: Kairen developer\n");
  for (const secret of ["ANTHROPIC_API_KEY", "KAIREN_GITHUB_APP_ID", "KAIREN_GITHUB_APP_PRIVATE_KEY"]) runner.secrets.add(secret);
  const harness = createHarness({ github, runner, progressUrl: "https://kairen.example/api/runner/progress", now: () => now });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Export notes as Markdown");

  const [{ inputs }] = runner.dispatches;
  assert.equal(inputs.progress_url, "https://kairen.example/api/runner/progress");
  assert.match(inputs.progress_token, /^[A-Za-z0-9_-]{43}$/);
  const mission = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(mission.dispatch?.runner?.progressTokenHash, hashProgressToken(inputs.progress_token));
  // The token itself is nowhere in what Kairen keeps.
  assert.doesNotMatch(JSON.stringify(mission), new RegExp(inputs.progress_token));

  const body = (dispatch: string, from = 0) => ({
    mission_id: mission.id,
    dispatch_id: dispatch,
    from,
    to: from + 2,
    events: [
      { l: from, t: "tool", id: `t${from}`, name: "Edit", input: { path: "src/export.ts" } },
      { l: from + 1, t: "tool", id: `u${from}`, name: "TodoWrite", input: { todos: [{ content: "Write the exporter", status: "in_progress" }] } },
    ],
  });
  const record = (token: string | undefined, payload: unknown) => harness.service.recordRunnerProgress(token, payload);
  assert.equal(await record("x".repeat(43), body(inputs.dispatch_id)), "unauthorized");
  assert.equal(await record(undefined, body(inputs.dispatch_id)), "unauthorized");
  assert.equal(await record(inputs.progress_token, { nonsense: true }), "invalid");
  assert.equal(await record(inputs.progress_token, body("m1-00000000")), "gone");
  assert.equal(await record(inputs.progress_token, { ...body(inputs.dispatch_id), mission_id: "no-such-mission" }), "gone");
  assert.equal(await record(inputs.progress_token, body(inputs.dispatch_id)), "accepted");

  const view = await harness.service.missionView(OWNER, project.slug, number);
  assert.equal(view.progress?.dispatchId, inputs.dispatch_id);
  assert.deepEqual(view.progress?.counts.files, ["src/export.ts"]);
  assert.equal(view.progress?.plan[0]?.text, "Write the exporter");

  // Past any run's length after the hand-over, the batches are refused.
  now = new Date(Date.parse(mission.dispatch!.at) + PROGRESS_WINDOW_MS + 1);
  assert.equal(await record(inputs.progress_token, body(inputs.dispatch_id, 2)), "gone");

  // Not while the runner may still be starting on it: a second run would only work beside the first.
  now = new Date(Date.parse(T0) + 60_000);
  assert.equal((await harness.service.unblockDevelopment(OWNER, project.slug, number, "hand_over")).result.ok, false);
  assert.equal(runner.dispatches.length, 1);

  // Handed over again: the first run's token and dispatch are done with.
  now = new Date(Date.parse(T0) + NO_RUN_AFTER_MS + 60_000);
  assert.equal((await harness.service.unblockDevelopment(OWNER, project.slug, number, "hand_over")).result.ok, true);
  await harness.settle(project);
  assert.equal(runner.dispatches.length, 2);
  const second = runner.dispatches[1].inputs;
  assert.notEqual(second.progress_token, inputs.progress_token);
  assert.equal(await record(inputs.progress_token, body(inputs.dispatch_id, 2)), "gone");
  assert.equal(await record(inputs.progress_token, body(second.dispatch_id)), "unauthorized");
  // The screen shows no progress of an earlier hand-over.
  assert.equal((await harness.service.missionView(OWNER, project.slug, number)).progress, undefined);
  assert.equal(await record(second.progress_token, body(second.dispatch_id)), "accepted");
  assert.equal((await harness.service.missionView(OWNER, project.slug, number)).progress?.dispatchId, second.dispatch_id);
});

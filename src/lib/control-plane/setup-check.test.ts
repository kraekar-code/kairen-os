import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createGitHubCodingAgent, developmentInstructions, withBudgetLine } from "./agents/github-coding-agent";
import { describeAgents } from "./agents/catalog";
import { CHECK_STEPS, claudeWorkflow, credentialSecrets, KEY_SCRIPT, prepareClaudeCode, SETTINGS_SCRIPT, USAGE_SCRIPT } from "./github/developer-setup";
import { FakeGitHub } from "./github/fake";
import { inspectClaudeCode, startSetupCheck } from "./github/setup-check";
import type { DevelopmentInput } from "./agents/contracts";
import { createHarness, OWNER, simulationTeam } from "./test-harness";
import { nextStep, setupSteps } from "@/components/control/developer-setup";
import { BUILT_IN_PRICES, parseUsageComment } from "./usage";

/** ESLint's own YAML parser. */
const { load: parseYaml } = createRequire(join(process.cwd(), "package.json"))("js-yaml") as { load: (text: string) => unknown };

const OPTIONS = { bot: "kairen-app", apiKeyOnly: true };
const now = () => new Date().toISOString();

async function ready(): Promise<FakeGitHub> {
  const github = new FakeGitHub();
  github.secrets.add("ANTHROPIC_API_KEY");
  await prepareClaudeCode(github, OPTIONS);
  return github;
}

function finished(github: FakeGitHub, failedStep?: string) {
  const run = github.addWorkflowRun({ createdAt: now(), event: "workflow_dispatch", status: "completed", conclusion: failedStep ? "failure" : "success" });
  if (failedStep) {
    github.runJobs.set(run.id, [
      { id: 1, name: "check", status: "completed", conclusion: "failure", url: "u", steps: [{ number: 1, name: "Set up job", status: "completed", conclusion: "success" }, { number: 2, name: failedStep, status: "completed", conclusion: "failure" }] },
    ] as never);
  }
  return run;
}

/** Runs a workflow script as GitHub does, with fakes of `gh` and `curl` first on the path. */
function script(text: string, env: Record<string, string>, tools: Record<string, string> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "kairen-setup-"));
  for (const [name, body] of Object.entries(tools)) {
    writeFileSync(join(directory, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(directory, name), 0o755);
  }
  const output = join(directory, "output");
  writeFileSync(output, "");
  const result = spawnSync("bash", ["-e", "-c", text], { env: { PATH: `${directory}:${process.env.PATH}`, GITHUB_OUTPUT: output, SENT: join(directory, "sent"), ...env } as unknown as NodeJS.ProcessEnv, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout, output: readFileSync(output, "utf8"), sent: () => readFileSync(join(directory, "sent"), "utf8") };
}

test("a hosted account's workflow reads an API key only", () => {
  assert.deepEqual(credentialSecrets(claudeWorkflow(OPTIONS)), ["ANTHROPIC_API_KEY"]);
  assert.doesNotMatch(claudeWorkflow(OPTIONS), /OAUTH/);
});

test("the run takes its model and ceiling from the comment, and nothing else from it", () => {
  const read = (body: string) => script(SETTINGS_SCRIPT, { BODY: body }).output;
  assert.equal(read("@claude do it\n\nKairen-Budget: 10\n\nKairen-Model: claude-sonnet-5-5"), "model=claude-sonnet-5-5\nbudget=10\n");
  assert.equal(read("@claude do it"), "model=\nbudget=\n");
  assert.equal(read("Kairen-Budget: 10; echo no\nKairen-Budget: 0\nKairen-Budget: 5000\nKairen-Model: $(id)"), "model=\nbudget=\n");
});

test("the run's cost comes back in the line Kairen reads", () => {
  const directory = mkdtempSync(join(tmpdir(), "kairen-run-"));
  const file = join(directory, "messages.json");
  writeFileSync(
    file,
    JSON.stringify([
      { type: "system", subtype: "init" },
      { type: "result", subtype: "error_max_budget_usd", num_turns: 12, duration_ms: 90000, total_cost_usd: 1.23456, modelUsage: { "claude-haiku-5-5": { inputTokens: 1, outputTokens: 2, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 }, "claude-sonnet-5-5": { inputTokens: 10, outputTokens: 500, cacheReadInputTokens: 3000, cacheCreationInputTokens: 40 } } },
    ]),
  );
  const run = script(USAGE_SCRIPT, { FILE: file, THREAD: "7", GITHUB_REPOSITORY: "ada/notes", BILLING: "plan" }, { gh: 'echo "$@" >&2; cat > "$SENT"' });
  assert.equal(run.status, 0);
  const { body } = JSON.parse(run.sent()) as { body: string };
  assert.match(body, /^Claude Code run: 12 turns, \$1\.23\n/);
  const usage = parseUsageComment({ id: 1, body, url: "u", createdAt: now() }, BUILT_IN_PRICES)!;
  assert.deepEqual([usage.costUsd, usage.model, usage.inputTokens, usage.outputTokens, usage.cacheReadTokens, usage.billing], [1.23456, "claude-sonnet-5-5", 11, 502, 3000, "plan"]);

  // A run that never answered leaves nothing to say.
  writeFileSync(file, "[]");
  assert.equal(script(USAGE_SCRIPT, { FILE: file, THREAD: "7", GITHUB_REPOSITORY: "ada/notes" }, { gh: "exit 9" }).status, 0);
});

test("the key check fails on a refusal only, and never shows the key", () => {
  const curl = (status: string) => ({ curl: `echo "$@" > "$SENT"; printf ${status}` });
  const refused = script(KEY_SCRIPT, { KEY: "sk-ant-secret" }, curl("401"));
  assert.equal(refused.status, 1);
  assert.doesNotMatch(refused.stdout + refused.sent(), /sk-ant-secret/);
  assert.equal(script(KEY_SCRIPT, { KEY: "sk-ant-secret" }, curl("200")).status, 0);
  assert.equal(script(KEY_SCRIPT, { KEY: "sk-ant-secret" }, { curl: "printf 000; exit 6" }).status, 0);
  assert.equal(script(KEY_SCRIPT, { KEY: "" }, curl("401")).status, 0);
});

test("the workflow is valid YAML, with its scripts whole", () => {
  for (const options of [{}, OPTIONS]) {
    const { jobs } = parseYaml(claudeWorkflow(options)) as { jobs: Record<string, { steps: { run?: string }[] }> };
    const runs = (job: string) => jobs[job].steps.map((step) => step.run);
    assert.equal((jobs.claude as { name?: string }).name, "Claude Code");
    assert.ok(runs("claude").includes(`${SETTINGS_SCRIPT}\n`) && runs("claude").includes(`${USAGE_SCRIPT}\n`) && runs("check").includes(`${KEY_SCRIPT}\n`));
  }
});

test("the guide reads each step from GitHub, and only a successful run says it is ready", async () => {
  const empty = await inspectClaudeCode(new FakeGitHub(), OPTIONS);
  assert.deepEqual([empty.workflow.status, empty.secret.status, empty.check.status, empty.ready], ["missing", "missing", "never", false]);
  assert.equal(nextStep(setupSteps(empty)), "workflow");

  const github = await ready();
  const waiting = await inspectClaudeCode(github, OPTIONS);
  assert.deepEqual([waiting.workflow.status, waiting.secret.status, waiting.check.status, waiting.ready], ["installed", "present", "never", false]);
  assert.equal(setupSteps(waiting).app, "unknown");
  assert.equal(nextStep(setupSteps(waiting)), "check");

  // A mission's run is not the check.
  github.addWorkflowRun({ createdAt: now(), event: "issue_comment", status: "completed", conclusion: "success" });
  assert.equal((await inspectClaudeCode(github, OPTIONS)).check.status, "never");

  finished(github);
  const passed = await inspectClaudeCode(github, OPTIONS);
  assert.equal(passed.ready, true);
  assert.equal(setupSteps(passed).app, "done");

  // An outdated workflow is brought up to date first.
  const current = (await github.getFile(".github/workflows/claude.yml", "main"))!.content;
  github.setFile(".github/workflows/claude.yml", `${current}# older`);
  assert.equal((await inspectClaudeCode(github, OPTIONS)).ready, false);
  github.setFile(".github/workflows/claude.yml", current);

  // The key removed since: no longer ready, whatever the last check said.
  github.secrets.clear();
  assert.equal((await inspectClaudeCode(github, OPTIONS)).ready, false);
});

test("a failed check names the step to go back to", async () => {
  for (const [step, cause] of [[CHECK_STEPS.secret, "secret"], [CHECK_STEPS.key, "secret"], [CHECK_STEPS.claude, "app"], [CHECK_STEPS.answer, "app"], ["Set up job 2", undefined]] as const) {
    const github = await ready();
    finished(github, step);
    const inspection = await inspectClaudeCode(github, OPTIONS);
    assert.equal(inspection.check.status === "failed" ? (inspection.check.cause ?? "none") : "", cause ?? "none", step);
    assert.equal(nextStep(setupSteps(inspection)), cause ?? "check");
  }
});

test("the check starts once, on the default branch, and only when it can work", async () => {
  const pause = async () => {};
  const without = new FakeGitHub();
  const blocked = await startSetupCheck(without, OPTIONS, pause);
  assert.equal(blocked.ok, false);
  assert.match(blocked.message, /ANTHROPIC_API_KEY/);
  assert.doesNotMatch(blocked.message, /subscription/);
  assert.equal(without.dispatches.length, 0);

  const github = await ready();
  assert.equal((await startSetupCheck(github, OPTIONS, async () => void github.addWorkflowRun({ createdAt: now(), event: "workflow_dispatch", status: "queued", conclusion: null }))).ok, true);
  assert.deepEqual(github.dispatches, [{ workflow: "claude.yml", ref: "main", inputs: {} }]);
  // A second click while it runs pays nothing more.
  assert.match((await startSetupCheck(github, OPTIONS, pause)).message, /already running/);
  assert.equal(github.dispatches.length, 1);

  const forbidden = await ready();
  forbidden.dispatchForbidden = true;
  assert.match((await startSetupCheck(forbidden, OPTIONS, pause)).message, /Actions: Read and write/);
});

test("a repository's own workflow is neither rewritten nor said to be checked", async () => {
  const github = new FakeGitHub();
  github.secrets.add("MY_KEY");
  github.setFile(".github/workflows/ai.yml", "uses: anthropics/claude-code-action@v1\n  anthropic_api_key: ${{ secrets.MY_KEY }}\n");
  const deaf = await inspectClaudeCode(github, OPTIONS);
  assert.equal(deaf.ready, false);
  assert.match(deaf.workflow.status === "own" ? deaf.workflow.problem! : "", /allowed_bots: "kairen-app"/);
  github.setFile(".github/workflows/ai.yml", 'uses: anthropics/claude-code-action@v1\n  allowed_bots: "kairen-app"\n  anthropic_api_key: ${{ secrets.MY_KEY }}\n');
  const own = await inspectClaudeCode(github, OPTIONS);
  assert.deepEqual([own.ready, own.check.status, own.secret.names], [true, "unavailable", ["MY_KEY"]]);
  assert.equal((await startSetupCheck(github, OPTIONS, async () => {})).ok, false);
  assert.equal(github.dispatches.length + github.fileCommits.length, 0);
});

test("a mention carries the run's ceiling, except a marathon's", () => {
  const input = (values: Partial<DevelopmentInput>) => ({ spec: { size: "small" }, feedback: [], ...values }) as unknown as DevelopmentInput;
  assert.match(withBudgetLine("x", input({})), /\n\nKairen-Budget: 4$/);
  assert.match(withBudgetLine("x", input({ feedback: ["fix"] })), /Kairen-Budget: 5$/);
  assert.equal(withBudgetLine("x", input({ marathon: {} as never })), "x");
  const task = { mission: { id: "m", number: 1, title: "t", request: "r", type: "feature", corrections: 0 }, spec: { summary: "s", acceptanceCriteria: [], impactedAreas: [], outOfScope: [], designRequired: false }, branch: "b", feedback: [] } as unknown as DevelopmentInput;
  assert.match(developmentInstructions("@claude", task, "main"), /only what is pushed is kept/);
});

test("the service answers a project's owner only, and Claude Code offers separate accounts the Developer's seat alone", async () => {
  const github = await ready();
  const claude = createGitHubCodingAgent("@claude", "Claude Code", {
    prepare: (repo) => prepareClaudeCode(repo, OPTIONS),
    setup: { inspect: (repo) => inspectClaudeCode(repo, OPTIONS), check: (repo) => startSetupCheck(repo, OPTIONS, async () => {}) },
  });
  const harness = createHarness({ github, providers: { claude_code: claude } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  assert.equal(harness.service.hasDeveloperSetup(project), true);
  assert.equal((await harness.service.developerSetup(OWNER, project.slug)).inspection?.workflow.status, "installed");
  await assert.rejects(harness.service.developerSetup("someone", project.slug));
  await assert.rejects(harness.service.checkDeveloper("someone", project.slug));
  assert.equal(github.dispatches.length, 0);
  assert.equal((await harness.service.checkDeveloper(OWNER, project.slug)).ok, true);
  assert.equal(github.dispatches.length, 1);

  const roles = (developerOnly: boolean) => describeAgents({ models: [], githubAccess: "app", developerOnly }).find((agent) => agent.id === "claude-code")!.roles;
  assert.deepEqual(roles(true), ["developer"]);
  assert.ok(roles(false).includes("qa"));
});

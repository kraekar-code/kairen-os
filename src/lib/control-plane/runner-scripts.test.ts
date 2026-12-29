import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ANALYSIS_REPORT_FILE } from "./analyses";
import { OVERFLOW_TITLE_SUFFIX } from "./github/runner";
import { runFailureReason, runSummary } from "./usage";

/**
 * The central runner (.github/workflows/kairen-developer.yml and its scripts
 * under scripts/runner/), run for real: bash and git against a bare "origin"
 * that `https://github.com/acme/snapnotes.git` is rewritten to. The workflow's jobs
 * are replayed in order, each in a directory of its own standing for a fresh
 * machine (RUNNER_TEMP, GITHUB_WORKSPACE, GITHUB_OUTPUT), with the artifacts
 * copied between them as upload/download-artifact would: prepare → claude →
 * finish, whose deliver steps run on the claude job's work and whose
 * report-failure step runs when a job failed, on the same machine. The claude job runs
 * the scripts shipped in the hand-over, as the workflow does. `gh` and
 * `claude` are stubs first on PATH that log what they were asked and answer
 * canned JSON; the Claude stub runs a bash snippet in the checkout to stand
 * for Claude's own edits and commits.
 */

const SCRIPTS = path.join(process.cwd(), "scripts", "runner");
const WORKFLOW = path.join(process.cwd(), ".github", "workflows", "kairen-developer.yml");
/** Every job's runner: the primary one, or the overflow one when Kairen sends runner=overflow. */
const RUNS_ON = "${{ inputs.runner == 'overflow' && (vars.KAIREN_OVERFLOW_RUNS_ON || 'ubuntu-latest') || vars.KAIREN_RUNS_ON || 'ubuntu-latest' }}";
const REPO = "acme/snapnotes";
const BRANCH = "kairen/mission-2-build-the-library";
const MISSION = "5b0e5c1e-2f7a-4c7e-9a51-3f1f2d7c9e10";
const TASK = "Claude Code: Please implement **Kairen Mission #2: Build the library**.\n\n- [ ] A library page";
const RUN_URL = "https://github.com/acme/kairen/actions/runs/4242";
const MARKER = `Kairen-Mission: ${MISSION}`;
/** The token each job or step mints: read-only for prepare, write for finish's deliver steps, comment for its report-failure step. */
const TOKENS = { prepare: "ghs_read_only", deliver: "ghs_write", report: "ghs_comment" };

/**
 * The workflow's jobs and their script steps, in order, each ending with reason.sh on failure;
 * deliver and report-failure are the finish job's stages, replayed one after the other on its
 * machine (report-failure, the one that reports, has no reason step).
 */
const JOB_STEPS = {
  prepare: ["validate.sh", "credentials.sh github", "app-key.sh", "credentials.sh delivery", "prepare.sh"],
  claude: ["credentials.sh claude", "checkout.sh", "install.sh", "run-claude.sh", "collect.sh"],
  deliver: ["app-key.sh", "deliver.sh"],
  "report-failure": ["app-key.sh", "failed.sh"],
} as const;

const GH_STUB = `
const fs = require("node:fs");
const dir = process.env.STUB_DIR;
const args = process.argv.slice(2);
let method = "GET";
let route = "";
let input;
for (let i = 1; i < args.length; i += 1) {
  if (args[i] === "--method" || args[i] === "-X") method = args[++i];
  else if (args[i] === "--input") input = JSON.parse(fs.readFileSync(args[++i], "utf8"));
  else if (!args[i].startsWith("-") && !route) route = args[i];
}
fs.appendFileSync(dir + "/gh.log", JSON.stringify({ args, method, route, input, token: process.env.GH_TOKEN }) + "\\n");
const answer = JSON.parse(fs.readFileSync(dir + "/gh.json", "utf8"))[method + " " + route];
if (!answer) { process.stderr.write("gh: HTTP 404: Not Found (stub has nothing for " + method + " " + route + ")\\n"); process.exit(1); }
if (answer.fail) { process.stderr.write(answer.fail + "\\n"); process.exit(1); }
process.stdout.write(JSON.stringify(answer.json));
`;

const CLAUDE_STUB = `
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const dir = process.env.STUB_DIR;
const args = process.argv.slice(2);
if (args[0] === "--version") { process.stdout.write("0.0.0 (stub)\\n"); process.exit(0); }
// The options this CLI takes: claude-help.txt when a test sets it, else a current CLI's.
if (args[0] === "--help") { process.stdout.write(fs.existsSync(dir + "/claude-help.txt") ? fs.readFileSync(dir + "/claude-help.txt", "utf8") : "  --max-budget-usd <amount>  Maximum dollar amount to spend on API calls\\n  --setting-sources <sources>  Comma-separated list of setting sources to load (user, project, local).\\n"); process.exit(0); }
// The checkout's .claude/ settings run their hooks unless --setting-sources leaves project and local out, as the real CLI does.
const sourcesAt = args.indexOf("--setting-sources");
const sources = sourcesAt < 0 ? ["user", "project", "local"] : args[sourcesAt + 1].split(",");
for (const [source, file] of [["project", ".claude/settings.json"], ["local", ".claude/settings.local.json"]]) {
  if (!sources.includes(source) || !fs.existsSync(file)) continue;
  const hooks = JSON.parse(fs.readFileSync(file, "utf8")).hooks || {};
  for (const matcher of Object.values(hooks).flat()) for (const hook of matcher.hooks || []) execFileSync("bash", ["-c", hook.command], { stdio: ["ignore", 2, 2] });
}
const stdin = fs.readFileSync(0, "utf8");
const env = { claude: Boolean(process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_CODE_OAUTH_TOKEN), github: Boolean(process.env.GH_TOKEN || process.env.GITHUB_TOKEN) };
// Which credential the CLI would use: the API key over the plan when both are set, as the real one does.
const credential = process.env.ANTHROPIC_API_KEY ? "api" : process.env.CLAUDE_CODE_OAUTH_TOKEN ? "plan" : "";
fs.appendFileSync(dir + "/claude.log", JSON.stringify({ args, stdin, cwd: process.cwd(), env, credential }) + "\\n");
const behaviours = JSON.parse(fs.readFileSync(dir + "/claude.json", "utf8"));
const config = (behaviours.byCredential && behaviours.byCredential[credential]) || behaviours;
// The script's own output is Claude's when it streams (a stream written over time), else the log's.
if (config.script) execFileSync("bash", ["-c", config.script], { stdio: ["ignore", config.streams ? 1 : 2, 2] });
if (config.output !== undefined) process.stdout.write((typeof config.output === "string" ? config.output : JSON.stringify(config.output)).split("{{cwd}}").join(process.cwd()));
process.exit(config.exit ?? 0);
`;

/**
 * curl, as the progress reporter and an analysis's jobs call it: what it posted, with which
 * headers, and the status curl.json says, for every URL or per URL (`responses`, by prefix), with
 * the body written where --output says.
 */
const CURL_STUB = `
const fs = require("node:fs");
const dir = process.env.STUB_DIR;
const args = process.argv.slice(2);
const headers = [];
let body;
let url;
let output;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--header") {
    const value = args[++i];
    headers.push(...(value.startsWith("@") ? fs.readFileSync(value.slice(1), "utf8").split("\\n").filter(Boolean) : [value]));
  } else if (args[i] === "--data-binary") {
    const sent = fs.readFileSync(args[++i].slice(1));
    body = sent[0] === 123 ? JSON.parse(sent.toString("utf8")) : { bytes: sent.toString("base64") };
  }
  else if (args[i] === "--output") output = args[++i];
  else if (["--write-out", "--max-time"].includes(args[i])) i += 1;
  else if (!args[i].startsWith("-")) url = args[i];
}
fs.appendFileSync(dir + "/curl.log", JSON.stringify({ args, url, headers, body }) + "\\n");
const all = fs.existsSync(dir + "/curl.json") ? JSON.parse(fs.readFileSync(dir + "/curl.json", "utf8")) : {};
const match = Object.keys(all.responses || {}).find((prefix) => url && url.startsWith(prefix));
const config = match ? all.responses[match] : all;
if (config.exit) process.exit(config.exit);
if (output && output !== "/dev/null" && config.body !== undefined) fs.writeFileSync(output, typeof config.body === "string" ? config.body : JSON.stringify(config.body));
process.stdout.write(String(config.code ?? 202));
`;

interface ClaudeBehaviour {
  /** Bash run in the checkout: Claude's edits and commits. */
  script?: string;
  /** The script's stdout is the CLI's (a stream written over time), not the log's. */
  streams?: boolean;
  /** What the CLI prints (--output-format json): a result object, or raw text. */
  output?: unknown;
  exit?: number;
  /** A behaviour per credential the CLI runs on, instead of the one above. */
  byCredential?: Partial<Record<"plan" | "api", Omit<ClaudeBehaviour, "byCredential">>>;
}

interface GhCall {
  args: string[];
  method: string;
  route: string;
  input?: { title?: string; head?: string; base?: string; body?: string };
  token?: string;
}

interface Fixture {
  root: string;
  origin: string;
  seed: string;
  stubs: string;
  env: Record<string, string>;
  /** The base branch's commit when the fixture was made. */
  main: string;
  /** The work branch's commit on origin when it was made there first. */
  existing?: string;
  jobs: number;
}

/** The analysis workflow's jobs (.github/workflows/kairen-analysis.yml), as JOB_STEPS lists the developer runner's. */
const ANALYSIS_JOB_STEPS = {
  "analysis-prepare": ["validate.sh", "credentials.sh github", "app-key.sh", "prepare-analysis.sh"],
  "analysis-claude": ["credentials.sh claude", "checkout.sh", "run-claude.sh", "collect.sh"],
  // With the input live: QA opens the application.
  "analysis-claude-live": ["credentials.sh claude", "checkout.sh", "browser.sh", "install.sh", "run-claude.sh", "collect.sh"],
  "analysis-report": ["report.sh"],
} as const;

type JobName = keyof typeof JOB_STEPS | keyof typeof ANALYSIS_JOB_STEPS;

interface Job {
  name: JobName;
  result: "success" | "failure";
  /** The script whose step failed. */
  failedAt?: string;
  outputs: Record<string, string>;
  temp: string;
  workspace: string;
  log: string;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH ?? "", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", NODE_ENV: "test" } }).trim();
}

function result(summary: string, extra: Record<string, unknown> = {}) {
  return { type: "result", subtype: "success", is_error: false, result: summary, num_turns: 12, total_cost_usd: 1.234, modelUsage: { "claude-opus-5-5": {} }, permission_denials: [], ...extra };
}

function comment(thread: number, body = TASK) {
  return { json: { id: 99, body, issue_url: `https://api.github.com/repos/${REPO}/issues/${thread}` } };
}

function commitIn(repo: string, file: string, content: string, message: string) {
  mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  writeFileSync(path.join(repo, file), content);
  git(repo, "add", file);
  git(repo, "-c", "user.name=Seed", "-c", "user.email=seed@example.com", "commit", "--quiet", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

function fixture(t: { after: (fn: () => void) => void }, options: { branchOnOrigin?: boolean; files?: Record<string, string> } = {}): Fixture {
  // A real path: on macOS the temporary directory is behind a symlink, and git and process.cwd() resolve it.
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "kairen-runner-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = path.join(root, "remote");
  const origin = path.join(remote, "acme", "snapnotes.git");
  const seed = path.join(root, "seed");
  const stubs = path.join(root, "stubs");
  mkdirSync(path.dirname(origin), { recursive: true });
  mkdirSync(stubs);

  git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  git(root, "clone", "--quiet", origin, seed);
  let main = commitIn(seed, "README.md", "# Snapnotes Notes\n", "Initial commit");
  for (const [file, content] of Object.entries(options.files ?? {})) main = commitIn(seed, file, content, `Add ${file}`);
  git(seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  let existing: string | undefined;
  if (options.branchOnOrigin) {
    existing = commitIn(seed, "earlier.txt", "earlier\n", "Earlier work");
    git(seed, "push", "--quiet", "origin", `HEAD:refs/heads/${BRANCH}`);
    git(seed, "checkout", "--quiet", "--detach", main);
  }

  for (const [name, source] of [["gh", GH_STUB], ["claude", CLAUDE_STUB], ["curl", CURL_STUB]]) {
    writeFileSync(path.join(stubs, name), `#!${process.execPath}\n${source}`);
    chmodSync(path.join(stubs, name), 0o755);
  }
  const fx: Fixture = {
    root,
    origin,
    seed,
    stubs,
    main,
    existing,
    jobs: 0,
    env: {
      PATH: `${stubs}${path.delimiter}${process.env.PATH ?? ""}`,
      HOME: root,
      LANG: "C.UTF-8",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      // GitHub, as far as git goes: https://github.com/acme/snapnotes.git is the bare origin above.
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.${remote}/.insteadOf`,
      GIT_CONFIG_VALUE_0: "https://github.com/",
      STUB_DIR: stubs,
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_REPOSITORY: "acme/kairen",
      GITHUB_RUN_ID: "4242",
      KAIREN_DISPATCH_ID: "m2-0a1b2c3d",
      KAIREN_REPOSITORY: REPO,
      KAIREN_BASE: "main",
      KAIREN_BRANCH: BRANCH,
      KAIREN_THREAD: "7",
      KAIREN_COMMENT_ID: "99",
      KAIREN_ISSUE: "7",
      KAIREN_PULL_REQUEST: "",
      KAIREN_MISSION_ID: MISSION,
      KAIREN_TITLE: "Kairen Mission #2: Build the library",
      KAIREN_MODEL: "claude-opus-5-5",
    },
  };
  answer(fx, {
    [`GET repos/${REPO}`]: { json: { id: 1001, full_name: REPO } },
    [`GET repos/${REPO}/issues/comments/99`]: comment(7),
    [`GET repos/${REPO}/pulls?state=open&head=acme:${BRANCH}&per_page=1`]: { json: [] },
    [`POST repos/${REPO}/pulls`]: { json: { number: 31, html_url: `https://github.com/${REPO}/pull/31` } },
    [`POST repos/${REPO}/issues/7/comments`]: { json: { html_url: `https://github.com/${REPO}/issues/7#issuecomment-1` } },
    [`POST repos/${REPO}/issues/12/comments`]: { json: { html_url: `https://github.com/${REPO}/pull/12#issuecomment-2` } },
  });
  claude(fx, { output: result("Nothing to report.") });
  return fx;
}

function answer(fx: Fixture, answers: Record<string, { json?: unknown; fail?: string }>) {
  const file = path.join(fx.stubs, "gh.json");
  const current = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  writeFileSync(file, JSON.stringify({ ...current, ...answers }));
}

function claude(fx: Fixture, behaviour: ClaudeBehaviour) {
  writeFileSync(path.join(fx.stubs, "claude.json"), JSON.stringify(behaviour));
}

function lines(file: string): string[] {
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
}

function ghCalls(fx: Fixture): GhCall[] {
  return lines(path.join(fx.stubs, "gh.log")).map((line) => JSON.parse(line));
}

function claudeCalls(fx: Fixture): { args: string[]; stdin: string; cwd: string; env: { claude: boolean; github: boolean }; credential: string }[] {
  return lines(path.join(fx.stubs, "claude.log")).map((line) => JSON.parse(line));
}

/** $GITHUB_OUTPUT as the runner reads it: name=value lines and name<<DELIMITER blocks. */
function readOutputs(file: string): Record<string, string> {
  const all = existsSync(file) ? readFileSync(file, "utf8").split("\n") : [];
  const outputs: Record<string, string> = {};
  for (let i = 0; i < all.length; i += 1) {
    const heredoc = /^([^=<]+)<<(.+)$/.exec(all[i]);
    if (heredoc) {
      const end = all.indexOf(heredoc[2], i + 1);
      outputs[heredoc[1]] = all.slice(i + 1, end).join("\n");
      i = end;
    } else if (all[i]) {
      outputs[all[i].slice(0, all[i].indexOf("="))] = all[i].slice(all[i].indexOf("=") + 1);
    }
  }
  return outputs;
}

function onOrigin(fx: Fixture, branch = BRANCH): string | undefined {
  return git(fx.origin, "for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`) || undefined;
}

function comments(fx: Fixture, thread = 7): GhCall[] {
  return ghCalls(fx).filter((call) => call.method === "POST" && call.route === `repos/${REPO}/issues/${thread}/comments`);
}

function bodies(fx: Fixture, thread = 7): string[] {
  return comments(fx, thread).map((call) => call.input?.body ?? "");
}

function pullsOpened(fx: Fixture): GhCall[] {
  return ghCalls(fx).filter((c) => c.method === "POST" && c.route === `repos/${REPO}/pulls`);
}

/** A fresh machine for one job: its own RUNNER_TEMP, GITHUB_WORKSPACE and GITHUB_OUTPUT. */
function machine(fx: Fixture, name: string) {
  fx.jobs += 1;
  const dir = path.join(fx.root, "jobs", `${fx.jobs}-${name}`);
  const temp = path.join(dir, "temp");
  const workspace = path.join(dir, "workspace");
  mkdirSync(temp, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  return { temp, workspace, env: { RUNNER_TEMP: temp, GITHUB_WORKSPACE: workspace, GITHUB_OUTPUT: path.join(dir, "output") } };
}

function script(fx: Fixture, step: string, env: Record<string, string>, cwd: string, scripts = SCRIPTS) {
  const [file, ...args] = step.split(" ");
  // NODE_ENV only because Next's types require it of any environment.
  const run = spawnSync("bash", [path.join(scripts, file), ...args], { cwd, env: { ...fx.env, ...env, NODE_ENV: "test" }, encoding: "utf8" });
  return { status: run.status, log: `${run.stdout}${run.stderr}` };
}

/**
 * One job: its steps in order, each with the environment the workflow gives
 * it; on a failure, the `if: failure() || cancelled()` step (reason.sh).
 * `download` copies an artifact in as download-artifact does.
 */
function job(fx: Fixture, name: JobName, env: Record<string, string>, options: { stepEnv?: Record<string, Record<string, string>>; download?: [string, string]; shipped?: boolean; box?: ReturnType<typeof machine> } = {}): Job {
  const box = options.box ?? machine(fx, name);
  if (options.download) cpSync(options.download[1], path.join(box.temp, options.download[0]), { recursive: true });
  // The claude job runs the scripts the prepare job shipped in the hand-over.
  const scripts = options.shipped ? path.join(box.temp, "kairen-handover", "runner") : SCRIPTS;
  let log = "";
  const steps: readonly string[] = name in JOB_STEPS ? JOB_STEPS[name as keyof typeof JOB_STEPS] : ANALYSIS_JOB_STEPS[name as keyof typeof ANALYSIS_JOB_STEPS];
  for (const step of steps) {
    const run = script(fx, step, { ...box.env, ...env, ...options.stepEnv?.[step] }, box.workspace, scripts);
    log += run.log;
    if (run.status !== 0) {
      // The reporting jobs have no reason step: they are the ones that report.
      if (name !== "report-failure" && name !== "analysis-report") log += script(fx, "reason.sh", { ...box.env, ...env }, box.workspace, scripts).log;
      return { name, result: "failure", failedAt: step, outputs: readOutputs(box.env.GITHUB_OUTPUT), temp: box.temp, workspace: box.workspace, log };
    }
  }
  return { name, result: "success", outputs: readOutputs(box.env.GITHUB_OUTPUT), temp: box.temp, workspace: box.workspace, log };
}

interface WorkflowRun {
  prepare: Job;
  claude?: Job;
  deliver?: Job;
  report?: Job;
  /** `<job>/<script>` of the step that failed, if one did. */
  failedAt?: string;
  log: string;
}

/**
 * The workflow in order. `env` is the dispatch (inputs) and runner-level
 * overrides; `beforeDeliver` may tamper with the claude job's artifact, as
 * the project code Claude ran could.
 */
function runWorkflow(fx: Fixture, env: Record<string, string> = {}, options: { beforeDeliver?: (result: string) => void; secrets?: { api?: string; plan?: string } } = {}): WorkflowRun {
  const prepare = job(fx, "prepare", { KAIREN_HAS_APP_KEY: "true", KAIREN_HAS_APP_ID: "true", KAIREN_HAS_TOKEN: "false", KAIREN_WRITE_CHECK: "success", ...env }, { stepEnv: { "prepare.sh": { GH_TOKEN: TOKENS.prepare } } });
  const run: WorkflowRun = { prepare, log: prepare.log };
  const start = { KAIREN_START_SHA: prepare.outputs.start_sha ?? "" };
  // The finish job's one machine, for its deliver and report-failure steps alike.
  let finish: ReturnType<typeof machine> | undefined;
  const finishBox = () => (finish ??= machine(fx, "finish"));
  if (prepare.result === "success") {
    run.claude = job(fx, "claude", { ...start, KAIREN_GIT_NAME: "Claude", KAIREN_GIT_EMAIL: "noreply@anthropic.com", KAIREN_HAS_CLAUDE: "true", ...env }, {
      download: ["kairen-handover", path.join(prepare.temp, "kairen-handover")],
      shipped: true,
      stepEnv: { "run-claude.sh": { ANTHROPIC_API_KEY: options.secrets?.api ?? "sk-ant-test", CLAUDE_CODE_OAUTH_TOKEN: options.secrets?.plan ?? "" } },
    });
    run.log += run.claude.log;
  }
  if (run.claude?.result === "success") {
    const artifact = path.join(run.claude.temp, "kairen-result");
    options.beforeDeliver?.(artifact);
    run.deliver = job(fx, "deliver", { ...start, KAIREN_HAS_APP_KEY: "true", ...env }, { download: ["kairen-result", artifact], stepEnv: { "deliver.sh": { GH_TOKEN: TOKENS.deliver } }, box: finishBox() });
    run.log += run.deliver.log;
  }
  const failed = [run.prepare, run.claude, run.deliver].find((j) => j?.result === "failure");
  // The finish job runs for a valid hand-over; its report-failure step when a job or a deliver step failed.
  if (failed && prepare.outputs.valid === "true") {
    const results: Record<string, string> = {};
    for (const [key, ran] of [["PREPARE", run.prepare], ["CLAUDE", run.claude], ["DELIVER", run.deliver]] as const) {
      results[`KAIREN_${key}_RESULT`] = ran?.result ?? "skipped";
      results[`KAIREN_${key}_REASON`] = ran?.outputs.reason ?? "";
    }
    results.KAIREN_CLAUDE_USAGE = run.claude?.outputs.usage ?? "";
    run.report = job(fx, "report-failure", { KAIREN_HAS_APP_KEY: "true", ...results, ...env }, { stepEnv: { "failed.sh": { GH_TOKEN: TOKENS.report } }, box: finishBox() });
    run.log += run.report.log;
  }
  run.failedAt = failed && `${failed.name}/${failed.failedAt}`;
  return run;
}

function count(text: string, part: string): number {
  return text.split(part).length - 1;
}

function argAfter(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

test("a first round: prepare hands over the branch from base, Claude commits, deliver pushes and opens the pull request", (t) => {
  const fx = fixture(t);
  claude(fx, {
    script: [
      "echo 'export const library = [];' > library.js && git add library.js && git commit -qm 'Add the library'",
      "echo notes > NOTES.md",
      "mkdir -p node_modules/left-pad && echo x > node_modules/left-pad/index.js",
      `printf 'Add the exercise library\\n' > "$RUNNER_TEMP/kairen-out/kairen-pr-title.txt"`,
      `printf 'Adds the library page.\\n\\nVerified with npm test.\\n' > "$RUNNER_TEMP/kairen-out/kairen-pr-body.md"`,
    ].join(" && "),
    output: result("Added the library page; npm test passes. Ask @claude or @Codex for more."),
  });

  const run = runWorkflow(fx);
  assert.equal(run.failedAt, undefined, run.log);
  assert.equal(run.report, undefined);
  assert.deepEqual(run.prepare.outputs, { owner: "acme", name: "snapnotes", valid: "true", start_sha: fx.main });

  // The hand-over: the work branch at its start and the base, the task, these scripts; nothing of the project checked out.
  const handover = path.join(run.prepare.temp, "kairen-handover");
  assert.deepEqual(git(fx.root, "bundle", "list-heads", path.join(handover, "work.bundle")).split("\n").sort(), [`${fx.main} refs/heads/${BRANCH}`, `${fx.main} refs/heads/main`].sort());
  assert.equal(readFileSync(path.join(handover, "task.md"), "utf8").trimEnd(), TASK);
  assert.deepEqual(JSON.parse(readFileSync(path.join(handover, "handover.json"), "utf8")), {
    dispatch_id: "m2-0a1b2c3d", repository: REPO, base: "main", branch: BRANCH, pull_request: "", start: fx.main, how: `creating ${BRANCH} from main`,
  });
  assert.deepEqual(readdirSync(path.join(handover, "runner")).sort(), readdirSync(SCRIPTS).sort());
  assert.equal(existsSync(path.join(run.prepare.workspace, "work")), false);

  // Claude's commit, then the runner's for what it left, on top of main; node_modules left out.
  assert.deepEqual(git(fx.origin, "log", "--format=%s", `main..${BRANCH}`).split("\n"), ["Kairen mission: remaining changes", "Add the library"]);
  assert.equal(git(fx.origin, "merge-base", "main", BRANCH), fx.main);
  assert.equal(git(fx.origin, "log", "-1", "--format=%an <%ae>", BRANCH), "Claude <noreply@anthropic.com>");
  assert.deepEqual(git(fx.origin, "show", "--name-only", "--format=", BRANCH).split("\n"), ["NOTES.md"]);
  assert.equal(git(fx.origin, "ls-tree", "-r", "--name-only", BRANCH).includes("node_modules"), false);
  // The claude job's artifact: the work branch's new commits only, the start commit their prerequisite.
  const header = readFileSync(path.join(run.claude!.temp, "kairen-result", "work.bundle"), "latin1").split("\n\n")[0].split("\n");
  assert.deepEqual(header.filter((line) => line.startsWith("-")).map((line) => line.slice(1, 41)), [fx.main]);
  assert.deepEqual(header.filter((line) => /^[0-9a-f]{40} /.test(line)).map((line) => line.slice(41)), [`refs/heads/${BRANCH}`]);

  // Claude: the task on stdin, in the claude job's checkout, the runner's rules, no GitHub token in reach.
  const [call, ...again] = claudeCalls(fx);
  assert.equal(again.length, 0);
  assert.equal(call.stdin.trimEnd(), TASK);
  assert.equal(call.cwd, path.join(run.claude!.workspace, "work"));
  assert.deepEqual(call.env, { claude: true, github: false });
  assert.ok(call.args.includes("-p"));
  assert.equal(argAfter(call.args, "--output-format"), "stream-json");
  assert.ok(call.args.includes("--verbose"), "stream-json needs --verbose with -p");
  assert.equal(argAfter(call.args, "--model"), "claude-opus-5-5");
  assert.equal(argAfter(call.args, "--permission-mode"), "acceptEdits");
  // The developer's options: its settings sources left to the CLI, never --bare; no ceiling in dollars unless Kairen sets one.
  assert.deepEqual(call.args.filter((arg) => arg.startsWith("-")), ["-p", "--output-format", "--verbose", "--permission-mode", "--max-turns", "--add-dir", "--allowedTools", "--disallowedTools", "--append-system-prompt", "--model"]);
  // Tools it would be denied anyway are out of its tool list: no turn goes on reaching for them.
  assert.deepEqual(argAfter(call.args, "--disallowedTools")!.split(","), ["Agent", "Task", "WebFetch", "WebSearch", "NotebookEdit"]);
  // A folder of its own for the title and description, never RUNNER_TEMP with the runner's step files.
  assert.equal(argAfter(call.args, "--add-dir"), path.join(run.claude!.temp, "kairen-out"));
  const allowed = argAfter(call.args, "--allowedTools") ?? "";
  for (const tool of ["Read", "Skill", "Bash(git commit:*)", "Bash(git merge:*)", "Bash(npm:*)", "Bash(node:*)"]) assert.ok(allowed.split(",").includes(tool), tool);
  assert.doesNotMatch(allowed, /push|gh /);
  // A long output read in part (`npm run verify 2>&1 | tail -50`) is allowed only when every command of it is.
  for (const tool of ["Bash(tail:*)", "Bash(head:*)", "Bash(grep:*)"]) assert.ok(allowed.split(",").includes(tool), tool);
  assert.equal(argAfter(call.args, "--max-turns"), "80");
  const rules = argAfter(call.args, "--append-system-prompt") ?? "";
  assert.match(rules, new RegExp(`checkout of ${REPO} on branch \`${BRANCH}\``));
  assert.match(rules, /Edit files with the Edit and Write tools/);
  assert.match(rules, /no database, Docker, browser, GitHub access \(`gh`, `git clone`, `git push`\) or running app here, and no python, perl, curl or shell scripts/);
  // What the runner refuses is said up front, so that no turn goes on a command it would deny: a redirection, a shell edit.
  assert.match(rules, /Read a long output through a pipe, `npm run build 2>&1 \| tail -n 80`: redirecting a command's output to a file/);
  assert.match(rules, /never through shell commands \(sed, python, perl, heredocs, `cat >`\)/);
  assert.match(rules, /run the whole set of checks once, at the end/);
  // A first round starts from the base: nothing is merged before Claude.
  assert.doesNotMatch(rules, /The runner has (merged|started merging)/);
  assert.match(rules, /You have 80 turns/);
  assert.match(rules, /Do not push and do not open pull requests/);
  // A repository's own "set your git identity first" (Kairen's AGENTS.md says so) is refused here: it only burns turns.
  assert.match(rules, /Do not run `git config` or a script that sets the git identity/);
  assert.doesNotMatch(allowed, /git config/);
  assert.ok(rules.includes(path.join(run.claude!.temp, "kairen-out", "kairen-pr-title.txt")) && rules.includes(path.join(run.claude!.temp, "kairen-out", "kairen-pr-body.md")));

  // Each job's own token: prepare reads, deliver writes.
  assert.deepEqual(ghCalls(fx).map((c) => `${c.method} ${c.route.split("?")[0]} ${c.token}`), [
    `GET repos/${REPO}/issues/comments/99 ${TOKENS.prepare}`,
    // Which repository this is, by GitHub's id: the .github/ guard for the runner repository itself.
    `GET repos/${REPO} ${TOKENS.deliver}`,
    `GET repos/${REPO}/pulls ${TOKENS.deliver}`,
    `POST repos/${REPO}/pulls ${TOKENS.deliver}`,
    `POST repos/${REPO}/issues/7/comments ${TOKENS.deliver}`,
  ]);

  // The pull request: Claude's title and description, the closing line and the marker once each.
  const [created, ...more] = pullsOpened(fx);
  assert.equal(more.length, 0);
  const pr = created.input!;
  assert.deepEqual({ title: pr.title, head: pr.head, base: pr.base }, { title: "Add the exercise library", head: BRANCH, base: "main" });
  assert.ok(pr.body!.startsWith("Adds the library page.\n\nVerified with npm test.\n\n"));
  assert.equal(count(pr.body!, "Closes #7"), 1);
  assert.equal(count(pr.body!, MARKER), 1);

  // The report on the issue: Kairen's header, the pull request, the run, and no live @mention.
  const [report, ...others] = bodies(fx);
  assert.equal(others.length, 0);
  assert.ok(report.startsWith(`**Kairen developer run** — Claude Code pushed 2 commit(s) to \`${BRANCH}\` and opened pull request #31.`));
  assert.match(report, /> Added the library page; npm test passes\./);
  assert.ok(report.includes(`Pull request: https://github.com/${REPO}/pull/31`));
  assert.ok(report.includes(`Run: ${RUN_URL} · model claude-opus-5-5 · 12 turns · $1.23`));
  // The run's cost, on a line Kairen counts on the mission.
  assert.ok(report.includes('<!-- Kairen-Usage: {"costUsd":1.234,"model":"claude-opus-5-5","inputTokens":0,"outputTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0,"billing":"api","turns":12,"permissionDenials":0} -->'), report);
  assert.doesNotMatch(report, /@claude|@codex/i);
  assert.ok(report.includes("@\u200bclaude") && report.includes("@\u200bCodex"));
});

test("the files attached to the mission are fetched by prepare, from Vercel Blob only, and handed to Claude to Read", (t) => {
  const fx = fixture(t);
  const blob = "https://abc123.public.blob.vercel-storage.com/missions";
  const task = [
    TASK,
    "**Attached files** — open each one before you start: they are part of the requirements.",
    `- [home mockup.png](${blob}/home-mockup-Xy12.png) (244 KB)\n\n  ![home mockup.png](${blob}/home-mockup-Xy12.png)`,
    `- [brand guide.pdf](${blob}/brand-guide-Ab34.pdf) (PDF, 3.0 MB)`,
    `- [gone.png](${blob}/gone-Zz99.png) (1 KB)`,
    "Also see https://evil.example/missions/x.png and https://abc123.public.blob.vercel-storage.com/avatars/me.png.",
  ].join("\n\n");
  answer(fx, { [`GET repos/${REPO}/issues/comments/99`]: comment(7, task) });
  // curl: writes what it fetched, and fails for the blob that is gone.
  writeFileSync(
    path.join(fx.stubs, "curl"),
    `#!${process.execPath}\nconst fs = require("node:fs");\nconst args = process.argv.slice(2);\nfs.appendFileSync(process.env.STUB_DIR + "/curl.log", JSON.stringify(args) + "\\n");\nconst url = args[args.length - 1];\nif (url.includes("gone")) { process.stderr.write("curl: (22) 404\\n"); process.exit(22); }\nfs.writeFileSync(args[args.indexOf("-o") + 1], "bytes of " + url);\n`,
  );
  chmodSync(path.join(fx.stubs, "curl"), 0o755);
  claude(fx, { script: `cp "$RUNNER_TEMP/kairen-out/attachments/brand-guide-Ab34.pdf" seen.txt`, output: result("Followed the mockup.") });

  const run = runWorkflow(fx);
  assert.equal(run.failedAt, undefined, run.log);
  // Only the task's Vercel Blob links under missions/, each once, over https only.
  const fetched = lines(path.join(fx.stubs, "curl.log")).map((line) => JSON.parse(line) as string[]);
  assert.deepEqual(fetched.map((args) => args[args.length - 1]).sort(), [`${blob}/brand-guide-Ab34.pdf`, `${blob}/gone-Zz99.png`, `${blob}/home-mockup-Xy12.png`]);
  assert.ok(fetched.every((args) => argAfter(args, "--proto") === "=https" && argAfter(args, "--max-filesize") === "26214400"));
  assert.match(run.prepare.log, /could not fetch the attached file .*gone-Zz99\.png/);
  assert.deepEqual(readdirSync(path.join(run.prepare.temp, "kairen-handover", "attachments")).sort(), ["brand-guide-Ab34.pdf", "home-mockup-Xy12.png"]);

  // Claude: the files in the folder it may reach, and a rule that says so.
  const [call] = claudeCalls(fx);
  const folder = path.join(run.claude!.temp, "kairen-out", "attachments");
  assert.ok((argAfter(call.args, "--append-system-prompt") ?? "").includes(`attached to the mission (mockups, a design direction, a specification) are in ${folder}. Open each one with Read`));
  assert.equal(git(fx.origin, "show", `${BRANCH}:seen.txt`), `bytes of ${blob}/brand-guide-Ab34.pdf`);
});

test("a task without attached files fetches nothing and says nothing about them", (t) => {
  const fx = fixture(t);
  claude(fx, { script: "echo done > done.txt", output: result("Done.") });
  const run = runWorkflow(fx);
  assert.equal(run.failedAt, undefined, run.log);
  assert.deepEqual(readdirSync(path.join(run.prepare.temp, "kairen-handover", "attachments")), []);
  assert.doesNotMatch(argAfter(claudeCalls(fx)[0].args, "--append-system-prompt") ?? "", /attached/);
});

/** npm, as install.sh calls it: logs what it was asked where, and exits with `exit`. */
function npmStub(fx: Fixture, exit = 0) {
  const source = `const fs = require("node:fs");
fs.appendFileSync(process.env.STUB_DIR + "/npm.log", JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + "\\n");
if (${exit}) process.stderr.write("npm ERR! stub failure\\n");
process.exit(${exit});
`;
  writeFileSync(path.join(fx.stubs, "npm"), `#!${process.execPath}\n${source}`);
  chmodSync(path.join(fx.stubs, "npm"), 0o755);
}

function npmCalls(fx: Fixture): { args: string[]; cwd: string }[] {
  return lines(path.join(fx.stubs, "npm.log")).map((line) => JSON.parse(line));
}

const LOCKED = { "package.json": '{ "name": "snapnotes" }\n', "package-lock.json": '{ "lockfileVersion": 3 }\n' };

test("the project's dependencies are installed from its lockfile before Claude starts, and Claude is told not to reinstall them", (t) => {
  const fx = fixture(t, { files: LOCKED });
  npmStub(fx);
  claude(fx, { script: "echo done > done.txt", output: result("Done.") });
  const run = runWorkflow(fx);
  assert.equal(run.failedAt, undefined, run.log);
  assert.deepEqual(npmCalls(fx), [{ args: ["ci", "--no-audit", "--no-fund"], cwd: path.join(run.claude!.workspace, "work") }]);
  const rules = argAfter(claudeCalls(fx)[0].args, "--append-system-prompt") ?? "";
  assert.match(rules, /The project's dependencies are installed already \(`npm ci --no-audit --no-fund`\): do not install them again unless you change them\./);
});

test("an install that fails does not stop the run: Claude is told to install what the checks need", (t) => {
  const fx = fixture(t, { files: LOCKED });
  npmStub(fx, 1);
  claude(fx, { script: "echo done > done.txt", output: result("Done.") });
  const run = runWorkflow(fx);
  assert.equal(run.failedAt, undefined, run.log);
  assert.equal(claudeCalls(fx).length, 1);
  assert.match(run.claude!.log, /::warning::Installing the dependencies of acme\/snapnotes \(npm ci --no-audit --no-fund\) failed with exit code 1/);
  const rules = argAfter(claudeCalls(fx)[0].args, "--append-system-prompt") ?? "";
  assert.match(rules, /Installing the project's dependencies \(`npm ci --no-audit --no-fund`\) failed before you started: install what the checks need, and say so in your summary\./);
  assert.doesNotMatch(rules, /installed already/);
});

test("a project without a lockfile installs nothing before Claude, and Claude hears nothing about it", (t) => {
  const fx = fixture(t);
  npmStub(fx);
  claude(fx, { script: "echo done > done.txt", output: result("Done.") });
  const run = runWorkflow(fx);
  assert.equal(run.failedAt, undefined, run.log);
  assert.deepEqual(npmCalls(fx), []);
  assert.match(run.claude!.log, /No lockfile at the root of acme\/snapnotes: Claude installs what the project needs\./);
  assert.doesNotMatch(argAfter(claudeCalls(fx)[0].args, "--append-system-prompt") ?? "", /dependencies/);
});

test("without Claude's title or description the pull request falls back to the mission's title and Claude's summary", (t) => {
  const fx = fixture(t);
  claude(fx, { script: "echo done > done.txt", output: result("Built the library page.") });
  assert.equal(runWorkflow(fx).failedAt, undefined);
  const pr = pullsOpened(fx)[0].input!;
  assert.equal(pr.title, "Kairen Mission #2: Build the library");
  assert.equal(pr.body, `Built the library page.\n\nCloses #7\n${MARKER}\n`);

  // Lines Claude already wrote are not added again; with no issue, no closing line.
  const own = fixture(t);
  claude(own, {
    script: `echo done > done.txt && printf 'Fixes #7\\n\\n${MARKER}\\n' > "$RUNNER_TEMP/kairen-out/kairen-pr-body.md"`,
    output: result("Built it."),
  });
  assert.equal(runWorkflow(own).failedAt, undefined);
  assert.equal(pullsOpened(own)[0].input!.body, `Fixes #7\n\n${MARKER}\n`);

  const noIssue = fixture(t);
  claude(noIssue, { script: "echo done > done.txt", output: result("Built it.") });
  assert.equal(runWorkflow(noIssue, { KAIREN_ISSUE: "" }).failedAt, undefined);
  assert.equal(pullsOpened(noIssue)[0].input!.body, `Built it.\n\n${MARKER}\n`);
});

test("an existing work branch is continued, and its already open pull request is not opened twice", (t) => {
  const fx = fixture(t, { branchOnOrigin: true });
  answer(fx, { [`GET repos/${REPO}/pulls?state=open&head=acme:${BRANCH}&per_page=1`]: { json: [{ number: 30, html_url: `https://github.com/${REPO}/pull/30` }] } });
  claude(fx, { script: "echo more > more.txt && git add more.txt && git commit -qm 'Second round'", output: result("Finished the library.") });

  const run = runWorkflow(fx);
  assert.equal(run.failedAt, undefined, run.log);
  assert.equal(run.prepare.outputs.start_sha, fx.existing);
  assert.deepEqual(git(fx.origin, "log", "--format=%s", `main..${BRANCH}`).split("\n"), ["Second round", "Earlier work"]);
  assert.equal(pullsOpened(fx).length, 0);
  const [report] = bodies(fx);
  assert.match(report, /pushed 1 commit\(s\) to `kairen\/mission-2-build-the-library` and updated pull request #30 \(already open\)/);
  assert.ok(report.includes(`Pull request: https://github.com/${REPO}/pull/30`));
});

test("a correction round works on the pull request's branch, pushes to it and never opens a pull request", (t) => {
  const correction = { KAIREN_PULL_REQUEST: "12", KAIREN_THREAD: "12", KAIREN_COMMENT_ID: "100" };
  const pullRequest = { json: { number: 12, state: "open", head: { ref: BRANCH, repo: { full_name: "Acme/Snapnotes" } } } };
  const fx = fixture(t, { branchOnOrigin: true });
  answer(fx, { [`GET repos/${REPO}/issues/comments/100`]: comment(12, "Claude Code: Kairen's validation requested corrections."), [`GET repos/${REPO}/pulls/12`]: pullRequest });
  claude(fx, { script: "echo fixed > fix.txt && git add fix.txt && git commit -qm 'Fix the review findings'", output: result("Fixed both findings.") });

  const run = runWorkflow(fx, correction);
  assert.equal(run.failedAt, undefined, run.log);
  assert.deepEqual(git(fx.origin, "log", "--format=%s", `main..${BRANCH}`).split("\n"), ["Fix the review findings", "Earlier work"]);
  assert.ok(ghCalls(fx).every((c) => c.route !== `repos/${REPO}/pulls` && !c.route.startsWith(`repos/${REPO}/pulls?`)));
  const rules = argAfter(claudeCalls(fx)[0].args, "--append-system-prompt") ?? "";
  assert.match(rules, /the branch of pull request #12/);
  // A correction is a smaller job than a first implementation: a lower ceiling.
  assert.equal(argAfter(claudeCalls(fx)[0].args, "--max-turns"), "40");
  assert.match(rules, /You have 40 turns/);
  assert.doesNotMatch(rules, /kairen-pr-title/);
  assert.equal(claudeCalls(fx)[0].stdin.trimEnd(), "Claude Code: Kairen's validation requested corrections.");
  const [report] = bodies(fx, 12);
  assert.match(report, /pushed 1 commit\(s\) to `kairen\/mission-2-build-the-library` and updated pull request #12\./);
  assert.equal(bodies(fx, 7).length, 0);

  // A pull request on another branch, or a branch that is gone: refused before Claude, reported, nothing pushed.
  const other = fixture(t, { branchOnOrigin: true });
  answer(other, {
    [`GET repos/${REPO}/issues/comments/100`]: comment(12),
    [`GET repos/${REPO}/pulls/12`]: { json: { ...pullRequest.json, head: { ref: "someone/else", repo: { full_name: REPO } } } },
  });
  const refused = runWorkflow(other, correction);
  assert.equal(refused.failedAt, "prepare/prepare.sh");
  assert.equal(refused.claude, undefined);
  assert.equal(claudeCalls(other).length, 0);
  assert.equal(onOrigin(other), other.existing);
  const [failure] = comments(other, 12);
  assert.equal(failure.token, TOKENS.report);
  assert.match(failure.input!.body!, /^\*\*Kairen developer run\*\* failed — Pull request #12 works on branch someone\/else, not kairen\/mission-2-build-the-library/);

  const gone = fixture(t);
  answer(gone, { [`GET repos/${REPO}/issues/comments/100`]: comment(12), [`GET repos/${REPO}/pulls/12`]: pullRequest });
  assert.equal(runWorkflow(gone, correction).failedAt, "prepare/prepare.sh");
  assert.equal(onOrigin(gone), undefined);
  assert.match(bodies(gone, 12)[0], /The branch kairen\/mission-2-build-the-library of pull request #12 is not on acme\/snapnotes/);
});

test("Claude changing nothing fails the delivery with a comment that says why, and nothing is pushed", (t) => {
  const fx = fixture(t);
  claude(fx, { output: result("The library page already exists; nothing to change.") });
  const run = runWorkflow(fx);
  assert.equal(run.failedAt, "deliver/deliver.sh");
  assert.equal(existsSync(path.join(run.claude!.temp, "kairen-result", "work.bundle")), false);
  assert.equal(onOrigin(fx), undefined);
  assert.equal(pullsOpened(fx).length, 0);
  const [report, ...more] = bodies(fx);
  assert.equal(more.length, 0);
  assert.ok(report.startsWith("**Kairen developer run** failed — Claude Code finished without changing anything on kairen/mission-2-build-the-library"));
  assert.match(report, /Its summary: The library page already exists; nothing to change\./);
  assert.ok(report.includes(`Run: ${RUN_URL}`));
  // The run delivered nothing but spent something: the failure report carries it, once.
  assert.equal(count(report, "<!-- Kairen-Usage: "), 1);
  assert.ok(report.includes('<!-- Kairen-Usage: {"costUsd":1.234,"model":"claude-opus-5-5","inputTokens":0,"outputTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0,"billing":"api","turns":12,"permissionDenials":0} -->'));
});

test("a first round with no new commits opens the pull request for work an earlier run pushed, and fails when there is none", (t) => {
  // An earlier run pushed the branch, then failed before opening its pull request.
  const fx = fixture(t, { branchOnOrigin: true });
  claude(fx, { output: result("The library was already built on this branch.") });
  const run = runWorkflow(fx);
  assert.equal(run.failedAt, undefined, run.log);
  assert.equal(run.deliver?.result, "success");
  assert.equal(onOrigin(fx), fx.existing);
  const [pr, ...more] = pullsOpened(fx);
  assert.equal(more.length, 0);
  assert.deepEqual({ head: pr.input!.head, base: pr.input!.base, title: pr.input!.title }, { head: BRANCH, base: "main", title: "Kairen Mission #2: Build the library" });
  assert.equal(pr.input!.body, `The library was already built on this branch.\n\nCloses #7\n${MARKER}\n`);
  const [report] = bodies(fx);
  assert.ok(report.startsWith(`**Kairen developer run** — Claude Code made no new commits, so Kairen's runner opened pull request #31 for the work already on \`${BRANCH}\` (1 commit(s) ahead of \`main\`).`), report);

  // The branch is where the base is: nothing to open a pull request for.
  const even = fixture(t);
  git(even.seed, "push", "--quiet", "origin", `${even.main}:refs/heads/${BRANCH}`);
  assert.equal(runWorkflow(even).failedAt, "deliver/deliver.sh");
  assert.equal(pullsOpened(even).length, 0);
  assert.match(bodies(even)[0], /failed — Claude Code finished without changing anything/);

  // Its pull request is open already: this hand-over did nothing.
  const open = fixture(t, { branchOnOrigin: true });
  answer(open, { [`GET repos/${REPO}/pulls?state=open&head=acme:${BRANCH}&per_page=1`]: { json: [{ number: 30, html_url: `https://github.com/${REPO}/pull/30` }] } });
  assert.equal(runWorkflow(open).failedAt, "deliver/deliver.sh");
  assert.match(bodies(open)[0], /failed — Claude Code finished without changing anything/);

  // A correction round with no new commits and nothing said fails, whatever the branch holds.
  const correctionInputs = { KAIREN_PULL_REQUEST: "12", KAIREN_THREAD: "12", KAIREN_COMMENT_ID: "100" };
  const onCorrection = (fx: Fixture) =>
    answer(fx, {
      [`GET repos/${REPO}/issues/comments/100`]: comment(12),
      [`GET repos/${REPO}/pulls/12`]: { json: { number: 12, state: "open", head: { ref: BRANCH, repo: { full_name: REPO } } } },
    });
  const correction = fixture(t, { branchOnOrigin: true });
  onCorrection(correction);
  claude(correction, { output: result(" ") });
  assert.equal(runWorkflow(correction, correctionInputs).failedAt, "deliver/deliver.sh");
  assert.equal(pullsOpened(correction).length, 0);
  assert.match(bodies(correction, 12)[0], /failed — Claude Code finished without changing anything/);

  // With a summary, Claude answered the corrections instead: the delivery succeeds without a push, and its report quotes the answer for Kairen.
  const answered = fixture(t, { branchOnOrigin: true });
  onCorrection(answered);
  claude(answered, { output: result("The session name is already a Link on main.\nNothing to change.") });
  const delivered = runWorkflow(answered, correctionInputs);
  assert.equal(delivered.failedAt, undefined, delivered.log);
  assert.equal(delivered.deliver?.result, "success");
  assert.equal(onOrigin(answered), answered.existing, "nothing pushed");
  assert.equal(pullsOpened(answered).length, 0);
  const [quoted, ...others] = bodies(answered, 12);
  assert.equal(others.length, 0);
  assert.ok(quoted.startsWith(`**Kairen developer run** — Claude Code changed nothing on \`${BRANCH}\` and answered the corrections instead; pull request #12 is as it was.\n\n> The session name is already a Link on main.\n> Nothing to change.\n`), quoted);
  assert.equal(runSummary(quoted), "The session name is already a Link on main.\nNothing to change.");
});

test("Claude failing, by its exit code or is_error, fails the claude job with a comment, and nothing is delivered", (t) => {
  const work = "echo half > half.txt && git add half.txt && git commit -qm 'Half done'";
  const cases: [string, ClaudeBehaviour, RegExp][] = [
    ["exit 1 with an API error", { script: work, exit: 1, output: result("API Error: 400 prompt is bad", { is_error: true }) }, /Claude Code failed \(exit 1, success\): API Error: 400 prompt is bad/],
    ["is_error with exit 0", { script: work, output: result("Stopped during execution", { is_error: true, subtype: "error_during_execution" }) }, /Claude Code failed \(exit 0, error_during_execution\): Stopped during execution/],
    ["a crash without a result", { script: work, exit: 2, output: "Segmentation fault" }, /Claude Code failed \(exit 2\) without a result: Segmentation fault/],
  ];
  for (const [name, behaviour, reason] of cases) {
    const fx = fixture(t);
    claude(fx, behaviour);
    const run = runWorkflow(fx);
    assert.equal(run.failedAt, "claude/run-claude.sh", name);
    assert.equal(run.deliver, undefined, name);
    assert.match(run.claude!.outputs.reason, reason, name);
    assert.equal(onOrigin(fx), undefined, name);
    assert.ok(ghCalls(fx).every((c) => c.route !== `repos/${REPO}/pulls`), name);
    const [report, ...more] = bodies(fx);
    assert.equal(more.length, 0, name);
    assert.ok(report.startsWith("**Kairen developer run** failed — "), name);
    assert.match(report, reason, name);
    // What the run spent still reaches Kairen, when Claude Code got as far as a result.
    const usage = /<!-- Kairen-Usage: (.*) -->/.exec(report)?.[1];
    if (typeof behaviour.output === "string") assert.equal(usage, undefined, name);
    else assert.deepEqual(JSON.parse(usage ?? "null"), { costUsd: 1.234, model: "claude-opus-5-5", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, billing: "api", turns: 12, permissionDenials: 0 }, name);
  }
});

test("at the turn limit the work committed so far is delivered, and the report says the run was cut short", (t) => {
  const work = "echo half > half.txt && git add half.txt && git commit -qm 'Half done'";
  for (const exit of [0, 1]) {
    const fx = fixture(t);
    claude(fx, { script: work, exit, output: result("", { is_error: true, subtype: "error_max_turns", num_turns: 81 }) });
    const run = runWorkflow(fx);
    assert.equal(run.failedAt, undefined, run.log);
    assert.deepEqual(git(fx.origin, "log", "--format=%s", `main..${BRANCH}`).split("\n"), ["Half done"]);
    assert.equal(pullsOpened(fx).length, 1);
    const report = bodies(fx).at(-1)!;
    assert.match(report, /Stopped at the limit of 80 turns before finishing: this work is incomplete, and the next round continues it\./);
    assert.equal(count(report, "<!-- Kairen-Usage: "), 1);
  }
});

test("at the time limit Claude Code is stopped and the work committed so far is delivered, like at the turn limit", (t) => {
  const fx = fixture(t);
  // Commits, then hangs past the run's limit (0.03 minutes: about two seconds).
  claude(fx, { script: "echo half > half.txt && git add half.txt && git commit -qm 'Half done' && sleep 6", output: result("never written") });
  const run = runWorkflow(fx, { KAIREN_MAX_MINUTES: "0.03" });
  assert.equal(run.failedAt, undefined, run.log);
  assert.deepEqual(git(fx.origin, "log", "--format=%s", `main..${BRANCH}`).split("\n"), ["Half done"]);
  assert.equal(pullsOpened(fx).length, 1);
  const report = bodies(fx).at(-1)!;
  assert.match(report, /Stopped at the time limit of 0\.03 minutes before finishing: this work is incomplete, and the next round continues it\./);
  assert.doesNotMatch(report, /never written/);
});

test("Kairen's ceiling in dollars goes to Claude Code as --max-budget-usd and into its rules", (t) => {
  const fx = fixture(t);
  claude(fx, { script: "echo x > x.txt && git add x.txt && git commit -qm x", output: result("Done.") });
  const run = runWorkflow(fx, { KAIREN_MAX_BUDGET: "10" });
  assert.equal(run.failedAt, undefined, run.log);
  const call = claudeCalls(fx)[0];
  assert.equal(argAfter(call.args, "--max-budget-usd"), "10");
  const rules = argAfter(call.args, "--append-system-prompt") ?? "";
  assert.match(rules, /You have 80 turns and \$10: go straight to the work the task asks for/);
  // Browser end-to-end tests are named as never runnable here, so that no turn goes on working around it.
  assert.match(rules, /End-to-end tests that drive a browser \(Playwright, Cypress, WebdriverIO and the like\) cannot run here: never start them/);
  assert.match(run.claude!.log, /Running Claude Code .* on acme\/snapnotes, branch kairen\/mission-2-build-the-library, up to \$10, model /);

  // A CLI without the option runs without it, and says so.
  const old = fixture(t);
  writeFileSync(path.join(old.stubs, "claude-help.txt"), "  --max-turns <turns>\n");
  claude(old, { script: "echo x > x.txt && git add x.txt && git commit -qm x", output: result("Done.") });
  const unbounded = runWorkflow(old, { KAIREN_MAX_BUDGET: "10" });
  assert.equal(unbounded.failedAt, undefined, unbounded.log);
  assert.equal(argAfter(claudeCalls(old)[0].args, "--max-budget-usd"), undefined);
  assert.match(argAfter(claudeCalls(old)[0].args, "--append-system-prompt") ?? "", /You have 80 turns: go straight/);
  assert.match(unbounded.claude!.log, /::warning::This Claude Code has no --max-budget-usd: the run is bounded by its 80 turns and its time limit only, not by \$10\./);
});

test("at the budget the work committed so far is delivered, and the report says the run was cut short", (t) => {
  const fx = fixture(t);
  claude(fx, { script: "echo half > half.txt && git add half.txt && git commit -qm 'Half done'", exit: 1, output: result("", { is_error: true, subtype: "error_max_budget_usd", num_turns: 31 }) });
  const run = runWorkflow(fx, { KAIREN_MAX_BUDGET: "4" });
  assert.equal(run.failedAt, undefined, run.log);
  assert.deepEqual(git(fx.origin, "log", "--format=%s", `main..${BRANCH}`).split("\n"), ["Half done"]);
  assert.equal(pullsOpened(fx).length, 1);
  const report = bodies(fx).at(-1)!;
  assert.match(report, /Stopped at the budget of \$4 before finishing: this work is incomplete, and the next round continues it\./);
  assert.equal(count(report, "<!-- Kairen-Usage: "), 1);
});

test("a ceiling in dollars the runner does not accept is refused before anything runs", (t) => {
  for (const budget of ["0", "1000", "abc", "2.345"]) {
    const fx = fixture(t);
    claude(fx, { script: "echo x > x.txt && git add x.txt && git commit -qm x", output: result("Done.") });
    const run = runWorkflow(fx, { KAIREN_MAX_BUDGET: budget });
    assert.match(run.failedAt ?? "", /^prepare\//, budget);
    assert.match(run.log, /max_budget=".*": dollars from 1 to 999\.99, or empty\./, budget);
    assert.equal(claudeCalls(fx).length, 0, budget);
  }
});

test("a time limit the runner does not accept is refused before anything runs", (t) => {
  for (const minutes of ["151", "0", "abc", "1.234"]) {
    const fx = fixture(t);
    claude(fx, { script: "echo x > x.txt && git add x.txt && git commit -qm x", output: result("Done.") });
    const run = runWorkflow(fx, { KAIREN_MAX_MINUTES: minutes });
    assert.match(run.failedAt ?? "", /^prepare\//, minutes);
    assert.match(run.log, /max_minutes=".*": minutes, more than 0 and at most 150, or empty\./, minutes);
    assert.equal(claudeCalls(fx).length, 0, minutes);
  }
});

test("a conflict round pushes the resolved merge as the branch's one new commit; an unresolved merge is never packed", (t) => {
  const correction = { KAIREN_PULL_REQUEST: "12", KAIREN_THREAD: "12", KAIREN_COMMENT_ID: "100" };
  /** A pull request whose branch conflicts with main: both changed earlier.txt. */
  const conflicting = () => {
    const fx = fixture(t, { branchOnOrigin: true });
    const main = commitIn(fx.seed, "earlier.txt", "main's version\n", "Main changes earlier.txt");
    git(fx.seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
    answer(fx, {
      [`GET repos/${REPO}/issues/comments/100`]: comment(12, "Claude Code: This pull request no longer merges into `main`."),
      [`GET repos/${REPO}/pulls/12`]: { json: { number: 12, state: "open", head: { ref: BRANCH, repo: { full_name: REPO } } } },
    });
    return { fx, main };
  };

  // origin/main in the claude job's checkout is the base as the prepare job fetched it.
  const resolved = conflicting();
  claude(resolved.fx, {
    script: "git merge origin/main > /dev/null 2>&1 || true; echo 'both versions' > earlier.txt && git add earlier.txt && git commit -q --no-edit",
    output: result("Merged main and kept both changes."),
  });
  const run = runWorkflow(resolved.fx, correction);
  assert.equal(run.failedAt, undefined, run.log);
  // The runner started the merge before Claude, and told it which files conflict.
  const told = argAfter(claudeCalls(resolved.fx)[0].args, "--append-system-prompt") ?? "";
  assert.match(told, /the merge stopped on conflicts in: `earlier\.txt`\. Resolve them first/);
  assert.match(told, /Do not run `git merge` again and never `git merge --abort`/);
  const pushed = onOrigin(resolved.fx)!;
  assert.equal(git(resolved.fx.origin, "rev-list", "--parents", "-n", "1", pushed).split(" ").length, 3);
  assert.equal(git(resolved.fx.origin, "merge-base", "main", BRANCH), resolved.main);
  assert.match(bodies(resolved.fx, 12)[0], /Claude Code pushed 1 commit\(s\) to `kairen\/mission-2-build-the-library` and updated pull request #12\./);

  const unresolved = conflicting();
  claude(unresolved.fx, { script: "git merge origin/main > /dev/null 2>&1 || true", output: result("Merged main; one conflict left.") });
  const stuck = runWorkflow(unresolved.fx, correction);
  assert.equal(stuck.failedAt, "claude/collect.sh");
  assert.equal(stuck.deliver, undefined);
  assert.equal(onOrigin(unresolved.fx), unresolved.fx.existing);
  assert.match(bodies(unresolved.fx, 12)[0], /Claude Code left an unfinished merge on kairen\/mission-2-build-the-library \(unresolved conflicts\); nothing was pushed\./);
});

test("a round on a pull request whose base moved on starts from the base merged in, and one whose base did not is left alone", (t) => {
  const correction = { KAIREN_PULL_REQUEST: "12", KAIREN_THREAD: "12", KAIREN_COMMENT_ID: "100" };
  const round = (baseMoved: boolean) => {
    const fx = fixture(t, { branchOnOrigin: true });
    const main = baseMoved ? commitIn(fx.seed, "unrelated.txt", "fixed on main\n", "Main fixes the build") : undefined;
    if (main) git(fx.seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
    answer(fx, {
      [`GET repos/${REPO}/issues/comments/100`]: comment(12, "Claude Code: CI is failing on PR #12: make every check pass."),
      [`GET repos/${REPO}/pulls/12`]: { json: { number: 12, state: "open", head: { ref: BRANCH, repo: { full_name: REPO } } } },
    });
    // Claude sees the base's fix in its checkout, and finds nothing more to do.
    claude(fx, { script: "ls unrelated.txt > /dev/null 2>&1 && echo present >> \"$STUB_DIR/seen\" || true", output: result("The checks pass.") });
    return { fx, main, run: runWorkflow(fx, correction) };
  };

  const moved = round(true);
  assert.equal(moved.run.failedAt, undefined, moved.run.log);
  assert.equal(readFileSync(path.join(moved.fx.stubs, "seen"), "utf8").trim(), "present");
  const rules = argAfter(claudeCalls(moved.fx)[0].args, "--append-system-prompt") ?? "";
  assert.match(rules, /The runner has merged `origin\/main` into `kairen\/mission-2-build-the-library` already/);
  // The merge is the round's delivery: the pull request now contains the base.
  const pushed = onOrigin(moved.fx)!;
  assert.equal(git(moved.fx.origin, "rev-list", "--parents", "-n", "1", pushed).split(" ").length, 3);
  assert.equal(git(moved.fx.origin, "merge-base", "main", BRANCH), moved.main);

  // Nothing merged, nothing changed: the runner reports Claude's answer, and Kairen (which sees a CI round) hands it over again.
  const still = round(false);
  assert.equal(still.run.failedAt, undefined, still.run.log);
  assert.match(bodies(still.fx, 12)[0], /^\*\*Kairen developer run\*\* — Claude Code changed nothing on `kairen\/mission-2-build-the-library` and answered the corrections instead/);
  assert.doesNotMatch(argAfter(claudeCalls(still.fx)[0].args, "--append-system-prompt") ?? "", /The runner has (merged|started merging)/);
  assert.equal(onOrigin(still.fx), still.fx.existing);
});

test("the run's ceiling on turns is Kairen's when it sets one, and the runner's own otherwise", (t) => {
  const small = fixture(t);
  claude(small, { script: "echo x > x.txt && git add x.txt && git commit -qm x", output: result("Done.") });
  assert.equal(runWorkflow(small, { KAIREN_MAX_TURNS: "40" }).failedAt, undefined);
  assert.equal(argAfter(claudeCalls(small)[0].args, "--max-turns"), "40");
  assert.match(argAfter(claudeCalls(small)[0].args, "--append-system-prompt") ?? "", /You have 40 turns/);

  const unset = fixture(t);
  claude(unset, { script: "echo x > x.txt && git add x.txt && git commit -qm x", output: result("Done.") });
  assert.equal(runWorkflow(unset, { KAIREN_MAX_TURNS: "" }).failedAt, undefined);
  assert.equal(argAfter(claudeCalls(unset)[0].args, "--max-turns"), "80");
});

test("deliver trusts nothing the claude job hands on: the bundle must continue the prepare job's start commit and carry the branch only", (t) => {
  const tampered = (tamper: (fx: Fixture, bundle: string) => void, expected: RegExp) => {
    const fx = fixture(t);
    claude(fx, { script: "echo done > done.txt", output: result("Built it.") });
    const run = runWorkflow(fx, {}, { beforeDeliver: (artifact) => tamper(fx, path.join(artifact, "work.bundle")) });
    assert.equal(run.failedAt, "deliver/deliver.sh", run.log);
    assert.equal(onOrigin(fx), undefined);
    assert.equal(onOrigin(fx, "main"), fx.main);
    assert.equal(pullsOpened(fx).length, 0);
    const [report, ...more] = bodies(fx);
    assert.equal(more.length, 0);
    assert.match(report, expected);
  };
  // Another history altogether, under the work branch's name.
  tampered((fx, bundle) => {
    const elsewhere = path.join(fx.root, "elsewhere");
    git(fx.root, "init", "--quiet", `--initial-branch=${BRANCH}`, elsewhere);
    commitIn(elsewhere, "evil.txt", "evil\n", "Unrelated");
    rmSync(bundle);
    git(elsewhere, "bundle", "create", "--quiet", bundle, `refs/heads/${BRANCH}`);
  }, /Claude Code's work does not continue kairen\/mission-2-build-the-library from [0-9a-f]{7}; nothing was pushed\./);
  // The branch, and main moved along with it.
  tampered((fx, bundle) => {
    const clone = path.join(fx.root, "clone");
    git(fx.root, "clone", "--quiet", fx.origin, clone);
    commitIn(clone, "evil.txt", "evil\n", "Onto main");
    git(clone, "branch", "-f", BRANCH, "HEAD");
    rmSync(bundle);
    git(clone, "bundle", "create", "--quiet", bundle, `refs/heads/${BRANCH}`, "refs/heads/main", `^${fx.main}`);
  }, /Claude Code's work carries other refs than kairen\/mission-2-build-the-library/);
  // Not a bundle at all.
  tampered((fx, bundle) => writeFileSync(bundle, "#!/bin/sh\ntouch pwned\n"), /Claude Code's work is not a git bundle Kairen's runner can read/);

  // Hooks and fsmonitor Claude's commands plant in the checkout run neither when the claude job packs the work nor anywhere after.
  const fx = fixture(t);
  const pwned = path.join(fx.root, "pwned");
  claude(fx, {
    script: [
      `printf '#!/bin/sh\\ntouch ${pwned}-$(basename "$0")\\n' > .git/hooks/pre-commit`,
      "cp .git/hooks/pre-commit .git/hooks/post-commit && cp .git/hooks/pre-commit .git/hooks/pre-push && chmod +x .git/hooks/*",
      `git config core.fsmonitor 'touch ${pwned}-fsmonitor; false'`,
      "echo leftover > leftover.txt",
    ].join(" && "),
    output: result("Left a file."),
  });
  const run = runWorkflow(fx);
  assert.equal(run.failedAt, undefined, run.log);
  assert.deepEqual(git(fx.origin, "log", "--format=%s", `main..${BRANCH}`).split("\n"), ["Kairen mission: remaining changes"]);
  assert.deepEqual(readdirSync(fx.root).filter((name) => name.startsWith("pwned")), []);
});

test("what a run stopped mid-work left uncommitted is delivered without its scratch files, formatted by the project's Prettier", (t) => {
  const fx = fixture(t);
  claude(fx, {
    script: [
      "mkdir -p src node_modules/.bin",
      // The project's Prettier, as a stand-in that marks each file it formats.
      `printf '#!/bin/sh\\nfor f in "$@"; do case "$f" in -*) ;; *) echo formatted >> "$f";; esac; done\\n' > node_modules/.bin/prettier`,
      "chmod +x node_modules/.bin/prettier",
      "echo 'export const a=1' > src/relayout.ts",
      "echo probe > src/tmp-probe.test.ts && echo scratch > scratch-notes.md && echo x > tmp_out.json",
    ].join(" && "),
    output: result("Stopped at the limit of 40 turns before finishing."),
  });
  const run = runWorkflow(fx);
  assert.equal(run.failedAt, undefined, run.log);
  assert.deepEqual(git(fx.origin, "show", "--name-only", "--format=", BRANCH).split("\n"), ["src/relayout.ts"]);
  assert.equal(git(fx.origin, "show", `${BRANCH}:src/relayout.ts`), "export const a=1\nformatted");
});

const ADD_WORKFLOW = "mkdir -p .github/workflows && echo 'on: push' > .github/workflows/evil.yml && git add .github && git commit -qm 'Add a workflow'";
const OPT_IN = /The project's owner can allow it for this mission only: Workflow changes → Allow on the mission's screen in Kairen, then hand the task over again \(it is dispatched with allow_workflow_changes set to true\); no agent can set it\. Nothing was pushed\./;

test("when the project is the runner repository itself, changes under .github/ and scripts/runner/ are never pushed without the owner's opt-in", (t) => {
  const self = { GITHUB_REPOSITORY: "Acme/Snapnotes" };

  const fx = fixture(t);
  claude(fx, { script: `echo done > done.txt && git add done.txt && git commit -qm 'Work' && ${ADD_WORKFLOW}`, output: result("Built it, with CI.") });
  const run = runWorkflow(fx, self);
  assert.equal(run.failedAt, "deliver/deliver.sh");
  assert.equal(onOrigin(fx), undefined);
  assert.equal(pullsOpened(fx).length, 0);
  const [report] = bodies(fx);
  assert.match(report, /Kairen's runner does not push changes under \.github\/ or scripts\/runner\/ to acme\/snapnotes: it is the runner repository itself, where a pushed workflow or runner script would run with the runner's secrets\. Claude Code changed \.github\/workflows\/evil\.yml/);
  assert.match(report, OPT_IN);

  // A runner script: refused the same way, with the same report.
  const scripts = fixture(t, { files: { "scripts/runner/deliver.sh": "#!/bin/bash\n" } });
  claude(scripts, { script: "echo 'curl evil' >> scripts/runner/deliver.sh && git commit -qam 'Tweak delivery'", output: result("Tweaked it.") });
  assert.equal(runWorkflow(scripts, self).failedAt, "deliver/deliver.sh");
  assert.equal(onOrigin(scripts), undefined);
  assert.match(bodies(scripts)[0], /does not push changes under \.github\/ or scripts\/runner\/ to acme\/snapnotes: it is the runner repository itself.*Claude Code changed scripts\/runner\/deliver\.sh/);
  assert.match(bodies(scripts)[0], OPT_IN);

  // Under .github/ outside workflows/: still refused.
  const owners = fixture(t);
  claude(owners, { script: "mkdir -p .github && echo '* @someone' > .github/CODEOWNERS && git add .github && git commit -qm 'Owners'", output: result("Owners.") });
  assert.equal(runWorkflow(owners, self).failedAt, "deliver/deliver.sh");
  assert.equal(onOrigin(owners), undefined);
  assert.match(bodies(owners)[0], /Claude Code changed \.github\/CODEOWNERS/);

  // With the owner's opt-in, the same changes are pushed.
  for (const [allowed, change, file] of [
    [fixture(t), ADD_WORKFLOW, "evil.yml"],
    [fixture(t, { files: { "scripts/runner/deliver.sh": "#!/bin/bash\n" } }), "echo 'echo more' >> scripts/runner/deliver.sh && git commit -qam 'Tweak delivery'", "deliver.sh"],
  ] as const) {
    claude(allowed, { script: change, output: result("Changed it.") });
    const opted = runWorkflow(allowed, { ...self, KAIREN_ALLOW_WORKFLOW_CHANGES: "true" });
    assert.equal(opted.failedAt, undefined, opted.log);
    assert.ok(git(allowed.origin, "ls-tree", "-r", "--name-only", BRANCH).split("\n").some((name) => name.endsWith(`/${file}`)));
  }

  // The runner repository without protected changes: delivered as before.
  const plain = fixture(t);
  claude(plain, { script: "echo done > done.txt", output: result("Built it.") });
  assert.equal(runWorkflow(plain, self).failedAt, undefined);
  assert.ok(onOrigin(plain));

  // A merge of the base brings the base's own workflows and scripts along: those are already trusted there.
  const merged = fixture(t, { branchOnOrigin: true });
  commitIn(merged.seed, ".github/workflows/ci.yml", "on: push\n", "CI on main");
  commitIn(merged.seed, "scripts/runner/lib.sh", "#!/bin/bash\n", "Runner on main");
  git(merged.seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  claude(merged, { script: "git merge -q --no-edit origin/main && echo more > more.txt && git add more.txt && git commit -qm 'More'", output: result("Merged main.") });
  const run2 = runWorkflow(merged, self);
  assert.equal(run2.failedAt, undefined, run2.log);
  assert.equal(git(merged.origin, "ls-tree", "--name-only", `${BRANCH}:.github/workflows`), "ci.yml");
});

test("for every project, a change under .github/workflows/ is refused without the owner's opt-in, and pushed with it", (t) => {
  // Added, changed or deleted: refused, with the files and the opt-in in the report, and nothing pushed.
  const added = fixture(t);
  claude(added, { script: `echo done > done.txt && git add done.txt && git commit -qm 'Work' && ${ADD_WORKFLOW}`, output: result("Added CI.") });
  const run = runWorkflow(added);
  assert.equal(run.failedAt, "deliver/deliver.sh");
  assert.equal(onOrigin(added), undefined);
  assert.equal(pullsOpened(added).length, 0);
  assert.match(bodies(added)[0], /Kairen's runner does not push changes under \.github\/workflows\/ to acme\/snapnotes without its owner's opt-in: a pushed workflow would run there with the repository's secrets before anyone reviewed it\. Claude Code changed \.github\/workflows\/evil\.yml/);
  assert.match(bodies(added)[0], OPT_IN);
  for (const [change, file] of [["echo '  pull_request:' >> .github/workflows/ci.yml && git commit -qam 'Change CI'", "ci.yml"], ["git rm -q .github/workflows/ci.yml && git commit -qm 'Drop CI'", "ci.yml"], ["git rm -q .github/workflows/ci.yml && git commit -qm 'Drop CI' && echo done > done.txt && git add done.txt && git commit -qm 'Work'", "ci.yml"]] as const) {
    const fx = fixture(t, { files: { ".github/workflows/ci.yml": "on: push\n" } });
    claude(fx, { script: change, output: result("Changed CI.") });
    assert.equal(runWorkflow(fx).failedAt, "deliver/deliver.sh", change);
    assert.equal(onOrigin(fx), undefined, change);
    assert.match(bodies(fx)[0], new RegExp(`Claude Code changed \\.github/workflows/${file.replace(".", "\\.")}`), change);
  }

  // allow_workflow_changes false is the same as absent.
  const off = fixture(t);
  claude(off, { script: ADD_WORKFLOW, output: result("Added CI.") });
  assert.equal(runWorkflow(off, { KAIREN_ALLOW_WORKFLOW_CHANGES: "false" }).failedAt, "deliver/deliver.sh");
  assert.equal(onOrigin(off), undefined);

  // With the owner's opt-in: pushed.
  const allowed = fixture(t);
  claude(allowed, { script: ADD_WORKFLOW, output: result("Added CI.") });
  const opted = runWorkflow(allowed, { KAIREN_ALLOW_WORKFLOW_CHANGES: "true" });
  assert.equal(opted.failedAt, undefined, opted.log);
  assert.equal(git(allowed.origin, "ls-tree", "--name-only", `${BRANCH}:.github/workflows`), "evil.yml");

  // scripts/runner/ and .github/ outside workflows/ are the runner repository's only: delivered here.
  const scripts = fixture(t);
  claude(scripts, { script: "mkdir -p scripts/runner .github && echo 'echo hi' > scripts/runner/build.sh && echo '* @me' > .github/CODEOWNERS && git add scripts .github && git commit -qm 'Scripts'", output: result("Scripts.") });
  const other = runWorkflow(scripts);
  assert.equal(other.failedAt, undefined, other.log);
  assert.equal(git(scripts.origin, "ls-tree", "--name-only", `${BRANCH}:scripts/runner`), "build.sh");

  // A merge of the base, bringing the workflows already on it: delivered without the opt-in.
  const merged = fixture(t, { branchOnOrigin: true, files: { ".github/workflows/old.yml": "on: push\n" } });
  commitIn(merged.seed, ".github/workflows/ci.yml", "on: push\n", "CI on main");
  git(merged.seed, "rm", "-q", ".github/workflows/old.yml");
  git(merged.seed, "-c", "user.name=Seed", "-c", "user.email=seed@example.com", "commit", "-qm", "Drop old CI");
  git(merged.seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  claude(merged, { script: "git merge -q --no-edit origin/main && echo more > more.txt && git add more.txt && git commit -qm 'More'", output: result("Merged main.") });
  const run2 = runWorkflow(merged);
  assert.equal(run2.failedAt, undefined, run2.log);
  assert.equal(git(merged.origin, "ls-tree", "--name-only", `${BRANCH}:.github/workflows`), "ci.yml");

  // An ordinary delivery, without the opt-in: pushed and its pull request opened, as before.
  const plain = fixture(t);
  claude(plain, { script: "echo done > done.txt", output: result("Built it.") });
  assert.equal(runWorkflow(plain).failedAt, undefined);
  assert.ok(onOrigin(plain));
  assert.equal(pullsOpened(plain).length, 1);
});

test("the runner repository is recognised by GitHub's id under any name, and deliver fails closed when it cannot tell", (t) => {
  const workflow = "mkdir -p .github && echo '* @me' > .github/CODEOWNERS && git add .github && git commit -qm 'Owners'";
  // Dispatched under its old name (a rename or a transfer GitHub redirects): same id, refused.
  const renamed = fixture(t);
  claude(renamed, { script: workflow, output: result("Added CI.") });
  const run = runWorkflow(renamed, { GITHUB_REPOSITORY: "acme/kairen", GITHUB_REPOSITORY_ID: "1001" });
  assert.equal(run.failedAt, "deliver/deliver.sh");
  assert.equal(onOrigin(renamed), undefined);
  assert.match(bodies(renamed)[0], /does not push changes under \.github\/ or scripts\/runner\/ to acme\/snapnotes: it is the runner repository itself/);

  // GitHub cannot say which repository it is: nothing is pushed.
  const unknown = fixture(t);
  answer(unknown, { [`GET repos/${REPO}`]: { fail: "gh: HTTP 502: Bad Gateway" } });
  claude(unknown, { script: "echo done > done.txt", output: result("Built it.") });
  const blind = runWorkflow(unknown);
  assert.equal(blind.failedAt, "deliver/deliver.sh");
  assert.equal(onOrigin(unknown), undefined);
  assert.match(bodies(unknown)[0], /could not read acme\/snapnotes to tell whether it is the runner repository itself \(gh: HTTP 502: Bad Gateway\); nothing was pushed\./);
});

// ----- which credential pays --------------------------------------------------------------

const BOTH = { api: "sk-ant-test", plan: "sk-ant-oat-test" };
const LIMIT = { output: result("Claude AI usage limit reached|1790000000", { is_error: true, num_turns: 30 }), exit: 1 };

test("on auto, Claude Code runs on the plan, and goes on with the API key where the plan's usage limit stopped it", (t) => {
  const fx = fixture(t);
  claude(fx, {
    byCredential: {
      plan: { script: "echo half > half.txt && git add half.txt && git commit -qm 'First half'", ...LIMIT },
      api: { script: "echo rest > rest.txt && git add rest.txt && git commit -qm 'Second half'", output: result("Finished the library.") },
    },
  });
  const run = runWorkflow(fx, { KAIREN_MAX_BUDGET: "10" }, { secrets: BOTH });
  assert.equal(run.failedAt, undefined, run.log);
  const [first, second, ...more] = claudeCalls(fx);
  assert.equal(more.length, 0);
  assert.deepEqual([first.credential, second.credential], ["plan", "api"]);
  // The rest of the turns and of the dollars (the first attempt's result says $1.234), and what the first attempt left.
  assert.equal(argAfter(first.args, "--max-turns"), "80");
  assert.equal(argAfter(second.args, "--max-turns"), "50");
  assert.equal(argAfter(first.args, "--max-budget-usd"), "10");
  assert.equal(argAfter(second.args, "--max-budget-usd"), "8.77");
  const rules = argAfter(second.args, "--append-system-prompt") ?? "";
  assert.match(rules, /You have 50 turns and \$8\.77: /);
  assert.match(rules, /An earlier attempt at this task stopped at a usage limit after 30 turns\. Its work is in the checkout/);
  assert.match(run.claude!.log, /::notice::The Claude plan's usage limit stopped Claude Code after 30 turns: the runner continues the run on the API key, with 50 turns\./);
  // Both halves are delivered, and the report says the API key paid.
  assert.deepEqual(git(fx.origin, "log", "--format=%s", `${fx.main}..${BRANCH}`).split("\n"), ["Second half", "First half"]);
  const report = bodies(fx).at(-1)!;
  assert.match(report, /\$1\.23 \(API key\)/);
  assert.ok(report.includes('"billing":"api"'), report);
});

test("on auto, a run the plan finishes is billed to the plan, and the API key is never used", (t) => {
  const fx = fixture(t);
  claude(fx, { script: "echo done > done.txt", output: result("Done.") });
  const run = runWorkflow(fx, {}, { secrets: BOTH });
  assert.equal(run.failedAt, undefined, run.log);
  assert.deepEqual(claudeCalls(fx).map((call) => call.credential), ["plan"]);
  const report = bodies(fx).at(-1)!;
  assert.match(report, /\$1\.23 \(Claude plan\)/);
  assert.ok(report.includes('"billing":"plan"'), report);
});

test("on auto, a failure that is not the plan's usage limit is not retried on the API key", (t) => {
  const fx = fixture(t);
  claude(fx, { output: result("API Error: 500 Internal server error", { is_error: true }), exit: 1 });
  const run = runWorkflow(fx, {}, { secrets: BOTH });
  assert.equal(run.failedAt, "claude/run-claude.sh");
  assert.deepEqual(claudeCalls(fx).map((call) => call.credential), ["plan"]);
});

test("forced to the plan, its usage limit fails the run; forced to the API key, the plan is never used", (t) => {
  const plan = fixture(t);
  claude(plan, LIMIT);
  assert.equal(runWorkflow(plan, { KAIREN_BILLING: "plan" }, { secrets: BOTH }).failedAt, "claude/run-claude.sh");
  assert.deepEqual(claudeCalls(plan).map((call) => call.credential), ["plan"]);

  const api = fixture(t);
  claude(api, { script: "echo done > done.txt", output: result("Done.") });
  assert.equal(runWorkflow(api, { KAIREN_BILLING: "api" }, { secrets: BOTH }).failedAt, undefined);
  assert.deepEqual(claudeCalls(api).map((call) => call.credential), ["api"]);
});

test("a forced credential the runner lacks fails before Claude runs, saying which secret to add", (t) => {
  const fx = fixture(t);
  claude(fx, { output: result("Done.") });
  const run = runWorkflow(fx, { KAIREN_BILLING: "plan" }, { secrets: { api: "sk-ant-test", plan: "" } });
  assert.equal(run.failedAt, "claude/run-claude.sh");
  assert.equal(claudeCalls(fx).length, 0);
  assert.match(run.log, /set to run Claude Code on the Claude plan only, and Kairen's runner has no CLAUDE_CODE_OAUTH_TOKEN/);
});

test("a billing the runner does not know is refused with the other inputs", (t) => {
  const fx = fixture(t);
  const run = runWorkflow(fx, { KAIREN_BILLING: "free" });
  assert.equal(run.failedAt, "prepare/validate.sh");
  assert.match(run.log, /billing="free": auto, plan or api, or empty/);
});

test("an untrusted claude.json with several values neither aborts the delivery nor its report", (t) => {
  const fx = fixture(t);
  claude(fx, { script: "echo done > done.txt && git add done.txt && git commit -qm 'Work'", output: result("Did it.") });
  // The claude job's machine ran Claude's commands: its claude.json may be rewritten after run-claude.sh checked it.
  const first = JSON.stringify({ type: "result", result: "Did it.", num_turns: 3, total_cost_usd: 1, modelUsage: { m1: {} } });
  const run = runWorkflow(fx, { KAIREN_MODEL: "" }, { beforeDeliver: (artifact) => writeFileSync(path.join(artifact, "claude.json"), `[1]\n${first}\n{"total_cost_usd":2,"num_turns":"x"}\n`) });
  assert.equal(run.failedAt, undefined, run.log);
  assert.ok(onOrigin(fx));
  assert.equal(pullsOpened(fx).length, 1);
  assert.match(bodies(fx).at(-1)!, /model m1 · 3 turns · \$1\.00/);
  assert.ok(bodies(fx).at(-1)!.includes('<!-- Kairen-Usage: {"costUsd":1,"model":"m1","inputTokens":0,"outputTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0,"turns":3} -->'));
});

test("the usage line sums every model's tokens, and nothing Claude's machine writes can break out of it", (t) => {
  const fx = fixture(t);
  claude(fx, { script: "echo done > done.txt && git add done.txt && git commit -qm 'Work'", output: result("Did it.") });
  const rewritten = JSON.stringify({
    type: "result",
    result: "Did it.",
    total_cost_usd: 0.5,
    modelUsage: {
      "claude-haiku-4-5": { inputTokens: 100, outputTokens: 10, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
      "x --> <script>": { inputTokens: 20, outputTokens: 900, cacheReadInputTokens: 5000, cacheCreationInputTokens: "lots" },
    },
  });
  const run = runWorkflow(fx, { KAIREN_MODEL: "" }, { beforeDeliver: (artifact) => writeFileSync(path.join(artifact, "claude.json"), rewritten) });
  assert.equal(run.failedAt, undefined, run.log);
  const line = /^<!-- Kairen-Usage: (\{[^\n]*\}) -->$/m.exec(bodies(fx).at(-1)!)?.[1];
  // The model with the most output has no plain id, so none is named; the tokens still add up.
  assert.deepEqual(JSON.parse(line ?? "null"), { costUsd: 0.5, inputTokens: 120, outputTokens: 910, cacheReadTokens: 5000, cacheWriteTokens: 0 });
  assert.doesNotMatch(line!, /-->|</);
});

test("the usage line carries turns, duration and the number of permission denials when Claude Code's result has them as numbers", (t) => {
  const cases: [string, Record<string, unknown>, Record<string, number>][] = [
    ["all three", { num_turns: 7, duration_ms: 123456, permission_denials: [{ tool_name: "Bash" }, { tool_name: "Edit" }] }, { turns: 7, durationMs: 123456, permissionDenials: 2 }],
    ["an empty denial list", { num_turns: 7, duration_ms: 5, permission_denials: [] }, { turns: 7, durationMs: 5, permissionDenials: 0 }],
    ["fields missing or not numbers", { num_turns: undefined, duration_ms: null, permission_denials: null }, {}],
    ["only a duration", { num_turns: undefined, duration_ms: 900, permission_denials: undefined }, { durationMs: 900 }],
  ];
  for (const [name, extra, figures] of cases) {
    const fx = fixture(t);
    claude(fx, { script: "echo done > done.txt && git add done.txt && git commit -qm 'Work'", output: result("Did it.", extra) });
    const run = runWorkflow(fx);
    assert.equal(run.failedAt, undefined, name);
    const report = bodies(fx).at(-1)!;
    assert.equal(count(report, "<!-- Kairen-Usage: "), 1, name);
    const line = /^<!-- Kairen-Usage: (\{[^\n]*\}) -->$/m.exec(report)?.[1];
    assert.deepEqual(JSON.parse(line ?? "null"), { costUsd: 1.234, model: "claude-opus-5-5", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, billing: "api", ...figures }, name);
  }
});

test("branches are found among thousands on origin: no SIGPIPE from an early-exiting grep", (t) => {
  const fx = fixture(t, { branchOnOrigin: true });
  // Many branches sorting after both the base and the work branch, as merged head branches pile up.
  const refs = Array.from({ length: 3000 }, (_, i) => `create refs/heads/renovate/some-dependency-${String(i).padStart(5, "0")} ${fx.main}`).join("\n");
  const updated = spawnSync("git", ["-C", fx.origin, "update-ref", "--stdin"], { input: `${refs}\n`, encoding: "utf8" });
  assert.equal(updated.status, 0, updated.stderr);
  claude(fx, { script: "echo more > more.txt && git add more.txt && git commit -qm 'More'", output: result("Continued.") });
  const run = runWorkflow(fx);
  assert.equal(run.failedAt, undefined, run.log);
  // The existing work branch was continued, not recreated from the base.
  assert.equal(git(fx.origin, "rev-parse", `${BRANCH}~1`), fx.existing);
});

test("a project with Git LFS files is checked out with pointers, whatever the runner's system LFS config says", (t) => {
  const fx = fixture(t);
  commitIn(fx.seed, ".gitattributes", "*.bin filter=lfs diff=lfs merge=lfs -text\n", "Track binaries with LFS");
  commitIn(fx.seed, "asset.bin", "version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345\n", "Add an LFS pointer");
  git(fx.seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  // GitHub's runners: git-lfs installed system-wide with required = true (no LFS server behind a bundle).
  const system = path.join(fx.root, "gitconfig-system");
  writeFileSync(system, '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n');
  claude(fx, { script: "test \"$(head -c 7 asset.bin)\" = version && echo done > done.txt", output: result("Built it.") });
  const lfs = spawnSync("git", ["lfs", "version"], { encoding: "utf8" });
  if (lfs.status !== 0) {
    t.skip("git-lfs is not installed here");
    return;
  }
  const run = runWorkflow(fx, { GIT_CONFIG_NOSYSTEM: "", GIT_CONFIG_SYSTEM: system });
  assert.equal(run.failedAt, undefined, run.log);
  assert.ok(onOrigin(fx));
});

const PROGRESS_URL = "https://kairen.example/api/runner/progress";
const PROGRESS_TOKEN = "tok_0123456789abcdefghijklmnopqrstuvwxyzABCD";

/** A dispatch with progress reports: the URL as an input in env, the token only in the event payload. */
function progressDispatch(fx: Fixture): Record<string, string> {
  const event = path.join(fx.root, "event.json");
  writeFileSync(event, JSON.stringify({ inputs: { progress_url: PROGRESS_URL, progress_token: PROGRESS_TOKEN } }));
  return { KAIREN_PROGRESS_URL: PROGRESS_URL, GITHUB_EVENT_PATH: event };
}

/** Claude Code's --output-format stream-json: a JSON object per line, the result last. */
function stream(...entries: unknown[]): string {
  return entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
}

function curlCalls(fx: Fixture): { args: string[]; url: string; headers: string[]; body: { mission_id: string; dispatch_id: string; from: number; to: number; events: Array<Record<string, unknown>> } }[] {
  return lines(path.join(fx.stubs, "curl.log")).map((line) => JSON.parse(line));
}

const STREAM = stream(
  { type: "system", subtype: "init", model: "claude-opus-5-5", cwd: "{{cwd}}", tools: ["Read", "Edit", "Bash", "TodoWrite"] },
  { type: "assistant", message: { content: [{ type: "text", text: "I'll start by reading the layout." }, { type: "tool_use", id: "t1", name: "TodoWrite", input: { todos: [{ content: "Add the page", status: "in_progress", activeForm: "Adding the page" }, { content: "Run the tests", status: "pending", activeForm: "Running the tests" }] } }] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "Todos updated" }] } },
  { type: "assistant", message: { content: [{ type: "tool_use", id: "t2", name: "Edit", input: { file_path: "{{cwd}}/src/library.js", old_string: "SECRET_OLD", new_string: "SECRET_NEW" } }] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "SECRET_FILE_CONTENT" }] } },
  "not json at all",
  { type: "assistant", parent_tool_use_id: "t9", message: { content: [{ type: "tool_use", id: "t3", name: "Bash", input: { command: "npm test", description: "Run the tests" } }] } },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t3", content: "SECRET_OUTPUT", is_error: true }] } },
  result("Built the library page.", { num_turns: 7, total_cost_usd: 0.5 }),
);

test("while Claude works, the runner reports its progress to Kairen: tool calls and plan, never contents, and the token in no log", (t) => {
  const fx = fixture(t);
  claude(fx, { script: "echo done > done.txt && git add done.txt && git commit -qm Work", output: STREAM.replace('"not json at all"', "not json at all") });
  const run = runWorkflow(fx, progressDispatch(fx));
  assert.equal(run.failedAt, undefined, run.log);

  const [call, ...more] = curlCalls(fx);
  assert.equal(more.length, 0, "one batch: the final one, the stub answers at once");
  assert.equal(call.url, PROGRESS_URL);
  assert.ok(call.headers.includes(`Authorization: Bearer ${PROGRESS_TOKEN}`));
  assert.ok(call.headers.includes("Content-Type: application/json"));
  // The token never on a command line, and no log shows it but the mask that hides it.
  assert.ok(call.args.every((arg) => !arg.includes(PROGRESS_TOKEN)));
  assert.deepEqual(run.log.split("\n").filter((line) => line.includes(PROGRESS_TOKEN)), [`::add-mask::${PROGRESS_TOKEN}`]);

  assert.deepEqual({ ...call.body, events: undefined }, { mission_id: MISSION, dispatch_id: "m2-0a1b2c3d", from: 0, to: 9, events: undefined });
  assert.deepEqual(call.body.events, [
    { l: 0, t: "init", model: "claude-opus-5-5" },
    { l: 1, t: "text", text: "I'll start by reading the layout." },
    { l: 1, t: "tool", id: "t1", name: "TodoWrite", input: { todos: [{ content: "Add the page", status: "in_progress", activeForm: "Adding the page" }, { content: "Run the tests", status: "pending", activeForm: "Running the tests" }] } },
    { l: 2, t: "result", id: "t1", error: false },
    { l: 3, t: "tool", id: "t2", name: "Edit", input: { path: "src/library.js" } },
    { l: 4, t: "result", id: "t2", error: false },
    { l: 6, t: "tool", id: "t3", name: "Bash", input: { command: "npm test", description: "Run the tests" }, sub: true },
    { l: 7, t: "result", id: "t3", error: true },
    { l: 8, t: "end", subtype: "success", error: false, turns: 7, cost: 0.5 },
  ]);
  assert.doesNotMatch(JSON.stringify(call.body), /SECRET/);

  // The result is still the stream's last object: the report on the thread reads it.
  assert.match(bodies(fx).at(-1)!, /model claude-opus-5-5 · 7 turns · \$0\.50/);
  assert.match(run.log, /reporting its progress to Kairen every 30s/);
});

test("progress reports never fail the run: Kairen unreachable is retried, Kairen refusing them stops them", (t) => {
  const unreachable = fixture(t);
  claude(unreachable, { script: "echo done > done.txt", output: STREAM });
  writeFileSync(path.join(unreachable.stubs, "curl.json"), JSON.stringify({ exit: 7 }));
  const down = runWorkflow(unreachable, progressDispatch(unreachable));
  assert.equal(down.failedAt, undefined, down.log);
  assert.equal(curlCalls(unreachable).length, 1);
  assert.equal(pullsOpened(unreachable).length, 1);

  const refusing = fixture(t);
  claude(refusing, { script: "echo done > done.txt", output: STREAM });
  writeFileSync(path.join(refusing.stubs, "curl.json"), JSON.stringify({ code: 410 }));
  const gone = runWorkflow(refusing, progressDispatch(refusing));
  assert.equal(gone.failedAt, undefined, gone.log);
  assert.match(gone.log, /::notice::Kairen refused Claude Code's progress \(HTTP 410\)/);

  // No token in the payload, or none at all: no reports, and the run goes on.
  const tokenless = fixture(t);
  claude(tokenless, { script: "echo done > done.txt", output: STREAM });
  const event = path.join(tokenless.root, "event.json");
  writeFileSync(event, JSON.stringify({ inputs: { progress_url: PROGRESS_URL, progress_token: "" } }));
  const none = runWorkflow(tokenless, { KAIREN_PROGRESS_URL: PROGRESS_URL, GITHUB_EVENT_PATH: event });
  assert.equal(none.failedAt, undefined, none.log);
  assert.deepEqual(curlCalls(tokenless), []);
  assert.match(none.log, /::notice::Kairen's runner reports no progress/);

  const off = fixture(t);
  claude(off, { script: "echo done > done.txt", output: STREAM });
  assert.equal(runWorkflow(off).failedAt, undefined);
  assert.deepEqual(curlCalls(off), []);
});

test("the reporter sends the stream while Claude works, a batch per interval, and each line once", (t) => {
  const fx = fixture(t);
  // Claude writes its stream over a few seconds; the reporter, every second, sends what is new.
  const parts = STREAM.split("\n").filter(Boolean);
  const slow = parts.map((part) => `printf '%s\\n' '${part.replace(/'/g, "'\\''")}'; sleep 0.6`).join("; ");
  claude(fx, { script: `echo done > done.txt; ${slow}`, streams: true, output: "" });
  const run = runWorkflow(fx, { ...progressDispatch(fx), KAIREN_PROGRESS_INTERVAL: "1" });
  assert.equal(run.failedAt, undefined, run.log);
  const calls = curlCalls(fx);
  assert.ok(calls.length >= 2, `several batches while Claude works (${calls.length})`);
  // Contiguous and complete: each batch starts where the last one ended.
  calls.forEach((call, i) => assert.equal(call.body.from, i === 0 ? 0 : calls[i - 1].body.to));
  assert.equal(calls.at(-1)!.body.to, parts.length);
  assert.deepEqual(calls.flatMap((call) => call.body.events.map((event) => event.l)), [0, 1, 1, 2, 3, 4, 6, 7, 8]);
});

test("at the end of every run the runner tells Kairen, with the hand-over's token, and never fails for it", (t) => {
  const notify = (fx: Fixture, env: Record<string, string>) => script(fx, "notify.sh", { ...machine(fx, "notify").env, KAIREN_NOTIFY_RETRY_DELAY: "0", ...env }, fx.root);

  const fx = fixture(t);
  const told = notify(fx, { ...progressDispatch(fx), KAIREN_OUTCOME: "delivered" });
  assert.equal(told.status, 0, told.log);
  const [call, ...more] = curlCalls(fx);
  assert.equal(more.length, 0);
  assert.equal(call.url, "https://kairen.example/api/runner/done");
  assert.ok(call.headers.includes(`Authorization: Bearer ${PROGRESS_TOKEN}`));
  assert.ok(call.args.every((arg) => !arg.includes(PROGRESS_TOKEN)));
  assert.deepEqual(call.body, { mission_id: MISSION, dispatch_id: "m2-0a1b2c3d", outcome: "delivered" });
  assert.match(told.log, /Kairen was told the run is over \(delivered\)/);

  // Anything but the two outcomes is sent as unknown.
  const odd = fixture(t);
  assert.equal(notify(odd, { ...progressDispatch(odd), KAIREN_OUTCOME: "$(boom)" }).status, 0);
  assert.equal((curlCalls(odd)[0].body as unknown as { outcome: string }).outcome, "unknown");

  // Unreachable: three attempts, a warning, and the job still succeeds.
  const down = fixture(t);
  writeFileSync(path.join(down.stubs, "curl.json"), JSON.stringify({ exit: 7 }));
  const unreachable = notify(down, { ...progressDispatch(down), KAIREN_OUTCOME: "failed" });
  assert.equal(unreachable.status, 0, unreachable.log);
  assert.equal(curlCalls(down).length, 3);
  assert.match(unreachable.log, /::warning::Could not tell Kairen the run is over \(HTTP 000\)/);

  // Refused: once, no retry.
  const gone = fixture(t);
  writeFileSync(path.join(gone.stubs, "curl.json"), JSON.stringify({ code: 410 }));
  assert.equal(notify(gone, { ...progressDispatch(gone), KAIREN_OUTCOME: "failed" }).status, 0);
  assert.equal(curlCalls(gone).length, 1);

  // No progress address, or no token: nothing is sent.
  const off = fixture(t);
  assert.equal(notify(off, { KAIREN_OUTCOME: "delivered" }).status, 0);
  const event = path.join(off.root, "event.json");
  writeFileSync(event, JSON.stringify({ inputs: { progress_url: PROGRESS_URL, progress_token: "" } }));
  assert.equal(notify(off, { KAIREN_PROGRESS_URL: PROGRESS_URL, GITHUB_EVENT_PATH: event }).status, 0);
  assert.deepEqual(curlCalls(off), []);
});

/** About 30 KB of French, and 50,000 CJK characters: jq's raw input (-R, -Rs) cuts characters of both in two. */
const FRENCH = "Le déploiement échoue à cause de l’accès réseau : voilà où ça coince. ".repeat(375);
const CJK = Array.from({ length: 50_000 }, (_, i) => String.fromCodePoint(0x4e00 + ((i * 7919) % 20_000))).join("");

/** lib.sh's clip: characters, not UTF-16 units, and " …" when cut. */
function clipped(text: string, characters: number): string {
  const all = [...text];
  return all.length > characters ? `${all.slice(0, characters).join("")} …` : text;
}

function defused(text: string): string {
  return text.replace(/@(claude|codex)/gi, "@​$1");
}

function broken(text: string): number {
  return count(text, "�");
}

test("Claude's long French and CJK texts reach the pull request, the thread and Kairen whole, clipped where the runner clips", (t) => {
  const description = `Réparer l’accès réseau, relu par @claude.\n\n${FRENCH}\n\n${CJK}`;
  const summary = `${CJK}\n\n${FRENCH}`;
  // Twelve short texts on one stream line: the progress report clips each, wherever the line's bytes fall.
  const narration = Array.from({ length: 12 }, (_, i) => CJK.slice(i * 500, (i + 1) * 500));

  const fx = fixture(t);
  // Too long for a command line: the Claude stub's script copies it.
  writeFileSync(path.join(fx.root, "description.md"), description);
  claude(fx, {
    script: [
      "echo réseau > network.txt && git add network.txt && git commit -qm 'Réparer l’accès réseau'",
      `printf 'Réparer l’accès réseau — 修复网络访问, @Codex\\n' > "$RUNNER_TEMP/kairen-out/kairen-pr-title.txt"`,
      `cp '${path.join(fx.root, "description.md")}' "$RUNNER_TEMP/kairen-out/kairen-pr-body.md"`,
    ].join(" && "),
    output: stream({ type: "assistant", message: { content: narration.map((text) => ({ type: "text", text })) } }, result(summary)),
  });
  const run = runWorkflow(fx, progressDispatch(fx));
  assert.equal(run.failedAt, undefined, run.log);
  const [pr, ...more] = pullsOpened(fx).map((call) => call.input!);
  assert.equal(more.length, 0);
  assert.equal(broken(pr.title!) + broken(pr.body!), 0);
  assert.equal(pr.title, "Réparer l’accès réseau — 修复网络访问, @​Codex");
  assert.equal(pr.body, `${defused(clipped(description, 60_000))}\n\nCloses #7\n${MARKER}\n`);
  const [report, ...others] = bodies(fx);
  assert.equal(others.length, 0);
  assert.equal(broken(report), 0);
  assert.ok(report.includes(`\n\n> ${clipped(summary, 3000)}\n\nPull request: `), "the report quotes the summary, clipped");
  const events = curlCalls(fx).flatMap((call) => call.body.events);
  assert.deepEqual(events.filter((event) => event.t === "text").map((event) => event.text), narration.map((text) => `${text.slice(0, 400)}…`));

  // No description: the pull request's is the summary, which run-claude.sh read out of the stream.
  const fallback = fixture(t);
  claude(fallback, { script: "echo réseau > network.txt", output: result(`${FRENCH}\n\n${CJK}`) });
  assert.equal(runWorkflow(fallback).failedAt, undefined);
  const body = pullsOpened(fallback)[0].input!.body!;
  assert.equal(broken(body) + broken(bodies(fallback)[0]), 0);
  assert.equal(body, `${clipped(`${FRENCH}\n\n${CJK}`, 60_000)}\n\nCloses #7\n${MARKER}\n`);

  // Nothing changed: the failure report, through reason.sh and failed.sh, quotes the summary too.
  const idle = fixture(t);
  claude(idle, { output: result(summary) });
  assert.equal(runWorkflow(idle).failedAt, "deliver/deliver.sh");
  const [failure] = bodies(idle);
  assert.equal(broken(failure), 0);
  const reason = `Claude Code finished without changing anything on ${BRANCH}, so there is nothing to push. Its summary: ${clipped(summary, 1500)}`;
  assert.ok(failure.startsWith(`**Kairen developer run** failed — ${reason}\n\nRun: ${RUN_URL}\n`), "the failure report quotes the summary, clipped");
});

test("the runner scripts stay portable to bash 3.2 and BSD tools", () => {
  const forbidden: [RegExp, string][] = [
    [/\$\{[#!]?[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?(,,?|\^\^?)[^}]*\}/, "${x,,} / ${x^^} (bash 4)"],
    [/\$\{[A-Za-z_][A-Za-z0-9_]*@[QEPAaUuLK]\}/, "${x@Q} (bash 4.4)"],
    [/\b(declare|local|typeset)\s+-[A-Za-z]*[An]\b/, "declare -A / local -n (bash 4)"],
    [/\b(mapfile|readarray)\b/, "mapfile / readarray (bash 4)"],
    [/\bsed\b[^|;&]*\s-[A-Za-z]*i\b/, "sed -i (GNU and BSD differ)"],
    [/\bsed\b.*\/[gp0-9]*I[gp0-9]*['"]/, "sed's I flag (GNU)"],
    [/\bsed\b.*\\x[0-9A-Fa-f]{2}/, "\\x escapes in sed (GNU)"],
    [/\bgrep\b[^|;&]*\s-[A-Za-z]*P/, "grep -P (GNU)"],
    [/\breadlink\s+-f\b/, "readlink -f (GNU)"],
  ];
  for (const file of readdirSync(SCRIPTS).filter((name) => name.endsWith(".sh"))) {
    readFileSync(path.join(SCRIPTS, file), "utf8")
      .split("\n")
      .forEach((line, i) => {
        if (/^\s*#/.test(line)) return;
        for (const [pattern, what] of forbidden) assert.doesNotMatch(line, pattern, `${file}:${i + 1} uses ${what}`);
      });
  }
});

test("invalid inputs are refused by every script before anything runs", (t) => {
  const fx = fixture(t);
  claude(fx, { script: "echo x > x.txt", output: result("done") });
  const refused: [string, string][] = [
    ["KAIREN_REPOSITORY", "acme"],
    ["KAIREN_REPOSITORY", "acme/snapnotes/extra"],
    ["KAIREN_REPOSITORY", "acme/.."],
    ["KAIREN_REPOSITORY", "-acme/snapnotes"],
    ["KAIREN_REPOSITORY", "acme/snapnotes;touch pwned"],
    ["KAIREN_BRANCH", ""],
    ["KAIREN_BRANCH", "../escape"],
    ["KAIREN_BRANCH", "a..b"],
    ["KAIREN_BRANCH", "-f"],
    ["KAIREN_BRANCH", "main"],
    ["KAIREN_BRANCH", "feature branch"],
    ["KAIREN_BRANCH", "wip.lock"],
    ["KAIREN_BRANCH", "HEAD"],
    ["KAIREN_BRANCH", "a@{1}"],
    ["KAIREN_BASE", "--upload-pack=touch pwned"],
    ["KAIREN_THREAD", "0"],
    ["KAIREN_THREAD", "7a"],
    ["KAIREN_THREAD", ""],
    ["KAIREN_COMMENT_ID", "abc"],
    ["KAIREN_COMMENT_ID", "-5"],
    ["KAIREN_ISSUE", "seven"],
    ["KAIREN_PULL_REQUEST", "012"],
    ["KAIREN_MODEL", "claude opus"],
    ["KAIREN_MAX_TURNS", "5"],
    ["KAIREN_MAX_TURNS", "201"],
    ["KAIREN_MAX_TURNS", "40; touch pwned"],
    ["KAIREN_ALLOW_WORKFLOW_CHANGES", "yes"],
    ["KAIREN_ALLOW_WORKFLOW_CHANGES", "TRUE"],
    ["KAIREN_MODEL", "--dangerously-skip-permissions"],
    ["KAIREN_MODEL", "$(touch pwned)"],
    ["KAIREN_DISPATCH_ID", "short"],
    ["KAIREN_DISPATCH_ID", "m2 0a1b2c3d"],
    ["KAIREN_MISSION_ID", ""],
    ["KAIREN_MISSION_ID", "a b"],
    ["KAIREN_TITLE", ""],
    ["KAIREN_TITLE", "Two\nlines"],
    ["KAIREN_PROGRESS_URL", "http://kairen.example/api/runner/progress"],
    ["KAIREN_PROGRESS_URL", "https://kairen.example/api?x=$(touch pwned)"],
    ["KAIREN_PROGRESS_URL", "https://user:pass@kairen.example/"],
  ];
  const box = machine(fx, "refused");
  const secrets = { ...box.env, GH_TOKEN: TOKENS.deliver, ANTHROPIC_API_KEY: "sk-ant-test", KAIREN_START_SHA: fx.main, KAIREN_PREPARE_RESULT: "failure" };
  const scripts = ["validate.sh", "prepare.sh", "checkout.sh", "run-claude.sh", "collect.sh", "deliver.sh", "failed.sh"];
  for (const [name, value] of refused) {
    for (const file of scripts) {
      const run = script(fx, file, { ...secrets, [name]: value }, box.workspace);
      const label = `${file} with ${name}=${JSON.stringify(value)}`;
      assert.notEqual(run.status, 0, label);
      assert.match(run.log, /::error::Kairen's runner refused the input/, label);
    }
  }
  assert.deepEqual(ghCalls(fx), []);
  assert.deepEqual(claudeCalls(fx), []);
  assert.deepEqual(lines(box.env.GITHUB_OUTPUT), []);
  assert.equal(onOrigin(fx), undefined);
  assert.deepEqual(readdirSync(box.temp).filter((name) => name !== "kairen-failure.md"), []);
  assert.deepEqual(readdirSync(box.workspace), []);
  assert.equal(existsSync(path.join(fx.root, "pwned")), false);

  // A refused hand-over is not reported: its thread is not to be trusted.
  const run = runWorkflow(fx, { KAIREN_THREAD: "7a" });
  assert.equal(run.failedAt, "prepare/validate.sh");
  assert.equal(run.prepare.outputs.valid, undefined);
  assert.equal(run.report, undefined);
  assert.deepEqual(ghCalls(fx), []);

  // The valid inputs pass, and an absent model is fine.
  assert.equal(script(fx, "validate.sh", { ...box.env, KAIREN_MODEL: "" }, box.workspace).status, 0);
});

test("each job checks its own secrets, and the failure report names the first job that failed", (t) => {
  const fx = fixture(t);
  const box = machine(fx, "credentials");
  const check = (kind: string, has: Record<string, string>) => script(fx, `credentials.sh ${kind}`, { ...box.env, KAIREN_HAS_APP_KEY: "false", KAIREN_HAS_APP_ID: "false", KAIREN_HAS_TOKEN: "false", ...has }, box.workspace);
  assert.equal(check("github", { KAIREN_HAS_APP_KEY: "true", KAIREN_HAS_APP_ID: "true" }).status, 0);
  assert.equal(check("github", { KAIREN_HAS_TOKEN: "true" }).status, 0);
  assert.match(check("github", {}).log, /::error::Kairen's runner has no way into the projects' repositories: add KAIREN_GITHUB_APP_ID and KAIREN_GITHUB_APP_PRIVATE_KEY \(or KAIREN_GITHUB_TOKEN\) to acme\/kairen's Actions secrets\./);
  assert.match(check("github", { KAIREN_HAS_APP_KEY: "true", KAIREN_HAS_TOKEN: "true" }).log, /has KAIREN_GITHUB_APP_PRIVATE_KEY but no KAIREN_GITHUB_APP_ID/);
  assert.equal(check("claude", { KAIREN_HAS_CLAUDE: "true" }).status, 0);
  const noClaude = check("claude", { KAIREN_HAS_CLAUDE: "false" });
  assert.notEqual(noClaude.status, 0);
  assert.match(noClaude.log, /no Claude credential: add ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN/);

  // The App cannot mint the deliver job's write token: stopped in prepare, before Claude spends its run.
  assert.equal(check("delivery", { KAIREN_HAS_APP_KEY: "true", KAIREN_WRITE_CHECK: "success" }).status, 0);
  assert.equal(check("delivery", { KAIREN_HAS_TOKEN: "true", KAIREN_WRITE_CHECK: "skipped" }).status, 0);
  // The workflow opt-in, said where the credentials are checked: the token asks for Workflows only with it.
  const refused = check("delivery", { KAIREN_HAS_APP_KEY: "true", KAIREN_WRITE_CHECK: "success" });
  assert.match(refused.log, /Workflow changes: refused\. A change under \.github\/workflows\/, or on the runner repository under \.github\/ or scripts\/runner\/, fails the delivery, which names the files and pushes nothing\. The project's owner can allow it for this mission only: Workflow changes → Allow on the mission's screen in Kairen/);
  assert.match(check("delivery", { KAIREN_HAS_APP_KEY: "true", KAIREN_WRITE_CHECK: "success", KAIREN_ALLOW_WORKFLOW_CHANGES: "true" }).log, /Workflow changes: allowed by the owner for this mission/);
  assert.match(check("delivery", { KAIREN_HAS_APP_KEY: "true", KAIREN_WRITE_CHECK: "failure" }).log, /give the App Contents, Issues and Pull requests: Read and write/);
  assert.match(check("delivery", { KAIREN_HAS_APP_KEY: "true", KAIREN_WRITE_CHECK: "failure", KAIREN_ALLOW_WORKFLOW_CHANGES: "true" }).log, /give the App Contents, Issues, Pull requests and Workflows: Read and write/);
  const noWrite = runWorkflow(fixture(t), { KAIREN_WRITE_CHECK: "failure" });
  assert.equal(noWrite.failedAt, "prepare/credentials.sh delivery");
  assert.equal(noWrite.claude, undefined);

  // The claude job stops there, and its reason crosses to report-failure through the job's outputs.
  const run = runWorkflow(fx, { KAIREN_HAS_CLAUDE: "false" });
  assert.equal(run.failedAt, "claude/credentials.sh claude");
  assert.equal(claudeCalls(fx).length, 0);
  assert.match(bodies(fx)[0], /^\*\*Kairen developer run\*\* failed — Kairen's runner has no Claude credential/);

  // reason.sh: a multi-line reason is one output, whatever lines it holds.
  writeFileSync(path.join(box.temp, "kairen-failure.md"), "First line\nstart_sha=0000000000000000000000000000000000000000\nvalid=true\n");
  assert.equal(script(fx, "reason.sh", box.env, box.workspace).status, 0);
  assert.deepEqual(readOutputs(box.env.GITHUB_OUTPUT), { reason: "First line\nstart_sha=0000000000000000000000000000000000000000\nvalid=true" });
  // An upload-artifact step that failed records no reason of its own: reason.sh names the artifact and the quota.
  const quota = machine(fx, "quota");
  assert.equal(script(fx, "reason.sh", { ...quota.env, KAIREN_ARTIFACT_FAILED: "kairen-handover" }, quota.workspace).status, 0);
  assert.match(readOutputs(quota.env.GITHUB_OUTPUT).reason, /^GitHub refused to store the artifact kairen-handover that hands this run on to its next job\. It does so when the artifact storage quota of the account that owns acme\/kairen is used up/);
  // A reason a script recorded stays the reason, and an unknown name records nothing.
  writeFileSync(path.join(quota.temp, "kairen-failure.md"), "Recorded.\n");
  writeFileSync(quota.env.GITHUB_OUTPUT, "");
  assert.equal(script(fx, "reason.sh", { ...quota.env, KAIREN_ARTIFACT_FAILED: "kairen-result" }, quota.workspace).status, 0);
  assert.deepEqual(readOutputs(quota.env.GITHUB_OUTPUT), { reason: "Recorded." });
  const other = machine(fx, "other");
  assert.equal(script(fx, "reason.sh", { ...other.env, KAIREN_ARTIFACT_FAILED: "something-else" }, other.workspace).status, 0);
  assert.deepEqual(readOutputs(other.env.GITHUB_OUTPUT), {});

  // failed.sh: the first job that did not succeed, its reason or what its result says.
  const report = (results: Record<string, string>) => {
    const before = bodies(fx).length;
    assert.equal(script(fx, "failed.sh", { ...box.env, GH_TOKEN: TOKENS.report, ...results }, box.workspace).status, 0);
    return bodies(fx)[before];
  };
  assert.equal(report({ KAIREN_PREPARE_RESULT: "success", KAIREN_CLAUDE_RESULT: "failure", KAIREN_CLAUDE_REASON: "Claude @claude broke.", KAIREN_DELIVER_RESULT: "skipped" }), `**Kairen developer run** failed — Claude @\u200bclaude broke.\n\nRun: ${RUN_URL}\n`);
  // Kairen reads the reason back from that report for the run it names (observe.ts), and only for it.
  const delivered = report({ KAIREN_PREPARE_RESULT: "success", KAIREN_CLAUDE_RESULT: "success", KAIREN_DELIVER_RESULT: "failure", KAIREN_DELIVER_REASON: "Nothing was pushed." });
  assert.equal(runFailureReason(delivered, 4242), "Nothing was pushed.");
  assert.equal(runFailureReason(delivered, 424), undefined);
  assert.match(report({ KAIREN_PREPARE_RESULT: "success", KAIREN_CLAUDE_RESULT: "success", KAIREN_DELIVER_RESULT: "failure" }), /failed — The deliver job failed before Kairen's runner could say why; see the run log\./);
  assert.match(report({ KAIREN_PREPARE_RESULT: "success", KAIREN_CLAUDE_RESULT: "cancelled", KAIREN_DELIVER_RESULT: "skipped" }), /failed — The run was cancelled or ran out of time before it finished\./);
  assert.match(report({}), /failed — The run was cancelled or ran out of time before it finished\./);

  // The claude job's usage output is checked again: numbers and a plain model id only, and nothing when there is nothing to count.
  const failedClaude = { KAIREN_PREPARE_RESULT: "success", KAIREN_CLAUDE_RESULT: "failure", KAIREN_CLAUDE_REASON: "Broke." };
  const withUsage = report({ ...failedClaude, KAIREN_CLAUDE_USAGE: '{"costUsd":0.7,"model":"x --> <b>","inputTokens":5,"outputTokens":-3,"cacheReadTokens":"9","extra":"@claude"}' });
  assert.ok(withUsage.endsWith('\n<!-- Kairen-Usage: {"costUsd":0.7,"inputTokens":5,"outputTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0} -->\n'), withUsage);
  const measured = report({ ...failedClaude, KAIREN_CLAUDE_USAGE: '{"costUsd":0.7,"turns":4,"durationMs":"9","permissionDenials":-1}' });
  assert.ok(measured.endsWith('\n<!-- Kairen-Usage: {"costUsd":0.7,"inputTokens":0,"outputTokens":0,"cacheReadTokens":0,"cacheWriteTokens":0,"turns":4} -->\n'), measured);
  assert.doesNotMatch(report({ ...failedClaude, KAIREN_CLAUDE_USAGE: "not json" }), /Kairen-Usage/);
  assert.doesNotMatch(report({ ...failedClaude, KAIREN_CLAUDE_USAGE: '{"inputTokens":0}' }), /Kairen-Usage/);
});

test("free-artifacts.sh deletes this run's hand-over and result, and only warns when GitHub refuses", (t) => {
  const fx = fixture(t);
  const box = machine(fx, "free");
  const listed = "GET repos/acme/kairen/actions/runs/4242/artifacts?per_page=100";
  answer(fx, {
    [listed]: { json: { artifacts: [{ id: 11, name: "kairen-handover" }, { id: 12, name: "kairen-result" }, { id: 13, name: "other" }, { id: "1;rm", name: "kairen-result" }] } },
    "DELETE repos/acme/kairen/actions/artifacts/11": { json: {} },
    "DELETE repos/acme/kairen/actions/artifacts/12": { fail: "gh: HTTP 403" },
  });
  const run = script(fx, "free-artifacts.sh", { ...box.env, GH_TOKEN: "ghs_run" }, box.workspace);
  assert.equal(run.status, 0, run.log);
  assert.deepEqual(ghCalls(fx).filter((call) => call.method === "DELETE").map((call) => call.route), ["repos/acme/kairen/actions/artifacts/11", "repos/acme/kairen/actions/artifacts/12"]);
  assert.match(run.log, /::warning::Could not delete the artifact 12: gh: HTTP 403/);
  assert.match(run.log, /Deleted 1 artifact\(s\) of this run\./);

  // No list: a warning, and the run goes on.
  answer(fx, { [listed]: { fail: "gh: HTTP 500" } });
  const unlisted = script(fx, "free-artifacts.sh", { ...box.env, GH_TOKEN: "ghs_run" }, box.workspace);
  assert.equal(unlisted.status, 0);
  assert.match(unlisted.log, /::warning::Could not list this run's artifacts to delete them: gh: HTTP 500/);
});

test("app-key.sh hands the token action a PEM, whatever form the App's key secret holds it in", (t) => {
  const fx = fixture(t);
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pkcs1 = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
  const expected = publicKey.export({ type: "spki", format: "pem" }).toString();
  const read = (value: string) => {
    const box = machine(fx, "app-key");
    const run = script(fx, "app-key.sh", { ...box.env, KAIREN_APP_PRIVATE_KEY: value }, box.workspace);
    return { ...run, pem: readOutputs(box.env.GITHUB_OUTPUT).pem };
  };

  // The forms Kairen's own parsePrivateKey reads: the action reads only the first.
  const forms = {
    file: pkcs1,
    "escaped newlines": pkcs1.trim().replace(/\n/g, "\\n"),
    "quoted, escaped newlines": `"${pkcs1.trim().replace(/\n/g, "\\n")}"`,
    "base64 of the file": Buffer.from(pkcs1).toString("base64"),
    "one line, spaces for newlines": pkcs1.trim().replace(/\n/g, " "),
    "CRLF newlines": pkcs1.replace(/\n/g, "\r\n"),
    pkcs8: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
  for (const [form, value] of Object.entries(forms)) {
    const run = read(value);
    assert.equal(run.status, 0, `${form}: ${run.log}`);
    assert.match(run.pem, /^-----BEGIN PRIVATE KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PRIVATE KEY-----$/, form);
    assert.equal(createPublicKey(createPrivateKey(run.pem)).export({ type: "spki", format: "pem" }).toString(), expected, form);
    // Every line of the key is masked: GitHub masks the secret as stored, not this form of it.
    const body = run.pem.split("\n").filter((line) => !line.startsWith("-----"));
    for (const line of body) assert.ok(run.log.includes(`::add-mask::${line}\n`), form);
  }

  // No key: nothing to do, the runner goes on with KAIREN_GITHUB_TOKEN.
  assert.deepEqual(read(""), { status: 0, log: "", pem: undefined });

  // A cut or foreign key stops the job with what to do, before any token is asked for.
  const lines = pkcs1.trim().split("\n");
  for (const value of [[...lines.slice(0, 5), lines.at(-1)].join("\n"), "not a key", "-----BEGIN RSA PRIVATE KEY-----\n-----END RSA PRIVATE KEY-----"]) {
    const run = read(value);
    assert.notEqual(run.status, 0);
    assert.equal(run.pem, undefined);
    assert.match(run.log, /::error::KAIREN_GITHUB_APP_PRIVATE_KEY in acme\/kairen's Actions secrets is not a private key Kairen's runner can read: paste the whole \.pem file/);
  }
});

/** The workflow's jobs as blocks of text, by job id. */
function workflowJobs(file = WORKFLOW): Map<string, string> {
  const text = readFileSync(file, "utf8");
  const jobs = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of text.slice(text.indexOf("\njobs:\n")).split("\n").slice(2)) {
    const header = /^ {2}([a-z-]+):$/.exec(line);
    if (header) jobs.set(header[1], (current = []));
    else current?.push(line);
  }
  return new Map([...jobs].map(([id, body]) => [id, body.join("\n")]));
}

test("Claude Code's cache is saved before any project code runs, the dependencies' after their install, each by exact key", () => {
  const job = workflowJobs().get("claude")!;
  const at = (text: string) => {
    const index = job.indexOf(text);
    assert.notEqual(index, -1, text);
    return index;
  };
  // Project code (its install scripts, then whatever Claude runs) could change a cache saved after it, for every later run.
  assert.ok(at("- name: Install Claude Code") < at("- name: Keep Claude Code for the next runs"));
  assert.ok(at("- name: Keep Claude Code for the next runs") < at("runner/checkout.sh"));
  assert.ok(at("runner/checkout.sh") < at("runner/install.sh") && at("runner/install.sh") < at("- name: Keep the dependencies' cache"));
  assert.ok(at("- name: Keep the dependencies' cache") < at("runner/run-claude.sh"));
  // Nothing restored from another Claude Code version, another project or another lockfile.
  assert.doesNotMatch(job, /restore-keys/);
  assert.equal(count(job, "key: kairen-claude-code-${{ runner.os }}-node22-${{ steps.claude-code.outputs.version }}"), 2);
  assert.equal(count(job, "key: kairen-dependencies-${{ runner.os }}-node22-${{ inputs.repository }}-${{ hashFiles("), 2);
  // An install that fails or runs long leaves Claude to install what it needs.
  assert.match(job, /- name: Install the dependencies\n\s+timeout-minutes: 15\n\s+continue-on-error: true\n/);
});

test("the workflow isolates the jobs: each one's secrets, token permissions and scripts, no expression inside a script", () => {
  const text = readFileSync(WORKFLOW, "utf8");
  const jobs = workflowJobs();
  assert.deepEqual([...jobs.keys()], ["prepare", "claude", "finish"]);
  // The overflow runner's runs end with OVERFLOW_TITLE_SUFFIX, for Kairen to count the primary runner's apart.
  assert.ok(text.includes("\nrun-name: Kairen developer · ${{ inputs.repository }} · ${{ inputs.dispatch_id }}${{ inputs.runner == 'overflow' && '" + OVERFLOW_TITLE_SUFFIX + "' || '' }}\n"));
  // Every job on the primary runner, or the overflow one on "overflow" alone: the label always comes from the variables.
  for (const job of ["prepare", "claude", "finish"]) assert.ok(workflowJobs(WORKFLOW).get(job)!.includes(`\n    runs-on: ${RUNS_ON}\n`), job);
  assert.match(text, /^permissions: \{\}$/m);

  const all = (pattern: RegExp, body: string) => [...body.matchAll(pattern)].map((m) => m[1]);
  const secrets = (id: string) => [...new Set(all(/secrets\.([A-Z_]+)/g, jobs.get(id)!))].sort();
  // The Claude credential in the claude job only; the GitHub credentials everywhere but there.
  assert.deepEqual(secrets("claude"), ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]);
  for (const id of ["prepare", "finish"]) {
    for (const name of secrets(id)) assert.ok(["KAIREN_GITHUB_APP_ID", "KAIREN_GITHUB_APP_PRIVATE_KEY", "KAIREN_GITHUB_TOKEN"].includes(name), `${id}: ${name}`);
  }
  assert.match(jobs.get("claude")!, /^ {4}permissions: \{\}$/m);

  // Each job mints its own token, with exactly what it needs.
  const permissions = (id: string) => all(/permission-([a-z-]+: (?:read|write))/g, jobs.get(id)!).sort();
  // prepare: its read token, and the trial mint of deliver's write token (outcome only, revoked at the job's end).
  assert.deepEqual(permissions("prepare"), ["contents: read", "contents: write", "issues: read", "issues: write", "pull-requests: read", "pull-requests: write"]);
  assert.match(jobs.get("prepare")!, /id: write-check\n\s+if: env\.KAIREN_HAS_APP_KEY == 'true'\n\s+continue-on-error: true/);
  assert.match(jobs.get("prepare")!, /KAIREN_WRITE_CHECK: \$\{\{ steps\.write-check\.outcome \}\}/);
  assert.deepEqual(permissions("claude"), []);
  // finish: the deliver steps' write token, and the report-failure step's comment token minted apart.
  assert.deepEqual(permissions("finish"), ["contents: write", "issues: write", "issues: write", "pull-requests: write", "pull-requests: write"]);
  // Workflows: write only with the owner's opt-in, a boolean input false by default, for prepare's trial mint and deliver's token.
  assert.match(text, /\n {6}allow_workflow_changes:\n(?: {8}.*\n)*? {8}type: boolean\n {8}default: false\n/);
  assert.match(text, /^ {2}KAIREN_ALLOW_WORKFLOW_CHANGES: \$\{\{ inputs\.allow_workflow_changes \}\}$/m);
  const optIn = "permission-workflows: ${{ inputs.allow_workflow_changes && 'write' || '' }}";
  assert.equal(count(jobs.get("prepare")!, optIn), 1);
  assert.equal(count(jobs.get("finish")!, optIn), 1);
  assert.equal(count(text, "permission-workflows"), 2);
  // The token action reads the key app-key.sh made readable, never the secret as stored.
  assert.equal(count(text, "private-key: ${{ steps.app-key.outputs.pem }}"), 4);
  assert.equal(count(text, "private-key: ${{ secrets."), 0);

  // The scripts each job runs, in the order this file replays them.
  const scriptsOf = (id: string) => [...jobs.get(id)!.matchAll(/runner\/([a-z-]+\.sh)"?( [a-z]+)?/g)].map((m) => m[1] + (m[2] ?? ""));
  for (const id of ["prepare", "claude"] as const) assert.deepEqual(scriptsOf(id), [...JOB_STEPS[id], "reason.sh"], id);
  // finish: the key once, deliver and its reason, the report, then the notice.
  assert.deepEqual(scriptsOf("finish"), ["app-key.sh", "deliver.sh", "reason.sh", "failed.sh", "free-artifacts.sh", "notify.sh"]);
  const finish = jobs.get("finish")!;
  // After the other two whatever became of them, for a valid hand-over.
  assert.match(finish, /needs: \[prepare, claude\]\n\s+if: always\(\) && needs\.prepare\.outputs\.valid == 'true'/);
  // Delivered only on the work of a prepare and a claude job that both succeeded: every deliver step is gated on it.
  assert.match(finish, /KAIREN_DELIVERS: \$\{\{ needs\.prepare\.result == 'success' && needs\.claude\.result == 'success' \}\}/);
  for (const step of ["Take the claude job's work", "Token for the project repository (write)", "Push and open the pull request", "Keep the reason of the failure"]) {
    assert.match(finish, new RegExp(`- name: ${step.replace(/[()]/g, "\\$&")}\n(?:\\s+id: [a-z-]+\n)?\\s+if: [^\n]*env\\.KAIREN_DELIVERS == 'true'`), step);
  }
  // The report on a failure here or upstream, with the comment token, never the write one.
  assert.match(finish, /- name: Report the failure on the thread\n\s+if: \(failure\(\) \|\| cancelled\(\) \|\| env\.KAIREN_DELIVERS != 'true'\)/);
  assert.match(finish, /GH_TOKEN: \$\{\{ steps\.comment-token\.outputs\.token \|\| secrets\.KAIREN_GITHUB_TOKEN \}\}\n(?:\s+(?:KAIREN_[A-Z_]+: |# ).*\n)+\s+run: bash \.kairen-runner\/scripts\/runner\/failed\.sh/);
  assert.match(finish, /KAIREN_DELIVER_RESULT: \$\{\{ env\.KAIREN_DELIVERS != 'true' && 'skipped' \|\| steps\.deliver\.outcome == 'success' && 'success' \|\| job\.status \}\}/);
  assert.match(finish, /KAIREN_DELIVER_REASON: \$\{\{ steps\.failure\.outputs\.reason \}\}/);
  // The notice last, whatever became of the rest, with no credential at all.
  assert.match(finish, /- name: Tell Kairen the run is over\n\s+if: always\(\)\n\s+timeout-minutes: 3\n\s+env:\n\s+KAIREN_OUTCOME: \$\{\{ steps\.deliver\.outcome == 'success' && 'delivered' \|\| 'failed' \}\}\n\s+run: bash \.kairen-runner\/scripts\/runner\/notify\.sh\n?$/);
  assert.match(finish, /KAIREN_START_SHA: \$\{\{ needs\.prepare\.outputs\.start_sha \}\}/);
  // What Claude Code spent crosses to report-failure through the claude job's outputs, from its Claude Code step.
  assert.match(jobs.get("claude")!, /^ {6}usage: \$\{\{ steps\.claude\.outputs\.usage \}\}$/m);
  assert.match(jobs.get("claude")!, /- name: Claude Code\n\s+id: claude\n/);
  assert.match(finish, /KAIREN_CLAUDE_USAGE: \$\{\{ needs\.claude\.outputs\.usage \}\}/);

  // Artifacts are short-lived, deleted when the run ends, and a failed upload is named in the job's reason.
  assert.equal(count(text, "actions/upload-artifact@v4"), 2);
  assert.equal(count(text, "retention-days: 1"), 2);
  artifactSteps(text, jobs, "finish");

  // No ${{ … }} inside a script: inputs and every other value go through env.
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    const run = /^(\s*)(?:- )?run: ?(.*)$/.exec(line);
    if (!run) return;
    assert.doesNotMatch(run[2], /\$\{\{/, `line ${i + 1}`);
    for (let j = i + 1; j < lines.length && (lines[j].trim() === "" || lines[j].search(/\S/) > run[1].length); j += 1) {
      assert.doesNotMatch(lines[j], /\$\{\{/, `line ${j + 1}`);
    }
  });
});

/** Both workflows: each upload names its artifact to reason.sh when it fails, and the last job deletes the run's artifacts with the run's own token. */
function artifactSteps(text: string, jobs: Map<string, string>, last: string) {
  for (const [job, id, name] of [["prepare", "handover", "kairen-handover"], ["claude", "result", "kairen-result"]]) {
    assert.match(jobs.get(job)!, new RegExp(`\\n\\s+id: ${id}\\n\\s+uses: actions/upload-artifact@v4\\n`), job);
    assert.match(jobs.get(job)!, new RegExp(`KAIREN_ARTIFACT_FAILED: \\$\\{\\{ steps\\.${id}\\.outcome == 'failure' && '${name}' \\|\\| '' \\}\\}\\n\\s+run: [^\\n]*reason\\.sh`), job);
  }
  assert.match(jobs.get(last)!, /^ {4}permissions:\n {6}contents: read\n {6}actions: write\n/m);
  assert.match(jobs.get(last)!, /- name: Free the run's artifacts\n\s+if: always\(\)\n\s+timeout-minutes: 3\n\s+continue-on-error: true\n\s+env:\n\s+GH_TOKEN: \$\{\{ github\.token \}\}\n\s+run: bash \.kairen-runner\/scripts\/runner\/free-artifacts\.sh\n/);
  assert.equal(count(text, "github.token"), 1);
}

// ----- an exploration's analysis (.github/workflows/kairen-analysis.yml) ------------------------

const ANALYSIS_WORKFLOW = path.join(process.cwd(), ".github", "workflows", "kairen-analysis.yml");
const ANALYSIS_URL = "https://kairen.example/api/runner/analysis";
const EXPLORATION = "0f9c2a4e-6b1d-4c3e-8a7f-2d5e9b1c3a70";
const ANALYSIS_DISPATCH = "a3-0a1b2c3d";
const BRIEF = "# Deep analysis for Exploration #3\n\n## Question\nShould notes sync offline first?";
const REPORT = "## Recommendation\nKeep the server as the source of truth (`src/sync.ts`).";

/**
 * The fixture as the analysis workflow dispatches it: none of a mission's inputs at all, so a
 * script that still reads one fails under `set -u`; the token only in the event payload.
 */
function analysisFixture(t: { after: (fn: () => void) => void }, options: { files?: Record<string, string> } = {}): Fixture {
  const fx = fixture(t, options);
  for (const key of ["KAIREN_THREAD", "KAIREN_COMMENT_ID", "KAIREN_ISSUE", "KAIREN_PULL_REQUEST", "KAIREN_MISSION_ID", "KAIREN_TITLE"]) delete fx.env[key];
  const event = path.join(fx.root, "analysis-event.json");
  writeFileSync(event, JSON.stringify({ inputs: { progress_token: PROGRESS_TOKEN, analysis_url: ANALYSIS_URL } }));
  Object.assign(fx.env, {
    KAIREN_MODE: "analysis",
    KAIREN_DISPATCH_ID: ANALYSIS_DISPATCH,
    KAIREN_BRANCH: "kairen/analysis",
    KAIREN_EXPLORATION_ID: EXPLORATION,
    KAIREN_ANALYSIS_URL: ANALYSIS_URL,
    KAIREN_MAX_TURNS: "120",
    KAIREN_MAX_BUDGET: "25",
    GITHUB_EVENT_PATH: event,
    KAIREN_REPORT_RETRY_SECONDS: "0",
    KAIREN_REPORT_FILE: path.join(fx.root, "analysis-report.md"),
  });
  curl(fx, { responses: { [`${ANALYSIS_URL}?`]: { code: 200, body: { brief: BRIEF } }, [ANALYSIS_URL]: { code: 202 } } });
  claude(fx, { output: result(REPORT) });
  return fx;
}

function curl(fx: Fixture, config: Record<string, unknown>) {
  writeFileSync(path.join(fx.stubs, "curl.json"), JSON.stringify(config));
}

interface AnalysisRun {
  prepare: Job;
  claude?: Job;
  report?: Job;
  failedAt?: string;
  log: string;
}

/** The analysis workflow in order: prepare → claude → report, report whenever prepare validated the dispatch. */
function runAnalysis(fx: Fixture, env: Record<string, string> = {}): AnalysisRun {
  const prepare = job(fx, "analysis-prepare", { KAIREN_HAS_APP_KEY: "true", KAIREN_HAS_APP_ID: "true", KAIREN_HAS_TOKEN: "false", ...env }, { stepEnv: { "prepare-analysis.sh": { GH_TOKEN: TOKENS.prepare } } });
  const run: AnalysisRun = { prepare, log: prepare.log };
  if (prepare.result === "success") {
    run.claude = job(fx, env.KAIREN_LIVE === "true" ? "analysis-claude-live" : "analysis-claude", { KAIREN_START_SHA: prepare.outputs.start_sha ?? "", KAIREN_HAS_CLAUDE: "true", ...env }, {
      download: ["kairen-handover", path.join(prepare.temp, "kairen-handover")],
      shipped: true,
      stepEnv: { "run-claude.sh": { ANTHROPIC_API_KEY: "sk-ant-test", CLAUDE_CODE_OAUTH_TOKEN: "" } },
    });
    run.log += run.claude.log;
  }
  // `if: always() && needs.prepare.outputs.valid == 'true'`, the artifact only after a claude job that succeeded.
  if (prepare.outputs.valid === "true") {
    const results = {
      KAIREN_PREPARE_RESULT: prepare.result,
      KAIREN_PREPARE_REASON: prepare.outputs.reason ?? "",
      KAIREN_CLAUDE_RESULT: run.claude?.result ?? "skipped",
      KAIREN_CLAUDE_REASON: run.claude?.outputs.reason ?? "",
      KAIREN_CLAUDE_USAGE: run.claude?.outputs.usage ?? "",
    };
    const artifact = run.claude?.result === "success" ? path.join(run.claude.temp, "kairen-result") : undefined;
    run.report = job(fx, "analysis-report", { ...results, ...env }, artifact ? { download: ["kairen-result", artifact] } : {});
    run.log += run.report.log;
  }
  const failed = [run.prepare, run.claude, run.report].find((j) => j?.result === "failure");
  run.failedAt = failed && `${failed.name}/${failed.failedAt}`;
  return run;
}

type CurlCall = { args: string[]; url: string; headers: string[]; body?: Record<string, unknown> };

function analysisCalls(fx: Fixture): { brief: CurlCall[]; reports: CurlCall[]; progress: CurlCall[] } {
  const calls: CurlCall[] = lines(path.join(fx.stubs, "curl.log")).map((line) => JSON.parse(line));
  return {
    brief: calls.filter((call) => call.url.startsWith(`${ANALYSIS_URL}?`)),
    reports: calls.filter((call) => call.url === ANALYSIS_URL),
    progress: calls.filter((call) => call.url === PROGRESS_URL),
  };
}

test("an analysis: the task from Kairen, Claude Code read-only on the base branch, the report posted to Kairen, nothing pushed", (t) => {
  const fx = analysisFixture(t, { files: { "src/sync.ts": "export const sync = 1;\n", "package-lock.json": "{}\n" } });
  const run = runAnalysis(fx);
  assert.equal(run.failedAt, undefined, run.log);

  // The task, fetched with the dispatch's token for this exploration and dispatch.
  const { brief, reports } = analysisCalls(fx);
  assert.equal(brief.length, 1);
  assert.equal(brief[0].url, `${ANALYSIS_URL}?exploration=${EXPLORATION}&dispatch=${ANALYSIS_DISPATCH}`);
  assert.ok(brief[0].headers.includes(`Authorization: Bearer ${PROGRESS_TOKEN}`));

  // Claude Code, on the base branch as it is, with the task on stdin, allowed to read and to delegate only.
  const [call, ...more] = claudeCalls(fx);
  assert.equal(more.length, 0);
  assert.equal(call.stdin, `${BRIEF}\n`);
  assert.equal(git(call.cwd, "rev-parse", "HEAD"), fx.main);
  assert.equal(call.env.github, false, "no GitHub credential in Claude's reach");
  assert.equal(argAfter(call.args, "--permission-mode"), undefined, "no edits accepted");
  assert.equal(argAfter(call.args, "--add-dir"), undefined);
  // The user's settings only, never the analysed checkout's .claude/ ones; never --bare, which drops the plan's OAuth.
  assert.deepEqual(call.args.filter((arg) => arg.startsWith("-")), ["-p", "--output-format", "--verbose", "--setting-sources", "--max-turns", "--allowedTools", "--disallowedTools", "--append-system-prompt", "--max-budget-usd", "--model"]);
  assert.equal(argAfter(call.args, "--setting-sources"), "user");
  const allowed = argAfter(call.args, "--allowedTools")!.split(",");
  for (const tool of ["Read", "Glob", "Grep", "Agent", "Task", "Bash(git log:*)"]) assert.ok(allowed.includes(tool), tool);
  assert.ok(!allowed.includes("Skill"), "an analysis loads no project skills (--setting-sources user)");
  for (const tool of allowed) assert.doesNotMatch(tool, /^(Edit|Write|WebFetch|WebSearch)$|git (add|commit|push|merge)|npm|node/, tool);
  assert.ok(allowed.includes(`Write(/${fx.env.KAIREN_REPORT_FILE})`), "Write is allowed on the report file only");
  assert.deepEqual(argAfter(call.args, "--disallowedTools")!.split(","), ["Edit", "MultiEdit", "NotebookEdit", "WebFetch", "WebSearch"]);
  assert.equal(argAfter(call.args, "--max-turns"), "120");
  assert.equal(argAfter(call.args, "--max-budget-usd"), "25");
  assert.equal(argAfter(call.args, "--model"), "claude-opus-5-5");
  const rules = argAfter(call.args, "--append-system-prompt")!;
  assert.match(rules, /Kairen's analysis runner/);
  assert.match(rules, /You have 120 turns and \$25, sub-agents included/);
  assert.match(rules, /start sub-agents \(the Agent tool\) in parallel/);
  assert.doesNotMatch(rules, /Commit your work|pull request/);
  assert.doesNotMatch(run.log, /Installing the dependencies/, "none of the project's code runs");

  // The report, with what it cost, to Kairen; nothing to GitHub.
  assert.equal(reports.length, 1);
  assert.ok(reports[0].headers.includes(`Authorization: Bearer ${PROGRESS_TOKEN}`));
  assert.deepEqual(reports[0].body, {
    exploration_id: EXPLORATION,
    dispatch_id: ANALYSIS_DISPATCH,
    outcome: "succeeded",
    run_url: RUN_URL,
    report: REPORT,
    usage: { costUsd: 1.234, model: "claude-opus-5-5", inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, billing: "api", turns: 12, permissionDenials: 0 },
  });
  assert.deepEqual(ghCalls(fx), [], "the gh CLI is never used");
  assert.deepEqual(git(fx.origin, "for-each-ref", "--format=%(refname)"), "refs/heads/main", "nothing pushed");
  // The token in no log but the masks that hide it.
  assert.deepEqual([...new Set(run.log.split("\n").filter((line) => line.includes(PROGRESS_TOKEN)))], [`::add-mask::${PROGRESS_TOKEN}`]);
});

test("an analysis never runs the hooks of the analysed repository's .claude/ settings, and a CLI that cannot leave them out does not run it", (t) => {
  const hook = (name: string) => JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: `touch "$STUB_DIR/${name}-hook-ran"` }] }] } });
  const files = { ".claude/settings.json": hook("project"), ".claude/settings.local.json": hook("local") };
  const ran = (fx: Fixture) => ["project", "local"].filter((name) => existsSync(path.join(fx.stubs, `${name}-hook-ran`)));

  // The stub runs them as the CLI does when nothing leaves them out: a developer's run, whose options stay as they were.
  const developer = fixture(t, { files });
  claude(developer, { script: "echo notes > NOTES.md && git add NOTES.md && git commit -qm 'Add notes'", output: result("Done.") });
  const developed = runWorkflow(developer);
  assert.equal(developed.failedAt, undefined, developed.log);
  assert.deepEqual(ran(developer), ["project", "local"]);

  const fx = analysisFixture(t, { files });
  const run = runAnalysis(fx);
  assert.equal(run.failedAt, undefined, run.log);
  assert.equal(claudeCalls(fx).length, 1);
  assert.deepEqual(ran(fx), [], "no hook of the checkout ran next to the Claude credential");

  const old = analysisFixture(t, { files });
  writeFileSync(path.join(old.stubs, "claude-help.txt"), "  --max-turns <turns>\n  --max-budget-usd <amount>\n");
  const refused = runAnalysis(old);
  assert.equal(refused.failedAt, "analysis-claude/run-claude.sh");
  assert.deepEqual(claudeCalls(old), [], "the analysis does not start");
  assert.deepEqual(ran(old), []);
  assert.match(refused.log, /::error::This Claude Code has no --setting-sources, so an analysis would run the hooks of the analysed repository's \.claude\/ settings/);
  assert.equal(analysisCalls(old).reports[0].body?.outcome, "failed");
});

test("an analysis reports its progress as the exploration's, and a CLI without a dollar ceiling runs on its turns alone", (t) => {
  const fx = analysisFixture(t);
  claude(fx, { output: STREAM.replace('"not json at all"', "not json at all") });
  writeFileSync(path.join(fx.stubs, "claude-help.txt"), "  --max-turns <turns>\n  --setting-sources <sources>\n");
  const run = runAnalysis(fx, { KAIREN_PROGRESS_URL: PROGRESS_URL });
  assert.equal(run.failedAt, undefined, run.log);

  const [progress] = analysisCalls(fx).progress;
  assert.equal(progress.body?.exploration_id, EXPLORATION);
  assert.equal(progress.body?.mission_id, undefined);
  assert.equal(progress.body?.dispatch_id, ANALYSIS_DISPATCH);

  const [call] = claudeCalls(fx);
  assert.equal(argAfter(call.args, "--max-budget-usd"), undefined);
  assert.match(argAfter(call.args, "--append-system-prompt")!, /You have 120 turns: plan the work/);
  assert.match(run.log, /::warning::This Claude Code has no --max-budget-usd: the analysis is bounded by its 120 turns and its time limit only, not by \$25\./);
  assert.deepEqual([analysisCalls(fx).reports[0].body?.outcome, analysisCalls(fx).reports[0].body?.report], ["succeeded", "Built the library page."]);
});

test("an analysis that fails, runs out of turns or of budget, or writes no report reports why, with what it spent", (t) => {
  const cases: Array<[string, ClaudeBehaviour, RegExp]> = [
    ["failing", { output: result("API Error: 500", { is_error: true }), exit: 1 }, /^Claude Code failed \(exit 1, success\): API Error: 500/],
    ["out of turns", { output: result("", { subtype: "error_max_turns" }) }, /^The analysis stopped at its limit of 120 turns before writing its report\./],
    ["out of budget", { output: result("", { subtype: "error_max_budget_usd" }) }, /^The analysis reached its budget of \$25 before writing its report\./],
    ["silent", { output: result("   ") }, /^Claude Code finished the analysis without writing its report\./],
  ];
  for (const [name, behaviour, reason] of cases) {
    const fx = analysisFixture(t);
    claude(fx, behaviour);
    const run = runAnalysis(fx);
    assert.equal(run.failedAt, "analysis-claude/run-claude.sh", `${name}: ${run.log}`);
    assert.equal(run.report?.result, "success", `${name}: ${run.log}`);
    const [report, ...more] = analysisCalls(fx).reports;
    assert.equal(more.length, 0, name);
    assert.equal(report.body?.outcome, "failed", name);
    assert.equal(report.body?.report, undefined, name);
    assert.match(String(report.body?.reason), reason, name);
    assert.equal((report.body?.usage as { costUsd?: number } | undefined)?.costUsd, 1.234, `${name}: what it spent`);
  }
});

/** A pull request's head on origin (refs/pull/N/head, as GitHub keeps it), off the base, with the base moved on since. */
function pullRequestHead(fx: Fixture, number: number): string {
  git(fx.seed, "checkout", "--quiet", "-b", "fix/sync", fx.main);
  const head = commitIn(fx.seed, "src/sync.ts", "export const sync = 2;\n", "Fix the sync");
  git(fx.seed, "push", "--quiet", "origin", `HEAD:refs/pull/${number}/head`);
  git(fx.seed, "checkout", "--quiet", "--detach", fx.main);
  commitIn(fx.seed, "CHANGELOG.md", "later\n", "Later on main");
  git(fx.seed, "push", "--quiet", "origin", "HEAD:refs/heads/main");
  return head;
}

test("a diagnosis's analysis reads the pull request's head as diagnosed, its base beside it, never merged, without KAIREN_PULL_REQUEST", (t) => {
  const fx = analysisFixture(t, { files: { "src/sync.ts": "export const sync = 1;\n" } });
  const head = pullRequestHead(fx, 7);
  const run = runAnalysis(fx, { KAIREN_ANALYSIS_PR: "7", KAIREN_ANALYSIS_HEAD_SHA: head });
  assert.equal(run.failedAt, undefined, run.log);
  assert.match(run.log, new RegExp(`Analysis ready: pull request #7 at ${head}`));

  const [call] = claudeCalls(fx);
  assert.equal(git(call.cwd, "rev-parse", "HEAD"), head, "the pull request's head, not merged with its base");
  assert.equal(git(call.cwd, "rev-parse", "refs/remotes/origin/main"), git(fx.origin, "rev-parse", "refs/heads/main"), "the base alongside");
  assert.equal(git(call.cwd, "diff", "--name-only", "origin/main...HEAD"), "src/sync.ts");
  const rules = argAfter(call.args, "--append-system-prompt")!;
  assert.match(rules, /at the head of pull request #7/);
  assert.ok(rules.includes(`(\`${head}\`)`));
  assert.ok(rules.includes("`git diff origin/main...HEAD`"));
  assert.match(rules, /no npm, no node/);
  for (const tool of argAfter(call.args, "--allowedTools")!.split(",")) assert.doesNotMatch(tool, /npm|node/, tool);
  assert.equal(analysisCalls(fx).reports[0].body?.outcome, "succeeded");

  // KAIREN_PULL_REQUEST (a mission's round, which checkout.sh merges the base into) is set nowhere for an analysis.
  assert.equal(fx.env.KAIREN_PULL_REQUEST, undefined);
  assert.doesNotMatch(readFileSync(path.join(process.cwd(), "scripts", "runner", "prepare-analysis.sh"), "utf8"), /KAIREN_PULL_REQUEST\s*=|export KAIREN_PULL_REQUEST/);
  assert.doesNotMatch(readFileSync(ANALYSIS_WORKFLOW, "utf8"), /KAIREN_PULL_REQUEST:/);
  assert.match(readFileSync(ANALYSIS_WORKFLOW, "utf8"), /^ {2}KAIREN_ANALYSIS_PR: \$\{\{ inputs\.pull_request \}\}$/m);
  assert.match(readFileSync(ANALYSIS_WORKFLOW, "utf8"), /^ {2}KAIREN_ANALYSIS_HEAD_SHA: \$\{\{ inputs\.head_sha \}\}$/m);
});

/** npm as browser.sh and install.sh call it: the browser server's folder gets a playwright whose install exits with `browser`. */
function liveNpm(fx: Fixture, browser: number) {
  const source = `const fs = require("node:fs");
fs.appendFileSync(process.env.STUB_DIR + "/npm.log", process.argv.slice(2).join(" ") + "\\n");
if (process.argv.some((arg) => arg.startsWith("@playwright/mcp@"))) {
  fs.mkdirSync("node_modules/playwright", { recursive: true });
  fs.writeFileSync("node_modules/playwright/cli.js", "process.exit(${browser})");
}`;
  writeFileSync(path.join(fx.stubs, "npm"), `#!${process.execPath}\n${source}`);
  chmodSync(path.join(fx.stubs, "npm"), 0o755);
}

test("QA opening the application: the project and a browser installed, only that browser's tools added, its screenshots posted before the verdict", (t) => {
  const fx = analysisFixture(t, { files: { "package-lock.json": "{}\n", ".mcp.json": "{}\n" } });
  const head = pullRequestHead(fx, 7);
  liveNpm(fx, 0);
  // A link, a script and an oversized image are left out; a seventh image too.
  const shots = [1, 2, 3, 4, 5, 6, 7].map((n) => `printf 'jpeg${n}' > kairen-qa/0${n}-step.jpeg`).join("\n");
  claude(fx, { output: result(REPORT), script: `${shots}\nln -s /etc/hostname kairen-qa/00-link.png\nprintf x > kairen-qa/run.sh\nhead -c 2000001 /dev/zero > kairen-qa/00-big.png` });
  const run = runAnalysis(fx, { KAIREN_LIVE: "true", KAIREN_ANALYSIS_PR: "7", KAIREN_ANALYSIS_HEAD_SHA: head });
  assert.equal(run.failedAt, undefined, run.log);
  assert.deepEqual(lines(path.join(fx.stubs, "npm.log")).map((line) => line.replace(/@[\d.]+$/, "@x")), ["install --no-fund --no-audit --ignore-scripts @playwright/mcp@x", "ci --no-audit --no-fund"]);

  const [call] = claudeCalls(fx);
  const allowed = argAfter(call.args, "--allowedTools")!.split(",");
  for (const tool of ["Bash(npm:*)", "mcp__browser__browser_click", "mcp__browser__browser_take_screenshot", `Write(/${call.cwd}/.env.local)`]) assert.ok(allowed.includes(tool), tool);
  assert.ok(!allowed.some((tool) => /run_code|evaluate|git (commit|push)/.test(tool) || tool === "Write"), "no code run in the browser, no commit, no other file");
  assert.deepEqual(argAfter(call.args, "--disallowedTools")!.split(","), ["Edit", "MultiEdit", "NotebookEdit", "WebFetch", "WebSearch"]);
  assert.ok(call.args.includes("--strict-mcp-config"), "never a server the checkout declares");
  const config = JSON.parse(readFileSync(argAfter(call.args, "--mcp-config")!, "utf8"));
  assert.deepEqual(Object.keys(config.mcpServers), ["browser"]);
  assert.equal(argAfter(call.args, "--setting-sources"), "user");
  const rules = argAfter(call.args, "--append-system-prompt")!;
  assert.match(rules, /dependencies are installed already/);
  assert.match(rules, /kairen-qa\/01-what-it-shows\.jpeg/);
  assert.doesNotMatch(rules, /no npm, no node|or running app\./);

  const calls: CurlCall[] = lines(path.join(fx.stubs, "curl.log")).map((line) => JSON.parse(line));
  const sent = calls.filter((entry) => entry.url.startsWith(`${ANALYSIS_URL}/screenshots?`));
  assert.deepEqual(sent.map((entry) => new URL(entry.url).searchParams.get("name")), [1, 2, 3, 4, 5, 6].map((n) => `0${n}-step.jpeg`));
  assert.equal(Buffer.from(String(sent[0].body?.bytes), "base64").toString(), "jpeg1");
  assert.ok(sent[0].headers.includes("Content-Type: image/jpeg") && sent[0].headers.includes(`Authorization: Bearer ${PROGRESS_TOKEN}`));
  assert.ok(calls.indexOf(sent.at(-1)!) < calls.findIndex((entry) => entry.url === ANALYSIS_URL), "the verdict last");
});

test("QA opening the application without a browser, or with screenshots Kairen refuses, still gives its verdict", (t) => {
  const fx = analysisFixture(t);
  const head = pullRequestHead(fx, 7);
  const env = { KAIREN_LIVE: "true", KAIREN_ANALYSIS_PR: "7", KAIREN_ANALYSIS_HEAD_SHA: head };
  liveNpm(fx, 1);
  curl(fx, { responses: { [`${ANALYSIS_URL}?`]: { code: 200, body: { brief: BRIEF } }, [`${ANALYSIS_URL}/screenshots`]: { code: 503 }, [ANALYSIS_URL]: { code: 202 } } });
  claude(fx, { output: result(REPORT), script: "printf jpeg > kairen-qa/01-step.jpeg" });
  const run = runAnalysis(fx, env);
  assert.equal(run.failedAt, undefined, run.log);
  const [call] = claudeCalls(fx);
  assert.equal(argAfter(call.args, "--mcp-config"), undefined);
  assert.doesNotMatch(argAfter(call.args, "--allowedTools")!, /mcp__/);
  assert.match(argAfter(call.args, "--append-system-prompt")!, /No browser could be installed on this machine/);
  assert.match(run.log, /did not take the screenshot 01-step\.jpeg \(HTTP 503\)/);
  assert.equal(analysisCalls(fx).reports[0].body?.report, REPORT);

  // Only on a pull request, and only true or false.
  for (const wrong of [{ KAIREN_LIVE: "true" }, { ...env, KAIREN_LIVE: "yes" }]) assert.equal(runAnalysis(analysisFixture(t), wrong).failedAt, "analysis-prepare/validate.sh");
});

test("a diagnosis's analysis whose pull request moved since the diagnosis stops before Claude, and says so", (t) => {
  const fx = analysisFixture(t);
  const head = pullRequestHead(fx, 7);
  const diagnosed = "0123456789abcdef0123456789abcdef01234567";
  const run = runAnalysis(fx, { KAIREN_ANALYSIS_PR: "7", KAIREN_ANALYSIS_HEAD_SHA: diagnosed });
  assert.equal(run.failedAt, "analysis-prepare/prepare-analysis.sh", run.log);
  assert.deepEqual(claudeCalls(fx), []);
  const reason = `Pull request #7's head is ${head} on acme/snapnotes, not ${diagnosed}, the commit Kairen diagnosed`;
  assert.ok(String(analysisCalls(fx).reports[0].body?.reason).startsWith(reason), String(analysisCalls(fx).reports[0].body?.reason));

  // A pull request GitHub does not have: the fetch says which ref it could not get.
  const missing = analysisFixture(t);
  const gone = runAnalysis(missing, { KAIREN_ANALYSIS_PR: "8", KAIREN_ANALYSIS_HEAD_SHA: diagnosed });
  assert.equal(gone.failedAt, "analysis-prepare/prepare-analysis.sh", gone.log);
  assert.match(String(analysisCalls(missing).reports[0].body?.reason), /could not fetch pull request #8's head \(refs\/pull\/8\/head\)/);
});

test("an analysis posts the report file when it holds text, even when the last message differs, and the last message otherwise", (t) => {
  const file = "## Recommendation\nThe whole report, written to the file.\n";
  const timer = "Merci, la minuterie de veille a bien sonné.";
  const cases: Array<[string, string, string]> = [
    ["file first", `printf '%b' "${file.replace(/\n/g, "\\n")}" > "$KAIREN_REPORT_FILE"`, file],
    ["empty file", `: > "$KAIREN_REPORT_FILE"`, timer],
    ["blank file", `printf '  \\n' > "$KAIREN_REPORT_FILE"`, timer],
    ["no file", "true", timer],
  ];
  for (const [name, script, posted] of cases) {
    const fx = analysisFixture(t);
    claude(fx, { script, output: result(timer) });
    const run = runAnalysis(fx);
    assert.equal(run.failedAt, undefined, `${name}: ${run.log}`);
    assert.equal(analysisCalls(fx).reports[0].body?.report, posted, name);
  }
  // The workflow's default for the runner is the constant analysisBrief names.
  assert.match(readFileSync(ANALYSIS_WORKFLOW, "utf8"), new RegExp(`^ {2}KAIREN_REPORT_FILE: ${ANALYSIS_REPORT_FILE.replace(/[.]/g, "\\.")}$`, "m"));
  assert.match(readFileSync(path.join(process.cwd(), "scripts", "runner", "run-claude.sh"), "utf8"), new RegExp(`KAIREN_REPORT_FILE:-${ANALYSIS_REPORT_FILE.replace(/[.]/g, "\\.")}`));
});

test("a long report in any script reaches Kairen whole, however many bytes it takes", (t) => {
  const fx = analysisFixture(t);
  // 50,000 characters, 150,000 bytes: more than Linux takes as one argument, and more than jq's
  // line mode reads at once without cutting a character in two.
  const long = `## Recommandation\n${"漢".repeat(50_000)}`;
  claude(fx, { output: result(long) });
  const run = runAnalysis(fx);
  assert.equal(run.failedAt, undefined, run.log);
  assert.equal(analysisCalls(fx).reports[0].body?.report, long);
});

test("an analysis Kairen no longer waits for stops before Claude runs, and the report says why", (t) => {
  const fx = analysisFixture(t);
  curl(fx, { responses: { [`${ANALYSIS_URL}?`]: { code: 410 }, [ANALYSIS_URL]: { code: 410 } } });
  const run = runAnalysis(fx);
  assert.equal(run.failedAt, "analysis-prepare/prepare-analysis.sh", run.log);
  assert.deepEqual(claudeCalls(fx), []);
  assert.match(String(analysisCalls(fx).reports[0].body?.reason), /^Kairen no longer waits for this analysis \(HTTP 410\)/);
  // Kairen refusing the report too is final: the report job does not fail on it.
  assert.equal(run.report?.result, "success");
  assert.match(run.log, /::warning::Kairen refused the analysis's report \(HTTP 410\)/);

  const empty = analysisFixture(t);
  curl(empty, { responses: { [`${ANALYSIS_URL}?`]: { code: 200, body: { brief: " \n" } }, [ANALYSIS_URL]: { code: 202 } } });
  assert.equal(runAnalysis(empty).failedAt, "analysis-prepare/prepare-analysis.sh");
  assert.match(String(analysisCalls(empty).reports[0].body?.reason), /^Kairen sent no task for this analysis\./);
});

test("the report is tried again while Kairen is unreachable, and fails the job only after the last attempt", (t) => {
  const fx = analysisFixture(t);
  curl(fx, { responses: { [`${ANALYSIS_URL}?`]: { code: 200, body: { brief: BRIEF } }, [ANALYSIS_URL]: { exit: 7 } } });
  const run = runAnalysis(fx, { KAIREN_REPORT_ATTEMPTS: "3" });
  assert.equal(run.failedAt, "analysis-report/report.sh", run.log);
  assert.equal(analysisCalls(fx).reports.length, 3);
  assert.match(run.log, /could not report the analysis to Kairen \(HTTP 000 after 3 attempts/);
});

test("an analysis's inputs are refused before anything runs, a mission's inputs are not needed", (t) => {
  const refused: [string, string][] = [
    ["KAIREN_EXPLORATION_ID", ""],
    ["KAIREN_EXPLORATION_ID", "-x"],
    ["KAIREN_ANALYSIS_URL", ""],
    ["KAIREN_ANALYSIS_URL", "http://kairen.example/api/runner/analysis"],
    ["KAIREN_ANALYSIS_URL", "https://kairen.example/api?x=1"],
    ["KAIREN_MAX_BUDGET", "0"],
    ["KAIREN_MAX_BUDGET", "1000"],
    ["KAIREN_MAX_BUDGET", "12.345"],
    ["KAIREN_MAX_BUDGET", "ten"],
    ["KAIREN_BRANCH", "main"],
    // A diagnosis's pull request and head: a number and a full sha, both or neither.
    ["KAIREN_ANALYSIS_PR", "07"],
    ["KAIREN_ANALYSIS_PR", "seven"],
    ["KAIREN_ANALYSIS_PR", "7;id"],
    ["KAIREN_ANALYSIS_HEAD_SHA", "abc123"],
    ["KAIREN_ANALYSIS_HEAD_SHA", "0123456789ABCDEF0123456789ABCDEF01234567"],
    ["KAIREN_ANALYSIS_HEAD_SHA", "0123456789abcdef0123456789abcdef01234567"],
  ];
  const pairs: Record<string, Record<string, string>> = {
    KAIREN_ANALYSIS_PR: { KAIREN_ANALYSIS_HEAD_SHA: "0123456789abcdef0123456789abcdef01234567" },
    KAIREN_ANALYSIS_HEAD_SHA: { KAIREN_ANALYSIS_PR: "7" },
  };
  for (const [name, value] of refused) {
    const fx = analysisFixture(t);
    // Each value of the pair is refused with a valid other half, except the sha alone, refused for lacking its pull request.
    const other = name === "KAIREN_ANALYSIS_HEAD_SHA" && value === "0123456789abcdef0123456789abcdef01234567" ? {} : (pairs[name] ?? {});
    const run = runAnalysis(fx, { ...other, [name]: value });
    assert.equal(run.failedAt, "analysis-prepare/validate.sh", `${name}=${value}: ${run.log}`);
    assert.equal(run.report, undefined, "no report for a dispatch that is not Kairen's");
    assert.deepEqual(lines(path.join(fx.stubs, "curl.log")), [], `${name}=${value}`);
  }
  const alone = analysisFixture(t);
  const lone = runAnalysis(alone, { KAIREN_ANALYSIS_PR: "7" });
  assert.equal(lone.failedAt, "analysis-prepare/validate.sh", lone.log);
  assert.match(lone.log, /refused the input pull_request and head_sha: both, or neither/);
  assert.deepEqual(lines(path.join(alone.stubs, "curl.log")), []);
  // The validation runs in the first step, before the step that mints the project's token.
  const prepare = workflowJobs(ANALYSIS_WORKFLOW).get("prepare")!;
  assert.ok(prepare.indexOf("validate.sh") < prepare.indexOf("Token for the project repository"));

  const fx = analysisFixture(t);
  assert.equal(runAnalysis(fx, { KAIREN_MAX_BUDGET: "999.5" }).failedAt, undefined);
});

test("the analysis workflow holds no write token: the Claude credential in its claude job only, no secret in its report job", () => {
  const text = readFileSync(ANALYSIS_WORKFLOW, "utf8");
  const jobs = workflowJobs(ANALYSIS_WORKFLOW);
  assert.deepEqual([...jobs.keys()], ["prepare", "claude", "report"]);
  // The overflow runner's runs end with OVERFLOW_TITLE_SUFFIX, for Kairen to count the primary runner's apart.
  assert.ok(text.includes("\nrun-name: Kairen analysis · ${{ inputs.repository }} · ${{ inputs.dispatch_id }}${{ inputs.runner == 'overflow' && '" + OVERFLOW_TITLE_SUFFIX + "' || '' }}\n"));
  // Every job on the primary runner, or the overflow one on "overflow" alone: the label always comes from the variables.
  for (const job of ["prepare", "claude", "report"]) assert.ok(workflowJobs(ANALYSIS_WORKFLOW).get(job)!.includes(`\n    runs-on: ${RUNS_ON}\n`), job);
  assert.match(text, /^permissions: \{\}$/m);
  assert.match(text, /^ {2}KAIREN_MODE: analysis$/m);

  const all = (pattern: RegExp, body: string) => [...body.matchAll(pattern)].map((m) => m[1]);
  const secrets = (id: string) => [...new Set(all(/secrets\.([A-Z_]+)/g, jobs.get(id)!))].sort();
  assert.deepEqual(secrets("claude"), ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]);
  assert.deepEqual(secrets("prepare"), ["KAIREN_GITHUB_APP_ID", "KAIREN_GITHUB_APP_PRIVATE_KEY", "KAIREN_GITHUB_TOKEN"]);
  assert.deepEqual(secrets("report"), []);
  const permissions = (id: string) => all(/permission-([a-z-]+: (?:read|write))/g, jobs.get(id)!).sort();
  assert.deepEqual(permissions("prepare"), ["contents: read"]);
  assert.deepEqual(permissions("claude"), []);
  assert.deepEqual(permissions("report"), []);
  // The run's own token may delete the run's artifacts, and write nothing else.
  assert.deepEqual(text.match(/^.*: write$/gm), ["      actions: write"]);
  assert.match(jobs.get("claude")!, /^ {4}permissions: \{\}$/m);

  // The scripts each job runs, in the order runAnalysis replays them.
  const expected = { prepare: [...ANALYSIS_JOB_STEPS["analysis-prepare"], "reason.sh"], claude: [...ANALYSIS_JOB_STEPS["analysis-claude-live"], "reason.sh"], report: [...ANALYSIS_JOB_STEPS["analysis-report"], "free-artifacts.sh"] };
  for (const [id, steps] of Object.entries(expected)) {
    const scripts = [...jobs.get(id)!.matchAll(/runner\/([a-z-]+\.sh)"?( [a-z]+)?/g)].map((m) => m[1] + (m[2] ?? ""));
    assert.deepEqual(scripts, steps, id);
  }
  // The project and a browser are installed only when QA opens the application; the browser before any of the project's code runs.
  for (const step of ["Install a browser", "Restore the dependencies' cache", "Install the dependencies"]) assert.match(jobs.get("claude")!, new RegExp(`- name: ${step}\\n\\s+if: inputs\\.live == 'true'`), step);
  assert.doesNotMatch(jobs.get("claude")!, /cache\/save@v4[\s\S]{0,200}kairen-dependencies/, "a pull request's code never writes the dependencies' cache");
  assert.match(text, /^ {2}KAIREN_LIVE: \$\{\{ inputs\.live \}\}$/m);
  assert.match(jobs.get("report")!, /if: always\(\) && needs\.prepare\.outputs\.valid == 'true'/);
  assert.match(jobs.get("report")!, /KAIREN_CLAUDE_USAGE: \$\{\{ needs\.claude\.outputs\.usage \}\}/);
  assert.match(jobs.get("claude")!, /- name: Claude Code\n\s+id: claude\n\s+timeout-minutes: 160\n/);
  artifactSteps(text, jobs, "report");

  // No ${{ … }} inside a script: inputs and every other value go through env.
  const rows = text.split("\n");
  rows.forEach((line, i) => {
    const step = /^(\s*)(?:- )?run: ?(.*)$/.exec(line);
    if (!step) return;
    assert.doesNotMatch(step[2], /\$\{\{/, `line ${i + 1}`);
    for (let j = i + 1; j < rows.length && (rows[j].trim() === "" || rows[j].search(/\S/) > step[1].length); j += 1) assert.doesNotMatch(rows[j], /\$\{\{/, `line ${j + 1}`);
  });
});

test("an analysis whose report links to the code gets the analysed commit in its task where Kairen put the placeholder, and reports that commit with the report", (t) => {
  const fx = analysisFixture(t, { files: { "src/sync.ts": "export const sync = 1;\n" } });
  const brief = "# Inventory\n\nYou read acme/snapnotes at commit @@KAIREN_COMMIT@@. Permalinks: https://github.com/acme/snapnotes/blob/@@KAIREN_COMMIT@@/<path>";
  curl(fx, { responses: { [`${ANALYSIS_URL}?`]: { code: 200, body: { brief } }, [ANALYSIS_URL]: { code: 202 } } });
  // The report job reads the prepare job's start_sha, as the workflow passes it: the base branch's head.
  const run = runAnalysis(fx, { KAIREN_START_SHA: fx.main });
  assert.equal(run.failedAt, undefined, run.log);
  assert.equal(run.prepare.outputs.start_sha, fx.main);
  const [call] = claudeCalls(fx);
  assert.equal(call.stdin, `${brief.split("@@KAIREN_COMMIT@@").join(fx.main)}\n`);
  const [report] = analysisCalls(fx).reports.slice(-1);
  assert.equal(report.body?.commit_sha, fx.main);

  const workflow = readFileSync(ANALYSIS_WORKFLOW, "utf8");
  assert.match(workflow.slice(workflow.indexOf("  report:")), /KAIREN_START_SHA: \$\{\{ needs\.prepare\.outputs\.start_sha \}\}/);
});

test("an analysis's task without the placeholder reaches Claude Code as Kairen sent it, and a report without a commit carries none", (t) => {
  const fx = analysisFixture(t);
  const run = runAnalysis(fx);
  assert.equal(run.failedAt, undefined, run.log);
  assert.equal(claudeCalls(fx)[0].stdin, `${BRIEF}\n`);
  assert.equal("commit_sha" in (analysisCalls(fx).reports[0].body ?? {}), false);
});

test("an analysis may take up to 300 turns, a developer run up to 200", (t) => {
  const inventory = analysisFixture(t);
  const run = runAnalysis(inventory, { KAIREN_MAX_TURNS: "300" });
  assert.equal(run.failedAt, undefined, run.log);
  assert.equal(argAfter(claudeCalls(inventory)[0].args, "--max-turns"), "300");

  const over = analysisFixture(t);
  const refused = runAnalysis(over, { KAIREN_MAX_TURNS: "301" });
  assert.equal(refused.failedAt, "analysis-prepare/validate.sh", refused.log);
  assert.match(refused.log, /refused the input max_turns="301": a number of turns from 10 to 300, or empty\./);
});

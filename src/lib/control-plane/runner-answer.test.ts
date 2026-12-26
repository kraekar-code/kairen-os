import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ANSWER_WORKFLOW } from "./github/runner";

/**
 * scripts/runner/answer.sh, run for real against a stand-in for Kairen's
 * endpoint, with a Claude Code that logs how it was started and prints a
 * canned stream. curl's https is mapped onto the local server by a stub.
 */

const SCRIPT = path.join(process.cwd(), "scripts", "runner", "answer.sh");
const TOKEN = "t".repeat(43);
const TASK = "0f3f7a52-6d1c-4a5e-9d57-0d3b8f1f2a10";

const CLAUDE = `#!/usr/bin/env node
const fs = require("node:fs");
const dir = process.env.STUB_DIR;
const args = process.argv.slice(2);
const system = fs.readFileSync(args[args.indexOf("--system-prompt-file") + 1], "utf8");
const { ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN, CLAUDE_CODE_MAX_OUTPUT_TOKENS } = process.env;
fs.appendFileSync(dir + "/claude.log", JSON.stringify({ args, system, input: JSON.parse(fs.readFileSync(0, "utf8")), cwd: fs.readdirSync("."), ANTHROPIC_API_KEY, CLAUDE_CODE_OAUTH_TOKEN, CLAUDE_CODE_MAX_OUTPUT_TOKENS }) + "\\n");
process.stdout.write(fs.readFileSync(dir + "/stream.jsonl", "utf8"));
`;

const CURL = `#!/bin/bash
args=()
for arg in "$@"; do args+=("\${arg/https:\\/\\/kairen.example/http:\\/\\/127.0.0.1:$STUB_PORT}"); done
exec "$REAL_CURL" "\${args[@]}"
`;

const result = (fields: Record<string, unknown>) => ({ type: "result", subtype: "success", is_error: false, num_turns: 1, total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 5 }, ...fields });

async function answer(calls: unknown[], stream: unknown[], env: Record<string, string | undefined> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "kairen-answer-"));
  const bin = path.join(root, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "claude"), CLAUDE);
  writeFileSync(path.join(bin, "curl"), CURL);
  for (const name of ["claude", "curl"]) chmodSync(path.join(bin, name), 0o755);
  writeFileSync(path.join(root, "stream.jsonl"), stream.map((line) => (typeof line === "string" ? line : JSON.stringify(line))).join("\n") + "\n");
  writeFileSync(path.join(root, "event.json"), JSON.stringify({ inputs: { progress_token: TOKEN } }));
  const posts: Record<string, unknown>[] = [];
  const gets: string[] = [];
  const authorizations = new Set<string | undefined>();
  const body = async (request: IncomingMessage) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    return text;
  };
  const queue = [...calls];
  const server = createServer(async (request, response) => {
    authorizations.add(request.headers.authorization);
    if (request.method === "POST") {
      posts.push(JSON.parse(await body(request)));
      queue.shift();
      response.writeHead(202).end("{}");
      return;
    }
    gets.push(request.url!);
    if (queue.length) response.writeHead(200).end(JSON.stringify(queue[0]));
    else response.writeHead(request.url!.includes("leaving=1") ? 410 : 204).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const child = spawn("bash", [SCRIPT], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        REAL_CURL: ["/usr/bin/curl", "/bin/curl", "/opt/homebrew/bin/curl"].find(existsSync) ?? "curl",
        STUB_DIR: root,
        STUB_PORT: String((server.address() as AddressInfo).port),
        NO_PROXY: "127.0.0.1",
        no_proxy: "127.0.0.1",
        RUNNER_TEMP: root,
        GITHUB_WORKSPACE: root,
        GITHUB_EVENT_PATH: path.join(root, "event.json"),
        GITHUB_REPOSITORY: "acme/kairen",
        GITHUB_RUN_ID: "42",
        KAIREN_DISPATCH_ID: "t0123456789abcdef",
        KAIREN_TASK_ID: TASK,
        KAIREN_TASK_URL: "https://kairen.example/api/runner/task",
        KAIREN_POLL_SECONDS: "0",
        KAIREN_PATIENCE_SECONDS: "1",
        KAIREN_REPORT_RETRY_SECONDS: "0",
        CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-plan",
        ANTHROPIC_API_KEY: "sk-ant-api-must-not-be-used",
        ...env,
      } as NodeJS.ProcessEnv,
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    const log = path.join(root, "claude.log");
    const started = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as { args: string[]; system: string; input: { message: { content: Array<{ type: string; text?: string }> } }; cwd: string[]; ANTHROPIC_API_KEY?: string; CLAUDE_CODE_OAUTH_TOKEN?: string; CLAUDE_CODE_MAX_OUTPUT_TOKENS?: string }) : [];
    return { code, output, posts, gets, started, authorizations: [...authorizations] };
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const option = (args: string[], name: string) => args[args.indexOf(name) + 1];

test("the runner answers every call of the step in one run, on the plan alone, without tools", async () => {
  const schema = { type: "object", properties: { title: { type: "string" } }, required: ["title"] };
  const request = { model: "claude-haiku-5-5", effort: "high", system: "You are the Product Owner.", prompt: "Été « $(touch /tmp/x) » `ls`", schema, maxOutputTokens: 64000, timeoutSeconds: 600 };
  const run = await answer(
    [{ key: "mission_refinement#1", request }, { key: "mission_refinement#2", request: { ...request, prompt: "again" } }],
    ["not json", { type: "system" }, result({ result: "Done", structured_output: { title: "Été" } })],
  );
  assert.equal(run.code, 0, run.output);
  assert.deepEqual(run.posts.map((post) => [post.task_id, post.key, post.outcome, post.text]), [1, 2].map((n) => [TASK, `mission_refinement#${n}`, "succeeded", '{"title":"Été"}']));
  assert.deepEqual(run.posts[0].usage, { costUsd: 0.01, model: "claude-haiku-5-5", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, billing: "plan", turns: 1 });
  assert.equal(run.posts[0].run_url, "https://github.com/acme/kairen/actions/runs/42");
  assert.deepEqual(run.authorizations, [`Bearer ${TOKEN}`]);
  assert.ok(run.gets.at(-1)!.endsWith("&leaving=1"));

  const [started] = run.started;
  assert.deepEqual([started.CLAUDE_CODE_OAUTH_TOKEN, started.ANTHROPIC_API_KEY, started.CLAUDE_CODE_MAX_OUTPUT_TOKENS], ["sk-ant-oat01-plan", undefined, "64000"]);
  assert.equal(started.system, request.system);
  assert.equal(started.input.message.content[0].text, request.prompt);
  assert.deepEqual(started.cwd, []);
  assert.equal(option(started.args, "--tools"), "");
  assert.equal(option(started.args, "--effort"), "high");
  assert.deepEqual(JSON.parse(option(started.args, "--json-schema")), schema);
  for (const flag of ["--safe-mode", "--strict-mcp-config", "--no-session-persistence"]) assert.ok(started.args.includes(flag), flag);
  // Neither secret nor token reaches the log, but for the line that masks the token.
  assert.ok(!run.output.includes("sk-ant") && !run.output.replace(`::add-mask::${TOKEN}`, "").includes(TOKEN));
});

test("a call that may search the web gets that tool only, and the pages found come with the answer", async () => {
  const pages = [{ title: "Pricing", url: "https://example.com/pricing" }, { title: "Pricing", url: "https://example.com/pricing" }];
  const run = await answer(
    [{ key: "web_research#1", request: { model: "claude-haiku-5-5", system: "Search.", prompt: "Prices?", webSearches: 3, timeoutSeconds: 600 } }],
    [{ type: "user", message: {}, tool_use_result: { query: "prices", results: [{ tool_use_id: "x", content: pages }, "summary"] } }, result({ result: "They cost $5." })],
  );
  assert.deepEqual([run.posts[0].text, run.posts[0].sources], ["They cost $5.", [{ url: "https://example.com/pricing", title: "Pricing" }]]);
  assert.deepEqual([option(run.started[0].args, "--tools"), option(run.started[0].args, "--allowedTools"), run.started[0].args.includes("--json-schema")], ["WebSearch", "WebSearch", false]);
});

test("the plan's limit is reported as such and ends the run; another failure says why", async () => {
  const call = { key: "a#1", request: { model: "claude-haiku-5-5", system: "", prompt: "?", timeoutSeconds: 600 } };
  const limited = await answer([call, call], [result({ is_error: true, result: "Claude AI usage limit reached|1766700000" })]);
  assert.deepEqual(limited.posts.map((post) => [post.outcome, post.reason]), [["limited", "Claude AI usage limit reached|1766700000"]]);
  const failed = await answer([call], [result({ is_error: true, result: "Invalid bearer token" })]);
  assert.deepEqual(failed.posts.map((post) => [post.outcome, post.reason]), [["failed", "Claude Code gave no answer: Invalid bearer token"]]);
  const without = await answer([call], [], { CLAUDE_CODE_OAUTH_TOKEN: "" });
  assert.match(String(without.posts[0].reason), /no CLAUDE_CODE_OAUTH_TOKEN/);
  assert.deepEqual(without.started, []);
});

test("the workflow holds the plan's token only, in the step that uses it, and no input reaches a script's text", () => {
  const workflow = readFileSync(path.join(process.cwd(), ".github", "workflows", ANSWER_WORKFLOW), "utf8");
  assert.deepEqual(workflow.match(/secrets\.[A-Z_]+/g), ["secrets.CLAUDE_CODE_OAUTH_TOKEN"]);
  assert.match(workflow, /^permissions: \{\}$/m);
  const scripts = workflow.split(/^ +run: /m).slice(1).map((step) => step.split(/^ +- /m)[0]);
  assert.ok(scripts.length === 3 && scripts.every((script) => !script.includes("${{")));
});

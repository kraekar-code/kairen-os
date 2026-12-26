import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * Mission #60: one script that runs every check before a pull request is
 * opened, and agent docs that require it. Source-text checks, like theme.test.ts.
 */

const ROOT = process.cwd();
const PACKAGE = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
const AGENTS = readFileSync(path.join(ROOT, "AGENTS.md"), "utf8");
const CLAUDE = readFileSync(path.join(ROOT, "CLAUDE.md"), "utf8");

test("verify chains lint, typecheck, tests, the extension checks and build with && so it stops at the first failure", () => {
  assert.equal(
    PACKAGE.scripts.verify,
    "npm run lint && npm run typecheck && npm test && npm run extension:verify && npm run build",
  );
  assert.equal(PACKAGE.scripts["extension:verify"], "npm --prefix extension run verify");
});

test("verify reuses the existing scripts, and typecheck generates Next's route types before tsc", () => {
  for (const name of ["lint", "typecheck", "test", "build"]) assert.ok(PACKAGE.scripts[name], `missing script ${name}`);
  assert.equal(PACKAGE.scripts.typecheck, "next typegen && tsc --noEmit");
});

test("AGENTS.md requires npm run verify before a pull request and explains acceptance criteria", () => {
  assert.match(AGENTS, /^# Before opening a PR$/m);
  assert.match(AGENTS, /npm run verify/);
  assert.doesNotMatch(AGENTS, /say which\s+one and why in the PR description/);
  assert.match(AGENTS, /cannot run in your environment, do not\s+open or push to the PR/);
  assert.match(AGENTS, /^# Acceptance criteria$/m);
  assert.match(AGENTS, /Good:/);
  assert.match(AGENTS, /Bad:/);
});

test("CLAUDE.md imports AGENTS.md and repeats the pre-PR and acceptance-criteria rules", () => {
  assert.match(CLAUDE, /^@AGENTS\.md$/m);
  assert.match(CLAUDE, /^# Before opening a PR$/m);
  assert.match(CLAUDE, /npm run verify/);
  assert.match(CLAUDE, /^# Acceptance criteria$/m);
  assert.match(CLAUDE, /Good:/);
  assert.match(CLAUDE, /Bad:/);
});

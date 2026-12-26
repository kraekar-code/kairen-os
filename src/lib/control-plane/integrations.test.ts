import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse } from "@/lib/council/providers";
import { defaultTeam, describeAgents, independenceWarnings, resolveModel, TEAM_ROLES } from "./agents/catalog";
import { correctionInstructions, developmentInstructions } from "./agents/github-coding-agent";
import { createLanguageModelProvider } from "./agents/language-model";
import { simulateRefinement } from "./agents/simulation";
import { pullRequestMatchesMission, renderDiff, toPullRequestRef } from "./github/port";
import { actionsJobId, combineChecks, failedLogExcerpt, RestGitHubClient } from "./github/rest-client";
import { ciFeedback, correctionRoundSection } from "./orchestrator";
import { parseRepository, slugFromName } from "./service";
import { makeMission, makePullRequest, makeProject } from "./testing";
import { summarizeProject } from "./views";

// ----- GitHub ----------------------------------------------------------------------

function fakeFetch(routes: Record<string, { status?: number; body?: unknown }>, calls: Array<{ method: string; url: string; body?: unknown; headers: Record<string, string> }>): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined, headers: init?.headers as Record<string, string> });
    const route = routes[`${method} ${url.replace("https://api.github.com", "")}`];
    if (!route) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
    return new Response(route.body === undefined ? null : JSON.stringify(route.body), { status: route.status ?? 200 });
  }) as typeof fetch;
}

test("the REST client sends authenticated, versioned requests and maps GitHub's payloads", async () => {
  const calls: Parameters<typeof fakeFetch>[1] = [];
  const client = new RestGitHubClient(
    { owner: "acme", name: "snapnotes", defaultBranch: "main" },
    "token-123",
    fakeFetch(
      {
        "GET /repos/acme/snapnotes/issues?state=open&per_page=50&sort=updated": { body: [{ number: 1, title: "Bug", html_url: "u1" }, { number: 2, title: "PR", html_url: "u2", pull_request: {} }] },
        "GET /repos/acme/snapnotes/pulls/7": {
          body: { number: 7, title: "Upload", body: null, html_url: "pr7", state: "closed", merged_at: "2026-09-01", draft: false, head: { ref: "b", sha: "s" }, base: { ref: "main" }, mergeable: null, mergeable_state: "unknown" },
        },
        "POST /repos/acme/snapnotes/issues": { status: 201, body: { number: 9, html_url: "issue9" } },
        "POST /repos/acme/snapnotes/pulls": { status: 201, body: { number: 10, html_url: "pr10" } },
        "PUT /repos/acme/snapnotes/pulls/8/merge": { status: 405, body: { message: "Required status check is failing" } },
      },
      calls,
    ),
  );
  assert.deepEqual(await client.listOpenIssues(), [{ number: 1, title: "Bug", url: "u1" }]);
  assert.equal(calls[0].headers.Authorization, "Bearer token-123");
  assert.equal(calls[0].headers["X-GitHub-Api-Version"], "2022-11-28");

  const pr = await client.getPullRequest(7);
  assert.equal(pr.state, "merged");
  assert.equal(pr.body, "");

  assert.deepEqual(await client.createIssue({ title: "T", body: "B", labels: ["kairen"] }), { number: 9, url: "issue9" });
  assert.deepEqual(calls.at(-1)?.body, { title: "T", body: "B", labels: ["kairen"] });

  assert.deepEqual(await client.createPullRequest({ title: "T", body: "B", head: "claude/issue-9-x", base: "main" }), { number: 10, url: "pr10" });
  assert.deepEqual(calls.at(-1)?.body, { title: "T", body: "B", head: "claude/issue-9-x", base: "main" });

  const refused = await client.mergePullRequest(8, { method: "squash", sha: "abc" });
  assert.equal(refused.merged, false);
  assert.match(refused.message, /Required status check is failing/);

  await assert.rejects(client.getRepository(), /404 Not Found \(the token cannot see this repository/);
});

test("fast-forwarding a branch to a tag follows an annotated tag to its commit, and creates the branch when it does not exist", async () => {
  const calls: Parameters<typeof fakeFetch>[1] = [];
  const client = new RestGitHubClient(
    { owner: "acme", name: "snapnotes", defaultBranch: "main" },
    "token-123",
    fakeFetch(
      {
        "GET /repos/acme/snapnotes/git/ref/tags/v1.2.0": { body: { object: { type: "commit", sha: "c120" } } },
        "PATCH /repos/acme/snapnotes/git/refs/heads/production": { body: { object: { sha: "c120" } } },
        "GET /repos/acme/snapnotes/git/ref/tags/v1.3.0": { body: { object: { type: "tag", sha: "t130" } } },
        "GET /repos/acme/snapnotes/git/tags/t130": { body: { object: { type: "commit", sha: "c130" } } },
        "PATCH /repos/acme/snapnotes/git/refs/heads/release/live": { status: 422, body: { message: "Reference does not exist" } },
        "POST /repos/acme/snapnotes/git/refs": { status: 201, body: { ref: "refs/heads/release/live" } },
      },
      calls,
    ),
  );
  assert.equal(await client.fastForwardToTag("production", "v1.2.0"), "c120");
  assert.deepEqual(calls.find((call) => call.method === "PATCH")?.body, { sha: "c120", force: false });
  assert.equal(await client.fastForwardToTag("release/live", "v1.3.0"), "c130");
  assert.deepEqual(calls.at(-1)?.body, { ref: "refs/heads/release/live", sha: "c130" });
});

test("fast-forwarding a branch that diverged is GitHub's 422, and nothing is created", async () => {
  const calls: Parameters<typeof fakeFetch>[1] = [];
  const client = new RestGitHubClient(
    { owner: "acme", name: "snapnotes", defaultBranch: "main" },
    "token-123",
    fakeFetch(
      {
        "GET /repos/acme/snapnotes/git/ref/tags/v1.2.0": { body: { object: { type: "commit", sha: "c120" } } },
        "PATCH /repos/acme/snapnotes/git/refs/heads/production": { status: 422, body: { message: "Update is not a fast forward" } },
      },
      calls,
    ),
  );
  await assert.rejects(client.fastForwardToTag("production", "v1.2.0"), (error: Error & { status?: number }) => error.status === 422 && /not a fast forward/.test(error.message));
  assert.equal(calls.some((call) => call.method === "POST"), false);
});

test("check runs and commit statuses combine into one CI state", () => {
  assert.equal(combineChecks([], []), "none");
  assert.equal(combineChecks([{ status: "completed", conclusion: "success" }], []), "passing");
  assert.equal(combineChecks([{ status: "in_progress", conclusion: null }], [{ state: "success" }]), "pending");
  assert.equal(combineChecks([{ status: "completed", conclusion: "success" }], [{ state: "success" }, { state: "pending" }]), "pending");
  assert.equal(combineChecks([{ status: "completed", conclusion: "failure" }, { status: "queued", conclusion: null }], []), "failing");
  assert.equal(combineChecks([{ status: "completed", conclusion: "skipped" }], [{ state: "success" }, { state: "failure" }]), "failing");
});

test("the checks that failed on a commit are named with their errors, without GitHub Actions' own exit-code line", async () => {
  const client = new RestGitHubClient(
    { owner: "acme", name: "snapnotes", defaultBranch: "main" },
    "token-123",
    fakeFetch({
      "GET /repos/acme/snapnotes/commits/abc/check-runs?per_page=100": {
        body: {
          check_runs: [
            { id: 1, name: "ci / test", status: "completed", conclusion: "failure", html_url: "https://github.com/acme/snapnotes/runs/1", output: { title: "1 test failed" } },
            { id: 2, name: "ci / lint", status: "completed", conclusion: "success", html_url: "https://github.com/acme/snapnotes/runs/2" },
            { id: 3, name: "ci / build", status: "completed", conclusion: "timed_out", html_url: null, output: { title: null } },
          ],
        },
      },
      "GET /repos/acme/snapnotes/commits/abc/status?per_page=100": {
        body: { statuses: [{ context: "deploy/preview", state: "error", description: "Build failed", target_url: "https://preview.example/1" }, { context: "other", state: "success", description: null, target_url: null }] },
      },
      "GET /repos/acme/snapnotes/check-runs/1/annotations?per_page=50": {
        body: [
          { path: "test/export.test.js", start_line: 12, annotation_level: "failure", message: "Expected 2 notes, got 1\n  at Object.<anonymous>" },
          { path: "src/export.js", start_line: 3, annotation_level: "warning", message: "Unused variable" },
          { path: ".github", start_line: 1, annotation_level: "failure", message: "Process completed with exit code 1." },
        ],
      },
      // Unreadable annotations: the check still names itself.
    }, []),
  );
  assert.deepEqual(await client.listFailedChecks("abc"), [
    { name: "ci / test", conclusion: "failure", url: "https://github.com/acme/snapnotes/runs/1", title: "1 test failed", annotations: ["test/export.test.js:12: Expected 2 notes, got 1"] },
    { name: "ci / build", conclusion: "timed_out", url: "", annotations: [] },
    { name: "deploy/preview", conclusion: "error", url: "https://preview.example/1", title: "Build failed", annotations: [] },
  ]);
});

test("the latest completed run of a branch skips commits whose CI was cancelled by a newer push", async () => {
  const client = new RestGitHubClient(
    { owner: "acme", name: "snapnotes", defaultBranch: "main" },
    "token-123",
    fakeFetch({
      "GET /repos/acme/snapnotes/commits?sha=main&per_page=10": {
        body: [
          { sha: "new", html_url: "https://github.com/acme/snapnotes/commit/new", commit: { message: "newer", committer: { date: "2026-10-27T05:46:00Z" }, author: null } },
          { sha: "old", html_url: "https://github.com/acme/snapnotes/commit/old", commit: { message: "older", committer: { date: "2026-10-27T05:40:00Z" }, author: null } },
        ],
      },
      "GET /repos/acme/snapnotes/commits/new/check-runs?per_page=100": {
        body: { check_runs: [{ id: 1, name: "Lint, test and build", status: "completed", conclusion: "cancelled", html_url: null }] },
      },
      "GET /repos/acme/snapnotes/commits/new/status?per_page=100": { body: { statuses: [] } },
      "GET /repos/acme/snapnotes/commits/old/check-runs?per_page=100": {
        body: { check_runs: [{ id: 2, name: "Lint, test and build", status: "completed", conclusion: "success", html_url: null }] },
      },
      "GET /repos/acme/snapnotes/commits/old/status?per_page=100": { body: { statuses: [] } },
    }, []),
  );
  assert.deepEqual(await client.getLatestCompletedBranchRun("main"), { branch: "main", sha: "old", url: "https://github.com/acme/snapnotes/commit/old", failed: [] });
});

const VERIFY_LOG = [
  "\uFEFF2026-10-02T10:00:00.0000000Z ##[group]Run actions/checkout@v4",
  "2026-10-02T10:00:01.0000000Z Syncing repository",
  "2026-10-02T10:00:02.0000000Z ##[endgroup]",
  "2026-10-02T10:00:03.0000000Z ##[group]Run npm run verify",
  "2026-10-02T10:00:04.0000000Z \u001b[31mError: NEXT_PUBLIC_API_URL is not set\u001b[0m",
  "2026-10-02T10:00:05.0000000Z     at build (next.config.ts:4:9)",
  "2026-10-02T10:00:06.0000000Z ##[error]Process completed with exit code 1.",
  "2026-10-02T10:00:07.0000000Z Post job cleanup.",
].join("\n");

test("a failed GitHub Actions job without annotations hands the developer the end of its log", async () => {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const routes: Record<string, () => Response> = {
    "/repos/acme/snapnotes/commits/abc/check-runs?per_page=100": () =>
      Response.json({
        check_runs: [
          { id: 11, name: "verify", status: "completed", conclusion: "failure", html_url: "https://github.com/acme/snapnotes/actions/runs/5/job/11" },
          { id: 12, name: "lint", status: "completed", conclusion: "failure", html_url: "https://github.com/acme/snapnotes/actions/runs/5/job/12" },
          { id: 13, name: "other app", status: "completed", conclusion: "failure", html_url: "https://ci.example/13" },
          { id: 14, name: "unreadable", status: "completed", conclusion: "failure", html_url: "https://github.com/acme/snapnotes/actions/runs/5/job/14" },
        ],
      }),
    "/repos/acme/snapnotes/commits/abc/status?per_page=100": () => Response.json({ statuses: [] }),
    "/repos/acme/snapnotes/check-runs/11/annotations?per_page=50": () => Response.json([{ path: ".github", start_line: 1, annotation_level: "failure", message: "Process completed with exit code 1." }]),
    "/repos/acme/snapnotes/check-runs/12/annotations?per_page=50": () => Response.json([{ path: "src/a.ts", start_line: 2, annotation_level: "failure", message: "'x' is unused" }]),
    "/repos/acme/snapnotes/actions/jobs/11/logs": () => new Response(null, { status: 302, headers: { location: "https://logs.example/11?sig=1" } }),
    "/repos/acme/snapnotes/actions/jobs/14/logs": () => Response.json({ message: "Resource not accessible by integration" }, { status: 403 }),
    "https://logs.example/11?sig=1": () => new Response(VERIFY_LOG),
  };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const route = routes[url.replace("https://api.github.com", "")];
    return route ? route() : Response.json({ message: "Not Found" }, { status: 404 });
  }) as typeof fetch;
  const client = new RestGitHubClient({ owner: "acme", name: "snapnotes", defaultBranch: "main" }, "token-123", fetchImpl);

  const checks = await client.listFailedChecks("abc");
  assert.deepEqual(checks, [
    { name: "verify", conclusion: "failure", url: "https://github.com/acme/snapnotes/actions/runs/5/job/11", annotations: [], log: "Run npm run verify\nError: NEXT_PUBLIC_API_URL is not set\n    at build (next.config.ts:4:9)" },
    // Annotations say why already: no log is read.
    { name: "lint", conclusion: "failure", url: "https://github.com/acme/snapnotes/actions/runs/5/job/12", annotations: ["src/a.ts:2: 'x' is unused"] },
    { name: "other app", conclusion: "failure", url: "https://ci.example/13", annotations: [] },
    // A log GitHub refuses leaves the check as it was.
    { name: "unreadable", conclusion: "failure", url: "https://github.com/acme/snapnotes/actions/runs/5/job/14", annotations: [] },
  ]);
  assert.deepEqual(calls.filter((call) => call.url.includes("logs")).map((call) => call.url), [
    "https://api.github.com/repos/acme/snapnotes/actions/jobs/11/logs",
    "https://logs.example/11?sig=1",
    "https://api.github.com/repos/acme/snapnotes/actions/jobs/14/logs",
  ]);
  // The signed download link is fetched without the token.
  assert.equal(calls.find((call) => call.url.startsWith("https://logs.example"))!.headers.Authorization, undefined);

  // The developer reads the log in its instructions, inside the check's item.
  const findings = ciFeedback({ number: 108, behind: false }, "main", checks.slice(0, 1));
  assert.equal(
    findings[1],
    'Check "verify" failure (https://github.com/acme/snapnotes/actions/runs/5/job/11)\nThe end of its log, up to the error:\n```\nRun npm run verify\nError: NEXT_PUBLIC_API_URL is not set\n    at build (next.config.ts:4:9)\n```',
  );
  const instructions = correctionInstructions("Claude Code:", { mission: makeMission(13, { corrections: 3 }), spec: { summary: "", acceptanceCriteria: [] }, feedback: findings } as unknown as Parameters<typeof correctionInstructions>[1]);
  assert.match(instructions, /\n- Check "verify" failure \(https:[^)]+\)\n  The end of its log, up to the error:\n  ```\n  Run npm run verify\n  Error: NEXT_PUBLIC_API_URL is not set\n      at build \(next.config.ts:4:9\)\n  ```/);
  // Backticks in the log cannot close its block.
  assert.match(ciFeedback({ number: 1, behind: false }, "main", [{ name: "t", conclusion: "failure", url: "", annotations: [], log: "expected ```a```" }])[1], /\n````\nexpected ```a```\n````$/);
});

test("the correction instructions ask for a `## Correction round N` section, and the section is read back from the description", () => {
  const instructions = correctionInstructions("Claude Code:", { mission: makeMission(13, { corrections: 2 }), spec: { summary: "", acceptanceCriteria: [] }, feedback: ["Fix a"] } as unknown as Parameters<typeof correctionInstructions>[1]);
  assert.ok(instructions.includes('Update the pull request description with a "## Correction round 2" section'));
  for (const state of ["`fixed`", "`already met`", "`disputed`"]) assert.ok(instructions.includes(state), state);
  assert.equal(correctionRoundSection("Intro\n\n## Correction round 2\n- a: fixed\n- b: already met\n\n## Other\nx", 2), "- a: fixed\n- b: already met");
  assert.equal(correctionRoundSection("## Correction round 2\n- last", 2), "- last");
  assert.equal(correctionRoundSection("## Correction round 1\n- a", 2), undefined);
  assert.equal(correctionRoundSection("## Correction round 2\n\n## Next", 2), undefined);
  assert.equal(correctionRoundSection("## Correction round 12\n- a", 1), undefined);
});

test("a job's log excerpt keeps the lines before its first error, bounded", () => {
  assert.equal(actionsJobId("https://github.com/acme/snapnotes/actions/runs/5/job/11"), 11);
  assert.equal(actionsJobId("https://github.com/acme/snapnotes/runs/1"), undefined);
  assert.equal(actionsJobId(null), undefined);
  // An error of its own is kept; GitHub's exit-code line is not.
  assert.equal(failedLogExcerpt("2026-10-02T10:00:00Z a\n2026-10-02T10:00:01Z ##[error]Type error in b.ts\n2026-10-02T10:00:02Z after"), "a\nType error in b.ts");
  // No error marker: the end of the log.
  assert.equal(failedLogExcerpt("x\ny\n\n"), "x\ny");
  assert.equal(failedLogExcerpt("##[endgroup]\n\n"), undefined);
  const long = Array.from({ length: 100 }, (_, index) => `line ${index} ${"z".repeat(400)}`).join("\n");
  const excerpt = failedLogExcerpt(long)!;
  assert.ok(excerpt.length <= 4000);
  assert.ok(excerpt.split("\n").length <= 40);
  assert.match(excerpt, /^line \d+ z+…\n[\s\S]*line 99 z+…$/);
});

test("Vercel's daily deployment limit neither fails CI nor goes back to the developer; a failed Vercel build still does", async () => {
  const ci = { id: 1, name: "Lint, test and build", status: "completed", conclusion: "success", html_url: "https://github.com/acme/snapnotes/runs/1" };
  const rateLimited = { context: "Vercel", state: "failure", description: "Deployment rate limited — retry in 24 hours.", target_url: "https://vercel.com/acme?upgradeToPro=build-rate-limit" };
  // GitHub's combined state counts every failing status, the rate limit too: the client reads each one.
  const head = (checkRuns: unknown[], statuses: unknown[]) =>
    new RestGitHubClient(
      { owner: "acme", name: "snapnotes", defaultBranch: "main" },
      "token-123",
      fakeFetch(
        {
          "GET /repos/acme/snapnotes/commits/abc/check-runs?per_page=100": { body: { check_runs: checkRuns } },
          "GET /repos/acme/snapnotes/commits/abc/status?per_page=100": { body: { state: "failure", total_count: statuses.length, statuses } },
        },
        [],
      ),
    );

  const green = head([ci], [rateLimited]);
  assert.equal(await green.getChecks("abc"), "passing");
  assert.deepEqual(await green.listFailedChecks("abc"), []);
  assert.equal(await head([{ ...ci, status: "in_progress", conclusion: null }], [rateLimited]).getChecks("abc"), "pending");
  // Its description or its link is enough.
  assert.equal(await head([ci], [{ ...rateLimited, target_url: "https://vercel.com/acme" }]).getChecks("abc"), "passing");
  assert.equal(await head([ci], [{ ...rateLimited, description: "Deployment limit reached" }]).getChecks("abc"), "passing");
  // Alone, it leaves no CI at all.
  assert.equal(await head([], [rateLimited]).getChecks("abc"), "none");

  const failedBuild = head([ci], [{ context: "Vercel", state: "failure", description: "Deployment has failed", target_url: "https://vercel.com/acme/snapnotes/5kGz" }]);
  assert.equal(await failedBuild.getChecks("abc"), "failing");
  assert.deepEqual(await failedBuild.listFailedChecks("abc"), [{ name: "Vercel", conclusion: "failure", url: "https://vercel.com/acme/snapnotes/5kGz", title: "Deployment has failed", annotations: [] }]);

  // Only Vercel's own status is let off.
  const otherFailing = head([ci], [rateLimited, { context: "deploy/preview", state: "error", description: "Deployment rate limited", target_url: null }]);
  assert.equal(await otherFailing.getChecks("abc"), "failing");
  assert.deepEqual(await otherFailing.listFailedChecks("abc"), [{ name: "deploy/preview", conclusion: "error", url: "", title: "Deployment rate limited", annotations: [] }]);
});

test("PRs are matched to missions by marker, branch or closing keyword — never by a passing mention", () => {
  const mission = { id: "m-1", branch: "kairen/mission-4-upload", issue: { number: 12 } };
  assert.ok(pullRequestMatchesMission({ title: "x", body: "Kairen-Mission: m-1", branch: "any" }, mission));
  assert.ok(pullRequestMatchesMission({ title: "x", body: "", branch: "kairen/mission-4-upload" }, mission));
  assert.ok(pullRequestMatchesMission({ title: "x", body: "Fixes #12", branch: "any" }, mission));
  assert.ok(pullRequestMatchesMission({ title: "x", body: "", branch: "claude/issue-12-20260901" }, mission));
  assert.ok(!pullRequestMatchesMission({ title: "x", body: "Related to #12", branch: "any" }, mission));
  assert.ok(!pullRequestMatchesMission({ title: "x", body: "Closes #123", branch: "claude/issue-123-x" }, mission));
});

test("PR state and diffs are mapped for QA and the merge planner", () => {
  const ref = toPullRequestRef(
    { number: 3, title: "T", body: "", url: "u", branch: "b", headSha: "h", state: "open", draft: false, mergeable: true, mergeableState: "dirty", baseBranch: "main" },
    ["a.ts"],
    "passing",
    makePullRequest(3, { validatedSha: "old" }),
  );
  assert.equal(ref.mergeable, false);
  assert.equal(ref.validatedSha, "old");
  const diff = renderDiff([{ filename: "a.ts", status: "modified", additions: 1, deletions: 0, patch: "+x" }, { filename: "b.bin", status: "added", additions: 0, deletions: 0 }], 80);
  assert.match(diff, /--- a\.ts \(modified, \+1 -0\)\n\+x/);
  assert.match(diff, /1 more file omitted/);
});

test("the development instructions carry the spec and the mission marker, not a branch name", () => {
  const text = developmentInstructions(
    "@codex",
    {
      mission: { id: "m-9", number: 9, title: "Export", request: "r", type: "feature", corrections: 0 },
      spec: { summary: "Export notes.", acceptanceCriteria: ["A button exports"], impactedAreas: ["src/export/"], designRequired: false, strategy: "Small.", outOfScope: ["PDF"] },
      branch: "kairen/mission-9-export",
      feedback: [],
      issueNumber: 4,
    },
    "develop",
  );
  assert.match(text, /^@codex Please implement \*\*Kairen Mission #9: Export\*\*/);
  assert.match(text, /- \[ \] A button exports/);
  assert.match(text, /open a pull request against `develop`/);
  // The Claude Code and Codex actions choose their own branch; asking for another one cannot be honoured.
  assert.doesNotMatch(text, /kairen\/mission-9-export/);
  assert.match(text, /`Closes #4` and the line `Kairen-Mission: m-9`/);
});

test("the development instructions list the spec's files as where the run starts", () => {
  const brief = (impactedAreas: string[]) =>
    developmentInstructions(
      "Claude Code:",
      {
        mission: { id: "m-9", number: 9, title: "Export", request: "r", type: "feature", corrections: 0 },
        spec: { summary: "Export notes.", acceptanceCriteria: ["A button exports"], impactedAreas, designRequired: false, strategy: "", outOfScope: [] },
        branch: "kairen/mission-9-export",
        feedback: [],
        issueNumber: 4,
      },
      "main",
      "kairen/mission-9-export",
    );
  const text = brief(["src/export/button.tsx", "src/export/pdf.ts", "src/export/formats/"]);
  assert.match(text, /\*\*Files to start from\*\*/);
  assert.match(text, /- `src\/export\/button\.tsx`\n- `src\/export\/pdf\.ts`\n- `src\/export\/formats\/`/);
  assert.match(text, /Read them first, and read beyond them only when the change needs it/);
  assert.doesNotMatch(brief([]), /Files to start from/);
});

// ----- agents ----------------------------------------------------------------------

class ScriptedAdapter implements ModelAdapter {
  readonly requests: ModelRequest<unknown>[] = [];
  constructor(
    readonly provider: "anthropic" | "openai",
    private readonly output: unknown,
  ) {}
  async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
    this.requests.push(request as ModelRequest<unknown>);
    const parsed = request.response?.validate ? request.response.validate(this.output) : (this.output as T);
    return { output: parsed, rawText: JSON.stringify(this.output), provider: this.provider, requestedModel: request.model, model: request.model, latencyMs: 1, usage: {} };
  }
}

const REGISTRY = [{ id: "anthropic.opus", label: "Claude Opus", provider: "anthropic" as const, model: "claude-opus", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }];

test("the Product Owner agent sends the project context and parses a strict refinement", async () => {
  const adapter = new ScriptedAdapter("anthropic", {
    title: "Upload several screenshots",
    type: "bug",
    priority: "high",
    summary: "Allow multi-upload.",
    acceptanceCriteria: ["Several files can be selected", "  "],
    impactedAreas: ["src/upload/", "src/"],
    designRequired: false,
    strategy: "Queue uploads.",
    outOfScope: [],
    questions: [],
    dependsOn: [3, 3, -1],
    duplicateKind: "none",
    duplicateNumber: 0,
    duplicateReason: "",
    splitReason: "",
    splitParts: [],
  });
  const provider = createLanguageModelProvider(new ModelGateway(new ModelRegistry(REGISTRY), [adapter]));
  const project = makeProject({ brief: "Snapnotes brief", knowledge: "Use server actions." });
  const output = await provider.refine!(
    { project, assignment: { role: "product_owner", agentId: "claude" }, model: "anthropic.opus" },
    { mission: makeMission(4, { request: "Users cannot upload several screenshots" }), answers: [], otherMissions: [], openIssues: [{ number: 2, title: "Old" }], openPullRequests: [], repositoryPaths: ["src/upload/"] },
  );
  assert.deepEqual(output.spec.acceptanceCriteria, ["Several files can be selected"]);
  assert.deepEqual(output.spec.impactedAreas, ["src/upload/"]);
  assert.deepEqual(output.dependsOn, [3]);
  assert.equal(output.duplicateOf, undefined);
  assert.equal(output.split, undefined);
  const [request] = adapter.requests;
  assert.match(request.context ?? "", /## Brief\nSnapnotes brief/);
  assert.match(request.context ?? "", /Use server actions/);
  assert.match(request.user, /## Open GitHub issues\n- #2 Old/);
  assert.equal(request.response?.name, "mission_refinement");
});

test("the Product Owner refines with room for a long spec, above the high-effort floor", async () => {
  const adapter = new ScriptedAdapter("anthropic", { title: "T", type: "feature", priority: "normal", summary: "S.", acceptanceCriteria: ["The page shows 8 frames"], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [], questions: [], dependsOn: [], duplicateKind: "none", duplicateNumber: 0, duplicateReason: "", splitReason: "", splitParts: [] });
  const provider = createLanguageModelProvider(new ModelGateway(new ModelRegistry(REGISTRY), [adapter]));
  await provider.refine!(
    { project: makeProject(), assignment: { role: "product_owner", agentId: "claude", effort: "high" }, model: "anthropic.opus" },
    { mission: makeMission(4), answers: [], otherMissions: [], openIssues: [], openPullRequests: [], repositoryPaths: [] },
  );
  const [request] = adapter.requests;
  assert.equal(request.reasoningEffort, "high");
  assert.equal(request.maxOutputTokens, 32_000);
});

test("the Product Owner is told to name files and to split heavy multi-area requests", async () => {
  const adapter = new ScriptedAdapter("anthropic", { title: "T", type: "feature", priority: "normal", summary: "S.", acceptanceCriteria: ["Works"], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [], questions: [], dependsOn: [], duplicateKind: "none", duplicateNumber: 0, duplicateReason: "", splitReason: "", splitParts: [] });
  const provider = createLanguageModelProvider(new ModelGateway(new ModelRegistry(REGISTRY), [adapter]));
  const layout = ["src/", "src/upload/", "src/upload/queue.ts"];
  await provider.refine!(
    { project: makeProject(), assignment: { role: "product_owner", agentId: "claude" }, model: "anthropic.opus" },
    { mission: makeMission(4), answers: [], otherMissions: [], openIssues: [], openPullRequests: [], repositoryPaths: layout, repositoryPathsCollapsed: true },
  );
  const [request] = adapter.requests;
  // File-level impactedAreas: a directory only for a new file.
  assert.match(request.system, /impactedAreas: the files the change will edit/);
  assert.match(request.system, /Name specific files whenever the layout shows them/);
  assert.match(request.system, /a directory \(ending in "\/"\) is allowed only when a new file will be created in it\./);
  assert.doesNotMatch(request.system, /or when the layout lists that directory without its files/);
  assert.match(request.system, /Never cite a directory for files that already exist, even when the layout lists it without its files/);
  // The split threshold: several areas or more than one run of about $5.
  assert.match(request.system, /touches several areas of the product/);
  assert.match(request.system, /exceed one developer run \(about \$5\), must be sized "large" and split into small or medium parts, each naming its own files/);
  // The layout is the same for every mission of the project: it sits in the cached context, not in the request.
  assert.equal(request.cacheContext, true);
  assert.doesNotMatch(request.user, /## Repository layout/);
  assert.match(request.context ?? "", /## Repository layout\n\(Some directories are listed without their files[^\n]*Do not cite such a directory in impactedAreas unless a new file will be created in it\.\)\nsrc\/\nsrc\/upload\/\nsrc\/upload\/queue\.ts/);
});

test("the Product Owner's split is 2 to 5 full missions whose dependencies point only at earlier parts", async () => {
  const part = (title: string, dependsOn: number[]) => ({
    title,
    type: "feature",
    priority: "normal",
    summary: `${title}.`,
    acceptanceCriteria: [`${title} works`],
    impactedAreas: ["src/", "src/ui/"],
    designRequired: false,
    strategy: "Small steps.",
    outOfScope: [],
    dependsOn,
  });
  const base = {
    title: "Foundation",
    type: "feature",
    priority: "normal",
    summary: "Everything.",
    acceptanceCriteria: ["All of it"],
    impactedAreas: [],
    designRequired: false,
    strategy: "",
    outOfScope: [],
    questions: [],
    dependsOn: [],
    duplicateKind: "none",
    duplicateNumber: 0,
    duplicateReason: "",
    splitReason: "Three deliverables.",
  };
  const refine = async (splitParts: unknown[]) => {
    const provider = createLanguageModelProvider(new ModelGateway(new ModelRegistry(REGISTRY), [new ScriptedAdapter("anthropic", { ...base, splitParts })]));
    return provider.refine!(
      { project: makeProject(), assignment: { role: "product_owner", agentId: "claude" }, model: "anthropic.opus" },
      { mission: makeMission(4), answers: [], otherMissions: [], openIssues: [], openPullRequests: [], repositoryPaths: [] },
    );
  };
  const output = await refine([part("Design system", [2, 0]), part("App shell", [1, 1, 2]), part("Library", [2, 3])]);
  assert.equal(output.split?.reason, "Three deliverables.");
  assert.deepEqual(output.split?.parts.map((entry) => [entry.title, entry.dependsOn]), [["Design system", []], ["App shell", [1]], ["Library", [2]]]);
  assert.deepEqual(output.split?.parts[0].spec.impactedAreas, ["src/ui/"]);
  // The request as a whole is still specified.
  assert.equal(output.spec.summary, "Everything.");
  assert.equal((await refine([part("Only one", [])])).split, undefined);
  assert.equal((await refine([1, 2, 3, 4, 5, 6].map((index) => part(`Part ${index}`, [])))).split, undefined);
  assert.equal((await refine([part("With criteria", []), { ...part("Without", []), acceptanceCriteria: [] }])).split, undefined);
});

test("vague acceptance criteria are sent back once to the Product Owner to be rewritten", async () => {
  const base = { title: "Export", type: "feature", priority: "normal", summary: "Export notes.", impactedAreas: [], designRequired: false, strategy: "", outOfScope: [], questions: [], dependsOn: [], duplicateKind: "none", duplicateNumber: 0, duplicateReason: "", splitReason: "", splitParts: [] };
  const run = async (outputs: unknown[]) => {
    const requests: ModelRequest<unknown>[] = [];
    const adapter: ModelAdapter = {
      provider: "anthropic",
      async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
        requests.push(request as ModelRequest<unknown>);
        const output = outputs[Math.min(requests.length, outputs.length) - 1];
        return { output: (request.response?.validate ? request.response.validate(output) : output) as T, rawText: "", provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, usage: {} };
      },
    };
    const provider = createLanguageModelProvider(new ModelGateway(new ModelRegistry(REGISTRY), [adapter]));
    const output = await provider.refine!(
      { project: makeProject(), assignment: { role: "product_owner", agentId: "claude" }, model: "anthropic.opus" },
      { mission: makeMission(4), answers: [], otherMissions: [], openIssues: [], openPullRequests: [], repositoryPaths: [] },
    );
    return { output, requests };
  };
  const vague = await run([
    { ...base, acceptanceCriteria: ["The export works properly"] },
    { ...base, acceptanceCriteria: ["The Export button downloads notes.csv with one row per note"] },
  ]);
  assert.equal(vague.requests.length, 2);
  assert.match(vague.requests[0].system, /never a quality: no "works well", "properly"/);
  assert.match(vague.requests[1].user, /## Rewrite these acceptance criteria\n[^]*"The export works properly" \(“properly”\)/);
  assert.deepEqual(vague.output.spec.acceptanceCriteria, ["The Export button downloads notes.csv with one row per note"]);

  const precise = await run([{ ...base, acceptanceCriteria: ["The Export button downloads notes.csv"] }]);
  assert.equal(precise.requests.length, 1);
});

test("agreed criteria the specification does not account for are sent back once to the Product Owner", async () => {
  const base = { title: "Board", type: "feature", priority: "normal", summary: "Rework the board.", impactedAreas: [], designRequired: false, strategy: "", outOfScope: [], questions: [], dependsOn: [], duplicateKind: "none", duplicateNumber: 0, duplicateReason: "", splitReason: "", splitParts: [] };
  const request = "Rework the board.\n\nAcceptance criteria agreed in Exploration #3:\n- The board shows 8 slots\n- An empty slot shows a dashed outline";
  const run = async (outputs: unknown[]) => {
    const requests: ModelRequest<unknown>[] = [];
    const adapter: ModelAdapter = {
      provider: "anthropic",
      async invoke<T>(model: ModelRequest<T>): Promise<ModelResponse<T>> {
        requests.push(model as ModelRequest<unknown>);
        const output = outputs[Math.min(requests.length, outputs.length) - 1];
        return { output: (model.response?.validate ? model.response.validate(output) : output) as T, rawText: "", provider: "anthropic", requestedModel: model.model, model: model.model, latencyMs: 1, usage: {} };
      },
    };
    const provider = createLanguageModelProvider(new ModelGateway(new ModelRegistry(REGISTRY), [adapter]));
    const output = await provider.refine!(
      { project: makeProject(), assignment: { role: "product_owner", agentId: "claude" }, model: "anthropic.opus" },
      { mission: makeMission(4, { request }), answers: [], otherMissions: [], openIssues: [], openPullRequests: [], repositoryPaths: [] },
    );
    return { output, requests };
  };
  const dropped = await run([
    { ...base, acceptanceCriteria: ["The board shows 8 slots"], agreedCriteria: [1] },
    { ...base, acceptanceCriteria: ["The board shows 8 slots", "An empty slot has a dashed 1px outline"], agreedCriteria: [1, 2] },
  ]);
  assert.equal(dropped.requests.length, 2);
  assert.match(dropped.requests[1].user, /## Keep these agreed acceptance criteria\n[^]*- Agreed criterion 2: "An empty slot shows a dashed outline"/);
  assert.deepEqual(dropped.output.agreedCriteria, [1, 2]);

  const kept = await run([{ ...base, acceptanceCriteria: ["An empty slot shows a dashed outline", "The board shows 8 slots"], agreedCriteria: [2, 1] }]);
  assert.equal(kept.requests.length, 1);
});

test("a mission sized large and not split is sent back once to be split, never past the human's answer", async () => {
  const base = {
    title: "Everything at once",
    type: "feature",
    priority: "normal",
    summary: "A design system, an app shell and a library.",
    acceptanceCriteria: ["All of it"],
    impactedAreas: [],
    designRequired: false,
    strategy: "",
    outOfScope: [],
    questions: [],
    dependsOn: [],
    duplicateKind: "none",
    duplicateNumber: 0,
    duplicateReason: "",
    splitReason: "",
    splitParts: [],
  };
  const part = (title: string) => ({ title, type: "feature", priority: "normal", summary: `${title}.`, acceptanceCriteria: [`${title} works`], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [], size: "medium", dependsOn: [] });
  const split = { ...base, size: "large", splitReason: "Two deliverables.", splitParts: [part("Design system"), part("App shell")] };
  const refine = async (outputs: unknown[], splitAnswered = false) => {
    const requests: ModelRequest<unknown>[] = [];
    const adapter: ModelAdapter = {
      provider: "anthropic",
      async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
        requests.push(request as ModelRequest<unknown>);
        const output = outputs[Math.min(requests.length, outputs.length) - 1];
        return { output: (request.response?.validate ? request.response.validate(output) : output) as T, rawText: "", provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, usage: {} };
      },
    };
    const provider = createLanguageModelProvider(new ModelGateway(new ModelRegistry(REGISTRY), [adapter]));
    const output = await provider.refine!(
      { project: makeProject(), assignment: { role: "product_owner", agentId: "claude" }, model: "anthropic.opus" },
      { mission: makeMission(4), answers: [], otherMissions: [], openIssues: [], openPullRequests: [], repositoryPaths: [], splitAnswered },
    );
    return { output, requests };
  };

  // Large and whole: asked once more, and the split it then proposes is the answer.
  const resplit = await refine([{ ...base, size: "large" }, split]);
  assert.equal(resplit.requests.length, 2);
  assert.match(resplit.requests[1].user, /## Your first answer\nYou sized this mission "large" and did not split it\./);
  assert.deepEqual(resplit.output.split?.parts.map((entry) => [entry.title, entry.spec.size]), [["Design system", "medium"], ["App shell", "medium"]]);

  // Still whole the second time: the first answer stands, large.
  const whole = await refine([{ ...base, size: "large" }, { ...base, size: "large", splitReason: "Useless apart." }]);
  assert.equal(whole.requests.length, 2);
  assert.equal(whole.output.split, undefined);
  assert.equal(whole.output.spec.size, "large");

  // Asked once only: split already, not large, or the human already answered a split.
  assert.equal((await refine([split])).requests.length, 1);
  const medium = await refine([{ ...base, size: "medium" }]);
  assert.deepEqual([medium.requests.length, medium.output.spec.size], [1, "medium"]);
  assert.equal((await refine([base])).output.spec.size, undefined);
  const kept = await refine([{ ...base, size: "large" }], true);
  assert.equal(kept.requests.length, 1);
});

test("review parsing turns an empty concern into none, and QA defaults to fail on a bad verdict", async () => {
  const review = createLanguageModelProvider(new ModelGateway(new ModelRegistry(REGISTRY), [new ScriptedAdapter("anthropic", { verdict: "approve", summary: "Fine", findings: [], majorConcern: "" })]));
  const context = { project: makeProject(), assignment: { role: "code_review" as const, agentId: "claude" }, model: "anthropic.opus" };
  const input = { mission: makeMission(1), spec: { summary: "", acceptanceCriteria: [], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [] }, pullRequest: makePullRequest(5), diff: "" };
  assert.deepEqual(await review.review!(context, input), { verdict: "approve", summary: "Fine", findings: [], notes: [], majorConcern: undefined });
  const qa = createLanguageModelProvider(new ModelGateway(new ModelRegistry(REGISTRY), [new ScriptedAdapter("anthropic", { verdict: "maybe", summary: "?", findings: ["x"] })]));
  assert.equal((await qa.validate!({ ...context, assignment: { role: "qa", agentId: "claude" } }, input)).verdict, "fail");
});

test("the default team is tuned for cost: Haiku 5.5 on every Claude seat, effort only where it pays", () => {
  const agents = describeAgents(
    {
      models: [
        { id: "claude.opus-5-5", label: "Opus", provider: "anthropic", model: "claude-opus-5-5", effort: true },
        { id: "anthropic.primary", label: "Sonnet", provider: "anthropic", model: "claude-sonnet-5", effort: true },
        // A built-in model the deployment declared under its own id is still found by its model ID.
        { id: "anthropic.light", label: "Haiku", provider: "anthropic", model: "claude-haiku-5-5", effort: true },
        { id: "openai.primary", label: "OpenAI", provider: "openai", effort: true },
      ],
      githubAccess: "app",
    },
    { repository: { owner: "a", name: "b", defaultBranch: "main" } },
  );
  assert.deepEqual(defaultTeam(agents), [
    { role: "coordinator", agentId: "claude", model: "anthropic.light", effort: "low" },
    { role: "product_owner", agentId: "claude", model: "anthropic.light", effort: "high" },
    { role: "product_design", agentId: "openai", model: "openai.primary", effort: "medium" },
    { role: "developer", agentId: "claude-code", model: "claude-sonnet-5-5" },
    { role: "qa", agentId: "openai", model: "openai.primary", effort: "medium" },
    { role: "code_review", agentId: "openai", model: "openai.primary", effort: "medium" },
    { role: "merge", agentId: "kairen" },
    { role: "release_manager", agentId: "claude", model: "anthropic.light" },
    { role: "explorer", agentId: "claude", model: "anthropic.light", effort: "medium" },
    { role: "business_coach", agentId: "claude", model: "anthropic.light", effort: "medium" },
    { role: "assistant", agentId: "claude", model: "anthropic.light", effort: "low" },
    { role: "ciso", agentId: "claude", model: "anthropic.light", effort: "high" },
    { role: "dpo", agentId: "claude", model: "anthropic.light", effort: "high" },
    ...(TEAM_ROLES.includes("architect") ? [{ role: "architect" as const, agentId: "claude-code", model: "claude-sonnet-5-5" }] : []),
  ]);
});

test("a seat with no model, or one no longer registered, falls back to the lightest model rather than the first (Opus)", () => {
  const [claude] = describeAgents({
    models: [
      { id: "claude.opus-5-5", label: "Opus", provider: "anthropic", model: "claude-opus-5-5", effort: true },
      { id: "claude.sonnet-5", label: "Sonnet", provider: "anthropic", model: "claude-sonnet-5", effort: true },
      { id: "claude.haiku-4-5", label: "Haiku", provider: "anthropic", model: "claude-haiku-4-5", effort: false },
    ],
    githubAccess: undefined,
  }).filter((agent) => agent.id === "claude");
  // Without Haiku 5.5, Haiku 4.5 is the lightest model the agent has.
  assert.equal(resolveModel(claude, { role: "qa", agentId: "claude", model: "claude.sonnet-4-6" }), "claude.haiku-4-5");
  assert.equal(resolveModel(claude, { role: "coordinator", agentId: "claude" }), "claude.haiku-4-5");
  assert.equal(resolveModel(claude, { role: "code_review", agentId: "claude", model: "claude.opus-5-5" }), "claude.opus-5-5", "a chosen model is kept");
  // Haiku 5.5 registered: it is the model a seat falls back to.
  const [current] = describeAgents({
    models: [
      { id: "claude.opus-5-5", label: "Opus", provider: "anthropic", model: "claude-opus-5-5", effort: true },
      { id: "claude.sonnet-5-5", label: "Sonnet 5.5", provider: "anthropic", model: "claude-sonnet-5-5", effort: true },
      { id: "claude.haiku-4-5", label: "Haiku 4.5", provider: "anthropic", model: "claude-haiku-4-5", effort: false },
      { id: "claude.haiku-5-5", label: "Haiku 5.5", provider: "anthropic", model: "claude-haiku-5-5", effort: true },
    ],
    githubAccess: undefined,
  }).filter((agent) => agent.id === "claude");
  assert.equal(resolveModel(current, { role: "qa", agentId: "claude" }), "claude.haiku-5-5");
  assert.equal(resolveModel(current, { role: "business_coach", agentId: "claude" }), "claude.haiku-5-5");
  assert.equal(resolveModel(current, { role: "assistant", agentId: "claude" }), "claude.haiku-5-5");
  // Without Haiku, Sonnet; without either, the first model is still the answer.
  const [sonnets] = describeAgents({
    models: [
      { id: "claude.opus-5-5", label: "Opus", provider: "anthropic", model: "claude-opus-5-5", effort: true },
      { id: "claude.sonnet-5-5", label: "Sonnet 5.5", provider: "anthropic", model: "claude-sonnet-5-5", effort: true },
    ],
    githubAccess: undefined,
  }).filter((agent) => agent.id === "claude");
  assert.equal(resolveModel(sonnets, { role: "qa", agentId: "claude" }), "claude.sonnet-5-5");
  const [onlyOpus] = describeAgents({ models: [{ id: "anthropic.opus", label: "Opus", provider: "anthropic", effort: true }], githubAccess: undefined }).filter((agent) => agent.id === "claude");
  assert.equal(resolveModel(onlyOpus, { role: "qa", agentId: "claude" }), "anthropic.opus");
});

test("OpenAI seats default to GPT-6 Luna, and fall back to it when their declared model is gone", () => {
  const agents = describeAgents(
    {
      models: [
        { id: "claude.opus-5-5", label: "Opus", provider: "anthropic", model: "claude-opus-5-5", effort: true },
        { id: "claude.sonnet-5-5", label: "Sonnet 5.5", provider: "anthropic", model: "claude-sonnet-5-5", effort: true },
        { id: "claude.haiku-5-5", label: "Haiku", provider: "anthropic", model: "claude-haiku-5-5", effort: true },
        { id: "openai.gpt-6-astra", label: "GPT-6 Astra", provider: "openai", model: "gpt-6-astra", effort: true },
        { id: "openai.gpt-6-sol", label: "GPT-6 Sol", provider: "openai", model: "gpt-6-sol", effort: true },
        { id: "openai.gpt-6-luna", label: "GPT-6 Luna", provider: "openai", model: "gpt-6-luna", effort: true },
      ],
      githubAccess: "app",
    },
    { repository: { owner: "a", name: "b", defaultBranch: "main" } },
  );
  const team = defaultTeam(agents);
  for (const role of ["product_design", "qa", "code_review"] as const) {
    assert.deepEqual(team.find((seat) => seat.role === role), { role, agentId: "openai", model: "openai.gpt-6-luna", effort: "medium" });
  }
  const openai = agents.find((agent) => agent.id === "openai")!;
  // The seat still names the model COUNCIL_OPENAI_MODEL used to register: it runs on Luna once the variable is gone.
  assert.equal(resolveModel(openai, { role: "qa", agentId: "openai", model: "openai.primary" }), "openai.gpt-6-luna");
  assert.equal(resolveModel(openai, { role: "qa", agentId: "openai", model: "openai.gpt-6-sol" }), "openai.gpt-6-sol", "a chosen model is kept");
});

test("the default team uses real agents when available and keeps validation on another provider", () => {
  const agents = describeAgents(
    { models: [{ id: "anthropic.opus", label: "Opus", provider: "anthropic", effort: true }, { id: "openai.deep", label: "Deep", provider: "openai", effort: true }], githubAccess: "token" },
    { repository: { owner: "a", name: "b", defaultBranch: "main" } },
  );
  const team = Object.fromEntries(defaultTeam(agents).map((seat) => [seat.role, `${seat.agentId}${seat.model ? `:${seat.model}` : ""}`]));
  assert.deepEqual(team, {
    coordinator: "claude:anthropic.opus",
    product_owner: "claude:anthropic.opus",
    product_design: "openai:openai.deep",
    developer: "claude-code:claude-sonnet-5-5",
    qa: "openai:openai.deep",
    code_review: "openai:openai.deep",
    merge: "kairen",
    release_manager: "kairen",
    explorer: "claude:anthropic.opus",
    business_coach: "claude:anthropic.opus",
    assistant: "claude:anthropic.opus",
    ciso: "claude:anthropic.opus",
    dpo: "claude:anthropic.opus",
    ...(TEAM_ROLES.includes("architect") ? { architect: "claude-code:claude-sonnet-5-5" } : {}),
  });
  assert.deepEqual(independenceWarnings(defaultTeam(agents), agents), []);

  const bare = describeAgents({ models: [], githubAccess: undefined });
  assert.deepEqual([...new Set(defaultTeam(bare).map((seat) => seat.agentId))].sort(), ["kairen", "simulation"]);
  assert.equal(defaultTeam(bare).some((seat) => ["business_coach", "assistant", "ciso", "dpo", "architect"].includes(seat.role)), false, "an optional seat is left empty without an agent that can fill it");
  assert.match(bare.find((agent) => agent.id === "claude-code")?.reason ?? "", /KAIREN_GITHUB_TOKEN/);

  const sameFamily = [
    { role: "developer" as const, agentId: "claude-code" },
    { role: "code_review" as const, agentId: "claude", model: "anthropic.opus" },
  ];
  assert.equal(independenceWarnings(sameFamily, agents).length, 1);
});

test("simulated refinement guesses areas from the repository and parses stated dependencies", () => {
  const output = simulateRefinement({
    mission: makeMission(5, { request: "Make screenshot upload faster, after #2" }),
    answers: [],
    otherMissions: [{ id: "m2", number: 2, title: "Auth", status: "in_progress", impactedAreas: [] }],
    openIssues: [],
    openPullRequests: [],
    repositoryPaths: ["src/", "src/upload/", "src/upload/queue.ts", "docs/"],
  });
  assert.equal(output.spec.impactedAreas[0], "src/upload/");
  assert.deepEqual(output.dependsOn, [2]);
  assert.equal(output.type, "improvement");
});

// ----- service helpers and views -------------------------------------------------------

test("repository references and project slugs are normalised", () => {
  assert.deepEqual(parseRepository("https://github.com/acme/kairen.git"), { owner: "acme", name: "kairen" });
  assert.deepEqual(parseRepository("acme/snapnotes"), { owner: "acme", name: "snapnotes" });
  assert.equal(parseRepository("not a repo"), undefined);
  assert.equal(slugFromName("Flip Lab — Été"), "flip-lab-ete");
});

test("the project summary answers 'what is happening right now'", () => {
  const missions = [
    makeMission(1, { status: "in_progress" }),
    makeMission(2, { status: "ready_to_merge", pullRequest: makePullRequest(4) }),
    makeMission(3, { status: "blocked" }),
    makeMission(4, { status: "released" }),
  ];
  const summary = summarizeProject(
    missions,
    [{ id: "d", projectId: "project-1", kind: "clarification", question: "?", options: [], allowFreeText: true, status: "open", createdAt: "" }],
    [{ id: "r", projectId: "project-1", version: "0.9.0", status: "planned", missionIds: ["mission-2"], createdAt: "", revision: 1 }],
  );
  assert.equal(summary.health, "attention");
  assert.equal(summary.active, 3);
  assert.equal(summary.openPullRequests, 1);
  assert.equal(summary.headline, "3 active missions · 1 waiting for you · 1 ready to merge · next release: 1 change");
  assert.equal(summarizeProject([], [], []).headline, "No active development");
});

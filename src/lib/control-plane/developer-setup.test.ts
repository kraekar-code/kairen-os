import assert from "node:assert/strict";
import test from "node:test";
import { createGitHubCodingAgent } from "./agents/github-coding-agent";
import { acceptsBot, claudeWorkflow, newVariableUrl, credentialSecrets, MANAGED_MARKER, prepareClaudeCode, SETUP_BRANCH } from "./github/developer-setup";
import { FakeGitHub } from "./github/fake";
import { RestGitHubClient } from "./github/rest-client";
import { createHarness, OWNER, simulationTeam } from "./test-harness";

const BOT = "kairen-app";
const CLAUDE_YML = ".github/workflows/claude.yml";

function repository(options: { secret?: boolean } = {}): FakeGitHub {
  const github = new FakeGitHub();
  if (options.secret !== false) github.secrets.add("ANTHROPIC_API_KEY");
  return github;
}

test("the workflow Kairen writes accepts its bot, reads the model line and both credential secrets", () => {
  const workflow = claudeWorkflow({ bot: BOT });
  assert.ok(workflow.startsWith(MANAGED_MARKER));
  assert.ok(acceptsBot(workflow, BOT));
  assert.ok(!acceptsBot(claudeWorkflow(), BOT));
  assert.deepEqual(credentialSecrets(workflow), ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]);
  assert.match(workflow, /--model \{0\}/);
  assert.match(workflow, /Bash\(gh pr create:\*\)/);
  assert.match(workflow, /BODY: \$\{\{ github\.event\.comment\.body/);
  assert.ok(acceptsBot('allowed_bots: "dependabot,kairen-app[bot]"', BOT));
  assert.ok(acceptsBot("allowed_bots: '*'", BOT));
});

test("a repository without the workflow gets it on its default branch", async () => {
  const github = repository();
  const setup = await prepareClaudeCode(github, { bot: BOT });
  assert.equal(setup.status, "installed");
  assert.match(setup.message, /added \.github\/workflows\/claude\.yml on main/);
  assert.equal((await github.getFile(CLAUDE_YML, "main"))?.content, claudeWorkflow({ bot: BOT }));
  assert.deepEqual(github.fileCommits.map((commit) => commit.branch), ["main"]);

  // Once there, nothing more to do.
  assert.equal((await prepareClaudeCode(github, { bot: BOT })).status, "ready");
  assert.equal(github.fileCommits.length, 1);
});

test("Kairen's own workflow is brought up to date; a repository's own is checked, never rewritten", async () => {
  const outdated = repository();
  outdated.setFile(CLAUDE_YML, `${MANAGED_MARKER}\nuses: anthropics/claude-code-action@v1\n`);
  const updated = await prepareClaudeCode(outdated, { bot: BOT });
  assert.equal(updated.status, "installed");
  assert.match(updated.message, /updated/);
  assert.equal((await outdated.getFile(CLAUDE_YML, "main"))?.content, claudeWorkflow({ bot: BOT }));

  const own = repository();
  const theirs = "name: Claude\njobs:\n  claude:\n    steps:\n      - uses: anthropics/claude-code-action@v1\n        with:\n          anthropic_api_key: ${{ secrets.ANTHROPIC_API_KEY }}\n";
  own.setFile(".github/workflows/assistant.yml", theirs);
  const refused = await prepareClaudeCode(own, { bot: BOT });
  assert.equal(refused.status, "blocked");
  assert.match(refused.message, /assistant\.yml runs Claude Code but ignores Kairen's mentions.*allowed_bots: "kairen-app"/);
  assert.equal(own.fileCommits.length, 0);

  own.setFile(".github/workflows/assistant.yml", theirs.replace("with:\n", 'with:\n          allowed_bots: "kairen-app"\n'));
  assert.equal((await prepareClaudeCode(own, { bot: BOT })).status, "ready");
  // With a personal token Kairen comments as a person: no bot to accept.
  own.setFile(".github/workflows/assistant.yml", theirs);
  assert.equal((await prepareClaudeCode(own)).status, "ready");
});

test("a claude.yml that is something else stays; Kairen's workflow goes beside it", async () => {
  const github = repository();
  github.setFile(CLAUDE_YML, "name: Lint the Claude prompts\n");
  const setup = await prepareClaudeCode(github, { bot: BOT });
  assert.equal(setup.status, "installed");
  assert.equal((await github.getFile(CLAUDE_YML, "main"))?.content, "name: Lint the Claude prompts\n");
  assert.equal((await github.getFile(".github/workflows/kairen-claude-code.yml", "main"))?.content, claudeWorkflow({ bot: BOT }));
});

test("what only a person can fix is said at once: the Workflows permission, the credential", async () => {
  const forbidden = repository();
  forbidden.workflowsForbidden = true;
  const refused = await prepareClaudeCode(forbidden, { bot: BOT });
  assert.equal(refused.status, "blocked");
  assert.match(refused.message, /Workflows: Read and write/);

  const keyless = repository({ secret: false });
  const missing = await prepareClaudeCode(keyless, { bot: BOT });
  assert.equal(missing.status, "blocked");
  assert.match(missing.message, /added \.github\/workflows\/claude\.yml.*ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN secret/);
  assert.equal(missing.url, "https://github.com/acme/snapnotes/settings/secrets/actions/new");
  keyless.secrets.add("CLAUDE_CODE_OAUTH_TOKEN");
  assert.equal((await prepareClaudeCode(keyless, { bot: BOT })).status, "ready");

  // Without the Secrets read permission Kairen cannot tell, so it does not stop the hand-over.
  const unreadable = repository({ secret: false });
  unreadable.secretsForbidden = true;
  assert.equal((await prepareClaudeCode(unreadable, { bot: BOT })).status, "installed");

  assert.equal((await prepareClaudeCode(repository(), { botUnknown: true })).status, "blocked");
});

test("a protected default branch gets the workflow through a pull request Kairen merges", async () => {
  const github = repository();
  github.protectedBranches.add("main");
  const setup = await prepareClaudeCode(github, { bot: BOT });
  assert.equal(setup.status, "installed");
  assert.equal(github.pulls.get(1)?.branch, SETUP_BRANCH);
  // It explains the mention without making one.
  assert.match(github.pulls.get(1)?.body ?? "", /^Kairen hands missions to Claude Code by mentioning @​claude on their issues/);
  assert.deepEqual(github.merges, [1]);
  assert.equal((await github.getFile(CLAUDE_YML, "main"))?.content, claudeWorkflow({ bot: BOT }));
});

test("the hand-over prepares the repository first, and stops with the reason when it cannot", async () => {
  const github = repository({ secret: false });
  const claude = createGitHubCodingAgent("@claude", "Claude Code", { prepare: (repo) => prepareClaudeCode(repo, { bot: BOT }) });
  const harness = createHarness({ github, providers: { claude_code: claude } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));

  // Creating the project already installed the workflow and said what is missing.
  assert.equal((await github.getFile(CLAUDE_YML, "main"))?.content, claudeWorkflow({ bot: BOT }));
  const activity = await harness.store.listActivity([project.id]);
  assert.ok(activity.some((entry) => entry.tone === "warning" && /ANTHROPIC_API_KEY/.test(entry.message)));

  const number = await harness.request(project, "Users should be able to export notes as Markdown");
  let current = (await harness.store.getMissionByNumber(project.id, number))!;
  // No mention left on the issue for nobody to answer: the human is asked, with the reason.
  assert.equal(github.comments.length, 0);
  const [decision] = await harness.store.listDecisions([project.id], { status: "open" });
  assert.equal(decision.kind, "agent_failure");
  assert.match(decision.context ?? "", /ANTHROPIC_API_KEY/);

  github.secrets.add("ANTHROPIC_API_KEY");
  await harness.service.answerDecision(OWNER, decision.id, { optionId: "retry" });
  await harness.settle(project);
  current = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(github.comments.length, 1);
  assert.match(github.comments[0].body, /^@claude Please implement/);
  assert.equal(current.waiting?.message, "Waiting for Claude Code to open a pull request");

  const tested = await harness.service.testGitHub(OWNER, project.slug);
  assert.equal(tested.ok, true);
  assert.match(tested.message, /Developer: \.github\/workflows\/claude\.yml runs Claude Code/);
});

test("the REST client reads and writes files through the contents API and only asks whether a secret exists", async () => {
  const requests: Array<{ method: string; path: string; body?: unknown }> = [];
  const client = new RestGitHubClient({ owner: "acme", name: "snapnotes", defaultBranch: "main" }, "t", (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).replace("https://api.github.com", "");
    const method = init?.method ?? "GET";
    requests.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (path === "/repos/acme/snapnotes/contents/.github/workflows?ref=main") return new Response(JSON.stringify([{ name: "ci.yml" }]));
    if (path === "/repos/acme/snapnotes/contents/.github/workflows/ci.yml?ref=main") {
      return new Response(JSON.stringify({ type: "file", encoding: "base64", content: Buffer.from("name: CI\n").toString("base64"), sha: "b1" }));
    }
    if (method === "PUT") return new Response(JSON.stringify({ commit: { html_url: "https://github.com/acme/snapnotes/commit/c1" } }), { status: 201 });
    if (path === "/repos/acme/snapnotes/actions/secrets/ANTHROPIC_API_KEY") return new Response(JSON.stringify({ name: "ANTHROPIC_API_KEY" }));
    return new Response("{}", { status: 404 });
  }) as typeof fetch);

  assert.deepEqual(await client.listDirectory(".github/workflows", "main"), ["ci.yml"]);
  assert.deepEqual(await client.listDirectory(".github/missing", "main"), []);
  assert.deepEqual(await client.getFile(".github/workflows/ci.yml", "main"), { content: "name: CI\n", sha: "b1" });
  assert.equal(await client.getFile(".github/workflows/claude.yml", "main"), undefined);
  assert.deepEqual(await client.putFile({ path: CLAUDE_YML, content: "x", message: "m", branch: "main" }), { commitUrl: "https://github.com/acme/snapnotes/commit/c1" });
  assert.deepEqual(requests.at(-1), { method: "PUT", path: "/repos/acme/snapnotes/contents/.github/workflows/claude.yml", body: { message: "m", content: "eA==", branch: "main" } });
  assert.equal(await client.hasActionsSecret("ANTHROPIC_API_KEY"), true);
  // Neither the repository's nor a shared organization secret.
  assert.equal(await client.hasActionsSecret("CLAUDE_CODE_OAUTH_TOKEN"), false);
  assert.equal(requests.at(-1)?.path, "/repos/acme/snapnotes/actions/organization-secrets?per_page=100");
});

test("both jobs of the workflow run on the machine the repository's variable names, GitHub's without it", () => {
  const lines = claudeWorkflow({ apiKeyOnly: true }).split("\n").filter((line) => line.includes("runs-on:")).map((line) => line.trim());
  assert.deepEqual(lines, Array(2).fill("runs-on: ${{ vars.KAIREN_RUNS_ON || 'ubuntu-latest' }}"));
  assert.equal(newVariableUrl({ owner: "acme", name: "shop" }), "https://github.com/acme/shop/settings/variables/actions/new");
});

import assert from "node:assert/strict";
import test from "node:test";
import { createGitHubCodingAgent } from "./agents/github-coding-agent";
import { bootstrapRepository, initialReadme, INITIAL_README_PATH } from "./github/bootstrap";
import { claudeWorkflow, prepareClaudeCode } from "./github/developer-setup";
import { FakeGitHub } from "./github/fake";
import { RestGitHubClient } from "./github/rest-client";
import { createHarness, OWNER, simulationTeam } from "./test-harness";

const BOT = "kairen-app";

function emptyRepository(): FakeGitHub {
  const github = new FakeGitHub();
  github.empty = true;
  github.secrets.add("ANTHROPIC_API_KEY");
  return github;
}

test("the first README names the project and says its missions build it, without repeating a brief that opens with the description", () => {
  const readme = initialReadme({ name: "Snapnotes", description: "Screenshots to notes", brief: "Snapnotes turns screenshots into searchable notes." });
  assert.equal(readme, "# Snapnotes\n\nScreenshots to notes\n\nSnapnotes turns screenshots into searchable notes.\n\nThis repository was started with Kairen: its first missions set up the application.\n");
  assert.equal(
    initialReadme({ name: " ", description: "Notes", brief: "Notes for students, offline first." }),
    "# New project\n\nNotes for students, offline first.\n\nThis repository was started with Kairen: its first missions set up the application.\n",
  );
});

test("a repository with commits is left untouched", async () => {
  const github = new FakeGitHub();
  assert.deepEqual(await bootstrapRepository(github, { name: "Snapnotes", description: "", brief: "" }), { status: "not_empty" });
  assert.equal(github.fileCommits.length, 0);
});

test("a project created on an empty repository gets its first commit before the Developer's workflow, and the hand-over can start", async () => {
  const github = emptyRepository();
  const claude = createGitHubCodingAgent("@claude", "Claude Code", { prepare: (repo) => prepareClaudeCode(repo, { bot: BOT }) });
  const harness = createHarness({ github, providers: { claude_code: claude } });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));

  assert.equal(github.empty, false);
  assert.deepEqual(
    github.fileCommits.map((commit) => [commit.path, commit.branch]),
    [
      [INITIAL_README_PATH, "main"],
      [".github/workflows/claude.yml", "main"],
    ],
    "the README first, then the workflow on the branch it created",
  );
  assert.match((await github.getFile(INITIAL_README_PATH, "main"))?.content ?? "", /^# Snapnotes\n/);
  assert.equal((await github.getFile(".github/workflows/claude.yml", "main"))?.content, claudeWorkflow({ bot: BOT }));
  const activity = await harness.store.listActivity([project.id]);
  assert.ok(activity.some((entry) => entry.message === "The repository was empty: Kairen made its first commit (README.md) on main" && entry.tone === "info"));
  assert.ok(!activity.some((entry) => entry.tone === "warning"), "nothing is left for the owner to fix");

  // The repository can now be read and branched from: the first mission is handed over.
  const number = await harness.request(project, "Set up the app skeleton");
  assert.match(github.comments[0]?.body ?? "", /^@claude Please implement/);
  assert.ok((await harness.store.getMissionByNumber(project.id, number))?.issue);

  // Testing the connection again commits nothing more.
  const tested = await harness.service.testGitHub(OWNER, project.slug);
  assert.doesNotMatch(tested.message, /was empty/);
  assert.equal(github.fileCommits.filter((commit) => commit.path === INITIAL_README_PATH).length, 1);
});

test("a project whose empty repository could not be started says so, and testing the connection starts it", async () => {
  const github = emptyRepository();
  const initialize = github.initializeRepository.bind(github);
  let refuse = true;
  github.initializeRepository = async (input) => {
    if (refuse) throw new Error("GitHub PUT /repos/acme/snapnotes/contents/README.md failed: 403 Resource not accessible by integration");
    return initialize(input);
  };
  const harness = createHarness({ github });
  const project = await harness.createProject();
  const activity = await harness.store.listActivity([project.id]);
  assert.ok(activity.some((entry) => entry.tone === "warning" && /make its first commit: .*403/.test(entry.message)));
  assert.equal(github.empty, true);

  refuse = false;
  const tested = await harness.service.testGitHub(OWNER, project.slug);
  assert.equal(tested.ok, true);
  assert.match(tested.message, /The repository was empty: Kairen made its first commit \(README\.md\)/);
  assert.equal(github.empty, false);
});

test("the first commit goes to GitHub's default branch; a project set on another one is warned", async () => {
  const github = emptyRepository();
  const harness = createHarness({ github });
  const project = await harness.createProject({ defaultBranch: "develop" });
  const activity = await harness.store.listActivity([project.id]);
  assert.ok(activity.some((entry) => entry.tone === "warning" && /first commit \(README\.md\) on main; the project uses develop, which does not exist: set the default branch to main/.test(entry.message)));
});

test("the REST client tells an empty repository by its branches and makes the first commit without naming a branch", async () => {
  const requests: Array<{ method: string; path: string; body?: unknown }> = [];
  let branches: unknown[] = [];
  const client = new RestGitHubClient({ owner: "acme", name: "snapnotes", defaultBranch: "main" }, "t", (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).replace("https://api.github.com", "");
    const method = init?.method ?? "GET";
    requests.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (path === "/repos/acme/snapnotes/branches?per_page=1") return new Response(JSON.stringify(branches));
    if (method === "PUT") return new Response(JSON.stringify({ commit: { html_url: "https://github.com/acme/snapnotes/commit/c0" } }), { status: 201 });
    return new Response("{}", { status: 404 });
  }) as typeof fetch);

  assert.equal(await client.isEmpty(), true);
  assert.deepEqual(await client.initializeRepository({ path: "README.md", content: "# Snapnotes\n", message: "Start" }), { commitUrl: "https://github.com/acme/snapnotes/commit/c0" });
  assert.deepEqual(requests.at(-1), { method: "PUT", path: "/repos/acme/snapnotes/contents/README.md", body: { message: "Start", content: Buffer.from("# Snapnotes\n").toString("base64") } });
  branches = [{ name: "main" }];
  assert.equal(await client.isEmpty(), false);
});

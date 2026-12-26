import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { GitHubAppCredentials, StaticTokenCredentials } from "./github/credentials";
import { FakeGitHub } from "./github/fake";
import { GitHubError } from "./github/port";
import { createRepositoryCreator, type RepositoryCreation, type RepositoryCreator } from "./github/repository-creation";
import { ValidationError } from "./service";
import { createHarness, OWNER } from "./test-harness";

/** GitHub as `fetch`, answering each `METHOD path` from the table, every call recorded. */
function github(answers: Record<string, { status: number; body?: unknown }>) {
  const calls: Array<{ method: string; path: string; body?: unknown; auth?: string }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).replace("https://api.github.com", "");
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: headers.get("authorization") ?? undefined });
    const answer = answers[`${method} ${path}`] ?? { status: 404, body: { message: "Not Found" } };
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

test("with a personal token: the user's own repository, or an organization's, private and empty", async () => {
  const own = github({ "GET /user": { status: 200, body: { login: "Nat" } }, "POST /user/repos": { status: 201, body: { html_url: "https://github.com/nat/notes" } } });
  assert.deepEqual(await createRepositoryCreator(new StaticTokenCredentials("t"), own.fetchImpl).create({ owner: "nat", name: "notes", description: "Notes for students" }), { status: "created", url: "https://github.com/nat/notes" });
  assert.deepEqual(own.calls.at(-1), { method: "POST", path: "/user/repos", body: { name: "notes", description: "Notes for students", private: true, auto_init: false, has_wiki: false }, auth: "Bearer t" });

  const org = github({ "GET /user": { status: 200, body: { login: "nat" } }, "POST /orgs/acme/repos": { status: 201, body: { html_url: "https://github.com/acme/notes" } } });
  assert.equal((await createRepositoryCreator(new StaticTokenCredentials("t"), org.fetchImpl).create({ owner: "acme", name: "notes", description: "" })).status, "created");
  assert.equal(org.calls.at(-1)?.path, "/orgs/acme/repos");

  const taken = github({ "GET /user": { status: 200, body: { login: "nat" } }, "POST /user/repos": { status: 422, body: { message: "Repository creation failed.", errors: [{ message: "name already exists on this account" }] } } });
  assert.deepEqual(await createRepositoryCreator(new StaticTokenCredentials("t"), taken.fetchImpl).create({ owner: "nat", name: "notes", description: "" }), { status: "exists" });

  const refused = github({ "GET /user": { status: 200, body: { login: "nat" } }, "POST /user/repos": { status: 403, body: { message: "Resource not accessible by personal access token" } } });
  await assert.rejects(createRepositoryCreator(new StaticTokenCredentials("t"), refused.fetchImpl).create({ owner: "nat", name: "notes", description: "" }), /refused to create nat\/notes \(403 Resource not accessible by personal access token\): Kairen's token needs the Administration permission/);
});

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();

test("with the GitHub App: an organization it is installed on, with its installation's token; never a personal account", async () => {
  const org = github({
    "GET /orgs/acme/installation": { status: 200, body: { id: 77, account: { type: "Organization" } } },
    "POST /app/installations/77/access_tokens": { status: 201, body: { token: "ghs_org" } },
    "POST /orgs/acme/repos": { status: 201, body: { html_url: "https://github.com/acme/notes" } },
  });
  const app = new GitHubAppCredentials({ appId: "123456", privateKey: PEM, slug: "kairen-app", fetchImpl: org.fetchImpl });
  assert.equal((await createRepositoryCreator(app, org.fetchImpl).create({ owner: "acme", name: "notes", description: "x" })).status, "created");
  assert.equal(org.calls.at(-1)?.auth, "Bearer ghs_org");

  const user = github({
    "GET /users/nat/installation": { status: 200, body: { id: 78, account: { type: "User" } } },
    "POST /app/installations/78/access_tokens": { status: 201, body: { token: "ghs_user" } },
  });
  const personal = new GitHubAppCredentials({ appId: "123456", privateKey: PEM, fetchImpl: user.fetchImpl });
  await assert.rejects(createRepositoryCreator(personal, user.fetchImpl).create({ owner: "nat", name: "notes", description: "" }), /does not let an app create a repository on a personal account: create nat\/notes on GitHub yourself, empty/);
  assert.ok(!user.calls.some((call) => call.method === "POST" && call.path.endsWith("/repos")), "nothing is tried");

  const absent = github({});
  const nowhere = new GitHubAppCredentials({ appId: "123456", privateKey: PEM, slug: "kairen-app", fetchImpl: absent.fetchImpl });
  await assert.rejects(createRepositoryCreator(nowhere, absent.fetchImpl).create({ owner: "acme", name: "notes", description: "" }), /not installed on acme — install it: https:\/\/github\.com\/apps\/kairen-app\/installations\/new/);
});

/** A creator over the fake: the repository appears empty, as GitHub creates it. */
function fakeCreator(repository: FakeGitHub, outcome: RepositoryCreation | Error = { status: "created", url: "https://github.com/acme/snapnotes" }) {
  const calls: Array<{ owner: string; name: string; description: string }> = [];
  const creator: RepositoryCreator = {
    async create(input) {
      calls.push(input);
      if (outcome instanceof Error) throw outcome;
      if (outcome.status === "created") repository.empty = true;
      return outcome;
    },
  };
  return { creator, calls };
}

test("creating a project can create its repository on GitHub first; Kairen then makes its first commit", async () => {
  const repository = new FakeGitHub();
  const { creator, calls } = fakeCreator(repository);
  const harness = createHarness({ github: repository, repositoryCreator: creator });
  const project = await harness.createProject({ createRepository: true });
  assert.deepEqual(calls, [{ owner: "acme", name: "snapnotes", description: "Screenshots to notes" }]);
  assert.equal(repository.empty, false);
  assert.match((await repository.getFile("README.md", "main"))?.content ?? "", /^# Snapnotes/);
  const messages = (await harness.store.listActivity([project.id])).map((entry) => entry.message);
  assert.ok(messages.includes("Kairen created the repository acme/snapnotes on GitHub (private)"));
  assert.ok(messages.some((message) => message.startsWith("The repository was empty: Kairen made its first commit (README.md)")));
});

test("a repository GitHub refuses to create stops the project's creation with the reason; one that exists is used", async () => {
  const refusing = fakeCreator(new FakeGitHub(), new GitHubError("GitHub does not let an app create a repository on a personal account: create acme/snapnotes on GitHub yourself", 403));
  const harness = createHarness({ github: new FakeGitHub(), repositoryCreator: refusing.creator });
  await assert.rejects(harness.createProject({ createRepository: true }), (error: unknown) => error instanceof ValidationError && error.field === "repository" && /personal account/.test(error.message));
  assert.equal((await harness.store.listProjects(OWNER)).length, 0);

  const existing = fakeCreator(new FakeGitHub(), { status: "exists" });
  const reused = createHarness({ github: new FakeGitHub(), repositoryCreator: existing.creator });
  const project = await reused.createProject({ createRepository: true });
  assert.ok((await reused.store.listActivity([project.id])).some((entry) => entry.message === "acme/snapnotes already exists on GitHub: Kairen uses it as it is"));

  const without = createHarness({ github: new FakeGitHub() });
  await assert.rejects(without.createProject({ createRepository: true }), /no GitHub access to create a repository/);
  await assert.rejects(createHarness({ repositoryCreator: existing.creator }).createProject({ createRepository: true }), /Name the repository to create/);
});

test("a project created without a repository gets one from its settings, created once", async () => {
  const repository = new FakeGitHub();
  const { creator, calls } = fakeCreator(repository);
  const harness = createHarness({ github: repository, repositoryCreator: creator });
  const project = await harness.createProject({ repository: "", defaultBranch: "" });
  const settings = { ...project, repository: "acme/snapnotes", defaultBranch: "main", previewUrl: "", productionUrl: "", techStack: "", createRepository: true };
  const saved = await harness.service.updateProject(OWNER, project.slug, settings);
  assert.deepEqual(saved.repository, { owner: "acme", name: "snapnotes", defaultBranch: "main" });
  assert.equal(calls.length, 1);
  assert.match((await repository.getFile("README.md", "main"))?.content ?? "", /^# Snapnotes/, "and started with its first commit");

  await harness.service.updateProject(OWNER, project.slug, { ...settings, expectedRevision: undefined });
  assert.equal(calls.length, 1, "saving the settings again creates nothing");
});

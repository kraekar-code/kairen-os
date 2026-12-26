import assert from "node:assert/strict";
import test from "node:test";
import { MemoryCouncilLogger } from "@/lib/council/logger";
import { provisioningOf, type Project } from "./domain/types";
import {
  createNeonClient,
  createVercelClient,
  detectFramework,
  provisionProject,
  provisioningClientsFromEnv,
  ProvisioningApiError,
  VERCEL_NOT_CONFIGURED,
  type DatabaseClient,
  type ProvisioningClients,
  type VercelClient,
  type VercelEnvVarRef,
  type VercelProjectRef,
} from "./provisioning";
import { createHarness } from "./test-harness";
import { MemoryControlStore } from "./store/store";
import { at, makeProject } from "./testing";

const TOKEN = "vercel-token-123";
const NEON_KEY = "neon-key-456";
const DATABASE_URL = "postgresql://neondb_owner:s3cret@ep-cool-1.neon.tech/neondb?sslmode=require";

/** Vercel and Neon in memory: every call is logged by name, in order, and a step can be made to fail. */
class FakeHosting {
  readonly calls: string[] = [];
  readonly created: Array<Record<string, unknown>> = [];
  projects = new Map<string, VercelProjectRef>();
  envs: Array<VercelEnvVarRef & { value: string }> = [];
  databases = new Map<string, { id: string; uri: string }>();
  failures = new Map<string, string>();
  urls: { previewUrl?: string; productionUrl?: string } = { previewUrl: "https://snapnotes-git-main.vercel.app", productionUrl: "https://snapnotes.vercel.app" };

  private call(name: string) {
    this.calls.push(name);
    const failure = this.failures.get(name);
    if (failure) throw new ProvisioningApiError(failure);
  }

  readonly vercel: VercelClient = {
    findProject: async (name) => {
      this.call("vercel.findProject");
      return this.projects.get(name);
    },
    createProject: async (input) => {
      this.call("vercel.createProject");
      this.created.push(input);
      const project = { id: `prj_${input.name}`, name: input.name, productionBranch: input.productionBranch };
      this.projects.set(input.name, project);
      return project;
    },
    listEnvVars: async () => {
      this.call("vercel.listEnvVars");
      return this.envs.map(({ key, target }) => ({ key, target }));
    },
    createEnvVar: async (_projectId, input) => {
      this.call("vercel.createEnvVar");
      this.created.push({ key: input.key, target: input.target });
      this.envs.push({ key: input.key, target: input.target, value: input.value });
    },
    projectUrls: async () => {
      this.call("vercel.projectUrls");
      return this.urls;
    },
  };

  readonly database: DatabaseClient = {
    findDatabase: async (name) => {
      this.call("neon.findDatabase");
      const found = this.databases.get(name);
      return found ? { id: found.id } : undefined;
    },
    createDatabase: async (name) => {
      this.call("neon.createDatabase");
      const database = { id: `neon_${name}`, uri: DATABASE_URL };
      this.databases.set(name, database);
      return { id: database.id, connectionUri: database.uri };
    },
    connectionUri: async (id) => {
      this.call("neon.connectionUri");
      return [...this.databases.values()].find((database) => database.id === id)!.uri;
    },
  };

  clients(): ProvisioningClients {
    return { vercel: this.vercel, database: this.database, secrets: [TOKEN, NEON_KEY] };
  }

  creations(): string[] {
    return this.calls.filter((call) => /\.create/.test(call));
  }
}

async function setup(overrides: Partial<Project> = {}) {
  const store = new MemoryControlStore();
  await store.createProject(makeProject({ repository: { owner: "acme", name: "snapnotes", defaultBranch: "main" }, techStack: ["Next.js", "PostgreSQL"], ...overrides }));
  const hosting = new FakeHosting();
  const logger = new MemoryCouncilLogger();
  let minute = 0;
  const provision = async () => provisionProject((await store.getProject("project-1"))!, { store, clients: hosting.clients(), logger, now: () => at(++minute) });
  return { store, hosting, logger, provision, read: async () => (await store.getProject("project-1"))! };
}

test("a Postgres stack: the Vercel project linked to owner/repo, then the database, then DATABASE_URL on production and preview", async () => {
  const { hosting, provision, read } = await setup();
  assert.deepEqual(await provision(), { status: "done" });

  assert.deepEqual(hosting.creations(), ["vercel.createProject", "neon.createDatabase", "vercel.createEnvVar"]);
  assert.deepEqual(hosting.created, [
    { name: "snapnotes", framework: "nextjs", repository: "acme/snapnotes", productionBranch: "main" },
    { key: "DATABASE_URL", target: ["production", "preview"] },
  ]);
  assert.equal(hosting.envs[0].value, DATABASE_URL);

  const project = await read();
  assert.deepEqual(Object.values(provisioningOf(project)).map((state) => state.status), ["done", "done", "done", "done"]);
  assert.equal(project.previewUrl, "https://snapnotes-git-main.vercel.app");
  assert.equal(project.productionUrl, "https://snapnotes.vercel.app");
});

test("a stack without Postgres creates no database and sets no DATABASE_URL", async () => {
  const { hosting, provision, read } = await setup({ techStack: ["Astro"] });
  assert.deepEqual(await provision(), { status: "done" });
  assert.deepEqual(hosting.creations(), ["vercel.createProject"]);
  assert.ok(!hosting.calls.some((call) => call.startsWith("neon.")));
  assert.equal(hosting.created[0].framework, "astro");
  assert.deepEqual(Object.values(provisioningOf(await read())).map((state) => state.status), ["done", "done", "done", "done"]);
});

test("a second run makes no creation call", async () => {
  const { hosting, provision } = await setup();
  await provision();
  hosting.calls.length = 0;
  assert.deepEqual(await provision(), { status: "done" });
  assert.deepEqual(hosting.creations(), []);
});

test("a run cut off before its steps were recorded reuses the project, database and variable it created, with reads only", async () => {
  const { store, hosting, provision } = await setup();
  await provision();
  await store.updateProjectProvisioning("project-1", { steps: { vercel_project: { status: "todo" }, database: { status: "todo" }, env_vars: { status: "todo" }, urls: { status: "todo" } } }, at(50));
  hosting.calls.length = 0;
  assert.deepEqual(await provision(), { status: "done" });
  assert.deepEqual(hosting.creations(), []);
  assert.deepEqual(hosting.calls, ["vercel.findProject", "neon.findDatabase", "vercel.listEnvVars", "vercel.projectUrls"]);
  assert.equal(hosting.projects.size, 1);
  assert.equal(hosting.databases.size, 1);
  assert.equal(hosting.envs.length, 1);
});

test("a failed step is recorded with the API's message, and the next run retries only the steps not done", async () => {
  const { hosting, provision, read } = await setup();
  hosting.failures.set("vercel.createEnvVar", "Vercel answered 403: You don't have permission to create environment variables");
  const result = await provision();
  assert.deepEqual(result, { status: "failed", step: "env_vars", message: "Vercel answered 403: You don't have permission to create environment variables" });

  const failed = provisioningOf(await read());
  assert.equal(failed.vercel_project.status, "done");
  assert.equal(failed.database.status, "done");
  assert.deepEqual({ status: failed.env_vars.status, message: failed.env_vars.message }, { status: "failed", message: "Vercel answered 403: You don't have permission to create environment variables" });
  assert.equal(failed.urls.status, "todo");

  hosting.failures.clear();
  hosting.calls.length = 0;
  assert.deepEqual(await provision(), { status: "done" });
  // The project and database are not touched again; the connection string is read back from Neon.
  assert.deepEqual(hosting.calls, ["vercel.findProject", "vercel.listEnvVars", "neon.findDatabase", "neon.connectionUri", "vercel.createEnvVar", "vercel.projectUrls"]);
  const retried = provisioningOf(await read());
  assert.deepEqual([retried.env_vars.status, retried.env_vars.message], ["done", undefined]);
  assert.equal(retried.urls.status, "done");
});

test("a production branch other than the default branch fails the Vercel step, saying what to change", async () => {
  const { hosting, provision, read } = await setup();
  hosting.projects.set("snapnotes", { id: "prj_snapnotes", name: "snapnotes", productionBranch: "master" });
  const result = await provision();
  assert.equal(result.status, "failed");
  assert.match(provisioningOf(await read()).vercel_project.message!, /deploys master to production, not main/);
  assert.deepEqual(hosting.creations(), []);
});

test("no log line or recorded message holds DATABASE_URL's value or a token", async () => {
  const { hosting, logger, provision, read } = await setup();
  hosting.failures.set("vercel.createEnvVar", `Invalid value ${DATABASE_URL} sent with ${TOKEN} and ${NEON_KEY}`);
  await provision();
  hosting.failures.clear();
  hosting.failures.set("vercel.projectUrls", `bad token ${TOKEN}`);
  await provision();
  hosting.failures.clear();
  await provision();

  assert.ok(logger.entries.length >= 6);
  assert.ok(logger.entries.some((entry) => entry.event === "control.provisioning_step_failed"));
  const lines = logger.entries.map((entry) => JSON.stringify(entry));
  for (const secret of [DATABASE_URL, "s3cret", TOKEN, NEON_KEY]) {
    assert.ok(!lines.some((line) => line.includes(secret)), `a log line holds ${secret}`);
    assert.ok(!JSON.stringify((await read()).provisioning).includes(secret));
  }
});

test("a Postgres stack without NEON_API_KEY fails the database step, after the Vercel project", async () => {
  const { store, hosting } = await setup();
  const result = await provisionProject((await store.getProject("project-1"))!, { store, clients: { vercel: hosting.vercel, secrets: [TOKEN] }, now: () => at(1) });
  assert.deepEqual(result, { status: "failed", step: "database", message: "Neon is not configured: set NEON_API_KEY" });
  assert.deepEqual(hosting.creations(), ["vercel.createProject"]);
});

test("without KAIREN_VERCEL_TOKEN: Vercel is not configured, and no network call is made", async () => {
  let fetched = 0;
  const fetchImpl = (async () => {
    fetched += 1;
    return new Response("{}");
  }) as typeof fetch;
  assert.equal(provisioningClientsFromEnv({ KAIREN_VERCEL_TEAM_ID: "team_1", NEON_API_KEY: NEON_KEY }, fetchImpl), undefined);

  const harness = createHarness();
  const created = await harness.createProject({ repository: "acme/snapnotes", techStack: "Next.js, Postgres" });
  const status = await harness.service.provisioningStatus(created.ownerId, created.slug);
  assert.equal(status.configured, false);
  assert.equal(status.message, VERCEL_NOT_CONFIGURED);
  const { result } = await harness.service.provisionProject(created.ownerId, created.slug);
  assert.deepEqual(result, { status: "not_configured", message: VERCEL_NOT_CONFIGURED });
  assert.equal(fetched, 0);
});

test("the service runs provisioning on the project and returns it with its steps", async () => {
  const hosting = new FakeHosting();
  const harness = createHarness({ provisioning: hosting.clients() });
  const created = await harness.createProject({ repository: "acme/snapnotes", techStack: "Next.js, Postgres" });
  const { project, result } = await harness.service.provisionProject(created.ownerId, created.slug);
  assert.deepEqual(result, { status: "done" });
  assert.equal(project.productionUrl, "https://snapnotes.vercel.app");
  const status = await harness.service.provisioningStatus(created.ownerId, created.slug);
  assert.equal(status.configured, true);
  assert.equal(status.steps.env_vars.status, "done");
});

test("framework detection names Vercel's presets", () => {
  assert.equal(detectFramework(["TypeScript", "Next.js 16", "Postgres"]), "nextjs");
  assert.equal(detectFramework(["SvelteKit"]), "sveltekit-1");
  assert.equal(detectFramework(["Python"]), null);
});

test("the HTTP clients: Vercel calls carry the team and the token, Neon returns the connection string", async () => {
  const requests: Array<{ method: string; url: string; authorization: string | null; body?: unknown }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    requests.push({ method: init?.method ?? "GET", url, authorization: new Headers(init?.headers).get("Authorization"), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.includes("/v9/projects/snapnotes?")) return new Response(JSON.stringify({ error: { code: "not_found", message: "Project not found" } }), { status: 404 });
    if (url.includes("/v11/projects")) return new Response(JSON.stringify({ id: "prj_1", name: "snapnotes", link: { productionBranch: "main" } }));
    if (url.includes("/env")) return new Response(JSON.stringify({ error: { message: "Forbidden" } }), { status: 403 });
    if (url.endsWith("/projects") && init?.method === "POST") return new Response(JSON.stringify({ project: { id: "neon_1" }, connection_uris: [{ connection_uri: DATABASE_URL }] }));
    return new Response("{}");
  }) as typeof fetch;

  const vercel = createVercelClient({ token: TOKEN, teamId: "team_1", fetchImpl });
  assert.equal(await vercel.findProject("snapnotes"), undefined);
  assert.deepEqual(await vercel.createProject({ name: "snapnotes", framework: "nextjs", repository: "acme/snapnotes", productionBranch: "main" }), { id: "prj_1", name: "snapnotes", productionBranch: "main" });
  await assert.rejects(vercel.createEnvVar("prj_1", { key: "DATABASE_URL", value: DATABASE_URL, target: ["production", "preview"] }), /Vercel answered 403: Forbidden/);
  assert.ok(requests.every((request) => request.url.includes("teamId=team_1") && request.authorization === `Bearer ${TOKEN}`));
  assert.deepEqual(requests[1].body, { name: "snapnotes", framework: "nextjs", gitRepository: { type: "github", repo: "acme/snapnotes" } });
  assert.deepEqual(requests[2].body, { key: "DATABASE_URL", value: DATABASE_URL, type: "encrypted", target: ["production", "preview"] });

  const neon = createNeonClient({ apiKey: NEON_KEY, fetchImpl });
  assert.deepEqual(await neon.createDatabase("snapnotes"), { id: "neon_1", connectionUri: DATABASE_URL });
  assert.equal(requests.at(-1)!.authorization, `Bearer ${NEON_KEY}`);
});

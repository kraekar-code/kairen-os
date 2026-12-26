import assert from "node:assert/strict";
import test from "node:test";
import type { MissionsApiConfig } from "./missions-api";
import { createProjectResponse, projectInputOf, readProjectResponse, readProjectsResponse, updateProjectResponse } from "./projects-api";
import { createHarness, OWNER } from "./test-harness";

const CONFIG: MissionsApiConfig = { token: "s3cret-token", ownerId: OWNER };
const AUTH = `Bearer ${CONFIG.token}`;

function post(body: unknown): Request {
  return new Request("http://kairen.test/api/projects", { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
}

type Created = { project: { id: string; slug: string; name: string; status: string; repository: string | null; defaultBranch: string | null }; href: string };

test("POST /api/projects creates the project for the token's owner, as the New project form does", async () => {
  const harness = createHarness();
  const response = await createProjectResponse(
    harness.service,
    CONFIG,
    AUTH,
    post({ name: "Snapnotes Notes", description: "Screenshots to notes", brief: "Snapnotes turns screenshots into searchable notes.", techStack: ["Next.js", "Postgres"], currentVersion: "v0.3.0" }),
  );
  assert.equal(response.status, 201);
  const body = (await response.json()) as Created;
  assert.equal(body.project.slug, "snapnotes-notes");
  assert.equal(body.project.name, "Snapnotes Notes");
  assert.equal(body.project.status, "active");
  assert.equal(body.project.repository, null);
  assert.equal(body.href, "/projects/snapnotes-notes");

  const [stored] = await harness.service.listProjects(OWNER);
  assert.equal(stored.slug, "snapnotes-notes");
  assert.equal(stored.brief, "Snapnotes turns screenshots into searchable notes.");
  assert.deepEqual(stored.techStack, ["Next.js", "Postgres"]);
  assert.equal(stored.currentVersion, "0.3.0");
});

test("POST /api/projects keeps a repository and its branch, and an explicit slug", async () => {
  const harness = createHarness();
  const response = await createProjectResponse(harness.service, CONFIG, AUTH, post({ name: "Snapnotes", slug: "snapnotes-app", repository: "https://github.com/acme/snapnotes", defaultBranch: "develop", techStack: "Next.js, Postgres" }));
  assert.equal(response.status, 201);
  const body = (await response.json()) as Created;
  assert.equal(body.project.slug, "snapnotes-app");
  assert.equal(body.project.repository, "acme/snapnotes");
  assert.equal(body.project.defaultBranch, "develop");
  const [stored] = await harness.service.listProjects(OWNER);
  assert.deepEqual(stored.techStack, ["Next.js", "Postgres"]);
});

test("POST /api/projects is shut without configuration and refuses a missing or wrong token", async () => {
  const harness = createHarness();
  const body = { name: "Snapnotes" };
  assert.equal((await createProjectResponse(harness.service, undefined, AUTH, post(body))).status, 503);
  assert.equal((await createProjectResponse(harness.service, CONFIG, null, post(body))).status, 401);
  assert.equal((await createProjectResponse(harness.service, CONFIG, "Bearer wrong", post(body))).status, 401);
  assert.deepEqual(await harness.service.listProjects(OWNER), [], "no project is created when the call is refused");
});

test("POST /api/projects refuses a malformed body and what the form refuses, naming the field", async () => {
  const harness = createHarness();
  const call = async (body: unknown) => {
    const response = await createProjectResponse(harness.service, CONFIG, AUTH, post(body));
    return { status: response.status, body: (await response.json()) as { error: string; field?: string } };
  };
  assert.equal((await call("not json")).status, 400);
  assert.equal((await call([])).status, 400);
  assert.deepEqual(await call({ name: "  " }), { status: 400, body: { error: "Expected name, the project's name", field: "name" } });
  assert.equal((await call({ name: "Snapnotes", brief: 42 })).body.field, "brief");
  assert.equal((await call({ name: "Snapnotes", techStack: [1] })).body.field, "techStack");
  assert.deepEqual(await call({ name: "Snapnotes", slug: "Not A Slug" }), { status: 400, body: { error: "Use lowercase letters, digits and dashes", field: "slug" } });
  assert.equal((await call({ name: "Snapnotes", repository: "not a repo" })).body.field, "repository");
  assert.equal((await call({ name: "Snapnotes", currentVersion: "one" })).body.field, "currentVersion");
  assert.deepEqual(await harness.service.listProjects(OWNER), []);

  assert.equal((await call({ name: "Snapnotes" })).status, 201);
  assert.deepEqual(await call({ name: "Snapnotes" }), { status: 400, body: { error: "You already have a project at this address", field: "slug" } });
});

test("a JSON body maps to the form's fields, null being absent", () => {
  assert.deepEqual(projectInputOf({ name: "Snapnotes", repository: null, brief: "B", techStack: ["a", "b"] }), { name: "Snapnotes", description: "", brief: "B", techStack: "a,b" });
});

test("GET /api/projects lists the owner's projects only", async () => {
  const harness = createHarness();
  await createProjectResponse(harness.service, CONFIG, AUTH, post({ name: "Snapnotes" }));
  await createProjectResponse(harness.service, CONFIG, AUTH, post({ name: "Kairen", repository: "acme/kairen" }));

  const response = await readProjectsResponse(harness.service, CONFIG, AUTH);
  assert.equal(response.status, 200);
  const { projects } = (await response.json()) as { projects: { slug: string; repository: string | null; href: string }[] };
  assert.deepEqual(projects.map((p) => [p.slug, p.repository]).sort(), [["kairen", "acme/kairen"], ["snapnotes", null]]);

  const other = (await (await readProjectsResponse(harness.service, { ...CONFIG, ownerId: "someone-else" }, AUTH)).json()) as { projects: unknown[] };
  assert.deepEqual(other.projects, []);
  assert.equal((await readProjectsResponse(harness.service, undefined, AUTH)).status, 503);
  assert.equal((await readProjectsResponse(harness.service, CONFIG, "Bearer wrong")).status, 401);
});

function patch(body: unknown): Request {
  return new Request("http://kairen.test/api/projects/snapnotes", { method: "PATCH", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
}

type Details = { project: { slug: string; name: string; status: string; description: string; brief: string; repository: string | null; defaultBranch: string | null; techStack: string[]; mergePolicy: string; maxParallelDevelopment: number; revision: number }; href: string };

test("GET /api/projects/<slug> reads one project of the owner, 404 another's or an unknown slug", async () => {
  const harness = createHarness();
  await createProjectResponse(harness.service, CONFIG, AUTH, post({ name: "Snapnotes", description: "Notes", repository: "acme/snapnotes", techStack: ["Next.js"] }));

  const response = await readProjectResponse(harness.service, CONFIG, AUTH, "snapnotes");
  assert.equal(response.status, 200);
  const body = (await response.json()) as Details;
  assert.equal(body.project.name, "Snapnotes");
  assert.equal(body.project.description, "Notes");
  assert.equal(body.project.repository, "acme/snapnotes");
  assert.deepEqual(body.project.techStack, ["Next.js"]);
  assert.equal(body.href, "/projects/snapnotes");

  assert.equal((await readProjectResponse(harness.service, CONFIG, AUTH, "missing")).status, 404);
  assert.equal((await readProjectResponse(harness.service, { ...CONFIG, ownerId: "someone-else" }, AUTH, "snapnotes")).status, 404);
  assert.equal((await readProjectResponse(harness.service, undefined, AUTH, "snapnotes")).status, 503);
  assert.equal((await readProjectResponse(harness.service, CONFIG, "Bearer wrong", "snapnotes")).status, 401);
});

test("PATCH /api/projects/<slug> changes only the fields in the body", async () => {
  const harness = createHarness();
  await createProjectResponse(harness.service, CONFIG, AUTH, post({ name: "Snapnotes", description: "Notes", brief: "The brief", repository: "acme/snapnotes", defaultBranch: "develop", techStack: ["Next.js"] }));

  const response = await updateProjectResponse(harness.service, CONFIG, AUTH, "snapnotes", patch({ description: "Screenshots to notes", techStack: "Next.js, Postgres", status: "paused", mergePolicy: "auto", maxParallelDevelopment: 3, repository: null }));
  assert.equal(response.status, 200);
  const body = (await response.json()) as Details;
  assert.equal(body.project.description, "Screenshots to notes");
  assert.equal(body.project.status, "paused");
  assert.equal(body.project.mergePolicy, "auto");
  assert.equal(body.project.maxParallelDevelopment, 3);

  const stored = await harness.service.project(OWNER, "snapnotes");
  assert.equal(stored.name, "Snapnotes");
  assert.equal(stored.brief, "The brief");
  assert.deepEqual(stored.techStack, ["Next.js", "Postgres"]);
  assert.equal(stored.repository?.owner, "acme", "null keeps the repository");
  assert.equal(stored.repository?.defaultBranch, "develop");
});

test("PATCH /api/projects/<slug> renames the slug, and an empty repository unlinks it", async () => {
  const harness = createHarness();
  await createProjectResponse(harness.service, CONFIG, AUTH, post({ name: "Snapnotes", repository: "acme/snapnotes" }));
  const response = await updateProjectResponse(harness.service, CONFIG, AUTH, "snapnotes", patch({ slug: "snapnotes-app", repository: "" }));
  assert.equal(response.status, 200);
  const body = (await response.json()) as Details;
  assert.equal(body.href, "/projects/snapnotes-app");
  assert.equal(body.project.repository, null);
  assert.equal((await readProjectResponse(harness.service, CONFIG, AUTH, "snapnotes")).status, 404);
});

test("PATCH /api/projects/<slug> refuses what the form refuses, an unknown slug and a bad token", async () => {
  const harness = createHarness();
  await createProjectResponse(harness.service, CONFIG, AUTH, post({ name: "Snapnotes" }));
  await createProjectResponse(harness.service, CONFIG, AUTH, post({ name: "Kairen" }));
  const call = async (body: unknown, slug = "snapnotes") => {
    const response = await updateProjectResponse(harness.service, CONFIG, AUTH, slug, patch(body));
    return { status: response.status, body: (await response.json()) as { error: string; field?: string } };
  };
  assert.equal((await call("not json")).status, 400);
  assert.equal((await call([])).status, 400);
  assert.equal((await call({ name: " " })).body.field, "name");
  assert.equal((await call({ status: "archived" })).body.field, "status");
  assert.equal((await call({ mergePolicy: "sometimes" })).body.field, "mergePolicy");
  assert.equal((await call({ maxCorrectionRounds: "2" })).body.field, "maxCorrectionRounds");
  assert.equal((await call({ currentVersion: "one" })).body.field, "currentVersion");
  assert.deepEqual(await call({ slug: "kairen" }), { status: 400, body: { error: "You already have a project at this address", field: "slug" } });
  assert.equal((await call({ name: "X" }, "missing")).status, 404);
  assert.equal((await updateProjectResponse(harness.service, CONFIG, "Bearer wrong", "snapnotes", patch({ name: "X" }))).status, 401);
  assert.equal((await updateProjectResponse(harness.service, undefined, AUTH, "snapnotes", patch({ name: "X" }))).status, 503);
  assert.equal((await harness.service.project(OWNER, "snapnotes")).name, "Snapnotes", "nothing is saved when the call is refused");
});

test("POST /api/projects refuses a createRepository that is not a boolean", async () => {
  const harness = createHarness();
  const response = await createProjectResponse(harness.service, CONFIG, AUTH, post({ name: "Snapnotes", repository: "acme/snapnotes", createRepository: "yes" }));
  assert.equal(response.status, 400);
  assert.equal(((await response.json()) as { field: string }).field, "createRepository");
});

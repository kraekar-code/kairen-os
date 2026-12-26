import assert from "node:assert/strict";
import test from "node:test";
import type { Idea } from "./domain/types";
import {
  createIdeaResponse,
  deleteIdeaResponse,
  getIdeaResponse,
  IDEA_DELETE_FAILED,
  IDEA_LAUNCH_FAILED,
  IDEA_LOAD_FAILED,
  IDEA_SAVE_FAILED,
  launchIdeaResponse,
  listIdeasResponse,
} from "./ideas-api";
import { createHarness, OWNER } from "./test-harness";

function post(body: unknown): Request {
  return new Request("http://kairen.test/api/ideas", { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
}

async function explored(options: Parameters<typeof createHarness>[0] = {}) {
  const harness = createHarness(options);
  const project = await harness.createProject();
  await harness.service.startExploration(OWNER, project.slug, "Could we export notes to PDF?");
  await harness.service.answerExploration(OWNER, project.slug, 1);
  return { harness, project };
}

test("POST /api/ideas saves the exploration as an idea; GET lists it, newest first", async () => {
  const { harness, project } = await explored();
  const created = await createIdeaResponse(harness.service, OWNER, post({ project: project.slug, exploration: 1 }));
  assert.equal(created.status, 201);
  const { idea } = (await created.json()) as { idea: Idea };
  assert.deepEqual(idea.exploration.number, 1);
  assert.ok(idea.summary);

  const second = (await (await createIdeaResponse(harness.service, OWNER, post({ project: project.slug, exploration: 1 }))).json()) as { idea: Idea };
  const listed = await listIdeasResponse(harness.service, OWNER);
  assert.equal(listed.status, 200);
  const { ideas } = (await listed.json()) as { ideas: Array<Idea & { projectSlug: string }> };
  assert.deepEqual(ideas.map((item) => item.id), [second.idea.id, idea.id]);
  assert.equal(ideas[0].projectSlug, project.slug);
  assert.deepEqual(await harness.store.listMissions(project.id), [], "saving an idea creates no mission");
});

test("POST /api/ideas refuses a malformed body, an unknown exploration and one not ready to be saved", async () => {
  const { harness, project } = await explored();
  assert.equal((await createIdeaResponse(harness.service, OWNER, post("not json"))).status, 400);
  assert.equal((await createIdeaResponse(harness.service, OWNER, post({ project: project.slug }))).status, 400);
  assert.equal((await createIdeaResponse(harness.service, OWNER, post({ project: project.slug, exploration: "1" }))).status, 400);
  assert.equal((await createIdeaResponse(harness.service, OWNER, post({ project: project.slug, exploration: 7 }))).status, 404);
  assert.equal((await createIdeaResponse(harness.service, "someone-else", post({ project: project.slug, exploration: 1 }))).status, 404);

  await harness.service.startExploration(OWNER, project.slug, "And tags?");
  const unanswered = await createIdeaResponse(harness.service, OWNER, post({ project: project.slug, exploration: 2 }));
  assert.equal(unanswered.status, 422);
  assert.match(((await unanswered.json()) as { error: string }).error, /first answer/);
});

// ----- Mission #22: /api/ideas/[id] and /api/ideas/[id]/launch -----

async function saved() {
  const { harness, project } = await explored();
  const { idea } = await harness.service.saveIdea(OWNER, project.slug, 1);
  return { harness, project, idea };
}

function launch(body?: unknown): Request {
  return new Request("http://kairen.test/api/ideas/x/launch", { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
}

test("GET /api/ideas/[id] answers the idea, its exploration and the prefilled draft; 404 for a missing or someone else's idea", async () => {
  const { harness, idea } = await saved();
  const response = await getIdeaResponse(harness.service, OWNER, idea.id);
  assert.equal(response.status, 200);
  const detail = (await response.json()) as { idea: Idea; exploration: { number: number }; draft: { title: string; request: string } };
  assert.equal(detail.idea.id, idea.id);
  assert.equal(detail.exploration.number, 1);
  assert.equal(detail.draft.title, idea.title);
  assert.ok(detail.draft.request.startsWith(idea.summary));
  assert.equal((await getIdeaResponse(harness.service, "someone-else", idea.id)).status, 404);
  assert.equal((await getIdeaResponse(harness.service, OWNER, "missing")).status, 404);
});

test("POST /api/ideas/[id]/launch creates the mission and converts the idea; again: 409 with the mission it became", async () => {
  const { harness, project, idea } = await saved();
  const response = await launchIdeaResponse(harness.service, OWNER, idea.id, launch({ title: "Export", request: "Export notes as PDF.", acceptanceCriteria: "A PDF downloads\nIt keeps images" }));
  assert.equal(response.status, 201);
  const { idea: launched, mission } = (await response.json()) as { idea: Idea; mission: { id: string; number: number; title: string } };
  assert.equal(launched.status, "converted");
  assert.equal(mission.title, "Export");
  assert.match((await harness.store.getMission(mission.id))!.request, /- It keeps images/);

  const again = await launchIdeaResponse(harness.service, OWNER, idea.id, launch());
  assert.equal(again.status, 409);
  assert.deepEqual(await again.json(), { error: `This idea already became Mission #${mission.number}`, code: "already_converted", mission: { id: mission.id, number: mission.number } });
  assert.equal((await harness.store.listMissions(project.id)).length, 1);
});

test("POST /api/ideas/[id]/launch: no body launches the prefilled draft; a malformed body is 400, an empty request 422, an unknown idea 404", async () => {
  const { harness, idea } = await saved();
  assert.equal((await launchIdeaResponse(harness.service, OWNER, idea.id, launch("not json"))).status, 400);
  assert.equal((await launchIdeaResponse(harness.service, OWNER, idea.id, launch({ title: "No request" }))).status, 400);
  assert.equal((await launchIdeaResponse(harness.service, OWNER, idea.id, launch({ title: "Export", request: "Export notes.", mockups: "all" }))).status, 400, "mockups are a list of ids");
  assert.equal((await launchIdeaResponse(harness.service, OWNER, idea.id, launch({ title: "T", request: "R", outOfScope: 3 }))).status, 400);
  assert.equal((await launchIdeaResponse(harness.service, OWNER, idea.id, launch({ title: "T", request: "  " }))).status, 422);
  assert.equal((await launchIdeaResponse(harness.service, "someone-else", idea.id, launch())).status, 404);
  assert.equal((await harness.store.getIdea(idea.id))?.status, "saved", "nothing refused converts the idea");
  assert.equal((await launchIdeaResponse(harness.service, OWNER, idea.id, launch())).status, 201);
});

test("DELETE /api/ideas/[id] removes the idea: 204, then 404", async () => {
  const { harness, idea } = await saved();
  assert.equal((await deleteIdeaResponse(harness.service, "someone-else", idea.id)).status, 404);
  assert.equal((await deleteIdeaResponse(harness.service, OWNER, idea.id)).status, 204);
  assert.equal((await deleteIdeaResponse(harness.service, OWNER, idea.id)).status, 404);
  assert.equal((await getIdeaResponse(harness.service, OWNER, idea.id)).status, 404);
});

test("the idea routes answer an unexpected failure with a 500 and their retry message, and log it", async () => {
  const logged: string[] = [];
  const logger = { log: (_level: string, event: string) => void logged.push(event) };
  const broken = { idea: async () => Promise.reject(new Error("db")), launchIdea: async () => Promise.reject(new Error("db")), deleteIdea: async () => Promise.reject(new Error("db")) };
  const get = await getIdeaResponse(broken, OWNER, "i", logger);
  const launched = await launchIdeaResponse(broken, OWNER, "i", launch(), logger);
  const deleted = await deleteIdeaResponse(broken, OWNER, "i", logger);
  assert.deepEqual([get.status, launched.status, deleted.status], [500, 500, 500]);
  assert.deepEqual(await get.json(), { error: IDEA_LOAD_FAILED });
  assert.deepEqual(await launched.json(), { error: IDEA_LAUNCH_FAILED });
  assert.deepEqual(await deleted.json(), { error: IDEA_DELETE_FAILED });
  assert.deepEqual(logged, ["control.idea_load_failed", "control.idea_launch_failed", "control.idea_delete_failed"]);
});

test("POST /api/ideas answers a failure it did not expect with the retry message", async () => {
  const logged: string[] = [];
  const { harness, project } = await explored();
  const broken = { ideas: harness.service.ideas.bind(harness.service), saveIdea: async () => Promise.reject(new Error("database down")) };
  const response = await createIdeaResponse(broken, OWNER, post({ project: project.slug, exploration: 1 }), { log: (_level: string, event: string) => void logged.push(event) });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: IDEA_SAVE_FAILED });
  assert.deepEqual(logged, ["control.idea_save_failed"]);
});

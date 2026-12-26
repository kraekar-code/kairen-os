import assert from "node:assert/strict";
import test from "node:test";
import type { Project } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import { exploreRecommendationResponse } from "./recommendations-api";
import { KAIREN_PLATFORM_PROJECT_SLUG, type Recommendation } from "./recommendations";
import { NotFoundError, ValidationError } from "./service";
import { createHarness, OWNER } from "./test-harness";
import { at, makeMission } from "./testing";

/**
 * The Costs page's "Start exploration" (#62): a recommendation opens one
 * exploration in the Kairen platform project (#45), seeded with the
 * recommendation, and creates no mission.
 */

async function withRecommendation(options: { platform?: boolean } = {}) {
  const harness = createHarness({ github: new FakeGitHub() });
  const kairen = options.platform === false ? undefined : await harness.createProject({ name: "Kairen", slug: KAIREN_PLATFORM_PROJECT_SLUG });
  const project = await harness.createProject({ name: "FilmLab", slug: "filmlab" });
  const number = await harness.request(project, "Show a word count on each note");
  const source = (await harness.store.getMissionByNumber(project.id, number))!;
  const recommendation: Recommendation = {
    id: `${source.id}:rework:rounds`,
    projectId: project.id,
    missionId: source.id,
    missionNumber: number,
    category: "rework",
    title: "Cut the rounds back to development",
    rationale: "The mission went back to development 3 times. Sharper acceptance criteria catch these before QA does.",
    estimatedSavingsUsd: 7.34,
    createdAt: at(1),
  };
  await harness.store.saveRecommendations(source.id, [recommendation]);
  return { harness, project, kairen: kairen!, source, recommendation };
}

async function missionCount(harness: ReturnType<typeof createHarness>, projects: readonly Project[]): Promise<number> {
  const lists = await Promise.all(projects.map((project) => harness.store.listMissions(project.id)));
  return lists.reduce((sum, list) => sum + list.length, 0);
}

test("a recommendation opens an exploration in the Kairen project, seeded with its title, rationale and suggested change; no mission is created", async () => {
  const { harness, project, kairen, recommendation } = await withRecommendation();
  const before = await missionCount(harness, [project, kairen]);
  const { project: owning, exploration, created } = await harness.service.exploreRecommendation(OWNER, recommendation.id);
  assert.equal(created, true);
  assert.equal(owning.id, kairen.id);
  assert.equal(exploration.projectId, kairen.id);
  assert.equal(exploration.status, "open");
  assert.equal(await missionCount(harness, [project, kairen]), before);
  const [first] = exploration.messages;
  assert.equal(exploration.messages.length, 1);
  assert.equal(first.author, "human");
  assert.match(first.content, /Recommendation: Cut the rounds back to development/);
  assert.match(first.content, /Suggested change: Require testable acceptance criteria/);
  assert.match(first.content, /Sharper acceptance criteria catch these before QA does\./);
  assert.match(first.content, /before any mission is created/);
  // Stored, and linked from the recommendation.
  assert.equal((await harness.store.getExplorationByNumber(kairen.id, exploration.number))?.id, exploration.id);
  const [stored] = await harness.store.listRecommendations([project.id]);
  assert.deepEqual(stored.exploration, { id: exploration.id, projectId: kairen.id, number: exploration.number });
  // The Costs page links to it instead of offering the button.
  const [listed] = await harness.service.recommendations(OWNER);
  assert.deepEqual(listed.createdExploration, { id: exploration.id, number: exploration.number, projectSlug: KAIREN_PLATFORM_PROJECT_SLUG });
  // The Explorer answers it from the Kairen project, like any exploration.
  const answered = await harness.service.answerExploration(OWNER, KAIREN_PLATFORM_PROJECT_SLUG, exploration.number);
  assert.equal(answered.exploration.messages.at(-1)?.author, "explorer");
});

test("triggering it again opens the existing exploration instead of creating a duplicate, even after the analysis ran again", async () => {
  const { harness, kairen, recommendation } = await withRecommendation();
  const first = await harness.service.exploreRecommendation(OWNER, recommendation.id);
  const second = await harness.service.exploreRecommendation(OWNER, recommendation.id);
  assert.equal(second.created, false);
  assert.equal(second.exploration.id, first.exploration.id);
  assert.equal((await harness.store.listExplorations(kairen.id)).length, 1);
  // Analyzing the source mission again keeps the link.
  await harness.orchestrator.analyzeMission(recommendation.missionId);
  const [kept] = await harness.store.listRecommendations([recommendation.projectId], { missionId: recommendation.missionId });
  assert.equal(kept?.exploration?.id, first.exploration.id);
  assert.equal((await harness.service.exploreRecommendation(OWNER, recommendation.id)).exploration.id, first.exploration.id);
});

test("the same improvement on another mission opens the exploration its group already has", async () => {
  const { harness, project, kairen, recommendation } = await withRecommendation();
  const number = await harness.request(project, "Export notes as PDF");
  const other = (await harness.store.getMissionByNumber(project.id, number))!;
  const sibling: Recommendation = { ...recommendation, id: `${other.id}:rework:rounds`, missionId: other.id, missionNumber: number, rationale: "Went back twice.", estimatedSavingsUsd: 0.45 };
  await harness.store.saveRecommendations(other.id, [sibling]);
  const { exploration } = await harness.service.exploreRecommendation(OWNER, recommendation.id);
  assert.match(exploration.messages[0].content, /found this on 2 merged missions, where it could have saved \$7\.79 in total/);
  assert.match(exploration.messages[0].content, new RegExp(`Mission #${number} \\(filmlab\\): Went back twice\\.`));
  const again = await harness.service.exploreRecommendation(OWNER, sibling.id);
  assert.equal(again.created, false);
  assert.equal(again.exploration.id, exploration.id);
  assert.equal((await harness.store.listExplorations(kairen.id)).length, 1);
});

test("a recommendation a mission was created from before (#42) still lists that mission", async () => {
  const { harness, project, recommendation } = await withRecommendation();
  const earlier = makeMission(99, { projectId: project.id, recommendation: { id: recommendation.id } });
  await harness.store.createMission(earlier);
  const [listed] = await harness.service.recommendations(OWNER);
  assert.deepEqual(listed.createdMission, { id: earlier.id, number: earlier.number, projectSlug: project.slug });
});

test("someone else's or an unknown recommendation is not found; an archived or missing Kairen project refuses", async () => {
  const { harness, kairen, recommendation } = await withRecommendation();
  await assert.rejects(harness.service.exploreRecommendation("someone-else", recommendation.id), NotFoundError);
  await assert.rejects(harness.service.exploreRecommendation(OWNER, "nope"), NotFoundError);
  await harness.store.updateProject({ ...kairen, status: "archived" } as Project);
  await assert.rejects(harness.service.exploreRecommendation(OWNER, recommendation.id), ValidationError);
  assert.equal((await harness.store.listExplorations(kairen.id)).length, 0);
  const missing = await withRecommendation({ platform: false });
  await assert.rejects(missing.harness.service.exploreRecommendation(OWNER, missing.recommendation.id), ValidationError);
  assert.equal((await missing.harness.store.listExplorations(missing.project.id)).length, 0);
});

test("POST /api/recommendations/<id>/exploration: 201 opened, 200 already opened, with its link; 404, 400 and 500", async () => {
  const { harness, kairen, recommendation } = await withRecommendation();
  const created = await exploreRecommendationResponse(harness.service, OWNER, recommendation.id);
  assert.equal(created.status, 201);
  const body = (await created.json()) as { created: boolean; projectId: string; projectSlug: string; exploration: { number: number }; href: string };
  assert.equal(body.created, true);
  assert.equal(body.projectId, kairen.id);
  assert.equal(body.projectSlug, kairen.slug);
  assert.equal(body.href, `/projects/${kairen.slug}/explore/${body.exploration.number}`);
  const again = await exploreRecommendationResponse(harness.service, OWNER, recommendation.id);
  assert.equal(again.status, 200);
  assert.equal(((await again.json()) as { href: string }).href, body.href);
  assert.equal((await exploreRecommendationResponse(harness.service, OWNER, "nope")).status, 404);
  const refusing = {
    exploreRecommendation: async () => {
      throw new ValidationError("Atlas is archived", "request");
    },
  };
  assert.equal((await exploreRecommendationResponse(refusing, OWNER, recommendation.id)).status, 400);
  const failing = {
    exploreRecommendation: async () => {
      throw new Error("boom");
    },
  };
  assert.equal((await exploreRecommendationResponse(failing, OWNER, recommendation.id)).status, 500);
});

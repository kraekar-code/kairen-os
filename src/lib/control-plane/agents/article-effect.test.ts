import assert from "node:assert/strict";
import test from "node:test";
import type { Mission, StatusChange } from "../domain/types";
import { createHarness, OWNER } from "../test-harness";
import { makeMission } from "../testing";
import { articleEffect, type ArticleRun, effectLine } from "./article-effect";
import { runArticles } from "./seat-instructions";

const day = (n: number) => new Date(Date.UTC(2026, 9, n)).toISOString();

/** Mission `n`, merged on day n, sent back by QA before that when `back`. */
function merged(n: number, back: boolean, kind = "qa_failed"): Mission {
  const change = (from: StatusChange["from"], to: StatusChange["to"], event?: string): StatusChange => ({ from, to, at: day(n), reason: "test", ...(event ? { event } : {}) }) as StatusChange;
  return makeMission(n, { status: "merged", history: [change("ready", "in_progress"), ...(back ? [change("testing", "in_progress", kind)] : []), change("ready_to_merge", "merged")] });
}
const run = (n: number, ...ids: string[]): ArticleRun => ({ missionId: `mission-${n}`, startedAt: day(n), articles: ids.map((id) => ({ id, version: day(1) })) });

test("a skill is compared once 5 missions merged on each side: those run with it against as many just before", () => {
  // 1 to 8 without the skill (4 to 8 sent back), 9 to 13 with it (9 sent back).
  const missions = Array.from({ length: 13 }, (_, index) => merged(index + 1, index + 1 >= 4 && index + 1 <= 9));
  const runs = missions.map((mission) => run(mission.number, ...(mission.number >= 9 ? ["s"] : [])));
  const effect = articleEffect("s", runs, missions);
  assert.deepEqual(effect, { used: 5, with: { sentBack: 1, missions: 5 }, before: { sentBack: 5, missions: 5 }, comparable: true });
  assert.deepEqual(effectLine(effect), { text: "1 of 5 missions sent back by QA or review, 5 of 5 before it", trend: "better" });
});

test("too few merged missions give no direction, and an article never used says so", () => {
  const missions = [merged(1, true), merged(2, false), makeMission(3, { status: "in_progress" })];
  const early = articleEffect("s", [run(1), run(2, "s"), run(3, "s")], missions);
  assert.deepEqual([early.used, early.with.missions, early.comparable], [2, 1, false]);
  assert.deepEqual(effectLine(early), { text: "Too early to tell: 1 of the 5 merged missions needed" });
  assert.deepEqual(effectLine(articleEffect("other", [run(1)], missions)), { text: "Not used on a mission yet" });
  const alone = Array.from({ length: 5 }, (_, index) => merged(index + 1, false));
  const line = effectLine(articleEffect("s", alone.map((mission) => run(mission.number, "s")), alone));
  assert.equal(line.trend, undefined);
  assert.match(line.text, /too few missions before it/);
});

test("a mission under way when the skill was given counts on neither side; red CI and conflicts are not send-backs", () => {
  const missions = [merged(1, true, "ci_failed"), merged(2, true, "merge_conflict"), merged(3, true)];
  const effect = articleEffect("s", [run(1), run(2, "s"), run(3), { ...run(3, "s"), startedAt: day(4) }], missions);
  assert.deepEqual([effect.with, effect.before], [{ sentBack: 0, missions: 1 }, { sentBack: 0, missions: 1 }]);
});

test("a mission's run records the articles its agent was given, at their text's date", async () => {
  const harness = await createHarness();
  const project = await harness.createProject();
  const team = await harness.service.saveArticle(OWNER, { kind: "skill", title: "Accessibility", content: "Tab through.", roles: ["product_owner"] }, (await harness.service.ownerTeam(OWNER)).revision);
  const article = team.library![0];
  await harness.orchestrator.submitRequest((await harness.store.getProject(project.id))!, "Add a page", OWNER);
  await harness.orchestrator.advanceProject(project.id);
  const [recorded] = await harness.store.listArticleRuns([project.id], "product_owner");
  assert.deepEqual(recorded.articles, [{ id: article.id, version: article.updatedAt }]);
  assert.deepEqual(await harness.store.listArticleRuns([project.id], "explorer"), []);
  assert.deepEqual(await harness.store.listArticleRuns([], "product_owner"), []);
  const effects = await harness.service.articleEffects(OWNER, "product_owner", [article.id]);
  assert.equal(effects[article.id].used, 1);

  const shared = await harness.service.setArticleRole(OWNER, article.id, "qa", true, team.revision);
  assert.equal(shared.library![0].updatedAt, article.updatedAt, "another agent, same text: same version");
});

test("a seat that takes no instructions records no article", () => {
  const articles = [{ id: "a", kind: "skill" as const, title: "T", content: "c", updatedAt: day(1) }];
  assert.deepEqual(runArticles({ role: "qa", agentId: "claude", articles }), { articles: [{ id: "a", version: day(1) }] });
  assert.deepEqual(runArticles({ role: "coordinator", agentId: "kairen", articles }), {});
});

import assert from "node:assert/strict";
import test from "node:test";
import { ROLE_INFO } from "./agents/catalog";
import { groupRecommendations, recommendationAction, recommendationExplorationQuestion, recommendationKey, type GroupableRecommendation } from "./recommendation-groups";

/** The Costs page's recommendations (#236): one entry per improvement, most money saved first, each with the action to execute. */

function item(missionNumber: number, category: GroupableRecommendation["category"], subject: string, estimatedSavingsUsd?: number, extra: Partial<GroupableRecommendation> = {}): GroupableRecommendation {
  const missionId = `mission-${missionNumber}`;
  return {
    id: `${missionId}:${category}:${subject}`,
    missionId,
    missionNumber,
    category,
    title: `Title of ${category}:${subject}`,
    rationale: `Seen on #${missionNumber}.`,
    ...(estimatedSavingsUsd !== undefined ? { estimatedSavingsUsd } : {}),
    projectSlug: "atlas",
    ...extra,
  };
}

test("the key is the category and subject, the same across missions, even when the subject holds a colon", () => {
  assert.equal(recommendationKey(item(2, "rework", "rounds")), "rework:rounds");
  assert.equal(recommendationKey(item(3, "model_choice", "qa:claude-opus-5-5")), "model_choice:qa:claude-opus-5-5");
  assert.equal(recommendationKey({ id: "m:x:y:rework:rounds", missionId: "m:x:y", category: "rework" }), "rework:rounds");
});

test("the same improvement on several missions is one entry, with its mission count and total saving", () => {
  const groups = groupRecommendations([item(2, "rework", "rounds", 7.34), item(25, "rework", "rounds", 0.45), item(32, "rework", "rounds", 0.79), item(9, "timeline", "blocked")]);
  assert.equal(groups.length, 2);
  const [rework, timeline] = groups;
  assert.equal(rework.key, "rework:rounds");
  assert.equal(rework.missionCount, 3);
  assert.equal(rework.totalSavingsUsd, 8.58);
  assert.deepEqual(
    rework.recommendations.map((member) => member.missionNumber),
    [2, 32, 25],
  );
  assert.equal(timeline.missionCount, 1);
  assert.equal(timeline.totalSavingsUsd, undefined);
});

test("entries come by total saving, highest first; those without an estimate last", () => {
  const groups = groupRecommendations([
    item(1, "timeline", "blocked"),
    item(2, "model_choice", "qa:claude-opus-5-5", 3),
    item(3, "rework", "rounds", 1),
    item(4, "rework", "rounds", 1.5),
    item(5, "run_cost", "developer"),
    item(6, "run_cost", "code_review", 4),
  ]);
  assert.deepEqual(
    groups.map((group) => group.key),
    ["run_cost:code_review", "model_choice:qa:claude-opus-5-5", "rework:rounds", "run_cost:developer", "timeline:blocked"],
  );
});

test("an entry acts on the recommendation a mission was already made from, else the one that saved the most", () => {
  const made = { id: "mission-42", number: 42, projectSlug: "kairen" };
  assert.equal(groupRecommendations([item(1, "rework", "rounds", 1), item(2, "rework", "rounds", 5)])[0].lead.missionNumber, 2);
  assert.equal(groupRecommendations([item(1, "rework", "rounds", 1, { createdMission: made }), item(2, "rework", "rounds", 5)])[0].lead.missionNumber, 1);
});

test("each finding states one concrete action to execute", () => {
  assert.match(recommendationAction("rework", "rounds")!, /^Require testable acceptance criteria/);
  assert.equal(
    recommendationAction("model_choice", "qa:claude-opus-5-5"),
    `Switch the ${ROLE_INFO.qa.label} from claude-opus-5-5 to claude-sonnet-5-5 (Claude Sonnet 5.5) in the team's model settings, then check its verdicts on the next missions.`,
  );
  assert.equal(recommendationAction("model_choice", "qa:claude-haiku-5-5"), undefined);
  assert.match(recommendationAction("run_cost", "developer")!, /^Split work whose developer runs cost \$5\.00 or more/);
  assert.match(recommendationAction("run_cost", "code_review")!, /^Cut what the .+ sends per model call/);
  assert.match(recommendationAction("timeline", "blocked")!, /^Settle scope/);
  // An unknown subject falls back to the title.
  assert.equal(groupRecommendations([item(1, "run_cost", "nobody")])[0].action, "Title of run_cost:nobody");
});

test("the exploration's first message states the recommendation, its suggested change and rationale, within the message limit", () => {
  const [group] = groupRecommendations([item(2, "rework", "rounds", 7.34)]);
  const question = recommendationExplorationQuestion(group, 8000);
  assert.match(question, /\n\nRecommendation: Title of rework:rounds\n\n/);
  assert.ok(question.includes(`Suggested change: ${recommendationAction("rework", "rounds")}`));
  assert.match(question, /- Mission #2 \(atlas\): Seen on #2\./);
  // A long rationale is cut, never the recommendation itself.
  const [long] = groupRecommendations([item(2, "rework", "rounds", 7.34, { rationale: "x".repeat(9000) })]);
  const cut = recommendationExplorationQuestion(long, 8000);
  assert.equal(cut.length, 8000);
  assert.ok(cut.endsWith("…"));
  assert.match(cut, /Suggested change: /);
});

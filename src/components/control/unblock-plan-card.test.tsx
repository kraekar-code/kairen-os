import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { UnblockPlan, UnblockPlanView } from "@/lib/control-plane/unblock-plan";
import { FOLLOW_UP_CONFIRM, UnblockPlanCard } from "./unblock-plan-card";

const PLAN: UnblockPlan = {
  rootCause: "The fitting still runs for ordinary releases.",
  evidence: ["release-notes.ts:42 checks plan.missions", "Round 6 repeats the finding"],
  confidence: "medium",
  action: "another_round",
  rationale: "One targeted fix closes the finding.",
  instructions: "Only fit notes for dark missions.",
  decisionId: "d1",
  headSha: "abc1234",
};

const apply = async () => ({});

function render(view: Omit<Partial<UnblockPlanView>, "plan"> & { plan?: Partial<UnblockPlan> }, summary = false): string {
  const full: UnblockPlanView = { explorationNumber: 4, messageId: "m1", ...view, plan: { ...PLAN, ...view.plan } };
  return renderToStaticMarkup(<UnblockPlanCard view={full} apply={apply} summary={summary} explorationHref={summary ? "/projects/p/explore/4" : undefined} />);
}

const APPLY = />Apply</;
/** Accented letters and words the card used to show in French. */
const FRENCH = /[àâçéèêëîïôûùœ]|Plan de|Confiance|Appliquer|Voir le|mission de suite/i;

test("the card shows the cause, the evidence, the confidence, the action and Apply, in English", () => {
  const html = render({});
  assert.match(html, /Unblock plan/);
  assert.match(html, /The fitting still runs for ordinary releases\./);
  assert.match(html, /release-notes.ts:42 checks plan.missions/);
  assert.match(html, /Medium confidence/);
  assert.match(html, /Give the developer one more round/);
  assert.match(html, /Instructions sent to the developer/);
  assert.match(html, /Only fit notes for dark missions\./);
  assert.match(html, APPLY);
  assert.doesNotMatch(html, FRENCH);
});

test("the mission page's summary keeps cause, confidence, action and Apply, with a link to the diagnosis", () => {
  const html = render({}, true);
  assert.match(html, /The fitting still runs/);
  assert.doesNotMatch(html, /Round 6 repeats the finding/);
  assert.match(html, APPLY);
  assert.match(html, /href="\/projects\/p\/explore\/4"[^>]*>View the diagnosis →/);
  assert.doesNotMatch(html, FRENCH);
});

test("a stale plan shows its reason and no Apply button", () => {
  const html = render({ stale: "The pull request head changed since the diagnosis (abc1234 → fff9999): run Unblock again." });
  assert.match(html, /role="status"[^>]*>The pull request head changed/);
  assert.doesNotMatch(html, APPLY);
});

test("needs_human shows the questions to settle and no button", () => {
  const html = render({ plan: { action: "needs_human", instructions: undefined, questions: ["Is the review finding right?"] } });
  assert.match(html, /Questions to settle/);
  assert.match(html, /For you to decide/);
  assert.match(html, /Is the review finding right\?/);
  assert.doesNotMatch(html, APPLY);
  assert.doesNotMatch(html, /One targeted fix/);
  assert.doesNotMatch(html, FRENCH);
});

test("merge_as_is explains why and points to the manual merge, with no button: Kairen never merges", () => {
  const html = render({ plan: { action: "merge_as_is", instructions: undefined, rationale: "The finding contradicts the spec." }, mergeNote: "You can also merge PR #543 on GitHub yourself: Kairen then counts the mission as merged." });
  assert.match(html, /The finding contradicts the spec\./);
  assert.match(html, /Kairen never merges/);
  assert.match(html, /merge PR #543 on GitHub yourself/);
  assert.doesNotMatch(html, APPLY);
  assert.doesNotMatch(html, FRENCH);
});

test("cancel has its button", () => {
  const html = render({ plan: { action: "cancel", instructions: undefined } });
  assert.match(html, APPLY);
  assert.match(html, /Cancel the mission/);
});

test("follow_up_mission has no Apply: a confirmed button prepares the draft, then the card points to it for the owner to create", () => {
  const followUp = { action: "follow_up_mission" as const, instructions: "Move the fitting to its own mission" };
  const draft = async () => ({});
  const view: UnblockPlanView = { explorationNumber: 4, messageId: "m1", plan: { ...PLAN, ...followUp } };
  const html = renderToStaticMarkup(<UnblockPlanCard view={view} apply={apply} draft={draft} />);
  assert.match(html, /What the follow-up mission must do/);
  assert.doesNotMatch(html, APPLY);
  assert.match(html, />Prepare the follow-up mission</);
  assert.match(html, /you review it and create it yourself/);
  assert.doesNotMatch(html, FRENCH);
  assert.ok(FOLLOW_UP_CONFIRM.includes("nothing is created"), "the button asks before drafting");
  assert.doesNotMatch(FOLLOW_UP_CONFIRM, FRENCH);

  const drafted = renderToStaticMarkup(<UnblockPlanCard view={{ ...view, drafted: true }} apply={apply} draft={draft} />);
  assert.doesNotMatch(drafted, /Prepare the follow-up mission</);
  assert.match(drafted, /create the mission with &quot;Create the mission&quot;/);
  assert.doesNotMatch(drafted, FRENCH);
});

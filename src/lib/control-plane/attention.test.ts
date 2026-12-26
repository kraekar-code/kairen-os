import assert from "node:assert/strict";
import test from "node:test";
import { ATTENTION_CATEGORIES, ATTENTION_LABEL, DEFAULT_EXPLANATION, POCKET_ATTENTION_LABEL, attentionItems, briefly, itemMobileActions, mobileItemPath } from "./attention";
import type { MergeStep } from "./domain/merge-planner";
import type { Decision, DecisionKind } from "./domain/types";
import { at, makeMission } from "./testing";

function decision(kind: DecisionKind, overrides: Partial<Decision> = {}): Decision {
  return {
    id: `decision-${kind}`,
    projectId: "project-1",
    kind,
    question: `Question about ${kind}?`,
    options: [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ],
    allowFreeText: false,
    status: "open",
    createdAt: at(0),
    ...overrides,
  };
}

function step(missionNumber: number, position: number, overrides: Partial<MergeStep> = {}): MergeStep {
  return {
    position,
    kind: "merge",
    missionId: `mission-${missionNumber}`,
    missionNumber,
    title: `Mission ${missionNumber}`,
    prNumber: 100 + missionNumber,
    prUrl: `https://github.com/acme/snapnotes/pull/${100 + missionNumber}`,
    simulated: false,
    reasons: [],
    after: [],
    ...overrides,
  };
}

test("nothing waits for the human on a quiet project", () => {
  assert.deepEqual(attentionItems({ slug: "snapnotes", missions: [makeMission(1, { status: "in_progress" })], openDecisions: [], mergePlan: { steps: [] } }), []);
});

test("each decision kind maps to the attention category the human reads", () => {
  const expected: Record<DecisionKind, string> = {
    split: "product_decision",
    duplicate: "product_decision",
    clarification: "clarification",
    architecture: "approval",
    correction_limit: "approval",
    agent_failure: "blocked_mission",
    stalled_development: "blocked_mission",
    pull_request_closed: "blocked_mission",
    release_approval: "release_decision",
    knowledge_update: "product_decision",
    autopilot_suspended: "approval",
    base_repair: "product_decision",
    revert_refused: "approval",
    cost_limit: "approval",
    autopilot_question: "clarification",
  };
  for (const [kind, category] of Object.entries(expected) as Array<[DecisionKind, string]>) {
    const [item] = attentionItems({ slug: "snapnotes", missions: [], openDecisions: [decision(kind)] });
    assert.equal(item.category, category, kind);
    assert.equal(item.decision?.id, `decision-${kind}`, "answerable from the item");
  }
});

test("a product decision links to its mission and keeps only a short explanation", () => {
  const mission = makeMission(5, { status: "blocked", title: "Replace the themes" });
  const context = `This request bundles two independently mergeable deliverables: a new theme and removing the theme selection. They touch different areas.\n\nDetailed analysis: ${"file-by-file notes ".repeat(40)}`;
  const [item, ...rest] = attentionItems({ slug: "snapnotes", missions: [mission], openDecisions: [decision("split", { missionId: mission.id, question: "Split Mission #5 into 2 missions?", context })] });
  assert.equal(rest.length, 0, "the blocked mission is covered by its decision, not listed twice");
  assert.equal(item.category, "product_decision");
  assert.equal(item.title, "Split Mission #5 into 2 missions?");
  assert.deepEqual(item.mission, { id: mission.id, number: 5, title: "Replace the themes" });
  assert.equal(item.href, "/projects/snapnotes/missions/5");
  assert.ok(item.explanation && item.explanation.length <= 200, "the explanation is short");
  assert.ok(!item.explanation?.includes("Detailed analysis"), "the technical analysis stays on the mission");
  assert.deepEqual(
    item.decision?.options.map((option) => option.label),
    ["Yes", "No"],
  );
});

test("a decision without context still explains itself, by its category", () => {
  for (const kind of ["split", "clarification", "architecture", "agent_failure", "release_approval"] as const) {
    for (const context of [undefined, "", "  \n "]) {
      const [item] = attentionItems({ slug: "snapnotes", missions: [], openDecisions: [decision(kind, { context })] });
      assert.equal(item.explanation, DEFAULT_EXPLANATION[item.category], `${kind} with context ${JSON.stringify(context)}`);
      assert.ok(item.explanation.length > 0 && item.explanation.length <= 200);
    }
  }
  const [withContext] = attentionItems({ slug: "snapnotes", missions: [], openDecisions: [decision("clarification", { context: "Which locale should the dates use?" })] });
  assert.equal(withContext.explanation, "Which locale should the dates use?", "the decision's own context comes first");
});

test("paused automatic merges link to the mission whose CI failure paused them", () => {
  const suspended = { reason: "CI failed on main", since: at(0), decisionId: "decision-autopilot_suspended", missionId: "mission-7", missionNumber: 7 };
  const [item] = attentionItems({ slug: "snapnotes", missions: [], openDecisions: [decision("autopilot_suspended")], autopilot: { suspended } });
  assert.equal(item.href, "/projects/snapnotes/missions/7");
  assert.equal(item.mission?.number, 7);
  const [legacy] = attentionItems({ slug: "snapnotes", missions: [], openDecisions: [decision("autopilot_suspended")], autopilot: { suspended: { ...suspended, missionId: undefined, missionNumber: undefined } } });
  assert.equal(legacy.href, "/projects/snapnotes");
});

test("a release decision opens the releases", () => {
  const [item] = attentionItems({ slug: "snapnotes", missions: [], openDecisions: [decision("release_approval", { releaseId: "release-1" })] });
  assert.equal(item.category, "release_decision");
  assert.equal(item.href, "/projects/snapnotes/releases");
  assert.equal(item.mission, undefined);
});

test("a knowledge_update decision carries its proposal, to review as a diff before applying it", () => {
  const documentationUpdate = { summary: "The knowledge now mentions the PDF export.", knowledge: { before: "- a", after: "- a\n- b" } };
  const [item] = attentionItems({
    slug: "snapnotes",
    missions: [],
    openDecisions: [decision("knowledge_update", { releaseId: "release-1", context: documentationUpdate.summary, documentationUpdate, options: [{ id: "apply", label: "Apply the update" }, { id: "dismiss", label: "Keep" }] })],
  });
  assert.equal(item.category, "product_decision");
  assert.equal(item.explanation, "The knowledge now mentions the PDF export.");
  assert.deepEqual(item.documentationUpdate, documentationUpdate);
  assert.deepEqual(item.decision?.options.map((option) => option.id), ["apply", "dismiss"]);
  // Other decisions carry none.
  const [release] = attentionItems({ slug: "snapnotes", missions: [], openDecisions: [decision("release_approval", { releaseId: "release-1", documentationUpdate })] });
  assert.equal(release.documentationUpdate, undefined);
});

test("a blocked mission without a decision asks for the human with its blocker", () => {
  const mission = makeMission(3, { status: "blocked", blocker: { kind: "failure", message: "The developer run failed twice.", since: at(10), resumeStatus: "in_progress" } });
  const [item] = attentionItems({ slug: "snapnotes", missions: [mission, makeMission(4, { status: "review" })], openDecisions: [] });
  assert.equal(item.category, "blocked_mission");
  assert.equal(item.explanation, "The developer run failed twice.");
  assert.equal(item.at, at(10));
  assert.equal(item.href, "/projects/snapnotes/missions/3");
  assert.equal(item.decision, undefined);
});

test("the merge queue's head asks for merge approval, unless the project merges on its own", () => {
  const missions = [makeMission(7, { status: "ready_to_merge" }), makeMission(8, { status: "ready_to_merge" })];
  const mergePlan = { steps: [step(7, 1), step(8, 2)] };
  const items = attentionItems({ slug: "snapnotes", missions, openDecisions: [], mergePlan });
  assert.equal(items.length, 1, "only the head is mergeable now");
  assert.equal(items[0].category, "merge_approval");
  assert.equal(items[0].title, "Merge PR #107: Mission 7");
  assert.match(items[0].explanation ?? "", /1 more pull request waits behind it/);
  assert.deepEqual(items[0].merge, { missionId: "mission-7", prNumber: 107, kind: "merge", simulated: false });
  assert.equal(items[0].href, "/projects/snapnotes/merge-queue");

  assert.deepEqual(attentionItems({ slug: "snapnotes", missions, openDecisions: [], mergePlan, mergePolicy: "auto" }), []);
});

test("decisions come first, oldest first, then blocked missions, then the merge", () => {
  const items = attentionItems({
    slug: "snapnotes",
    missions: [makeMission(2, { status: "blocked" }), makeMission(7, { status: "ready_to_merge" })],
    openDecisions: [decision("clarification", { createdAt: at(30) }), decision("architecture", { createdAt: at(5) }), decision("duplicate", { status: "resolved" })],
    mergePlan: { steps: [step(7, 1)] },
  });
  assert.deepEqual(
    items.map((item) => item.category),
    ["approval", "clarification", "blocked_mission", "merge_approval"],
  );
});

test("briefly keeps the first paragraph, cut to whole sentences or words", () => {
  assert.equal(briefly(undefined), undefined);
  assert.equal(briefly("  "), undefined);
  assert.equal(briefly("Short one.\n\nLong details."), "Short one.");
  assert.equal(briefly("First sentence here. Second sentence goes on and on.", 30), "First sentence here.");
  assert.equal(briefly("one two three four five six seven", 20), "one two three four…");
});

test("mobileItemPath is /m plus the encoded key, unique per item and stable", () => {
  const path = mobileItemPath({ key: "decision:abc" });
  assert.equal(path, "/m/decision%3Aabc");
  assert.equal(mobileItemPath({ key: "decision:abc" }), path);
  assert.notEqual(mobileItemPath({ key: "blocked:abc" }), path);
});

function actionsOf(kind: DecisionKind, overrides: Partial<Decision> = {}) {
  const [item] = attentionItems({ slug: "snapnotes", missions: [], openDecisions: [decision(kind, overrides)] });
  return itemMobileActions(item);
}

test("itemMobileActions gives decision options as buttons for the kinds answerable from a phone", () => {
  for (const kind of ["agent_failure", "cost_limit", "correction_limit", "release_approval"] as const) {
    const actions = actionsOf(kind);
    assert.deepEqual(actions.options.map((option) => option.id), ["yes", "no"], kind);
    assert.equal(actions.freeText, false, kind);
    assert.deepEqual(actions.unblock, [], kind);
    assert.equal(actions.desktopOnly, false, kind);
  }
});

test("itemMobileActions adds free text to a clarification", () => {
  assert.equal(actionsOf("clarification", { options: [] }).freeText, true);
  assert.equal(actionsOf("clarification", { options: [] }).desktopOnly, false);
});

test("itemMobileActions adds the unblock choices to a stalled developer", () => {
  const actions = actionsOf("stalled_development");
  assert.deepEqual(actions.unblock, ["hand_over", "open_pull_request"]);
  assert.equal(actions.options.length, 2);
});

test("itemMobileActions offers the merge for the queue head only", () => {
  const [item] = attentionItems({ slug: "snapnotes", missions: [makeMission(7, { status: "ready_to_merge" })], openDecisions: [], mergePlan: { steps: [step(7, 1)] } });
  const actions = itemMobileActions(item);
  assert.equal(actions.merge, true);
  assert.equal(actions.desktopOnly, false);
  assert.deepEqual(actions.options, []);
});

test("itemMobileActions leaves knowledge updates, architecture choices and blocked missions to the desktop", () => {
  for (const kind of ["knowledge_update", "architecture"] as const) {
    assert.deepEqual(actionsOf(kind), { options: [], freeText: false, unblock: [], merge: false, desktopOnly: true }, kind);
  }
  const [blocked] = attentionItems({ slug: "snapnotes", missions: [makeMission(2, { status: "blocked" })], openDecisions: [] });
  assert.equal(itemMobileActions(blocked).desktopOnly, true);
});

test("the Pocket labels cover every category in English and the desktop labels are unchanged", () => {
  assert.deepEqual(Object.keys(POCKET_ATTENTION_LABEL), [...ATTENTION_CATEGORIES]);
  for (const category of ATTENTION_CATEGORIES) assert.match(POCKET_ATTENTION_LABEL[category], /^[A-Za-z ]+$/);
  assert.deepEqual(ATTENTION_LABEL, {
    product_decision: "Product decision",
    clarification: "Clarification",
    approval: "Approval",
    blocked_mission: "Blocked mission",
    merge_approval: "Merge approval",
    release_decision: "Release decision",
  });
});

test("missions queued behind another one for a day are reported once, on the mission holding them", () => {
  const holder = makeMission(217, { id: "m217", status: "in_progress", title: "Add an unblock plan" });
  const waiting = (number: number, updatedAt: string, reason: "dependency" | "conflict" | "capacity" = "dependency") =>
    makeMission(number, { id: `m${number}`, status: "ready", updatedAt, waiting: { reason, message: "Waiting", relatedMissionIds: ["m217", "gone"] } });
  const missions = [holder, waiting(219, at(60)), waiting(218, at(0), "conflict"), waiting(220, at(60 * 30)), waiting(221, at(0), "capacity")];
  const now = at(60 * 26);
  const items = attentionItems({ slug: "snapnotes", missions, openDecisions: [], now });
  assert.equal(items.length, 1);
  const [item] = items;
  assert.equal(item.key, "queue:m217");
  assert.equal(item.category, "blocked_mission");
  assert.equal(item.title, "Mission #217 holds back #218, #219");
  assert.match(item.explanation, /^#218, #219 have waited 26 hours for it/);
  assert.equal(item.at, at(0));
  assert.equal(item.href, "/projects/snapnotes/missions/217");
  // Without a clock, nothing is reported: the callers that pass none keep their items.
  assert.deepEqual(attentionItems({ slug: "snapnotes", missions, openDecisions: [] }), []);
});

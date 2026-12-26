import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { buildAttentionCard, type AttentionSource } from "./attention-card";
import type { Decision, DecisionKind, Project } from "./domain/types";
import { at, makeMission, makeProject } from "./testing";

// These tests expect a release's documentation changes as a knowledge_update
// decision, which only exists with "auto-apply-doc-updates" off: pin it, so
// the flag's own file (switched on by a release) does not decide.
process.env.FEATURE_FLAG_AUTO_APPLY_DOC_UPDATES = "false";

const NOW = at(60);

// These tests cover the manual flow; "auto-apply-doc-updates" (Mission #436) is on in production.
const AUTO_APPLY_FLAG = "FEATURE_FLAG_AUTO_APPLY_DOC_UPDATES";
let previousAutoApply: string | undefined;
before(() => {
  previousAutoApply = process.env[AUTO_APPLY_FLAG];
  process.env[AUTO_APPLY_FLAG] = "false";
});
after(() => {
  if (previousAutoApply === undefined) delete process.env[AUTO_APPLY_FLAG];
  else process.env[AUTO_APPLY_FLAG] = previousAutoApply;
});

function decision(kind: DecisionKind, overrides: Partial<Decision> = {}): Decision {
  return {
    id: `decision-${kind}`,
    projectId: "project-1",
    missionId: "mission-1",
    kind,
    question: `Question about ${kind}?`,
    context: `Context of ${kind}.`,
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

function source(openDecisions: Decision[], project: Project = makeProject()): AttentionSource {
  return { project, missions: [makeMission(1, { projectId: project.id, status: "in_progress" })], openDecisions, mergePlan: { steps: [], held: [], upcoming: [] } };
}

test("a valid key gives the card of the item, with the stored decision's id and options", () => {
  const stored = decision("split", { options: [{ id: "split", label: "Split it" }, { id: "keep", label: "Keep it whole" }] });
  const result = buildAttentionCard(source([stored]), "decision:decision-split", NOW);
  assert.deepEqual(result, {
    found: true,
    card: {
      key: "decision:decision-split",
      category: "product_decision",
      missionNumber: 1,
      title: "Question about split?",
      explanation: "Context of split.",
      decision: { id: "decision-split", kind: "split", options: stored.options },
      merge: null,
      kind: "mobile",
      href: "/projects/snapnotes/missions/1",
    },
  });
});

test("an item without a decision has no decision on its card", () => {
  const blocked = { ...source([]), missions: [makeMission(2, { status: "blocked" })] };
  const result = buildAttentionCard(blocked, "blocked:mission-2", NOW);
  assert.ok(result.found);
  assert.equal(result.card.decision, null);
  assert.equal(result.card.missionNumber, 2);
});

test("knowledge_update and architecture items are desktop-only, with the link to their desktop page, as itemMobileActions says", () => {
  for (const kind of ["knowledge_update", "architecture"] as const) {
    const result = buildAttentionCard(source([decision(kind)]), `decision:decision-${kind}`, NOW);
    assert.ok(result.found, kind);
    assert.equal(result.card.kind, "desktop_only", kind);
    assert.equal(result.card.href, "/projects/snapnotes/missions/1", kind);
    assert.equal(result.card.decision?.id, `decision-${kind}`, kind);
  }
  // A clarification is answered where it is shown.
  const clarification = buildAttentionCard(source([decision("clarification")]), "decision:decision-clarification", NOW);
  assert.ok(clarification.found);
  assert.equal(clarification.card.kind, "mobile");
});

test("an unknown key, an answered decision or a key of another project is not found", () => {
  const mine = source([decision("split")]);
  assert.deepEqual(buildAttentionCard(mine, "decision:nope", NOW), { found: false });
  assert.deepEqual(buildAttentionCard(mine, "", NOW), { found: false });
  assert.deepEqual(buildAttentionCard(source([decision("split", { status: "resolved" })]), "decision:decision-split", NOW), { found: false });

  const theirs = source([decision("duplicate", { id: "their-decision", projectId: "project-2" })], makeProject({ id: "project-2", slug: "other" }));
  assert.equal(buildAttentionCard(theirs, "decision:their-decision", NOW).found, true);
  assert.deepEqual(buildAttentionCard(mine, "decision:their-decision", NOW), { found: false });
});

test("a decision or a mission of another project handed in with this project's view gives no card", () => {
  const foreignDecision = decision("split", { id: "their-decision", projectId: "project-2" });
  const foreignMission = makeMission(7, { id: "their-mission", projectId: "project-2", status: "blocked" });
  const mixed = { ...source([decision("duplicate"), foreignDecision]), missions: [makeMission(1, { status: "in_progress" }), foreignMission] };
  assert.deepEqual(buildAttentionCard(mixed, "decision:their-decision", NOW), { found: false });
  assert.deepEqual(buildAttentionCard(mixed, "blocked:their-mission", NOW), { found: false });
  // The project's own decision still gives its card.
  assert.equal(buildAttentionCard(mixed, "decision:decision-duplicate", NOW).found, true);
});

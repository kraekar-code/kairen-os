import assert from "node:assert/strict";
import test from "node:test";
import { DOCUMENTATION_REVIEW_PROMPT_CHARS } from "./agents/language-model";
import { buildFrictionDigest, FRICTION_DIGEST_MAX_CHARS, FRICTION_TOP_N, type FrictionDigestInput } from "./friction-digest";

const now = new Date("2026-06-30T12:00:00.000Z");
const daysAgo = (days: number): string => new Date(now.getTime() - days * 86_400_000).toISOString();

function base(overrides: Partial<FrictionDigestInput> = {}): FrictionDigestInput {
  return { projects: [{ id: "p1", name: "Snapnotes" }], missions: [], decisions: [], explorations: [], ideas: [], agentRuns: [], usageEvents: [], now, ...overrides };
}

const mission = (number: number, overrides: Record<string, unknown> = {}) => ({
  id: `m${number}`, projectId: "p1", number, title: `Mission ${number}`, corrections: 0, request: `Request ${number}`, updatedAt: daysAgo(1), ...overrides,
});
const event = (id: string, action: string, outcome: FrictionDigestInput["usageEvents"][number]["outcome"], overrides: Record<string, unknown> = {}) => ({
  id, projectId: "p1", action, outcome, durationMs: 100, createdAt: daysAgo(1), ...overrides,
});

test("reports every signal from fixtures", () => {
  const digest = buildFrictionDigest(
    base({
      missions: [mission(1, { corrections: 3 }), mission(2, { corrections: 1 }), mission(3, { track: "pair", request: "Edited request" })],
      decisions: [
        { id: "d1", projectId: "p1", missionId: "m1", kind: "clarification", status: "open", createdAt: daysAgo(10) },
        { id: "d2", projectId: "p1", kind: "clarification", status: "open", createdAt: daysAgo(5) },
        { id: "d3", projectId: "p1", kind: "split", status: "open", createdAt: daysAgo(1) },
        { id: "d4", projectId: "p1", kind: "split", status: "resolved", createdAt: daysAgo(9) },
        { id: "d5", projectId: "p1", missionId: "m1", kind: "agent_failure", status: "resolved", createdAt: daysAgo(4) },
        { id: "d6", projectId: "p1", missionId: "m1", kind: "agent_failure", status: "resolved", createdAt: daysAgo(3) },
      ],
      explorations: [
        { id: "e1", projectId: "p1", number: 1, title: "Dropped", status: "archived", updatedAt: daysAgo(2) },
        { id: "e2", projectId: "p1", number: 2, title: "Broke", status: "open", failure: "x", updatedAt: daysAgo(2) },
        { id: "e3", projectId: "p1", number: 3, title: "Converted", status: "converted", mission: { id: "m3", number: 3 }, originalDraft: { request: "Request 3", recommendedMode: "autopilot" }, updatedAt: daysAgo(2) },
      ],
      ideas: [
        { id: "i1", projectId: "p1", title: "Old idea", status: "saved", createdAt: daysAgo(25), updatedAt: daysAgo(25) },
        { id: "i2", projectId: "p1", title: "Fresh idea", status: "saved", createdAt: daysAgo(2), updatedAt: daysAgo(2) },
      ],
      agentRuns: [
        { id: "r1", projectId: "p1", role: "developer", status: "failed", startedAt: daysAgo(1) },
        { id: "r2", projectId: "p1", role: "developer", status: "failed", startedAt: daysAgo(2) },
      ],
      usageEvents: [
        event("u1", "updateProject", { status: "error", kind: "revision_conflict" }),
        event("u2", "updateProject", { status: "error", kind: "revision_conflict" }),
        event("u3", "createMission", { status: "error", kind: "validation", field: "title" }),
        event("u4", "createMission", { status: "error", kind: "validation", field: "title" }),
        event("u5", "createMission", { status: "error", kind: "validation", field: "request" }),
        event("u6", "syncProject", { status: "ok" }, { durationMs: 5000 }),
        event("u7", "syncProject", { status: "ok" }, { durationMs: 7000 }),
        event("u8", "syncProject", { status: "ok" }, { durationMs: 3000 }),
        event("u9", "deployProject", { status: "error", kind: "other" }),
        event("u10", "deployProject", { status: "error", kind: "other" }),
        event("u11", "deployProject", { status: "error", kind: "other" }),
      ],
    }),
  );
  assert.equal(digest.empty, false);
  assert.deepEqual(digest.sentBackMissions.map((m) => [m.number, m.sendBacks]), [[1, 3]]);
  assert.deepEqual(digest.longOpenDecisions, [{ kind: "clarification", count: 2, oldestDays: 10 }]);
  assert.deepEqual(digest.explorationsAbandoned.map((e) => [e.number, e.reason]), [[2, "failed"], [1, "archived"]]);
  assert.deepEqual(digest.dormantIdeas.map((i) => i.title), ["Old idea"]);
  assert.deepEqual(digest.contradictedModes, [{ project: "Snapnotes", explorationNumber: 3, recommended: "autopilot", actual: "pair" }]);
  assert.deepEqual(digest.draftGaps, { converted: 1, edited: 1 });
  assert.deepEqual(digest.agentFailures, [{ project: "Snapnotes", missionNumber: 1, count: 2 }]);
  assert.deepEqual(digest.failedRunsByRole, [{ role: "developer", count: 2 }]);
  assert.deepEqual(digest.revisionConflicts, [{ action: "updateProject", count: 2 }]);
  assert.deepEqual(digest.failingActions, [
    { action: "deployProject", count: 3 },
    { action: "createMission", field: "title", count: 2 },
    { action: "updateProject", count: 2 },
  ]);
  assert.deepEqual(digest.slowActions, [{ action: "syncProject", calls: 3, averageMs: 5000, maxMs: 7000 }]);
  assert.match(digest.text, /Mission 1|#1 "Mission 1": 3 send-backs/);
  assert.match(digest.text, /clarification: 2 open/);
});

test("excludes data older than 30 days and data of deleted projects", () => {
  const digest = buildFrictionDigest(
    base({
      missions: [mission(1, { corrections: 4, updatedAt: daysAgo(31) }), mission(2, { corrections: 4, projectId: "gone" })],
      decisions: [{ id: "d1", projectId: "gone", kind: "split", status: "open", createdAt: daysAgo(10) }],
      usageEvents: [
        event("u1", "a", { status: "error", kind: "revision_conflict" }, { createdAt: daysAgo(40) }),
        event("u2", "a", { status: "error", kind: "revision_conflict" }, { projectId: "gone" }),
        event("u3", "a", { status: "error", kind: "revision_conflict" }, { projectId: "gone" }),
      ],
    }),
  );
  assert.equal(digest.empty, true);
});

test("keeps at most the top entries per category and caps the text", () => {
  const missions = Array.from({ length: 40 }, (_, i) => mission(i + 1, { corrections: 2 + i, title: "T".repeat(500) }));
  const digest = buildFrictionDigest(base({ missions }));
  assert.equal(digest.sentBackMissions.length, FRICTION_TOP_N);
  assert.equal(digest.sentBackMissions[0].number, 40);
  assert.ok(digest.text.length <= FRICTION_DIGEST_MAX_CHARS);
  assert.ok(FRICTION_DIGEST_MAX_CHARS < DOCUMENTATION_REVIEW_PROMPT_CHARS);
});

test("is empty and flagged when nothing qualifies", () => {
  const digest = buildFrictionDigest(base({ missions: [mission(1, { corrections: 1 })] }));
  assert.equal(digest.empty, true);
  assert.equal(digest.text, "");
});

test("is pure: same inputs and now give the same digest", () => {
  const input = base({ missions: [mission(1, { corrections: 2 })], usageEvents: [event("u1", "a", { status: "ok" })] });
  const snapshot = JSON.stringify(input);
  assert.deepEqual(buildFrictionDigest(input), buildFrictionDigest(input));
  assert.equal(JSON.stringify(input), snapshot);
});

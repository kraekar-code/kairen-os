import assert from "node:assert/strict";
import test from "node:test";
import { describeAgents } from "./agents/catalog";
import type { ProjectState } from "./control-center";
import type { Decision } from "./domain/types";
import { makeMission as baseMission, makeProject, makePullRequest } from "./testing";
import {
  agentWorkload,
  explorationFunnel,
  filterWorkflowItems,
  INACTIVE_AFTER_HOURS,
  recentActivity,
  workflowHealth,
  workflowItems,
  workflowMetrics,
  workflowsView,
  type WorkflowExploration,
  type WorkflowInput,
  type WorkflowItem,
} from "./workflows";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-09-30T12:00:00.000Z");
const ago = (hours: number) => new Date(NOW - hours * HOUR).toISOString();

/** A mission updated an hour ago, so that nothing is inactive unless a test says so. */
const makeMission = (number: number, overrides: Parameters<typeof baseMission>[1] = {}) => baseMission(number, { updatedAt: ago(1), ...overrides });

const agents = describeAgents({ models: [], githubAccess: "token" });
const snapnotes: ProjectState = { project: makeProject(), missions: [], agents, work: [] };
const flip: ProjectState = { project: makeProject({ id: "project-2", slug: "flip", name: "FilmLab" }), missions: [], agents, work: [] };

function exploration(number: number, overrides: Partial<WorkflowExploration> = {}): WorkflowExploration {
  return { id: `exploration-${number}`, projectId: "project-1", number, title: `Exploration ${number}`, status: "open", updatedAt: ago(1), messages: [{ author: "human", content: "?" }], ...overrides };
}

function build(missions: ProjectState["missions"], explorations: WorkflowExploration[] = [], extra: Partial<WorkflowInput> = {}) {
  return workflowItems({ projects: [{ ...snapnotes, missions }], explorations, now: NOW, ...extra });
}

function one(items: WorkflowItem[], key: string): WorkflowItem {
  const item = items.find((entry) => entry.key === key);
  assert.ok(item, key);
  return item;
}

test("every active mission and open exploration is one item with a stage; finished and closed work is left out", () => {
  const missions = [
    makeMission(1, { status: "inbox", updatedAt: ago(1) }),
    makeMission(2, { status: "in_progress", updatedAt: ago(1) }),
    makeMission(3, { status: "testing", updatedAt: ago(1) }),
    makeMission(4, { status: "review", updatedAt: ago(1) }),
    makeMission(5, { status: "ready_to_merge", updatedAt: ago(1) }),
    makeMission(6, { status: "merged" }),
    makeMission(7, { status: "released" }),
    makeMission(8, { status: "cancelled" }),
    makeMission(9, { status: "blocked", updatedAt: ago(1), blocker: { kind: "failure", message: "Agent failed", since: ago(2), resumeStatus: "in_review" as never } }),
  ];
  const items = build(missions, [exploration(1), exploration(2, { messages: [{ author: "explorer", content: "x" }], hasDraft: true }), exploration(3, { status: "converted" }), exploration(4, { status: "archived" })]);
  assert.equal(items.length, 7);
  assert.deepEqual(
    Object.fromEntries(items.map((item) => [item.key, item.stage])),
    {
      "mission:mission-1": "in_progress",
      "mission:mission-2": "in_progress",
      "mission:mission-3": "in_review",
      "mission:mission-4": "in_review",
      "mission:mission-5": "ready_to_merge",
      "exploration:exploration-1": "exploration",
      "exploration:exploration-2": "ready_for_mission",
    },
  );
  assert.ok(items.every((item) => !item.blocked));
});

test("a blocked mission keeps the stage it resumes in and carries the blocked flag", () => {
  const items = build([makeMission(1, { status: "blocked", updatedAt: ago(1), blocker: { kind: "decision", message: "Pick a design", since: ago(3), resumeStatus: "review" } })]);
  assert.equal(items[0].stage, "in_review");
  assert.equal(items[0].blocked, true);
  assert.equal(items[0].status, "blocked");
  assert.deepEqual(items[0].attention, { reason: "blocked", message: "Pick a design", cta: { label: "Unblock", href: "/projects/snapnotes/missions/1" } });
});

test("a ready-to-convert exploration says 'Turn into mission' and points to the exploration", () => {
  const items = build([], [exploration(2, { messages: [{ author: "explorer", content: "x" }], hasDraft: true })]);
  assert.equal(items[0].status, "ready_to_convert");
  assert.equal(items[0].attention?.reason, "ready_to_convert");
  assert.deepEqual(items[0].attention?.cta, { label: "Turn into mission", href: "/projects/snapnotes/explore/2" });
});

test("an exploration waiting for the owner, deciding on an analysis or failed each has its own reason and CTA", () => {
  const items = build(
    [],
    [
      exploration(1, { messages: [{ author: "explorer", content: "x" }] }),
      exploration(2, { messages: [{ author: "explorer", content: "x", proposal: {} }] }),
      exploration(3, { messages: [{ author: "human", content: "?" }], failure: "boom", activity: "failed" }),
      exploration(4, { messages: [{ author: "human", content: "?" }], activity: "answering" }),
    ],
  );
  assert.deepEqual([one(items, "exploration:exploration-1").attention?.reason, one(items, "exploration:exploration-1").attention?.cta.label], ["waiting_input", "Reply"]);
  assert.deepEqual([one(items, "exploration:exploration-2").status, one(items, "exploration:exploration-2").attention?.cta.label], ["needs_decision", "Review proposal"]);
  assert.deepEqual([one(items, "exploration:exploration-3").attention?.reason, one(items, "exploration:exploration-3").attention?.cta.label], ["exploration_failed", "Open exploration"]);
  assert.equal(one(items, "exploration:exploration-4").attention, undefined);
  assert.equal(one(items, "exploration:exploration-4").status, "exploring");
});

test("a mission whose pull request is in review says 'Review PR'; an Autopilot one waits for nobody", () => {
  const pullRequest = makePullRequest(7);
  const items = build([makeMission(1, { status: "review", pullRequest }), makeMission(2, { status: "review", pullRequest: makePullRequest(8), track: "autopilot" })]);
  assert.deepEqual(one(items, "mission:mission-1").attention, { reason: "pr_review", message: "PR #7 is in review and waits for you.", cta: { label: "Review PR", href: "/projects/snapnotes/missions/1" } });
  assert.equal(one(items, "mission:mission-2").attention, undefined);
});

test("a failing CI beats a review and says 'Fix CI'", () => {
  const items = build([makeMission(1, { status: "testing", pullRequest: makePullRequest(7, { checks: "failing" }) })]);
  assert.equal(items[0].attention?.reason, "ci_failed");
  assert.equal(items[0].attention?.cta.label, "Fix CI");
  assert.match(items[0].attention!.message, /PR #7/);
});

test("a mission with an open decision asks the owner to answer it", () => {
  const decision = { id: "d1", missionId: "mission-1", status: "open" } as Decision;
  const items = build([makeMission(1, { status: "in_progress" }), makeMission(2, { status: "in_progress" })], [], { openDecisions: [decision, { ...decision, id: "d2", missionId: "mission-2", status: "resolved" } as Decision] });
  assert.equal(one(items, "mission:mission-1").attention?.reason, "decision");
  assert.equal(one(items, "mission:mission-2").attention, undefined);
});

test("a ready-to-merge mission waits for the owner's approval in the merge queue, unless Kairen merges it", () => {
  const manual = build([makeMission(1, { status: "ready_to_merge" })]);
  assert.deepEqual(manual[0].attention?.cta, { label: "Approve merge", href: "/projects/snapnotes/merge-queue" });
  const auto = workflowItems({ projects: [{ ...snapnotes, project: makeProject({ settings: { mergePolicy: "auto", maxParallelDevelopment: 2, maxCorrectionRounds: 3 } }), missions: [makeMission(1, { status: "ready_to_merge" })] }], explorations: [], now: NOW });
  assert.equal(auto[0].attention, undefined);
});

test("work untouched for too long is flagged inactive, unless an agent is on it", () => {
  const stale = ago(INACTIVE_AFTER_HOURS + 1);
  const items = build(
    [makeMission(1, { status: "in_progress", updatedAt: stale }), makeMission(2, { status: "in_progress", updatedAt: stale, activeRun: { runId: "r", role: "developer", startedAt: stale } }), makeMission(3, { status: "in_progress", updatedAt: ago(2) })],
    [exploration(1, { updatedAt: stale, messages: [{ author: "human", content: "?" }] })],
  );
  assert.equal(one(items, "mission:mission-1").attention?.reason, "inactive");
  assert.equal(one(items, "mission:mission-2").attention, undefined);
  assert.equal(one(items, "mission:mission-3").attention, undefined);
  assert.equal(one(items, "exploration:exploration-1").attention?.reason, "inactive");
});

test("the default sort puts attention first, then blocked, then the most recent update", () => {
  const items = build(
    [
      makeMission(1, { status: "in_progress", updatedAt: ago(1) }),
      makeMission(2, { status: "in_progress", updatedAt: ago(5) }),
      makeMission(3, { status: "blocked", updatedAt: ago(9), blocker: { kind: "failure", message: "x", since: ago(9), resumeStatus: "in_progress" } }),
    ],
    [exploration(1, { updatedAt: ago(20), messages: [{ author: "explorer", content: "x" }], hasDraft: true })],
  );
  // The blocked mission is itself an attention item: among those, blocked ones lead.
  assert.deepEqual(items.map((item) => item.key), ["mission:mission-3", "exploration:exploration-1", "mission:mission-1", "mission:mission-2"]);
});

test("filters by type, project, status, agent, priority, search and only-attention return the expected subsets", () => {
  const input: WorkflowInput = {
    projects: [
      { ...snapnotes, missions: [makeMission(1, { title: "Mobile header", status: "in_progress", priority: "high", updatedAt: ago(1) }), makeMission(2, { title: "Token contrast", status: "testing", updatedAt: ago(1), pullRequest: makePullRequest(3) })] },
      { ...flip, missions: [makeMission(1, { id: "m-flip-1", projectId: "project-2", title: "Design system", status: "in_progress", priority: "urgent", updatedAt: ago(1) })] },
    ],
    explorations: [exploration(1, { title: "Routing model", messages: [{ author: "explorer", content: "x" }], hasDraft: true })],
    now: NOW,
  };
  const items = workflowItems(input);
  const keys = (filters: Parameters<typeof filterWorkflowItems>[1]) => filterWorkflowItems(items, filters).map((item) => item.key).sort();
  assert.equal(items.length, 4);
  assert.deepEqual(keys({}), items.map((item) => item.key).sort());
  assert.deepEqual(keys({ type: "exploration" }), ["exploration:exploration-1"]);
  assert.equal(keys({ type: "mission" }).length, 3);
  assert.deepEqual(keys({ project: "flip" }), ["mission:m-flip-1"]);
  assert.deepEqual(keys({ status: "in_review" }), ["mission:mission-2"]);
  assert.deepEqual(keys({ agent: "Explorer" }), ["exploration:exploration-1"]);
  assert.deepEqual(keys({ priority: "urgent" }), ["mission:m-flip-1"]);
  assert.deepEqual(keys({ priority: "high" }), ["mission:mission-1"]);
  assert.deepEqual(keys({ search: "  CONTRAST " }), ["mission:mission-2"]);
  assert.deepEqual(keys({ search: "filmlab" }), ["mission:m-flip-1"]);
  assert.deepEqual(keys({ onlyAttention: true }), ["exploration:exploration-1", "mission:mission-2"]);
  assert.deepEqual(keys({ onlyAttention: true, type: "mission" }), ["mission:mission-2"]);
  assert.deepEqual(keys({ project: "snapnotes", type: "exploration", priority: "high" }), []);
});

test("metrics count the items, the projects, attention, types, ready to convert and blocked", () => {
  const items = build(
    [makeMission(1, { status: "in_progress" }), makeMission(2, { status: "blocked", blocker: { kind: "failure", message: "x", since: ago(1), resumeStatus: "in_progress" } })],
    [exploration(1, { hasDraft: true, messages: [{ author: "explorer", content: "x" }] }), exploration(2)],
  );
  assert.deepEqual(workflowMetrics(items), { total: 4, projects: 1, attention: 2, missions: 2, explorations: 2, readyToConvert: 1, blocked: 1 });
});

test("the health distribution counts each item once, with percentages and a status from the blocked share", () => {
  const blocked = (n: number) => makeMission(n, { status: "blocked", blocker: { kind: "failure", message: "x", since: ago(1), resumeStatus: "in_progress" } });
  const items = build([makeMission(1, { status: "in_progress" }), makeMission(2, { status: "review" }), makeMission(3, { status: "ready_to_merge" }), makeMission(4, { status: "in_progress" })], [exploration(1), exploration(2, { hasDraft: true })]);
  const health = workflowHealth(items);
  assert.deepEqual(health.distribution.map((entry) => [entry.bucket, entry.count, entry.percent]), [
    ["exploring", 1, 17],
    ["ready_for_mission", 1, 17],
    ["in_progress", 2, 33],
    ["in_review", 1, 17],
    ["ready_to_merge", 1, 17],
    ["blocked", 0, 0],
  ]);
  assert.equal(health.status, "healthy");
  assert.equal(workflowHealth(build([makeMission(1, { status: "in_progress" }), makeMission(2, { status: "in_progress" }), makeMission(3, { status: "in_progress" }), blocked(4)])).status, "at_risk");
  assert.equal(workflowHealth(build([makeMission(1, { status: "in_progress" }), blocked(2)])).status, "critical");
  assert.equal(workflowHealth([]).status, "healthy");
});

test("the funnel counts exploring, ready for decision, ready to convert and recently converted explorations", () => {
  const funnel = explorationFunnel(
    [
      exploration(1),
      exploration(2, { messages: [{ author: "explorer", content: "x" }] }),
      exploration(3, { messages: [{ author: "explorer", content: "x", proposal: {} }] }),
      exploration(4, { hasDraft: true }),
      exploration(5, { status: "converted", updatedAt: ago(24 * 5) }),
      exploration(6, { status: "converted", updatedAt: ago(24 * 60) }),
      exploration(7, { status: "archived" }),
    ],
    NOW,
  );
  assert.deepEqual(funnel, { exploring: 2, readyForDecision: 1, readyToConvert: 1, convertedRecently: 1, windowDays: 30 });
  assert.equal(explorationFunnel([exploration(5, { status: "converted", updatedAt: ago(24 * 5) })], NOW, 3).convertedRecently, 0);
});

test("the workload counts each agent's items and attention, busiest first", () => {
  const items = build(
    [makeMission(1, { status: "in_progress" }), makeMission(2, { status: "in_progress" }), makeMission(3, { status: "review", pullRequest: makePullRequest(1) })],
    [exploration(1, { hasDraft: true })],
  );
  assert.deepEqual(agentWorkload(items), [
    { agent: "Claude Code", items: 2, attention: 0, percent: 50 },
    { agent: "Explorer", items: 1, attention: 1, percent: 25 },
    { agent: "Simulation", items: 1, attention: 1, percent: 25 },
  ]);
});

test("recent activity lists the latest updates first, up to the limit", () => {
  const items = build([makeMission(1, { status: "in_progress", updatedAt: ago(5) }), makeMission(2, { status: "in_progress", updatedAt: ago(1) })], [exploration(1, { updatedAt: ago(3), hasDraft: true })]);
  const activity = recentActivity(items, 2);
  assert.deepEqual(activity.map((entry) => entry.key), ["mission:mission-2", "exploration:exploration-1"]);
  assert.equal(activity[1].href, "/projects/snapnotes/explore/1");
  assert.match(activity[1].text, /^Exploration #1 .*: Exploration 1$/);
});

test("workflowsView assembles items and figures across projects", () => {
  const view = workflowsView({
    projects: [{ ...snapnotes, missions: [makeMission(1, { status: "in_progress" })] }, { ...flip, missions: [makeMission(1, { id: "m2", projectId: "project-2", status: "ready_to_merge" })] }],
    explorations: [exploration(1, { projectId: "project-2" })],
    now: NOW,
  });
  assert.equal(view.items.length, 3);
  assert.equal(view.metrics.projects, 2);
  assert.equal(view.funnel.exploring, 1);
  assert.equal(view.items.find((item) => item.key === "exploration:exploration-1")?.projectSlug, "flip");
});

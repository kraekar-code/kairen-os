import assert from "node:assert/strict";
import test from "node:test";
import type { AttentionCategory, AttentionItem } from "./attention";
import {
  aiTeamNow,
  briefing,
  designSystemExplanation,
  MAX_RECOMMENDATIONS,
  recommendationHref,
  uncoveredRecommendations,
  nextOutcome,
  statusLine,
  recommendations,
  type CommandCenterInput,
} from "./command-center";
import type { AIUsageRecord } from "./ai-usage";
import type { Release } from "./domain/types";
import type { RunnerProgress } from "./runner-progress";
import { EMPTY_USAGE } from "./usage";
import { makeMission, makePullRequest } from "./testing";

const NOW = Date.parse("2026-09-30T12:00:00.000Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

function item(category: AttentionCategory, key: string = category): AttentionItem {
  return { key, category, title: `Do ${key}`, explanation: `Because ${key}`, at: ago(1), href: "/projects/kairen" };
}

function release(missionIds: string[], overrides: Partial<Release> = {}): Release {
  return { id: "release-1", projectId: "project-1", version: "v0.16", status: "planned", missionIds, createdAt: ago(10), revision: 1, ...overrides };
}

function record(missionId: string, tokens: number, days: number, overrides: Partial<AIUsageRecord> = {}): AIUsageRecord {
  return {
    projectId: "project-1",
    missionId,
    role: "developer",
    agentId: "claude-code",
    modelLabel: "Claude Sonnet 5",
    at: ago(days),
    usage: { ...EMPTY_USAGE, calls: 1, inputTokens: tokens, costUsd: tokens / 1000 },
    ...overrides,
  };
}

function input(overrides: Partial<CommandCenterInput> = {}): CommandCenterInput {
  return { missions: [], attention: [], releases: [], usage: [], now: NOW, ...overrides };
}

// ----- briefing ------------------------------------------------------------------------------

test("an empty project gets an all-clear briefing", () => {
  const result = briefing(input());
  assert.equal(result.allClear, true);
  assert.match(result.text, /No release is being prepared\./);
  assert.match(result.text, /No agent is working right now\./);
  assert.match(result.text, /No blockers or risks\./);
  assert.match(result.text, /No cost recorded this week\./);
});

test("the briefing covers progress, active agents, blockers and cost, the same way every time", () => {
  const missions = [
    makeMission(1, { status: "merged" }),
    makeMission(2, { status: "in_progress", activeRun: { runId: "r", role: "developer", startedAt: ago(0) } }),
    makeMission(3, { status: "blocked" }),
  ];
  const data = input({
    missions,
    releases: [release(missions.map((mission) => mission.id))],
    attention: [item("blocked_mission")],
    usage: [record("mission-2", 12_400, 1), record("mission-2", 10_000, 9)],
  });
  const result = briefing(data);
  assert.equal(result.allClear, false);
  assert.equal(result.progress?.percent, 33);
  assert.equal(result.blockers, 1);
  assert.equal(result.headline, "Kairen needs you to reach v0.16");
  assert.equal(result.text, "v0.16 is 33% complete, with 2 missions remaining. 1 agent is working. 1 blocker and 0 risks to look at. $12.40 spent this week (+24%).");
  assert.equal(briefing(data).text, result.text);
});

// ----- waiting on you ----------------------------------------------------------------------------

// ----- recommendations --------------------------------------------------------------------------

test("an empty project has nothing to recommend", () => {
  assert.deepEqual(recommendations(input()), []);
});

test("a validated pull request is recommended for merge", () => {
  const ready = makeMission(7, { status: "ready_to_merge", pullRequest: makePullRequest(102) });
  const notReady = makeMission(8, { status: "ready_to_merge", pullRequest: makePullRequest(103, { checks: "failing" }) });
  const result = recommendations(input({ missions: [ready, notReady] }));
  assert.deepEqual(result.map((entry) => [entry.rule, entry.title]), [["merge_validated", "Merge PR #102"]]);
});

test("a blocked mission others depend on is a blocking dependency; one nobody waits on is a halted mission", () => {
  const blocker = makeMission(1, { status: "blocked" });
  const dependent = makeMission(2, { status: "ready", dependsOn: [blocker.id] });
  const halted = makeMission(3, { status: "blocked" });
  const result = recommendations(input({ missions: [blocker, dependent, halted] }));
  assert.deepEqual(result.map((entry) => [entry.rule, entry.mission?.number]), [
    ["resolve_blocker", 1],
    ["prioritise_halted", 3],
  ]);
  assert.match(result[0].reason, /1 mission depends on it: #2/);
});

test("tokens per mission more than 25% above the previous week is recommended", () => {
  const above = recommendations(input({ usage: [record("m1", 1000, 10), record("m1", 1300, 2)] }));
  assert.deepEqual(above.map((entry) => entry.rule), ["investigate_tokens"]);
  assert.match(above[0].reason, /\+30%/);
  assert.deepEqual(recommendations(input({ usage: [record("m1", 1000, 10), record("m1", 1250, 2)] })), []);
  assert.deepEqual(recommendations(input({ usage: [record("m1", 1300, 2)] })), []);
});

test("recommendations keep the 3 highest impacts, highest first", () => {
  const missions = [
    makeMission(1, { status: "blocked", priority: "low" }),
    makeMission(2, { status: "blocked", priority: "urgent" }),
    makeMission(3, { status: "ready_to_merge", pullRequest: makePullRequest(30) }),
    makeMission(4, { status: "blocked", priority: "normal", dependsOn: [] }),
    makeMission(5, { status: "ready", dependsOn: ["mission-4"] }),
  ];
  const result = recommendations(input({ missions, usage: [record("m1", 1000, 10), record("m1", 2000, 2)] }));
  assert.equal(result.length, MAX_RECOMMENDATIONS);
  assert.deepEqual(result.map((entry) => entry.rule), ["merge_validated", "resolve_blocker", "investigate_tokens"]);
  assert.deepEqual(result.map((entry) => entry.impact), [...result.map((entry) => entry.impact)].sort((a, b) => b - a));
});

// ----- AI Team Now ------------------------------------------------------------------------------

test("with no activity the team is empty and has no next action", () => {
  assert.deepEqual(aiTeamNow(input()), { agents: [] });
});

test("the team lists running agents with their action and the next autonomous action", () => {
  const running = makeMission(104, { status: "in_progress", activeRun: { runId: "r", role: "developer", startedAt: ago(0) } });
  const waiting = makeMission(106, { status: "testing" });
  const progress: RunnerProgress = {
    missionId: running.id,
    dispatchId: "d",
    startedAt: ago(0),
    updatedAt: ago(0),
    lines: 3,
    model: "Claude Sonnet 5",
    plan: [
      { text: "Read", status: "completed" },
      { text: "Write", status: "in_progress" },
    ],
    recent: [{ id: "a", at: ago(0), kind: "edit", text: "Editing src/app/page.tsx", running: true }],
    counts: { tools: 1, commands: 0, failedCommands: 0, files: [] },
    creating: {},
  };
  const result = aiTeamNow(input({ missions: [running, waiting], progress: [progress] }));
  assert.deepEqual(result.agents.map((agent) => [agent.roleLabel, agent.model, agent.mission.number, agent.action, agent.status, agent.percent]), [["Marcus · Developer", "Claude Sonnet 5", 104, "Editing src/app/page.tsx", "running", 50]]);
  assert.equal(result.next?.text, "QA will validate #106.");
  assert.equal(result.agents[0].runningMinutes, 0);
  assert.equal(aiTeamNow(input({ missions: [running], now: NOW + 5 * 60_000 })).agents[0].runningMinutes, 5);
});

// ----- path -------------------------------------------------------------------------------------

// ----- signals ----------------------------------------------------------------------------------

// ----- recent decisions -------------------------------------------------------------------------

// ----- Mission #207: status line, folded attention, Next outcome ---------------------------------

test("the status line reads 'Nothing needs you' without items and counts them otherwise, with the briefing's figures", () => {
  const quiet = statusLine(briefing(input()), 0);
  assert.deepEqual(quiet.map((segment) => [segment.key, segment.text, segment.tone]), [
    ["attention", "Nothing needs you", "success"],
    ["agents", "No agent working", "muted"],
  ]);
  const missions = [makeMission(1, { status: "merged" }), makeMission(2, { status: "in_progress", activeRun: { runId: "r", role: "developer", startedAt: ago(0) } }), makeMission(3, { status: "review", activeRun: { runId: "s", role: "code_review", startedAt: ago(0) } }), makeMission(4, { status: "ready" })];
  const busy = statusLine(briefing(input({ missions, releases: [release(missions.map((mission) => mission.id))], usage: [record("mission-2", 38_400, 1)] })), 2);
  assert.deepEqual(busy.map((segment) => segment.text), ["2 items need you", "v0.16 is 25% complete", "2 agents working", "$38.40 spent this week"]);
  assert.equal(busy.find((segment) => segment.key === "agents")?.tone, "working");
  assert.equal(statusLine(briefing(input()), 1)[0].text, "1 item needs you");
});

test("the attention strip keeps only the recommendations no attention item covers, and leaves the attention items untouched", () => {
  const blocked = makeMission(3, { status: "blocked" });
  const ready = makeMission(7, { status: "ready_to_merge", pullRequest: makePullRequest(102) });
  const halted = makeMission(9, { status: "blocked" });
  const attention: AttentionItem[] = Object.freeze([
    Object.freeze({ ...item("blocked_mission", "blocked:3"), mission: { id: blocked.id, number: 3, title: blocked.title } }),
    Object.freeze({ ...item("merge_approval", "merge:7"), mission: { id: ready.id, number: 7, title: ready.title } }),
    Object.freeze(item("clarification", "free")),
  ]) as AttentionItem[];
  const before = JSON.stringify(attention);
  const recs = recommendations(input({ missions: [blocked, ready, halted], usage: [record("m1", 1000, 10), record("m1", 1300, 2)] }));
  assert.ok(recs.some((rec) => rec.mission?.id === ready.id), "the merge recommendation duplicates merge:7");
  const kept = uncoveredRecommendations(attention, recs);
  assert.deepEqual(kept.map((rec) => rec.key), ["tokens"]);
  assert.equal(JSON.stringify(attention), before, "the attention items are untouched");
  assert.equal(recommendationHref("kairen", kept[0]), "/costs?project=kairen");
  // A recommendation about a mission no item covers is kept, pointing at the mission.
  const uncovered = uncoveredRecommendations([], recommendations(input({ missions: [halted] })));
  assert.deepEqual(uncovered.map((rec) => [rec.title, recommendationHref("kairen", rec)]), [["Prioritise #9", "/projects/kairen/missions/9"]]);
  assert.deepEqual(uncoveredRecommendations([], []), []);

  const notice = { title: "Design system may be out of date", pullRequests: [{ number: 41, title: "Restyle" }] };
  assert.equal(designSystemExplanation(notice), "1 shipped pull request changed style files without touching the design system: #41.");
});

test("Next outcome counts the release's missions, splits the bar and lists the remaining ones with stage and role", () => {
  const missions = [
    makeMission(1, { status: "merged" }),
    makeMission(2, { status: "released" }),
    makeMission(4, { status: "review" }),
    makeMission(3, { status: "in_progress", activeRun: { runId: "r", role: "developer", startedAt: ago(0) } }),
    makeMission(5, { status: "ready" }),
    makeMission(6, { status: "cancelled" }),
  ];
  const outcome = nextOutcome(input({ missions, releases: [release(missions.map((mission) => mission.id))] }), true)!;
  assert.deepEqual([outcome.version, outcome.total, outcome.done, outcome.remaining, outcome.percent], ["v0.16", 5, 2, 3, 40]);
  assert.deepEqual([outcome.merged, outcome.active, outcome.notStarted, outcome.blocked], [2, 2, 1, 0]);
  assert.deepEqual(outcome.steps.map((step) => [step.mission.number, step.stage, step.role]), [
    [3, "In development", "Marcus · Developer"],
    [4, "In review", "Victor · Code Review"],
    [5, "Ready to start", "Marcus · Developer"],
  ]);
  assert.deepEqual([outcome.status, outcome.statusLabel, outcome.reason], ["on_track", "On track", "2 of 3 remaining missions are moving; 1 not started yet."]);
  assert.deepEqual(nextOutcome(input({ missions, releases: [release(missions.map((mission) => mission.id))] }), true), outcome, "the same data reads the same way");
});

test("Next outcome's reason follows the rules: all moving, blocked or waiting for you, done, empty, none", () => {
  const moving = [makeMission(1, { status: "merged" }), makeMission(2, { status: "review" }), makeMission(3, { status: "testing" })];
  assert.equal(nextOutcome(input({ missions: moving, releases: [release(moving.map((mission) => mission.id))] }), true)?.reason, "All 2 remaining missions are moving.");

  const stuck = [makeMission(1, { status: "blocked" }), makeMission(2, { status: "review" }), makeMission(3, { status: "ready" })];
  const attention = [{ ...item("approval", "approve:2"), mission: { id: "mission-2", number: 2, title: "t" } }];
  const needsYou = nextOutcome(input({ missions: stuck, attention, releases: [release(stuck.map((mission) => mission.id))] }), false)!;
  assert.deepEqual([needsYou.status, needsYou.statusLabel, needsYou.reason], ["needs_you", "Needs you", "#1 is blocked; #2 waits for you."]);
  assert.deepEqual(needsYou.steps.map((step) => [step.stage, step.role]), [["Blocked", "You"], ["In review", "You"], ["Ready to start", "Marcus · Developer"]]);
  assert.equal(nextOutcome(input({ missions: moving, releases: [release(moving.map((mission) => mission.id))] }), false)?.reason, "Items outside v0.16 need you; its missions are moving.");

  const shipped = [makeMission(1, { status: "merged" })];
  assert.deepEqual(nextOutcome(input({ missions: shipped, releases: [release([shipped[0].id])] }), true)?.status, "done");
  assert.equal(nextOutcome(input({ releases: [release([])] }), true)?.reason, "No mission is planned for v0.16 yet.");
  assert.equal(nextOutcome(input(), true), undefined);
  assert.equal(nextOutcome(input({ releases: [release([], { status: "released" })] }), true), undefined);
});

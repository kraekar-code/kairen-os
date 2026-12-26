import assert from "node:assert/strict";
import test from "node:test";
import { groupUsage, isMerged, roleKpis, roleKpiTrends, usageReport, veqiUsageRecords, type AIUsageRecord } from "./ai-usage";
import type { TokenUsage } from "./domain/types";
import { totalTokens } from "./usage";
import { makeMission } from "./testing";

const NOW = Date.parse("2026-09-30T12:00:00.000Z");

function usage(costUsd: number | undefined, tokens = 1000): TokenUsage {
  return { calls: 1, inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, unpricedCalls: costUsd === undefined ? 1 : 0 };
}

function record(overrides: Partial<AIUsageRecord>): AIUsageRecord {
  return { projectId: "project-1", role: "developer", agentId: "claude-code", modelLabel: "Claude Sonnet 5", at: "2026-09-29T10:00:00.000Z", usage: usage(1), ...overrides };
}

const returned = [
  { from: null, to: "in_progress" as const, at: "2026-09-28T09:00:00.000Z", reason: "started" },
  { from: "in_progress" as const, to: "review" as const, at: "2026-09-28T10:00:00.000Z", reason: "pr" },
  { from: "review" as const, to: "in_progress" as const, at: "2026-09-29T09:00:00.000Z", reason: "changes requested" },
  { from: "in_progress" as const, to: "merged" as const, at: "2026-09-29T15:00:00.000Z", reason: "merged" },
];
const clean = [
  { from: null, to: "in_progress" as const, at: "2026-09-28T09:00:00.000Z", reason: "started" },
  { from: "in_progress" as const, to: "review" as const, at: "2026-09-28T10:00:00.000Z", reason: "pr" },
  { from: "review" as const, to: "merged" as const, at: "2026-09-28T15:00:00.000Z", reason: "merged" },
];

test("a role's KPIs: cost per mission, rework share and missions merged without correction, from its own records in the period", () => {
  const missions = [makeMission(1, { status: "merged", history: returned }), makeMission(2, { status: "released", history: clean }), makeMission(3, { status: "review", history: clean.slice(0, 2) })];
  const records = [
    record({ missionId: "mission-1", round: 0, usage: usage(2) }),
    record({ missionId: "mission-1", round: 1, usage: usage(4) }),
    record({ missionId: "mission-2", round: 0, usage: usage(3) }),
    record({ missionId: "mission-3", round: 0, usage: usage(3) }),
    record({ usage: usage(100) }),
    record({ role: "qa", missionId: "mission-2", usage: usage(50) }),
    record({ missionId: "mission-2", at: "2026-08-01T00:00:00.000Z", usage: usage(70) }),
  ];
  const kpis = roleKpis(records, missions, "developer", "30d", NOW);
  assert.equal(kpis.missions, 3);
  assert.equal(kpis.averageCostPerMission, 4, "$12 over three missions, the run on no mission and older records left out");
  assert.equal(kpis.reworkShare, 4 / 12);
  assert.deepEqual(kpis.mergedWithoutCorrection, { share: 0.5, merged: 2 });
});

test("rework share falls back to tokens when no record has a price, and nothing on missions leaves it out", () => {
  const records = [record({ missionId: "mission-1", round: 0, usage: usage(undefined, 300) }), record({ missionId: "mission-1", round: 2, usage: usage(undefined, 100) })];
  const kpis = roleKpis(records, [], "developer", "30d", NOW);
  assert.equal(kpis.reworkShare, 0.25);
  assert.equal(kpis.averageCostPerMission, undefined);
  assert.equal(kpis.mergedWithoutCorrection, undefined, "no merged mission: no share");
  const idle = roleKpis([], [], "developer", "30d", NOW);
  assert.deepEqual(idle, { missions: 0 });
});

test("KPI trends: one value per bucket from that bucket's own runs, gaps where there are none, and the change versus the period before", () => {
  const records = [
    record({ at: "2026-09-24T00:00:00.000Z", missionId: "mission-1", usage: usage(2), turns: 10, permissionDenials: 1, durationMs: 60_000, status: "failed" }),
    record({ at: "2026-09-24T00:00:00.000Z", missionId: "mission-2", usage: usage(4), turns: 20, permissionDenials: 2, durationMs: 120_000, status: "succeeded" }),
    record({ at: "2026-09-26T00:00:00.000Z", missionId: "mission-1", usage: usage(6), permissionDenials: 0, status: "succeeded" }),
    record({ at: "2026-09-20T00:00:00.000Z", missionId: "mission-3", usage: usage(1), turns: 5, permissionDenials: 4, durationMs: 30_000, status: "succeeded" }),
  ];
  const trends = roleKpiTrends(records, [], "developer", "7d", NOW);
  assert.deepEqual(trends.averageCostPerMission.values, [3, null, 6, null, null, null, null], "each bucket divides its own cost by its own missions");
  assert.deepEqual(trends.averageTurnsPerRun.values, [15, null, null, null, null, null, null], "a run without turns does not count, and its bucket is a gap");
  assert.deepEqual(trends.averageRunDurationMs.values, [90_000, null, null, null, null, null, null]);
  assert.deepEqual(trends.runFailureRate.values, [0.5, null, 0, null, null, null, null]);
  assert.deepEqual(trends.permissionDenials.values, [3, 0, 0, 0, 0, 0, 0], "denials are 0 in empty buckets");
  assert.equal(trends.averageCostPerMission.previous, 1);
  assert.equal(trends.averageCostPerMission.change?.ratio, 5, "$6 against $1");
  assert.equal(trends.averageTurnsPerRun.change?.ratio, 2);
  assert.equal(trends.permissionDenials.change?.ratio, -0.25, "3 against 4");
  assert.equal(trends.runFailureRate.previous, 0);
  assert.equal(trends.runFailureRate.change, undefined, "a previous total of 0 gives no ratio");
  assert.equal(trends.mergedWithoutCorrection.change, undefined);
});

test("KPI trends without runs: gaps everywhere but the denials, which read 0, and no change", () => {
  const trends = roleKpiTrends([], [], "developer", "24h", NOW);
  assert.equal(trends.averageCostPerMission.values.length, 24);
  assert.ok(trends.averageCostPerMission.values.every((value) => value === null));
  assert.ok(trends.permissionDenials.values.every((value) => value === 0));
  assert.equal(trends.permissionDenials.previous, undefined);
  assert.ok(Object.values(trends).every((trend) => trend.change === undefined));
});

test("run duration and failure rate come only from runs that recorded their end and outcome", () => {
  const records = [
    record({ role: "qa", at: "2026-09-29T10:00:00.000Z", finishedAt: "2026-09-29T10:01:00.000Z", status: "succeeded" }),
    record({ role: "qa", at: "2026-09-29T11:00:00.000Z", finishedAt: "2026-09-29T11:03:00.000Z", status: "failed" }),
    record({ role: "qa", status: "succeeded" }),
    record({ role: "qa" }),
  ];
  const kpis = roleKpis(records, [], "qa", "30d", NOW);
  assert.equal(kpis.averageRunDurationMs, 120_000);
  assert.deepEqual(kpis.runFailureRate, { rate: 1 / 3, runs: 3 });
  const old = roleKpis([record({ role: "qa" })], [], "qa", "30d", NOW);
  assert.equal(old.averageRunDurationMs, undefined, "records stored before runs kept their end: no duration");
  assert.equal(old.runFailureRate, undefined);
});

test("Developer duration, turns and denials average or add up only over the runs that carry them", () => {
  const records = [
    record({ durationMs: 60_000, turns: 10, permissionDenials: 0 }),
    record({ durationMs: 180_000, turns: 20, permissionDenials: 3 }),
    record({}),
  ];
  const kpis = roleKpis(records, [], "developer", "30d", NOW);
  assert.equal(kpis.averageRunDurationMs, 120_000, "the run without durationMs is ignored");
  assert.equal(kpis.averageTurnsPerRun, 15);
  assert.equal(kpis.permissionDenials, 3);

  const zero = roleKpis([record({ permissionDenials: 0 }), record({})], [], "developer", "30d", NOW);
  assert.equal(zero.permissionDenials, 0, "a total of 0 is a value");
  assert.equal(zero.averageTurnsPerRun, undefined);

  const old = roleKpis([record({}), record({ turns: 5, at: "2026-08-01T00:00:00.000Z" })], [], "developer", "30d", NOW);
  assert.equal(old.averageTurnsPerRun, undefined, "runs outside the period do not count");
  assert.equal(old.permissionDenials, undefined);
  assert.equal(old.averageRunDurationMs, undefined);
});

test("other roles ignore turns and denials", () => {
  const kpis = roleKpis([record({ role: "qa", turns: 9, permissionDenials: 2 })], [], "qa", "30d", NOW);
  assert.equal(kpis.averageTurnsPerRun, undefined);
  assert.equal(kpis.permissionDenials, undefined);
});

test("Veqi's tagged model calls become records on the Assistant's seat, grouped apart from other agents", () => {
  const call = (overrides: Record<string, unknown>) => ({ agent: "veqi", projectId: "project-1", createdAt: "2026-09-29T10:00:00.000Z", model: "claude-sonnet-5", usage: usage(0.5, 2000), ...overrides });
  const records = veqiUsageRecords([call({}), call({ usage: usage(0.25, 1000) }), call({ agent: undefined }), call({ projectId: "other" }), call({ projectId: undefined })], new Set(["project-1"]));
  assert.equal(records.length, 2);
  assert.ok(records.every((entry) => entry.role === "assistant" && entry.agentId === "veqi" && entry.projectId === "project-1"));
  const groups = groupUsage([...records, record({})], (entry) => entry.role);
  const veqi = groups.find((group) => group.key === "assistant")!;
  assert.equal(veqi.usage.costUsd, 0.75);
  assert.equal(totalTokens(veqi.usage), 3000);
  assert.equal(usageReport(records, "7d", NOW).total.costUsd, 0.75);
});

test("a mission counts as merged from its status or a merge in its history", () => {
  assert.ok(isMerged(makeMission(1, { status: "ready_for_release", history: [] })));
  assert.ok(isMerged(makeMission(1, { status: "blocked", history: clean })));
  assert.ok(!isMerged(makeMission(1, { status: "review", history: clean.slice(0, 2) })));
});

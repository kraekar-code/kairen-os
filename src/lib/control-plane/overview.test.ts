import assert from "node:assert/strict";
import test from "node:test";
import { describeAgents, type AvailableAgent } from "./agents/catalog";
import { attentionItems } from "./attention";
import type { Decision, ExplorationListing, TokenUsage } from "./domain/types";
import { IN_MOTION_LIMIT, inMotion, missionsInFlight, openExplorations, pendingFlagRows, projectChanges, type InMotionInput, type ProjectChangesInput } from "./overview";
import type { RunnerProgress } from "./runner-progress";
import { at, makeMission, makeProject } from "./testing";

function usage(costUsd: number | undefined, tokens: number, calls = 1): TokenUsage {
  return { calls, inputTokens: tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, unpricedCalls: costUsd === undefined ? calls : 0, ...(costUsd === undefined ? {} : { costUsd }) };
}

function decision(missionId: string, question: string): Decision {
  return { id: `decision-${missionId}`, projectId: "project-1", missionId, kind: "split", question, options: [], allowFreeText: false, status: "open", createdAt: at(0) };
}

const agents: AvailableAgent[] = describeAgents({ models: [], githubAccess: "token" });

// ----- open explorations (Mission #39) -----------------------------------------------------

function listing(number: number, overrides: Partial<ExplorationListing> = {}): ExplorationListing {
  return {
    id: `e${number}`,
    number,
    title: `Exploration ${number}`,
    status: "open",
    updatedAt: at(number),
    messages: [
      { author: "human", content: "Could we?" },
      { author: "explorer", content: "Yes." },
    ],
    ...overrides,
  };
}

test("open explorations leave out the archived and those that became a mission, most recently active first", () => {
  const rows = openExplorations([
    listing(1, { updatedAt: at(9) }),
    listing(2, { status: "archived" }),
    listing(3, { status: "converted", mission: { id: "m1", number: 12 } }),
    listing(4, { mission: { id: "m2", number: 13 } }),
    listing(5, { title: "", messages: [{ author: "human", content: "How would a Slack integration work?" }, { author: "human", content: "And Teams?" }] }),
  ]);
  assert.deepEqual(
    rows.map((row) => [row.number, row.title, row.questions]),
    [
      [1, "Exploration 1", 1],
      [5, "How would a Slack integration work?", 2],
    ],
  );
  assert.equal(rows[0].explorationId, "e1");
});

test("an exploration archived or converted drops out of the open ones, and none is an empty list", () => {
  const explorations = [listing(1), listing(2)];
  assert.equal(openExplorations(explorations).length, 2);
  assert.equal(openExplorations([{ ...explorations[0], status: "archived" }, explorations[1]]).length, 1);
  assert.equal(openExplorations([{ ...explorations[0], status: "converted" }, { ...explorations[1], status: "archived" }]).length, 0);
  assert.deepEqual(openExplorations([]), []);
  assert.equal(openExplorations([listing(3, { title: "", messages: [{ author: "human", content: "" }] })])[0].title, "Question with images");
});

// ----- missions in flight ------------------------------------------------------------------

test("missions in flight keeps the active and blocked missions, most recently updated first, blocked and waiting-for-you highlighted", () => {
  const missions = [
    makeMission(1, { status: "in_progress", updatedAt: at(10), activeRun: { runId: "r1", role: "developer", startedAt: at(9) } }),
    makeMission(2, { status: "released", updatedAt: at(20) }),
    makeMission(3, { status: "refining", updatedAt: at(30) }),
    makeMission(4, { status: "blocked", updatedAt: at(5), blocker: { kind: "failure", message: "The developer run failed", since: at(5), resumeStatus: "testing" } }),
    makeMission(5, { status: "review", updatedAt: at(40) }),
    makeMission(6, { status: "cancelled", updatedAt: at(50) }),
  ];
  const attention = attentionItems({ slug: "p", missions, openDecisions: [decision("mission-3", "Split Mission #3 into 2 missions?")] });
  const rows = missionsInFlight({ project: makeProject(), agents, missions, attention, usageByMission: { "mission-1": usage(0.06, 11_000) } });

  assert.deepEqual(
    rows.map((row) => [row.number, row.state, row.highlighted]),
    [
      [5, "queued", false],
      [3, "waiting", true],
      [1, "working", false],
      [4, "blocked", true],
    ],
  );
  const [queued, waiting, working, blocked] = rows;
  assert.equal(blocked.stage, "Review", "a blocked mission shows the stage it resumes in");
  assert.equal(blocked.note, "The developer run failed");
  assert.equal(blocked.owner, undefined, "nobody works a blocked mission");
  assert.equal(waiting.stage, "Refining");
  assert.equal(waiting.note, "Split Mission #3 into 2 missions?", "the open question");
  assert.equal(waiting.owner, undefined);
  assert.deepEqual(queued.owner, { role: "code_review", roleLabel: "Victor · Code Review", agentLabel: queued.owner?.agentLabel });
  assert.equal(working.owner?.role, "developer", "the agent at work");
  assert.equal(working.usage?.costUsd, 0.06, "the mission's cost");
  assert.equal(queued.usage, undefined, "no cost before its first call");
});

test("a blocked mission with an open decision shows the question", () => {
  const mission = makeMission(5, { status: "blocked", blocker: { kind: "decision", message: "Waiting for a decision", since: at(1), resumeStatus: "refining", decisionId: "decision-mission-5" } });
  const attention = attentionItems({ slug: "p", missions: [mission], openDecisions: [decision("mission-5", "Split into 2 missions?")] });
  const [row] = missionsInFlight({ project: makeProject(), agents, missions: [mission], attention, usageByMission: {} });
  assert.equal(row.state, "blocked");
  assert.equal(row.note, "Split into 2 missions?");
  assert.equal(row.stage, "Refining");
});

test("a mission whose merge waits for your approval is waiting for you, not queued", () => {
  const missions = [makeMission(7, { status: "ready_to_merge", updatedAt: at(10) }), makeMission(8, { status: "ready_to_merge", updatedAt: at(20) })];
  const attention = [{ category: "merge_approval" as const, title: "Merge PR #107: Mission 7", mission: { id: "mission-7", number: 7, title: "Mission 7" } }];
  const rows = missionsInFlight({ project: makeProject(), agents, missions, attention, usageByMission: {} });
  assert.deepEqual(
    rows.map((row) => [row.number, row.state, row.highlighted]),
    [
      [8, "queued", false],
      [7, "waiting", true],
    ],
  );
  assert.equal(rows[1].note, "Merge PR #107: Mission 7");
  assert.equal(rows[1].owner, undefined, "no agent holds it: the human does");
});

test("missions in flight run newest to oldest, ties by number, whatever order they arrive in (Mission #43)", () => {
  const missions = [
    makeMission(2, { status: "in_progress", updatedAt: at(10) }),
    makeMission(9, { status: "refining", updatedAt: at(30) }),
    makeMission(4, { status: "review", updatedAt: at(10) }),
    makeMission(1, { status: "blocked", updatedAt: at(50), blocker: { kind: "failure", message: "Failed", since: at(50), resumeStatus: "testing" } }),
  ];
  const order = (input: typeof missions) => missionsInFlight({ project: makeProject(), agents, missions: input, attention: [], usageByMission: {} }).map((row) => row.number);
  assert.deepEqual(order(missions), [1, 9, 4, 2]);
  assert.deepEqual(order([...missions].reverse()), [1, 9, 4, 2], "the same data gives the same order");
});

test("open explorations with the same activity time keep the newest number first, whatever order they arrive in (Mission #43)", () => {
  const explorations = [listing(1, { updatedAt: at(5) }), listing(3, { updatedAt: at(5) }), listing(2, { updatedAt: at(8) })];
  assert.deepEqual(openExplorations(explorations).map((row) => row.number), [2, 3, 1]);
  assert.deepEqual(openExplorations([...explorations].reverse()).map((row) => row.number), [2, 3, 1]);
});

// ----- in motion (Mission #208) ------------------------------------------------------------------

function progressFor(missionId: string, overrides: Partial<RunnerProgress> = {}): RunnerProgress {
  return { missionId, dispatchId: `${missionId}-d`, startedAt: at(1), updatedAt: at(1), lines: 1, plan: [], recent: [], counts: { tools: 0, commands: 0, failedCommands: 0, files: [] }, creating: {}, ...overrides };
}

function motion(input: Partial<InMotionInput> = {}) {
  return inMotion({ project: makeProject(), agents, missions: [], attention: [], usageByMission: {}, explorations: [], ...input });
}

test("in motion mixes missions and explorations, most recently active first, with M and E markers", () => {
  const missions = [
    makeMission(1, { status: "in_progress", updatedAt: at(10), activeRun: { runId: "r1", role: "developer", startedAt: at(9) } }),
    makeMission(2, { status: "refining", updatedAt: at(30) }),
    makeMission(3, { status: "released", updatedAt: at(50) }),
  ];
  const explorations = openExplorations([listing(4, { updatedAt: at(20) }), listing(5, { updatedAt: at(40) }), listing(6, { status: "archived", updatedAt: at(60) })]);
  const result = motion({ missions, explorations, usageByMission: { "mission-1": usage(1.5, 10_000) } });

  assert.deepEqual(
    result.rows.map((row) => [row.kind, row.marker]),
    [
      ["exploration", "E #5"],
      ["mission", "M #2"],
      ["exploration", "E #4"],
      ["mission", "M #1"],
    ],
  );
  assert.equal(result.total, 4);
  assert.deepEqual(result.totals, { mission: 2, exploration: 2 });
  const working = result.rows.find((row) => row.marker === "M #1");
  assert.equal(working?.kind, "mission");
  if (working?.kind !== "mission") return;
  assert.equal(working.live, true);
  assert.equal(working.stage, "In progress");
  assert.equal(working.spend?.costUsd, 1.5);
  assert.deepEqual(working.who && { kind: working.who.kind, role: working.who.kind === "agent" ? working.who.role : undefined }, { kind: "agent", role: "developer" });
});

test("a live run's latest progress report counts as the mission's latest activity", () => {
  const missions = [makeMission(1, { status: "in_progress", updatedAt: at(10), activeRun: { runId: "r1", role: "developer", startedAt: at(9) } }), makeMission(2, { status: "refining", updatedAt: at(30) })];
  const rows = motion({ missions, progress: [progressFor("mission-1", { updatedAt: at(40), recent: [{ id: "c1", at: at(40), kind: "edit", text: "Editing src/app/page.tsx", running: true }] })] }).rows;
  assert.deepEqual(rows.map((row) => row.marker), ["M #1", "M #2"]);
  assert.equal(rows[0].updatedAt, at(40));
  assert.equal(rows[0].note, "Editing src/app/page.tsx", "the agent's latest action");
});

test("in motion is capped at IN_MOTION_LIMIT rows while the total counts them all", () => {
  const missions = Array.from({ length: IN_MOTION_LIMIT }, (_, index) => makeMission(index + 1, { status: "refining", updatedAt: at(index + 1) }));
  const explorations = openExplorations([listing(50, { updatedAt: at(100) }), listing(51, { updatedAt: at(0) })]);
  const result = motion({ missions, explorations });
  assert.equal(result.rows.length, IN_MOTION_LIMIT);
  assert.equal(result.total, IN_MOTION_LIMIT + 2);
  assert.equal(result.rows[0].marker, "E #50", "the newest comes first");
  assert.ok(!result.rows.some((row) => row.marker === "E #51" || row.marker === "M #1"), "the oldest fall off");
});

test("the plan percentage only comes with a live run whose runner reports a plan", () => {
  const missions = [
    makeMission(1, { status: "in_progress", updatedAt: at(10), activeRun: { runId: "r1", role: "developer", startedAt: at(9) } }),
    makeMission(2, { status: "in_progress", updatedAt: at(11), activeRun: { runId: "r2", role: "developer", startedAt: at(9) } }),
    makeMission(3, { status: "in_progress", updatedAt: at(12) }),
    makeMission(4, { status: "in_progress", updatedAt: at(13), activeRun: { runId: "r4", role: "developer", startedAt: at(9) } }),
  ];
  const plan: RunnerProgress["plan"] = [
    { text: "Read", status: "completed" },
    { text: "Build", status: "in_progress" },
    { text: "Test", status: "pending" },
    { text: "Ship", status: "completed" },
  ];
  const progress = [progressFor("mission-1", { plan }), progressFor("mission-2"), progressFor("mission-3", { plan }), progressFor("mission-4", { plan, end: { at: at(12), error: false } })];
  const percent = new Map(motion({ missions, progress }).rows.map((row) => [row.marker, row.kind === "mission" ? row.planPercent : "n/a"]));
  assert.equal(percent.get("M #1"), 50, "two of four items done");
  assert.equal(percent.get("M #2"), undefined, "the runner keeps no plan");
  assert.equal(percent.get("M #3"), undefined, "no live run");
  assert.equal(percent.get("M #4"), undefined, "the run has ended");
});

test("explorations carry their badges and no spend; waiting and blocked missions are marked for the owner", () => {
  const missions = [
    makeMission(1, { status: "refining", updatedAt: at(10) }),
    makeMission(2, { status: "blocked", updatedAt: at(11), blocker: { kind: "failure", message: "Developer seat unavailable", since: at(11), resumeStatus: "in_progress" } }),
    makeMission(3, { status: "review", updatedAt: at(12) }),
  ];
  const attention = attentionItems({ slug: "p", missions, openDecisions: [decision("mission-1", "Split it?")] });
  const explorations = openExplorations([listing(7, { hasDraft: true }), listing(8, { messages: [{ author: "human", content: "Why?" }] })], (exploration) => (exploration.number === 8 ? "answering" : undefined));
  const rows = motion({ missions, attention, explorations, usageByMission: { "mission-1": usage(0.4, 100) } }).rows;
  const byMarker = new Map(rows.map((row) => [row.marker, row]));

  const draft = byMarker.get("E #7");
  assert.equal(draft?.kind, "exploration");
  if (draft?.kind !== "exploration") return;
  assert.equal(draft.nextAction, "Brouillon prêt");
  assert.equal(draft.draftReady, true);
  assert.equal(draft.who?.kind, "owner");
  assert.equal(draft.attention, undefined);
  assert.equal("spend" in draft, false, "explorations have no spend");
  assert.equal(draft.note, "1 question");

  const thinking = byMarker.get("E #8");
  assert.equal(thinking?.kind === "exploration" && thinking.activity, "answering");
  assert.equal(thinking?.live, true);
  assert.equal(thinking?.who?.kind === "agent" && thinking.who.role, "explorer");

  const waiting = byMarker.get("M #1");
  assert.deepEqual([waiting?.attention, waiting?.who?.kind, waiting?.note, waiting?.kind === "mission" && waiting.statusLabel], ["waiting", "owner", "Split it?", "Waiting for you"]);
  const blocked = byMarker.get("M #2");
  assert.deepEqual([blocked?.attention, blocked?.note, blocked?.kind === "mission" && blocked.statusLabel], ["blocked", "Developer seat unavailable", "Blocked"]);
  const queued = byMarker.get("M #3");
  assert.deepEqual([queued?.attention, queued?.live], [undefined, false]);
  assert.deepEqual(queued?.kind === "mission" && [queued.spend.calls, queued.spend.costUsd], [0, 0], "a mission with no usage yet has spent $0");
  assert.deepEqual(rows.filter((row) => row.kind === "exploration" && "spend" in row), [], "no exploration row carries spend");
});

test("mission rows take their spend from usageByMission, whatever the mission's state", () => {
  const missions = [
    makeMission(1, { status: "in_progress", updatedAt: at(10), activeRun: { runId: "r1", role: "developer", startedAt: at(9) } }),
    makeMission(2, { status: "refining", updatedAt: at(11) }),
    makeMission(3, { status: "blocked", updatedAt: at(12), blocker: { kind: "failure", message: "Stuck", since: at(12), resumeStatus: "in_progress" } }),
  ];
  const usageByMission = { "mission-1": usage(1.25, 5_000), "mission-2": usage(0.5, 2_000), "mission-3": usage(2, 9_000) };
  const spend = new Map(motion({ missions, usageByMission }).rows.map((row) => [row.marker, row.kind === "mission" ? row.spend : undefined]));
  assert.equal(spend.get("M #1"), usageByMission["mission-1"]);
  assert.equal(spend.get("M #2"), usageByMission["mission-2"]);
  assert.equal(spend.get("M #3"), usageByMission["mission-3"]);
});

test("nothing in motion is an empty list", () => {
  assert.deepEqual(motion(), { rows: [], total: 0, totals: { mission: 0, exploration: 0 } });
});

// ----- the delivery cost journey --------------------------------------------------------------

// ----- changes since the last visit (Mission #128) ---------------------------------------------

const DAY = 24 * 60;
const NOW = at(20 * DAY);

function changesInput(overrides: Partial<ProjectChangesInput> = {}): ProjectChangesInput {
  return { slug: "snapnotes", now: NOW, missions: [], openDecisions: [], releases: [], explorations: [], ideas: [], runs: [], ...overrides };
}

test("changes: nothing happened, nothing is returned", () => {
  assert.deepEqual(projectChanges(changesInput()), []);
  assert.deepEqual(projectChanges(changesInput({ lastViewedAt: at(19 * DAY) })), []);
});

test("changes: a first visit looks back 7 days; a stored visit looks back to it, newest first, with kind, label, link and time", () => {
  const history = (to: "merged" | "released" | "ready_to_merge", minutes: number) => [{ from: null, to, at: at(minutes), reason: "fixture" }];
  const missions = [
    makeMission(1, { status: "merged", history: history("merged", 20 * DAY - 2 * DAY) }),
    makeMission(2, { status: "released", history: history("released", 20 * DAY - 8 * DAY) }),
    makeMission(3, { status: "ready_to_merge", history: history("ready_to_merge", 20 * DAY - 60) }),
    makeMission(4, { qa: { verdict: "pass", summary: "ok", findings: [], agentId: "a", at: at(20 * DAY - 3 * DAY) } }),
    makeMission(5, { qa: { verdict: "fail", summary: "no", findings: [], agentId: "a", at: at(20 * DAY - 30) } }),
  ];

  const first = projectChanges(changesInput({ missions }));
  assert.deepEqual(first.map((change) => change.kind), ["qa_failed", "pr_ready", "mission_merged", "qa_passed"], "the 8-day-old release is outside the 7 days");
  assert.deepEqual(first[0], { kind: "qa_failed", label: "Mission #5 Mission 5: QA failed", href: "/projects/snapnotes/missions/5", at: at(20 * DAY - 30) });

  const repeat = projectChanges(changesInput({ missions, lastViewedAt: at(20 * DAY - 45) }));
  assert.deepEqual(repeat.map((change) => change.kind), ["qa_failed"], "only what came after the visit; the visit instant itself is excluded");
  assert.deepEqual(projectChanges(changesInput({ missions, lastViewedAt: at(20 * DAY - 30) })), []);
  assert.deepEqual(projectChanges(changesInput({ missions, lastViewedAt: at(20 * DAY - 10 * DAY) })).map((change) => change.kind).sort(), ["mission_merged", "mission_released", "pr_ready", "qa_failed", "qa_passed"].sort());
});

test("changes: urgent decisions, release progress, drafted and kept explorations", () => {
  const since = at(19 * DAY);
  const urgent = makeMission(7, { priority: "urgent" });
  const normal = makeMission(8);
  const asked = (id: string, missionId: string | undefined, kind: Decision["kind"], minutes: number): Decision => ({ ...decision(missionId ?? "none", `Q ${id}`), id, missionId, kind, createdAt: at(minutes) });
  const openDecisions = [
    asked("d1", urgent.id, "split", 19 * DAY + 10),
    asked("d2", normal.id, "split", 19 * DAY + 20),
    asked("d3", normal.id, "agent_failure", 19 * DAY + 30),
    asked("d4", urgent.id, "split", 18 * DAY),
  ];
  const releases = [{ id: "r1", projectId: "project-1", version: "1.2.0", status: "released" as const, missionIds: [], createdAt: at(18 * DAY), readyAt: at(19 * DAY + 40), releasedAt: at(19 * DAY + 50), revision: 1 }];
  const explorations = [listing(1, { hasDraft: true, updatedAt: at(19 * DAY + 60) }), listing(2, { hasDraft: true, keptAsIdea: true, updatedAt: at(19 * DAY + 61) }), listing(3, { updatedAt: at(19 * DAY + 62) })];
  const ideas = [{ id: "i1", projectId: "project-1", title: "Dark mode", summary: "s", status: "saved" as const, exploration: { id: "e2", number: 2 }, createdBy: "o", createdAt: at(19 * DAY + 70), updatedAt: at(19 * DAY + 70) }];

  const changes = projectChanges(changesInput({ lastViewedAt: since, missions: [urgent, normal], openDecisions, releases, explorations, ideas }));
  assert.deepEqual(
    changes.map((change) => [change.kind, change.href]),
    [
      ["exploration_kept", "/projects/snapnotes/explore/2"],
      ["exploration_drafted", "/projects/snapnotes/explore/1"],
      ["release_progress", "/projects/snapnotes/releases"],
      ["release_progress", "/projects/snapnotes/releases"],
      ["urgent_decision", "/projects/snapnotes/missions/8"],
      ["urgent_decision", "/projects/snapnotes/missions/7"],
    ],
  );
  assert.deepEqual(changes.filter((change) => change.kind === "release_progress").map((change) => change.label), ["Release 1.2.0 shipped", "Release 1.2.0 ready"]);
});

test("changes: usage that moved by more than 25% against the previous period, and only that", () => {
  const run = (minutes: number, costUsd: number) => ({ startedAt: at(minutes), usage: usage(costUsd, 1000) });
  const since = at(19 * DAY);
  const previous = [run(18 * DAY + 60, 4)];

  const up = projectChanges(changesInput({ lastViewedAt: since, runs: [...previous, run(19 * DAY + 60, 6)] }));
  assert.deepEqual(up.map((change) => [change.kind, change.label, change.at]), [["usage_change", "Agent usage up 50% versus the previous period", NOW]]);

  const down = projectChanges(changesInput({ lastViewedAt: since, runs: [...previous, run(19 * DAY + 60, 2)] }));
  assert.equal(down[0]?.label, "Agent usage down 50% versus the previous period");

  assert.deepEqual(projectChanges(changesInput({ lastViewedAt: since, runs: [...previous, run(19 * DAY + 60, 5)] })), [], "exactly 25% is not more than 25%");
  assert.deepEqual(projectChanges(changesInput({ lastViewedAt: since, runs: [run(19 * DAY + 60, 6)] })), [], "no previous period to compare with");
  assert.equal(projectChanges(changesInput({ runs: [run(20 * DAY - 2 * DAY, 1), run(20 * DAY - 10 * DAY, 4)] }))[0]?.kind, "usage_change", "a first visit compares the last 7 days with the 7 before");
});

test("pending flag rows list the merged breaking flags no release has activated, with their mission and override", () => {
  const breaking = (number: number, status: "merged" | "in_progress", flagName: string) => makeMission(number, { status, spec: { breaking: true, flagName } } as Parameters<typeof makeMission>[1]);
  const missions = [breaking(7, "merged", "new-export"), breaking(5, "merged", "old-billing"), breaking(9, "in_progress", "unmerged"), makeMission(3, { status: "merged" })];
  const rows = pendingFlagRows("kairen", missions, [{ activatedFlags: ["old-billing"] }]);
  assert.deepEqual(rows, [{ flagName: "new-export", missionNumber: 7, missionTitle: "Mission 7", href: "/projects/kairen/missions/7", override: "FEATURE_FLAG_NEW_EXPORT=on" }]);
  assert.deepEqual(pendingFlagRows("kairen", missions, [{ activatedFlags: ["old-billing", "new-export"] }]), []);
});

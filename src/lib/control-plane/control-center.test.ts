import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { projectTabCounts } from "@/components/control/project-tab-counts";
import { describeAgents, type ModelOption } from "./agents/catalog";
import { DEFAULT_USAGE_PERIOD, foldGroups, groupUsage, modelLabel, parseUsagePeriod, roleRecords, usageRecords, usageReport, usageReportsByRole, withinPeriod, type AIUsageRecord } from "./ai-usage";
import { agentRoster, controlCenterKpis, missionTiles, pullRequestRoute, STALE_AFTER_HOURS, splitRelation, splitRelations, workflowBoard, type ProjectState } from "./control-center";
import type { AgentProvider } from "./agents/contracts";
import { createSimulationProvider } from "./agents/simulation";
import type { Exploration, TokenUsage } from "./domain/types";
import { createHarness, OWNER, simulationTeam } from "./test-harness";
import { at, makeMission, makeProject, makePullRequest, T0 } from "./testing";
import { totalTokens, type RunUsage } from "./usage";
import { summarizeProject, type ActiveWork } from "./views";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-09-30T12:00:00.000Z");

function tokens(inputTokens: number, costUsd?: number): TokenUsage {
  return { calls: 1, inputTokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, unpricedCalls: costUsd === undefined ? 1 : 0 };
}

function record(overrides: Partial<AIUsageRecord> & { hoursAgo: number }): AIUsageRecord {
  const { hoursAgo, ...rest } = overrides;
  return { projectId: "project-1", role: "qa", agentId: "claude", modelLabel: "Claude Sonnet 5", at: new Date(NOW - hoursAgo * HOUR).toISOString(), usage: tokens(1000, 1), ...rest };
}

// ----- records -------------------------------------------------------------------------------

test("a model is named from the registry, then Kairen's Claude models (dated snapshots too), else by its ID; no model names the agent", () => {
  const registry: ModelOption[] = [{ id: "openai.deep", label: "OpenAI deep", provider: "openai", effort: true }];
  assert.equal(modelLabel("openai.deep", "openai", registry), "OpenAI deep");
  assert.equal(modelLabel("claude.sonnet-5", "claude"), "Claude Sonnet 5");
  assert.equal(modelLabel("claude-opus-5-5", "claude-code"), "Claude Opus 5.5");
  assert.equal(modelLabel("claude-opus-5-5-20261001", "claude-code"), "Claude Opus 5.5");
  assert.equal(modelLabel("gpt-something", "codex"), "gpt-something");
  assert.equal(modelLabel(undefined, "claude-code"), "Claude Code (default model)");
});

test("a project's records are its metered runs and its developer's reports from GitHub, placed in time, agent and model", () => {
  const run = (overrides: Partial<RunUsage>): RunUsage => ({ role: "qa", agentId: "openai", model: "openai.deep", startedAt: at(1), usage: tokens(100, 0.5), ...overrides });
  const report = { commentId: 1, url: "u", at: at(30), model: "claude-sonnet-5", inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 2 };
  const records = usageRecords({
    projectId: "project-1",
    missions: [makeMission(1, { developerUsage: { reports: [report] } }), makeMission(2)],
    runs: [run({ missionId: "mission-1" }), run({ role: "coordinator", agentId: "claude", model: undefined, startedAt: at(5) }), run({ usage: undefined })],
    developerAgentId: "claude-code",
    models: [{ id: "openai.deep", label: "OpenAI deep", provider: "openai", effort: true }],
  });
  assert.deepEqual(
    records.map((entry) => [entry.role, entry.agentId, entry.provider, entry.modelLabel, entry.missionId, entry.at, entry.usage.costUsd]),
    [
      ["qa", "openai", "openai", "OpenAI deep", "mission-1", at(1), 0.5],
      ["coordinator", "claude", "anthropic", "Claude (default model)", undefined, at(5), 0.5],
      ["developer", "claude-code", "claude_code", "Claude Sonnet 5", "mission-1", at(30), 2],
    ],
  );
  // A mission's records carry its round; a run of no mission has none.
  assert.deepEqual(records.map((entry) => entry.round), [0, undefined, 0]);
  const reworked = usageRecords({
    projectId: "project-1",
    missions: [makeMission(1, { developerUsage: { reports: [report] }, history: [{ from: "testing", to: "in_progress", at: at(10), reason: "QA failed" }] })],
    runs: [run({ missionId: "mission-1" })],
    developerAgentId: "claude-code",
  });
  assert.deepEqual(reworked.map((entry) => [entry.role, entry.round]), [["qa", 0], ["developer", 1]]);
});

// ----- periods and reports ---------------------------------------------------------------------

test("a period is 24 hours, 7 days or 30 days, the week unless the query says otherwise", () => {
  assert.equal(parseUsagePeriod("24h"), "24h");
  assert.equal(parseUsagePeriod("30d"), "30d");
  assert.equal(parseUsagePeriod("7d"), "7d");
  assert.equal(DEFAULT_USAGE_PERIOD, "7d");
  assert.equal(parseUsagePeriod(undefined), DEFAULT_USAGE_PERIOD);
  assert.equal(parseUsagePeriod(["30d"]), "7d");
  assert.equal(parseUsagePeriod("1y"), "7d");
});

test("a report adds up the period, compares it with the one before, and spreads it over equal buckets", () => {
  const records = [
    record({ hoursAgo: 1, usage: tokens(1000, 1) }),
    record({ hoursAgo: 23.5, usage: tokens(3000, 2) }),
    record({ hoursAgo: 30, usage: tokens(500, 4) }), // the day before
    record({ hoursAgo: 60, usage: tokens(9000, 9) }), // older still
  ];
  const day = usageReport(records, "24h", NOW);
  assert.equal(day.total.costUsd, 3);
  assert.equal(totalTokens(day.total), 4000);
  assert.equal(day.previous.costUsd, 4);
  assert.deepEqual(day.change, { ratio: -0.25, basis: "cost" });
  assert.equal(day.series.length, 24);
  assert.equal(day.series[0].from, new Date(NOW - DAY).toISOString());
  assert.equal(day.series[0].usage.costUsd, 2);
  assert.equal(day.series[23].usage.costUsd, 1);
  assert.equal(day.series.filter((point) => point.usage.calls > 0).length, 2);

  const month = usageReport(records, "30d", NOW);
  assert.equal(month.series.length, 30);
  assert.equal(month.total.costUsd, 16);
  assert.equal(month.change, undefined, "nothing in the 30 days before: no comparison");
  assert.equal(usageReport(records, "7d", NOW).series.length, 7);
});

test("without a price on both sides the change is measured in tokens", () => {
  const records = [record({ hoursAgo: 1, usage: tokens(3000) }), record({ hoursAgo: 30, usage: tokens(2000) })];
  assert.deepEqual(usageReport(records, "24h", NOW).change, { ratio: 0.5, basis: "tokens" });
  assert.equal(withinPeriod(records, "24h", NOW).length, 1);
  // A record stamped a moment after this clock read still belongs to the period.
  assert.equal(withinPeriod([record({ hoursAgo: -0.01 })], "24h", NOW).length, 1);
});

test("a role's report reads that role's records only: another role's calls move neither its points nor its change", () => {
  const records = [
    record({ role: "qa", hoursAgo: 1, usage: tokens(1000, 3) }),
    record({ role: "qa", hoursAgo: 30, usage: tokens(1000, 2) }), // QA's day before
    record({ role: "developer", hoursAgo: 1, usage: tokens(90_000, 50) }),
    record({ role: "developer", hoursAgo: 5, usage: tokens(90_000, 50) }),
  ];
  assert.deepEqual(roleRecords(records, "qa").map((entry) => entry.role), ["qa", "qa"]);

  const reports = usageReportsByRole(records, ["qa", "developer", "code_review"], "24h", NOW);
  const qa = reports.get("qa")!;
  assert.deepEqual(qa, usageReport(roleRecords(records, "qa"), "24h", NOW), "the same report AiCostCard reads, over the role's records");
  assert.equal(qa.total.costUsd, 3);
  assert.deepEqual(qa.change, { ratio: 0.5, basis: "cost" });
  assert.equal(qa.series.filter((point) => point.usage.calls > 0).length, 1);
  assert.equal(qa.series[23].usage.costUsd, 3);

  const developer = reports.get("developer")!;
  assert.equal(developer.total.costUsd, 100);
  assert.equal(developer.change, undefined, "nothing before: no comparison, never Infinity");

  const review = reports.get("code_review")!;
  assert.equal(review.total.calls, 0, "a role without records gets an empty report");
  assert.equal(review.series.length, 24);
  assert.equal(review.change, undefined);

  // A new developer record changes the developer's report and nobody else's.
  const more = usageReportsByRole([...records, record({ role: "developer", hoursAgo: 2, usage: tokens(1000, 10) })], ["qa", "developer"], "24h", NOW);
  assert.equal(more.get("developer")!.total.costUsd, 110);
  assert.deepEqual(more.get("qa"), qa);
});

test("groups come costliest first, with their share of the tokens; the tail folds into one group", () => {
  const records = [
    record({ hoursAgo: 1, modelLabel: "A", usage: tokens(1000, 1) }),
    record({ hoursAgo: 1, modelLabel: "B", usage: tokens(2000, 3) }),
    record({ hoursAgo: 1, modelLabel: "A", usage: tokens(1000, 1) }),
    record({ hoursAgo: 1, modelLabel: "C", usage: tokens(4000) }),
    record({ hoursAgo: 1, modelLabel: "D", usage: tokens(2000) }),
  ];
  const groups = groupUsage(records, (entry) => entry.modelLabel);
  assert.deepEqual(
    groups.map((group) => [group.key, group.usage.costUsd, group.share]),
    [
      ["B", 3, 0.2],
      ["A", 2, 0.2],
      ["C", undefined, 0.4],
      ["D", undefined, 0.2],
    ],
  );
  const folded = foldGroups(groups, 2);
  assert.deepEqual(folded.top.map((group) => group.key), ["B", "A"]);
  assert.deepEqual([folded.others?.count, totalTokens(folded.others!.usage), Math.round(folded.others!.share * 100)], [2, 6000, 60]);
  assert.equal(foldGroups(groups, 4).others, undefined);
});

// ----- the workflow and the team ------------------------------------------------------------------

function state(overrides: Partial<ProjectState> = {}): ProjectState {
  return { project: makeProject({ team: simulationTeam({ developer: "claude-code" }) }), missions: [], agents: describeAgents({ models: [], githubAccess: "token" }), work: [], ...overrides };
}

function working(missionId: string, role: ActiveWork["role"], since = at(10)): ActiveWork {
  return { role, roleLabel: role, agentLabel: "Simulation", activity: "Working", missionId, since, external: false };
}

test("the workflow shows each project's missions column by column, with who moves them next; blocked missions stay where they resume", () => {
  const flip = state({
    project: makeProject({ id: "project-2", slug: "flip", name: "Flip", team: simulationTeam() }),
    missions: [makeMission(7, { id: "flip-7", projectId: "project-2", status: "review", pullRequest: makePullRequest(40) })],
  });
  const snapnotes = state({
    missions: [
      makeMission(1, { status: "inbox" }),
      makeMission(2, { status: "refining", updatedAt: at(1) }),
      makeMission(3, { status: "refining", priority: "urgent" }),
      makeMission(4, { status: "blocked", blocker: { kind: "decision", message: "Which layout?", since: T0, resumeStatus: "refining" } }),
      makeMission(5, { status: "in_progress" }),
      makeMission(6, { status: "testing", pullRequest: makePullRequest(12, { simulated: true }) }),
      makeMission(8, { status: "ready_to_merge" }),
      makeMission(9, { status: "merged" }),
      makeMission(10, { status: "released" }),
      makeMission(11, { status: "ready" }),
    ],
    work: [working("mission-2", "product_design")],
  });
  const board = workflowBoard([snapnotes, flip]);
  assert.deepEqual(
    board.map((column) => [column.label, column.items.map((item) => item.number)]),
    [
      ["Inbox", [1]],
      ["Refining", [2, 4, 3]],
      ["Ready for dev", [11]],
      ["In progress", [5]],
      ["Review", [6, 7]],
      ["Ready to merge", [8]],
    ],
  );
  const refining = board[1].items;
  assert.deepEqual([refining[0].working, refining[0].roleLabel, refining[0].agentLabel], [true, "Maya · Product Design", "Simulation"]);
  assert.deepEqual([refining[1].status, refining[1].note], ["blocked", "Which layout?"]);
  assert.deepEqual([board[3].items[0].roleLabel, board[3].items[0].agentLabel], ["Marcus · Developer", "Claude Code"]);
  const review = board[4].items;
  assert.deepEqual([review[0].roleLabel, review[0].pullRequest], ["Nina · QA", undefined], "a simulated pull request links nowhere");
  assert.deepEqual([review[1].projectName, review[1].roleLabel, review[1].pullRequest?.number], ["Flip", "Victor · Code Review", 40]);
  assert.equal(board[5].items[0].roleLabel, "Kai · Merge Agent");
});

test("the workflow board can be restricted to one project, and an unknown project leaves every column empty", () => {
  const snapnotes = state({ project: makeProject({ slug: "snapnotes", name: "Snapnotes" }), missions: [makeMission(1, { status: "ready" })] });
  const flip = state({ project: makeProject({ id: "project-2", slug: "flip", name: "Flip" }), missions: [makeMission(2, { status: "ready" })] });
  const numbers = (slug?: string) => workflowBoard([snapnotes, flip], { projectSlug: slug }).flatMap((column) => column.items.map((item) => item.number));
  assert.deepEqual(numbers(), [1, 2]);
  assert.deepEqual(numbers("flip"), [2]);
  assert.deepEqual(numbers("none"), []);
});

test("the mission tiles count blocked, idle and shipped missions against one threshold and one window", () => {
  const ago = (ms: number) => new Date(NOW - ms).toISOString();
  const snapnotes = state({
    project: makeProject({ slug: "snapnotes" }),
    missions: [
      makeMission(1, { status: "ready", updatedAt: ago(STALE_AFTER_HOURS * HOUR + 1000) }),
      makeMission(2, { status: "in_progress", updatedAt: ago(STALE_AFTER_HOURS * HOUR - 1000) }),
      makeMission(3, { status: "blocked", updatedAt: ago(HOUR), blocker: { kind: "decision", message: "?", since: T0, resumeStatus: "ready" } }),
      makeMission(4, { status: "merged", updatedAt: ago(6 * DAY) }),
      makeMission(5, { status: "released", updatedAt: ago(8 * DAY) }),
      makeMission(6, { status: "ready_for_release", updatedAt: ago(DAY) }),
      makeMission(7, { status: "cancelled", updatedAt: ago(HOUR) }),
    ],
  });
  const flip = state({ project: makeProject({ id: "project-2", slug: "flip" }), missions: [makeMission(8, { status: "released", updatedAt: ago(HOUR) })] });
  const tiles = (slug?: string, decisions = 2) => missionTiles(workflowBoard([snapnotes, flip], { projectSlug: slug }), [snapnotes, flip], decisions, NOW, slug);
  assert.deepEqual(tiles(), { decisions: 2, blocked: 1, stale: 1, shipped: 2 });
  assert.deepEqual(tiles("flip", 0), { decisions: 0, blocked: 0, stale: 0, shipped: 1 });
  assert.deepEqual(tiles("none", 0), { decisions: 0, blocked: 0, stale: 0, shipped: 0 });
});

// ----- split relationships ------------------------------------------------------------------------

test("a split child carries its parent's id and a split parent the ids of its children, by number; unrelated missions carry nothing", () => {
  const parent = makeMission(3, { status: "cancelled" });
  const second = makeMission(9, { status: "refining", splitFrom: { id: parent.id, number: 3 } });
  const first = makeMission(8, { status: "in_progress", splitFrom: { id: parent.id, number: 3 } });
  const grandchild = makeMission(10, { status: "inbox", splitFrom: { id: second.id, number: 9 } });
  const orphan = makeMission(12, { status: "inbox", splitFrom: { id: "mission-gone", number: 2 } });
  const unrelated = makeMission(5, { status: "inbox" });
  const relations = splitRelations([parent, second, first, grandchild, orphan, unrelated]);

  assert.deepEqual(relations.get(parent.id), {
    parentMissionId: undefined,
    parent: undefined,
    childMissionIds: [first.id, second.id],
    children: [
      { id: first.id, number: 8, title: first.title, status: "in_progress" },
      { id: second.id, number: 9, title: second.title, status: "refining" },
    ],
  });
  assert.equal(relations.get(first.id)?.parentMissionId, parent.id);
  assert.deepEqual(relations.get(first.id)?.parent, { id: parent.id, number: 3, title: parent.title, status: "cancelled" });
  assert.deepEqual(relations.get(first.id)?.childMissionIds, []);
  // Both a child and a parent.
  assert.equal(relations.get(second.id)?.parentMissionId, parent.id);
  assert.deepEqual(relations.get(second.id)?.childMissionIds, [grandchild.id]);
  // A parent that cannot be found keeps its number, without a title to show.
  assert.deepEqual(relations.get(orphan.id)?.parent, { id: "mission-gone", number: 2 });
  assert.equal(relations.has(unrelated.id), false);
  assert.deepEqual(splitRelation(unrelated, [unrelated]), { childMissionIds: [], children: [] });
  assert.deepEqual(splitRelation(first, [parent, first]).parent?.number, 3);
});

test("the workflow card of a split mission carries the split, and an unrelated one has no split field at all", () => {
  const parent = makeMission(3, { status: "refining" });
  const child = makeMission(4, { status: "inbox", splitFrom: { id: parent.id, number: 3 } });
  const plain = makeMission(5, { status: "inbox" });
  const board = workflowBoard([state({ missions: [parent, child, plain] })]);
  const items = new Map(board.flatMap((column) => column.items).map((item) => [item.number, item]));
  assert.deepEqual(items.get(3)?.split?.childMissionIds, [child.id]);
  assert.equal(items.get(4)?.split?.parentMissionId, parent.id);
  assert.equal("split" in items.get(5)!, false);
});

test("a workflow card carries its mission's track as its mode, and guided when the mission has no track", () => {
  const missions = [makeMission(1, { status: "ready", track: "autopilot" }), makeMission(2, { status: "ready", track: "pair" }), makeMission(3, { status: "ready" })];
  const items = workflowBoard([state({ missions })]).flatMap((column) => column.items);
  assert.deepEqual(Object.fromEntries(items.map((item) => [item.number, item.mode])), { 1: "autopilot", 2: "pair", 3: "guided" });
});

// ----- the pull requests screen ------------------------------------------------------------------

test("a pull request routes to its mission while it is still being implemented, tested or looped back to the developer", () => {
  const project = makeProject({ slug: "snapnotes" });
  for (const status of ["inbox", "refining", "ready", "in_progress", "testing", "review", "blocked"] as const) {
    const mission = makeMission(5, { status });
    assert.deepEqual(pullRequestRoute(project, mission), { stage: "mission", href: "/projects/snapnotes/missions/5" }, `status ${status}`);
  }
});

test("a pull request routes to the merge queue once it is validated and queued for the Merge agent", () => {
  const project = makeProject({ slug: "snapnotes" });
  const mission = makeMission(6, { status: "ready_to_merge" });
  assert.deepEqual(pullRequestRoute(project, mission), { stage: "merge", href: "/projects/snapnotes/merge-queue" });
});

test("a pull request routes to the releases page once it is merged, whether or not it has been planned into a release yet", () => {
  const project = makeProject({ slug: "snapnotes" });
  assert.deepEqual(pullRequestRoute(project, makeMission(7, { status: "merged" })), { stage: "release", href: "/projects/snapnotes/releases" });
  assert.deepEqual(pullRequestRoute(project, makeMission(8, { status: "ready_for_release" })), { stage: "release", href: "/projects/snapnotes/releases" });
});

test("the team lists every seated role in pipeline order, with who fills it and what it works on", () => {
  const snapnotes = state({ missions: [makeMission(2, { title: "Dark mode" })], work: [working("mission-2", "developer", at(3))] });
  const flip = state({
    project: makeProject({ id: "project-2", slug: "flip", name: "Flip", team: simulationTeam() }),
    missions: [makeMission(4, { id: "flip-4", title: "Voting" })],
    work: [working("flip-4", "developer", at(1))],
  });
  const roster = agentRoster([snapnotes, flip]);
  assert.deepEqual(
    roster.map((entry) => entry.label),
    ["Coordinator", "Product Owner", "Product Design", "Developer", "QA", "Code Review", "Merge Agent", "Release Manager", "Explorer"],
  );
  const developer = roster.find((entry) => entry.role === "developer")!;
  assert.deepEqual(developer.agents, ["Claude Code", "Simulation"]);
  assert.deepEqual(
    developer.work.map((entry) => [entry.projectName, entry.missionTitle]),
    [
      ["Flip", "Voting"],
      ["Snapnotes", "Dark mode"],
    ],
  );
  assert.equal(roster.find((entry) => entry.role === "qa")!.work.length, 0);
});

test("the headline counts add up every project", () => {
  const summary = summarizeProject(
    [makeMission(1, { status: "review", pullRequest: makePullRequest(3) }), makeMission(2, { status: "testing" }), makeMission(3, { status: "ready_to_merge" }), makeMission(4, { status: "released" })],
    [],
    [],
  );
  assert.deepEqual([summary.inReview, summary.pullRequestsInReview], [2, 1]);
  assert.deepEqual(controlCenterKpis([{ summary, work: [working("mission-1", "qa")] }, { summary, work: [] }]), {
    activeMissions: 6,
    inReview: 4,
    agentsWorking: 1,
    readyToMerge: 2,
    waitingForYou: 0,
  });
});

// ----- end to end ------------------------------------------------------------------------------

/** The simulation, reporting a Sonnet call of 10k tokens in and 2k out on every step. */
function meteredSimulation(): AgentProvider {
  const simulation = createSimulationProvider({ delayMs: 0 });
  const metered: AgentProvider = {};
  for (const [name, method] of Object.entries(simulation) as Array<[keyof AgentProvider, (...args: unknown[]) => Promise<unknown>]>) {
    (metered as Record<string, unknown>)[name] = (context: Parameters<NonNullable<AgentProvider["refine"]>>[0], input: unknown) => {
      context.onUsage?.({ provider: "anthropic", model: "claude-sonnet-5", inputTokens: 10_000, outputTokens: 2_000 });
      return method(context, input);
    };
  }
  return metered;
}

test("the dashboard reads every project into the headline counts, the workflow, the team and one list of usage records", async () => {
  const harness = createHarness({ providers: { simulation: meteredSimulation() } });
  const snapnotes = await harness.createProject({ name: "Snapnotes" });
  const flip = await harness.createProject({ name: "Flip Lab", slug: "flip" });
  await harness.request(snapnotes, "Add keyboard shortcuts to the notes list");
  await harness.request(flip, "Let people vote on designs");

  const dashboard = await harness.service.dashboard(OWNER);
  const runs = [...(await harness.store.listRuns(snapnotes.id)), ...(await harness.store.listRuns(flip.id))].filter((run) => run.usage);
  assert.equal(dashboard.usage.length, runs.length);
  assert.deepEqual(new Set(dashboard.usage.map((entry) => entry.projectId)), new Set([snapnotes.id, flip.id]));
  for (const entry of dashboard.usage) assert.equal(entry.usage.costUsd, 0.04);
  assert.equal(dashboard.usage.reduce((sum, entry) => sum + entry.usage.calls, 0), dashboard.projects.reduce((sum, card) => sum + card.usage.total.calls, 0));

  const onBoard = dashboard.workflow.flatMap((column) => column.items);
  const active = dashboard.projects.flatMap((card) => card.missions).filter((mission) => ["inbox", "refining", "ready", "in_progress", "testing", "review", "ready_to_merge"].includes(mission.status));
  assert.equal(onBoard.length, active.length);
  assert.equal(dashboard.kpis.activeMissions, dashboard.projects.reduce((sum, card) => sum + card.summary.active, 0));
  assert.deepEqual(dashboard.roster.find((entry) => entry.role === "product_owner")?.agents, ["Simulation"]);
  const feed = await harness.service.activityFeed(OWNER, 3);
  assert.deepEqual(feed.map((entry) => entry.id), dashboard.activity.slice(0, 3).map((entry) => entry.id));
  assert.ok(feed.every((entry) => entry.projectName === (entry.projectId === snapnotes.id ? "Snapnotes" : "Flip Lab")));
});

test("the sidebar shows the dashboard's projects, health and waiting decisions without reading every mission", async () => {
  const harness = createHarness();
  const snapnotes = await harness.createProject({ name: "Snapnotes" });
  await harness.createProject({ name: "Flip Lab", slug: "flip" });
  await harness.request(snapnotes, "Add keyboard shortcuts to the notes list");

  const dashboard = await harness.service.dashboard(OWNER);
  const sidebar = await harness.service.sidebar(OWNER);
  assert.deepEqual(
    sidebar,
    dashboard.projects.map(({ project, summary }) => ({ slug: project.slug, name: project.name, health: summary.health, attention: summary.waitingForYou })),
  );
});

test("sidebarTabCounts gives every sidebar project the header's tab counters, by slug, without loading a workspace", async () => {
  const harness = createHarness();
  const snapnotes = await harness.createProject({ name: "Snapnotes" });
  const flip = await harness.createProject({ name: "Flip Lab", slug: "flip" });
  const exploration = (projectId: string, number: number, extra: Partial<Exploration> = {}): Exploration => ({
    id: `exp-${projectId}-${number}`,
    projectId,
    number,
    title: `Question ${number}`,
    status: "open",
    messages: [{ id: `q${number}`, author: "human", content: "Could we?", at: T0 }],
    createdBy: OWNER,
    createdAt: T0,
    updatedAt: T0,
    revision: 1,
    ...extra,
  });
  await harness.store.createMission(makeMission(1, { id: "snapnotes-1", projectId: snapnotes.id, status: "in_progress" }));
  await harness.store.createMission(makeMission(2, { id: "snapnotes-2", projectId: snapnotes.id, status: "review" }));
  await harness.store.createMission(makeMission(3, { id: "snapnotes-3", projectId: snapnotes.id, status: "ready_to_merge", pullRequest: makePullRequest(3) }));
  await harness.store.createMission(makeMission(4, { id: "snapnotes-4", projectId: snapnotes.id, status: "released" }));
  await harness.store.createMission(makeMission(1, { id: "flip-1", projectId: flip.id, status: "inbox" }));
  await harness.store.createExploration(exploration(snapnotes.id, 1));
  await harness.store.createExploration(exploration(snapnotes.id, 2));
  await harness.store.createExploration(exploration(snapnotes.id, 3, { mission: { id: "snapnotes-1", number: 1 } }));
  await harness.store.createExploration(exploration(snapnotes.id, 4, { status: "archived" }));
  await harness.store.createExploration(exploration(flip.id, 1));

  let workspaceReads = 0;
  const workspace = harness.service.workspace.bind(harness.service);
  harness.service.workspace = async (...args) => {
    workspaceReads += 1;
    return workspace(...args);
  };
  const counts = await harness.service.sidebarTabCounts(OWNER);
  assert.equal(workspaceReads, 0, "service.sidebarTabCounts never calls workspace");
  assert.deepEqual(Object.keys(counts).sort(), ["flip", snapnotes.slug].sort());
  assert.deepEqual(counts[snapnotes.slug], { missions: 3, explore: 2, "merge-queue": 1, releases: undefined });
  assert.deepEqual(counts.flip, { missions: 1, explore: 1, "merge-queue": 0, releases: undefined });

  // The same counters as each project's header once the owner opens it.
  for (const slug of [snapnotes.slug, "flip"]) {
    const header = projectTabCounts(await workspace(OWNER, slug));
    for (const segment of ["missions", "explore", "merge-queue"]) assert.equal(counts[slug]?.[segment], header[segment], `${slug} ${segment}`);
  }
});

test("sidebarTabCounts leaves out archived projects and gives nothing without projects", async () => {
  const harness = createHarness();
  assert.deepEqual(await harness.service.sidebarTabCounts(OWNER), {});
  const snapnotes = await harness.createProject({ name: "Snapnotes" });
  await harness.store.updateProject({ ...snapnotes, status: "archived" });
  assert.deepEqual(await harness.service.sidebarTabCounts(OWNER), {});
});

test("the sidebar goes without counters, not without projects, when they cannot be read", async () => {
  const harness = createHarness();
  const snapnotes = await harness.createProject({ name: "Snapnotes" });
  harness.store.countOpenExplorations = async () => {
    throw new Error("store unavailable");
  };
  assert.deepEqual((await harness.service.sidebar(OWNER)).map((entry) => entry.slug), [snapnotes.slug]);
  assert.deepEqual(await harness.service.sidebarTabCounts(OWNER), {});
});

test("the app layout, loadSidebar and loadSidebarTabCounts never read the workspace for the sidebar", () => {
  const source = (file: string) => readFileSync(join(process.cwd(), file), "utf8");
  const layout = source("src/app/(app)/layout.tsx");
  assert.ok(!layout.includes("loadWorkspace"), "the app layout does not call loadWorkspace");
  assert.equal(layout.match(/loadSidebarTabCounts\(/g)?.length, 1, "the app layout loads every project's counters in one call");
  const loader = source("src/app/(app)/data.ts").match(/export const loadSidebar = [^\n]*\n/)?.[0] ?? "";
  assert.match(loader, /service\.sidebar\(ownerId\)/);
  assert.ok(!/workspace/i.test(loader), "loadSidebar only calls service.sidebar");
  const countsLoader = source("src/app/(app)/data.ts").match(/export const loadSidebarTabCounts = [^\n]*\n/)?.[0] ?? "";
  assert.match(countsLoader, /service\.sidebarTabCounts\(ownerId\)/);
  assert.ok(!/workspace/i.test(countsLoader), "loadSidebarTabCounts only calls service.sidebarTabCounts");
});

test("a page view advances its project at most every 15 seconds; commands still advance right away", async () => {
  let clock = NOW;
  const harness = createHarness({ now: () => new Date(clock) });
  const project = await harness.createProject({ name: "Snapnotes" });
  let passes = 0;
  const advanceProject = harness.orchestrator.advanceProject.bind(harness.orchestrator);
  harness.orchestrator.advanceProject = async (...args) => {
    passes += 1;
    return advanceProject(...args);
  };

  assert.equal(await harness.service.heartbeat(project.id), true);
  clock += 5_000;
  assert.equal(await harness.service.heartbeat(project.id), false);
  await harness.service.advance(project.id);
  assert.equal(passes, 2);
  clock += 10_000;
  assert.equal(await harness.service.heartbeat(project.id), true);
  assert.equal(passes, 3);
});

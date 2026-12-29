import assert from "node:assert/strict";
import test from "node:test";
import type { AgentRun, DeveloperUsageReport, Mission, Project, StatusChange, TokenUsage } from "./domain/types";
import { FakeGitHub } from "./github/fake";
import { listRecommendationsResponse, processRecommendationJobsResponse } from "./recommendations-api";
import {
  ANALYSIS_GRACE_MS,
  ANALYSIS_MAX_ATTEMPTS,
  agentReworkRecommendations,
  analysisRetryDelayMs,
  cheaperClaudeModel,
  generateRecommendations,
  modelChoiceRecommendations,
  reevaluateRecommendations,
  recommendMission,
  reworkRecommendations,
  roleRecommendations,
  runCostRecommendations,
  seatEffortRecommendations,
  sendBackRecommendations,
  sendBacks,
  stillApplies,
  timelineRecommendations,
  type Recommendation,
} from "./recommendations";
import { NotFoundError } from "./service";
import { MemoryControlStore } from "./store/store";
import { createHarness, OWNER, simulationTeam } from "./test-harness";
import { at, makeMission, makeProject } from "./testing";
import { BUILT_IN_PRICES } from "./usage";

function usage(costUsd: number | undefined, tokens: Partial<TokenUsage> = {}): TokenUsage {
  return { calls: 1, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, unpricedCalls: costUsd === undefined ? 1 : 0, ...(costUsd !== undefined ? { costUsd } : {}), ...tokens };
}

function run(overrides: Partial<AgentRun> & Pick<AgentRun, "role" | "startedAt">): AgentRun {
  return { id: `run-${overrides.role}-${overrides.startedAt}`, projectId: "project-1", missionId: "mission-1", agentId: "claude", status: "succeeded", activity: "Working", ...overrides };
}

function report(minute: number, costUsd: number): DeveloperUsageReport {
  return { commentId: minute, url: `https://github.com/acme/snapnotes/issues/1#${minute}`, at: at(minute), inputTokens: 1000, outputTokens: 100, cacheReadTokens: 50_000, cacheWriteTokens: 0, costUsd };
}

function change(from: StatusChange["from"], to: StatusChange["to"], minute: number, reason = `${to}`, event?: string): StatusChange {
  return { from, to, at: at(minute), reason, ...(event ? { event } : {}) };
}

/** Developed, sent back twice from validation, then merged. */
function reworkedMission(): Mission {
  return makeMission(1, {
    status: "merged",
    history: [
      change(null, "inbox", 0),
      change("inbox", "refining", 1),
      change("refining", "ready", 2),
      change("ready", "in_progress", 10),
      change("in_progress", "testing", 20),
      change("testing", "in_progress", 30, "QA failed: uploads are lost", "qa_failed"),
      change("in_progress", "testing", 40),
      change("testing", "review", 50),
      change("review", "in_progress", 60, "Changes requested: missing test", "changes_requested"),
      change("in_progress", "testing", 70),
      change("testing", "merged", 80),
    ],
    developerUsage: { reports: [report(15, 2), report(35, 2), report(65, 1)] },
  });
}

test("heuristic: repeated returns to development recommend fewer rounds, saving what the rework cost", () => {
  const mission = reworkedMission();
  const found = reworkRecommendations(mission, [run({ role: "qa", startedAt: at(25), usage: usage(1) })]);
  assert.equal(found.length, 1);
  const [recommendation] = found;
  assert.equal(recommendation.id, "mission-1:rework:rounds");
  assert.equal(recommendation.category, "rework");
  assert.equal(recommendation.missionId, "mission-1");
  assert.equal(recommendation.projectId, "project-1");
  // Round 0: $2 developer + $1 QA; rounds 1 and 2: $2 + $1 of developer work.
  assert.equal(recommendation.estimatedSavingsUsd, 3);
  assert.match(recommendation.rationale, /QA or Code Review sent the mission back to development 2 times and cost \$3\.00 \(50% of the mission\)/);
  assert.match(recommendation.rationale, /QA failed: uploads are lost; Changes requested: missing test/);

  // One cheap return is no pattern.
  const once = makeMission(1, { history: reworkedMission().history.slice(0, 7), developerUsage: { reports: [report(15, 9), report(35, 0.5)] } });
  assert.deepEqual(reworkRecommendations(once, []), []);
});

test("heuristic: a judgment role on a Claude model with a cheaper tier gets the cheaper model, priced on the same tokens", () => {
  const mission = makeMission(1, { status: "merged" });
  const tokens = { inputTokens: 1_000_000, outputTokens: 100_000 };
  const found = modelChoiceRecommendations(
    mission,
    [
      run({ role: "qa", startedAt: at(1), model: "claude-opus-5-5", usage: usage(6, tokens) }),
      // The developer's model decides the code: left alone. The cheapest model has nothing below it.
      run({ role: "developer", startedAt: at(2), model: "claude-opus-5-5", usage: usage(6, tokens) }),
      run({ role: "code_review", startedAt: at(3), model: "claude-haiku-5-5", usage: usage(1.5, tokens) }),
      // Too small to matter.
      run({ role: "product_owner", startedAt: at(4), model: "claude-opus-5-5", usage: usage(0.006, { inputTokens: 1000, outputTokens: 100 }) }),
    ],
    BUILT_IN_PRICES,
  );
  assert.equal(found.length, 1);
  assert.equal(found[0].id, "mission-1:model_choice:qa:claude-opus-5-5");
  assert.equal(found[0].category, "model_choice");
  assert.match(found[0].title, /Claude Sonnet 5\.5/);
  // Opus: $4 in + $2 out; Sonnet: $2 in + $1 out.
  assert.equal(found[0].estimatedSavingsUsd, 3);
  assert.match(found[0].rationale, /for \$6\.00; the same tokens on claude-sonnet-5-5 would have cost \$3\.00/);
});

test("the cheaper Claude model is the next price tier, never a same-price Sonnet", () => {
  assert.equal(cheaperClaudeModel("claude-opus-5-5")?.model, "claude-sonnet-5-5");
  assert.equal(cheaperClaudeModel("claude-sonnet-5-5")?.model, "claude-haiku-4-5");
  assert.equal(cheaperClaudeModel("claude-sonnet-5")?.model, "claude-haiku-4-5");
  assert.equal(cheaperClaudeModel("claude-haiku-4-5")?.model, "claude-haiku-5-5");
  assert.equal(cheaperClaudeModel("claude-haiku-5-5"), undefined);
  assert.equal(cheaperClaudeModel("gpt-x"), undefined);
});

test("heuristic: heavy developer runs and costly agent calls recommend a smaller scope, with no savings claimed", () => {
  const mission = makeMission(1, { status: "merged", developerUsage: { reports: [report(1, 7.5), report(2, 1)] } });
  const found = runCostRecommendations(mission, [run({ role: "code_review", startedAt: at(3), usage: { ...usage(2), calls: 2 } }), run({ role: "qa", startedAt: at(4), usage: usage(0.2) })]);
  assert.deepEqual(
    found.map((entry) => [entry.id, entry.estimatedSavingsUsd]),
    [
      ["mission-1:run_cost:developer", undefined],
      ["mission-1:run_cost:code_review", undefined],
    ],
  );
  assert.match(found[0].rationale, /1 developer run cost \$5\.00 or more \(the highest \$7\.50/);
});

test("heuristic: a day or more blocked on decisions is a timeline finding", () => {
  const history = [change(null, "inbox", 0), change("inbox", "in_progress", 1), change("in_progress", "blocked", 10, "Correction limit reached"), change("blocked", "in_progress", 10 + 30 * 60), change("in_progress", "merged", 11 + 30 * 60)];
  const [found] = timelineRecommendations(makeMission(1, { history }));
  assert.equal(found.category, "timeline");
  assert.match(found.rationale, /waited 30 h blocked over 1 decision \(Correction limit reached\)/);
  assert.deepEqual(timelineRecommendations(makeMission(1, { history: history.map((entry, index) => (index === 3 ? { ...entry, at: at(20) } : entry)) })), []);
});

test("heuristic: a structured role that ran with a high-effort seat is told to lower it, read from the current seat", () => {
  const mission = makeMission(1, { status: "merged" });
  const runs = [run({ role: "qa", startedAt: at(1), usage: usage(0.8) }), run({ role: "product_owner", startedAt: at(2), usage: usage(2) })];
  const team = [
    { role: "qa" as const, model: "claude.sonnet-5", effort: "high" as const },
    // Not structured: the specification is worth the effort.
    { role: "product_owner" as const, model: "claude.sonnet-5", effort: "high" as const },
    // Structured, but it did not run on this mission.
    { role: "release_manager" as const, model: "claude.sonnet-5", effort: "high" as const },
  ];
  const found = seatEffortRecommendations(mission, runs, { team });
  assert.deepEqual(
    found.map((entry) => [entry.id, entry.category, entry.role]),
    [["mission-1:seat_effort:qa", "seat_effort", "qa"]],
  );
  assert.match(found[0].rationale, /seat runs at high effort, and it ran 1 time on this mission for \$0\.80/);
  assert.deepEqual(seatEffortRecommendations(mission, runs, { team: team.map((seat) => ({ ...seat, effort: "medium" as const })) }), []);
  assert.ok(recommendMission(mission, runs, BUILT_IN_PRICES, { team }).some((entry) => entry.category === "seat_effort"));
  assert.ok(!recommendMission(mission, runs, BUILT_IN_PRICES).some((entry) => entry.category === "seat_effort"));

  // Once the seat's effort is lowered, the finding no longer applies.
  assert.equal(stillApplies(found[0], { team }), true);
  assert.equal(stillApplies(found[0], { team: [{ role: "qa", model: "claude.sonnet-5", effort: "medium" }] }), false);
  assert.equal(stillApplies(found[0], { team: [{ role: "qa", model: "claude.sonnet-5" }] }), false);
});

test("heuristic: QA and review sending the work back twice or more is a send-back finding on the Developer; conflicts do not count", () => {
  const [found] = sendBackRecommendations(reworkedMission());
  assert.equal(found.id, "mission-1:send_backs:developer");
  assert.equal(found.category, "send_backs");
  assert.equal(found.role, "developer");
  assert.match(found.rationale, /sent the Developer's work back 2 times: QA failed: uploads are lost; Changes requested: missing test/);

  const once = makeMission(1, { history: reworkedMission().history.slice(0, 7) });
  assert.deepEqual(sendBackRecommendations(once), []);
  const conflicts = makeMission(1, {
    history: [change(null, "in_progress", 0), change("in_progress", "ready_to_merge", 1), change("ready_to_merge", "in_progress", 2, "Conflict", "merge_conflict"), change("in_progress", "testing", 3), change("testing", "in_progress", 4, "Conflict", "merge_conflict")],
  });
  assert.deepEqual(sendBackRecommendations(conflicts), []);
});

/** Developed, then returned to development once by `event` from `from`; the developer's cost is large in every round. */
function returnedBy(from: "testing" | "review" | "ready_to_merge", event: string | undefined, rounds = 2): Mission {
  const history = [change(null, "inbox", 0), change("inbox", "in_progress", 1)];
  const developerUsage = { reports: [report(2, 1)] };
  for (let index = 0; index < rounds; index++) {
    const minute = 10 + index * 20;
    history.push(change("in_progress", from, minute), change(from, "in_progress", minute + 5, `Back ${index}`, event));
    developerUsage.reports.push(report(minute + 6, 5));
  }
  return makeMission(1, { history, developerUsage });
}

test("heuristic: conflicts, restarts, red CI and entries without an event are not rework", () => {
  const qa = [run({ role: "qa", startedAt: at(3), usage: usage(1) })];
  for (const from of ["testing", "review", "ready_to_merge"] as const) {
    for (const event of ["merge_conflict", "restart_development", "ci_failed", undefined]) {
      const mission = returnedBy(from, event);
      assert.deepEqual(reworkRecommendations(mission, qa), [], `${from} ${event}`);
      assert.deepEqual(agentReworkRecommendations(mission, qa), [], `${from} ${event}`);
      assert.deepEqual(sendBackRecommendations(mission), [], `${from} ${event}`);
      assert.deepEqual(sendBacks(mission), [], `${from} ${event}`);
      assert.deepEqual(recommendMission(mission, qa, BUILT_IN_PRICES).filter((entry) => ["rework", "send_backs", "agent_rework"].includes(entry.category)), []);
    }
  }
  assert.equal(sendBacks(returnedBy("testing", "qa_failed")).length, 2);
  assert.equal(reworkRecommendations(returnedBy("review", "changes_requested"), qa).length, 1);
});

test("heuristic: a conflict round between QA send-backs is not counted with them", () => {
  const mission = returnedBy("testing", "qa_failed", 1);
  mission.history.push(change("in_progress", "ready_to_merge", 40), change("ready_to_merge", "in_progress", 45, "Conflict", "merge_conflict"));
  mission.developerUsage!.reports.push(report(46, 50));
  const [found] = reworkRecommendations(mission, []);
  // One send-back, and only its $5 counts of the $61 total: below both thresholds.
  assert.equal(found, undefined);
  assert.equal(sendBacks(mission).length, 1);
});

test("heuristic: no agent rework finding for a role with nothing in round 0", () => {
  // The developer's work starts after the first return: there was no first pass.
  const mission = makeMission(1, {
    history: [change(null, "inbox", 0), change("inbox", "testing", 5), change("testing", "in_progress", 10, "QA failed", "qa_failed")],
    developerUsage: { reports: [report(11, 5)] },
  });
  assert.deepEqual(agentReworkRecommendations(mission, []), []);
});

test("heuristic: a role spending a large share of its cost after returns to development is an agent rework finding on that role", () => {
  const mission = reworkedMission();
  const found = agentReworkRecommendations(mission, [run({ role: "qa", startedAt: at(25), usage: usage(1) }), run({ role: "qa", startedAt: at(75), usage: usage(0.2) })]);
  // Developer: $3 of $5 after the first return (60%); QA: $0.20 of $1.20 (17%).
  assert.deepEqual(
    found.map((entry) => [entry.id, entry.category, entry.role]),
    [["mission-1:agent_rework:developer", "agent_rework", "developer"]],
  );
  assert.match(found[0].rationale, /spent \$3\.00 of its \$5\.00 \(60%\) after QA or Code Review sent the mission back to development, over 2 rounds/);

  const qaHeavy = agentReworkRecommendations(mission, [run({ role: "qa", startedAt: at(25), usage: usage(1) }), run({ role: "qa", startedAt: at(75), usage: usage(2) })]);
  assert.ok(qaHeavy.some((entry) => entry.id === "mission-1:agent_rework:qa" && entry.role === "qa"));
  assert.deepEqual(agentReworkRecommendations(makeMission(1, { developerUsage: { reports: [report(1, 4)] } }), []), []);
});

test("the role filter keeps a role's active recommendations only, and the role is persisted and returned", async () => {
  const base = { projectId: "project-1", missionId: "mission-1", missionNumber: 1, title: "t", rationale: "r", createdAt: at(1) };
  const list: Recommendation[] = [
    { ...base, id: "mission-1:seat_effort:qa", category: "seat_effort", role: "qa" },
    { ...base, id: "mission-1:run_cost:qa", category: "run_cost", role: "qa", status: "superseded" },
    { ...base, id: "mission-1:send_backs:developer", category: "send_backs", role: "developer" },
    { ...base, id: "mission-1:rework:rounds", category: "rework" },
  ];
  assert.deepEqual(roleRecommendations(list, "qa").map((entry) => entry.id), ["mission-1:seat_effort:qa"]);
  assert.deepEqual(roleRecommendations(list, "developer").map((entry) => entry.id), ["mission-1:send_backs:developer"]);
  assert.deepEqual(roleRecommendations(list, "coordinator"), []);

  const store = new MemoryControlStore();
  await store.saveRecommendations("mission-1", list);
  const stored = await store.listRecommendations(["project-1"], { missionId: "mission-1" });
  assert.equal(stored.find((entry) => entry.id === "mission-1:seat_effort:qa")?.role, "qa");
  assert.equal(stored.find((entry) => entry.id === "mission-1:rework:rounds")?.role, undefined);
});

test("the service lists one role's active recommendations for its agent page", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const number = await harness.request(project, "Show a word count on each note");
  const mission = (await harness.store.getMissionByNumber(project.id, number))!;
  const base = { projectId: project.id, missionId: mission.id, missionNumber: number, title: "t", rationale: "r", createdAt: at(1) };
  await harness.store.saveRecommendations(mission.id, [
    { ...base, id: `${mission.id}:seat_effort:qa`, category: "seat_effort", role: "qa" },
    { ...base, id: `${mission.id}:agent_rework:qa`, category: "agent_rework", role: "qa", status: "superseded" },
    { ...base, id: `${mission.id}:send_backs:developer`, category: "send_backs", role: "developer" },
  ]);
  assert.deepEqual((await harness.service.recommendations(OWNER, { role: "qa" })).map((entry) => [entry.id, entry.role]), [[`${mission.id}:seat_effort:qa`, "qa"]]);
  assert.deepEqual((await harness.service.recommendations(OWNER, { role: "developer" })).map((entry) => entry.id), [`${mission.id}:send_backs:developer`]);
  assert.equal((await harness.service.recommendations(OWNER)).length, 2);
});

test("generation reads the seat effort from the current owner team, and lowering it supersedes the finding", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const team = (await harness.store.getOwnerTeam(OWNER))!;
  await harness.store.saveOwnerTeam({ ...team, team: team.team.map((seat) => (seat.role === "qa" ? { ...seat, effort: "high" } : seat)) });
  const merge = async (text: string) => {
    const number = await harness.request(project, text);
    const mission = (await harness.store.getMissionByNumber(project.id, number))!;
    await harness.store.saveRun(run({ id: `qa-${number}`, role: "qa", projectId: project.id, missionId: mission.id, startedAt: at(1), usage: usage(0.3) }));
    await harness.service.executeMerge(OWNER, project.slug, mission.id);
    await harness.orchestrator.idle();
    return mission;
  };
  const first = await merge("Show a word count on each note");
  const id = `${first.id}:seat_effort:qa`;
  assert.deepEqual(
    (await harness.service.recommendations(OWNER, { role: "qa" })).filter((entry) => entry.category === "seat_effort").map((entry) => [entry.id, entry.role]),
    [[id, "qa"]],
  );

  const current = (await harness.store.getOwnerTeam(OWNER))!;
  await harness.store.saveOwnerTeam({ ...current, team: current.team.map((seat) => (seat.role === "qa" ? { ...seat, effort: "medium" } : seat)) });
  await merge("Export notes as PDF");
  assert.equal((await harness.store.listRecommendations([project.id], { missionId: first.id })).find((entry) => entry.id === id)?.status, "superseded");
  assert.ok(!(await harness.service.recommendations(OWNER, { role: "qa" })).some((entry) => entry.category === "seat_effort"));
});

test("a cheap, straight mission gets no recommendation", () => {
  const mission = makeMission(1, { status: "merged", developerUsage: { reports: [report(1, 0.8)] } });
  assert.deepEqual(recommendMission(mission, [run({ role: "qa", startedAt: at(2), model: "claude-sonnet-5", usage: usage(0.05, { inputTokens: 20_000, outputTokens: 1000 }) })], BUILT_IN_PRICES), []);
});

test("analyzing a mission again replaces its recommendations: no duplicates, first dates kept, stale ones gone", async () => {
  const store = new MemoryControlStore();
  await store.createProject(makeProject());
  await store.createMission(reworkedMission());
  await store.saveRun(run({ role: "qa", startedAt: at(25), model: "claude-opus-5-5", usage: usage(6, { inputTokens: 1_000_000, outputTokens: 100_000 }) }));

  let clock = at(100);
  const analyze = () => generateRecommendations(store, "mission-1", { prices: BUILT_IN_PRICES, now: () => clock });
  const first = await analyze();
  assert.deepEqual(first.map((entry) => entry.category).sort(), ["agent_rework", "model_choice", "rework", "run_cost", "send_backs"]);
  clock = at(200);
  await analyze();
  await analyze();
  const stored = await store.listRecommendations(["project-1"], { missionId: "mission-1" });
  assert.equal(stored.length, first.length);
  assert.equal(new Set(stored.map((entry) => entry.id)).size, stored.length);
  assert.ok(stored.every((entry) => entry.createdAt === at(100)));

  // The expensive QA run is gone (say, it was re-priced): its findings go with it.
  await store.saveRun(run({ role: "qa", startedAt: at(25), model: "claude-sonnet-5", usage: usage(0.1, { inputTokens: 10_000, outputTokens: 1000 }) }));
  await analyze();
  assert.deepEqual((await store.listRecommendations(["project-1"])).map((entry) => entry.category).sort(), ["agent_rework", "rework", "send_backs"]);
  assert.deepEqual(await generateRecommendations(store, "missing", { prices: BUILT_IN_PRICES, now: () => clock }), []);
});

test("re-evaluation: the regenerated set is authoritative — every earlier active finding it does not make again is superseded", () => {
  const prior = (id: string, category: Recommendation["category"], createdAt = at(1)): Recommendation => ({ id: `mission-0:${category}:${id}`, projectId: "project-1", missionId: "mission-0", missionNumber: 1, category, title: id, rationale: id, createdAt });
  const mission = makeMission(2, { history: [change(null, "inbox", 0), change("inbox", "merged", 50)] });
  const fresh = [{ ...prior("rounds", "rework"), id: `${mission.id}:rework:rounds`, missionId: mission.id }];
  const { kept, superseded } = reevaluateRecommendations(
    [
      prior("rounds", "rework"),
      // The QA switched to Sonnet: superseded.
      prior("qa:claude-opus-5-5", "model_choice"),
      // The Code Review did not run on this mission: not made again, superseded too.
      prior("code_review:claude-opus-5-5", "model_choice"),
      prior("blocked", "timeline"),
      // Made after this mission merged (a late analysis of an older one): left alone.
      prior("developer", "run_cost", at(60)),
      { ...prior("qa", "run_cost"), status: "superseded" },
    ],
    fresh,
    { mission, now: at(70) },
  );
  assert.deepEqual(kept.map((entry) => entry.id).sort(), ["mission-0:rework:rounds", "mission-0:run_cost:developer"]);
  assert.deepEqual(superseded.map((entry) => entry.id).sort(), ["mission-0:model_choice:code_review:claude-opus-5-5", "mission-0:model_choice:qa:claude-opus-5-5", "mission-0:timeline:blocked"]);
  assert.ok(superseded.every((entry) => entry.status === "superseded" && entry.superseded?.missionId === mission.id && entry.superseded.at === at(70)));
});

test("completion hook: each mission's analysis re-evaluates the project's active recommendations; the superseded ones leave the Costs page", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const merge = async (text: string, qaModel: string, qaCost: number, qaTokens: Partial<TokenUsage>) => {
    const number = await harness.request(project, text);
    const mission = (await harness.store.getMissionByNumber(project.id, number))!;
    await harness.store.saveRun(run({ id: `qa-${number}`, role: "qa", projectId: project.id, missionId: mission.id, startedAt: at(1), model: qaModel, usage: usage(qaCost, qaTokens) }));
    await harness.service.executeMerge(OWNER, project.slug, mission.id);
    await harness.orchestrator.idle();
    return mission;
  };
  const first = await merge("Show a word count on each note", "claude-opus-5-5", 6, { inputTokens: 1_000_000, outputTokens: 100_000 });
  const modelChoice = `${first.id}:model_choice:qa:claude-opus-5-5`;
  assert.ok((await harness.service.recommendations(OWNER)).some((entry) => entry.id === modelChoice));

  // The next mission runs the QA on Sonnet: the Opus finding no longer applies.
  const second = await merge("Export notes as PDF", "claude-sonnet-5", 0.05, { inputTokens: 10_000, outputTokens: 1000 });
  const stored = (await harness.store.listRecommendations([project.id], { missionId: first.id })).find((entry) => entry.id === modelChoice);
  assert.equal(stored?.status, "superseded");
  assert.equal(stored?.superseded?.missionId, second.id);
  assert.ok(!(await harness.service.recommendations(OWNER)).some((entry) => entry.id === modelChoice));
  assert.ok(!(await harness.service.recommendations(OWNER, { project: project.slug, mission: first.number })).some((entry) => entry.id === modelChoice));
});

test("current configuration: a model finding no longer applies once the role's seat names another model", () => {
  const finding = (id: string, category: Recommendation["category"]) => ({ id: `mission-1:${category}:${id}`, missionId: "mission-1", category });
  const opus = finding("qa:claude-opus-5-5", "model_choice");
  assert.equal(stillApplies(opus, { team: [] }), true);
  assert.equal(stillApplies(opus, { team: [{ role: "qa" }] }), true);
  assert.equal(stillApplies(opus, { team: [{ role: "qa", model: "claude.opus-5-5" }] }), true);
  assert.equal(stillApplies(opus, { team: [{ role: "qa", model: "claude-opus-5-5" }] }), true);
  assert.equal(stillApplies(opus, { team: [{ role: "qa", model: "claude.sonnet-5" }] }), false);
  assert.equal(stillApplies(opus, { team: [{ role: "code_review", model: "claude.sonnet-5" }] }), true);
  assert.equal(stillApplies(finding("rounds", "rework"), { team: [{ role: "qa", model: "claude.sonnet-5" }] }), true);
});

test("completion hook: a finding the current team configuration already addresses is superseded, and not made again", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const merge = async (text: string) => {
    const number = await harness.request(project, text);
    const mission = (await harness.store.getMissionByNumber(project.id, number))!;
    await harness.store.saveRun(run({ id: `qa-${number}`, role: "qa", projectId: project.id, missionId: mission.id, startedAt: at(1), model: "claude-opus-5-5", usage: usage(6, { inputTokens: 1_000_000, outputTokens: 100_000 }) }));
    await harness.service.executeMerge(OWNER, project.slug, mission.id);
    await harness.orchestrator.idle();
    return mission;
  };
  const first = await merge("Show a word count on each note");
  const id = `${first.id}:model_choice:qa:claude-opus-5-5`;
  const link = { id: "exploration-1", projectId: project.id, number: 1 };
  const current = await harness.store.listRecommendations([project.id], { missionId: first.id });
  await harness.store.saveRecommendations(first.id, current.map((entry) => (entry.id === id ? { ...entry, exploration: link } : entry)));

  // The owner seats the QA on Sonnet; the next mission's QA still ran on Opus (say, it started before the change).
  const team = (await harness.store.getOwnerTeam(OWNER))!;
  await harness.store.saveOwnerTeam({ ...team, team: team.team.map((seat) => (seat.role === "qa" ? { ...seat, model: "claude.sonnet-5" } : seat)) });
  const second = await merge("Export notes as PDF");

  const stored = (await harness.store.listRecommendations([project.id], { missionId: first.id })).find((entry) => entry.id === id);
  assert.equal(stored?.status, "superseded");
  assert.deepEqual(stored?.exploration, link);
  assert.ok(!(await harness.store.listRecommendations([project.id], { missionId: second.id })).some((entry) => entry.category === "model_choice"));
  assert.ok(!(await harness.service.recommendations(OWNER)).some((entry) => entry.category === "model_choice"));
});

test("completion hook: a finding still made by the next mission stays active, with the exploration opened from it", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const merge = async (text: string) => {
    const number = await harness.request(project, text);
    const mission = (await harness.store.getMissionByNumber(project.id, number))!;
    await harness.store.saveRun(run({ id: `qa-${number}`, role: "qa", projectId: project.id, missionId: mission.id, startedAt: at(1), model: "claude-opus-5-5", usage: usage(6, { inputTokens: 1_000_000, outputTokens: 100_000 }) }));
    await harness.service.executeMerge(OWNER, project.slug, mission.id);
    await harness.orchestrator.idle();
    return mission;
  };
  const first = await merge("Show a word count on each note");
  const id = `${first.id}:model_choice:qa:claude-opus-5-5`;
  const link = { id: "exploration-1", projectId: project.id, number: 1 };
  const current = await harness.store.listRecommendations([project.id], { missionId: first.id });
  await harness.store.saveRecommendations(first.id, current.map((entry) => (entry.id === id ? { ...entry, exploration: link } : entry)));
  await merge("Export notes as PDF");
  const kept = (await harness.store.listRecommendations([project.id], { missionId: first.id })).find((entry) => entry.id === id);
  assert.equal(kept?.status, undefined);
  assert.deepEqual(kept?.exploration, link);
  assert.ok((await harness.service.recommendations(OWNER)).some((entry) => entry.id === id));
});

test("completion hook: merging starts the analysis in the background, without waiting for it", async () => {
  const started: string[] = [];
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => (finish = resolve));
  const harness = createHarness({
    recommend: async (missionId) => {
      started.push(missionId);
      await gate;
    },
  });
  const project = await harness.createProject();
  const number = await harness.request(project, "Show a word count on each note");
  const current = (await harness.store.getMissionByNumber(project.id, number))!;
  assert.equal(current.status, "ready_to_merge");
  assert.deepEqual(started, []);

  // The merge and the steps after it complete while the analysis is still running.
  const merged = await harness.service.executeMerge(OWNER, project.slug, current.id);
  assert.equal(merged.result.ok, true);
  await harness.settle(project);
  assert.equal((await harness.store.getMissionByNumber(project.id, number))?.status, "ready_for_release");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, [current.id]);

  finish();
  await harness.orchestrator.idle();
  assert.deepEqual(started, [current.id]);
});

test("completion hook: the default analysis stores the merged mission's recommendations; a failing one is only logged", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const number = await harness.request(project, "Show a word count on each note");
  const current = (await harness.store.getMissionByNumber(project.id, number))!;
  await harness.store.saveRun(run({ role: "qa", projectId: project.id, missionId: current.id, startedAt: at(1), model: "claude-opus-5-5", usage: usage(6, { inputTokens: 1_000_000, outputTokens: 100_000 }) }));
  await harness.service.executeMerge(OWNER, project.slug, current.id);
  await harness.orchestrator.idle();
  const stored = await harness.store.listRecommendations([project.id], { missionId: current.id });
  assert.ok(stored.some((entry) => entry.category === "model_choice" && entry.missionId === current.id));

  const logged: string[] = [];
  const failing = createHarness({ recommend: async () => Promise.reject(new Error("store down")), logger: { log: (_level, event) => logged.push(event) } });
  const other = await failing.createProject();
  const second = await failing.request(other, "Show a word count on each note");
  const merged = await failing.service.executeMerge(OWNER, other.slug, (await failing.store.getMissionByNumber(other.id, second))!.id);
  assert.equal(merged.result.ok, true);
  await failing.orchestrator.idle();
  assert.ok(logged.includes("control.recommendations_failed"));
});

test("completion hook: a PR merged directly on GitHub starts the analysis too", async () => {
  const started: string[] = [];
  const github = new FakeGitHub();
  const harness = createHarness({ github, recommend: async (missionId) => started.push(missionId) });
  const project = await harness.createProject({}, simulationTeam({ developer: "claude-code" }));
  const number = await harness.request(project, "Add keyboard shortcuts to the notes list");
  const current = (await harness.store.getMissionByNumber(project.id, number))!;
  const pr = github.openPullRequest({ title: "Shortcuts", body: `Kairen-Mission: ${current.id}`, branch: "feature/shortcuts", files: ["src/a.ts"], checks: "pending" });
  await harness.settle(project);
  assert.deepEqual(started, []);

  await github.mergePullRequest(pr);
  await harness.settle(project);
  await harness.settle(project);
  await harness.orchestrator.idle();
  assert.deepEqual(started, [current.id]);
});

test("completion hook: an analysis the process never ran stays pending and runs when the project next advances", async () => {
  let time = Date.parse("2026-09-28T10:00:00.000Z");
  const dropped: Array<() => Promise<void>> = [];
  // The background task is dropped: the invocation ended before it ran.
  const harness = createHarness({ now: () => new Date(time), background: (task) => dropped.push(task) });
  const project = await harness.createProject();
  const number = await harness.request(project, "Show a word count on each note");
  const current = (await harness.store.getMissionByNumber(project.id, number))!;
  await harness.store.saveRun(run({ role: "qa", projectId: project.id, missionId: current.id, startedAt: at(1), model: "claude-opus-5-5", usage: usage(6, { inputTokens: 1_000_000, outputTokens: 100_000 }) }));
  await harness.service.executeMerge(OWNER, project.slug, current.id);
  assert.equal(dropped.length, 2, "the analysis, and the look for repeated defects (skill-learning.ts)");
  assert.equal((await harness.store.getRecommendationJob(current.id))?.status, "pending");

  // Within the grace period the background run still has, reconciliation leaves it alone.
  await harness.settle(project);
  assert.deepEqual(await harness.store.listRecommendations([project.id], { missionId: current.id }), []);

  time += ANALYSIS_GRACE_MS;
  await harness.settle(project);
  const stored = await harness.store.listRecommendations([project.id], { missionId: current.id });
  assert.ok(stored.some((entry) => entry.category === "model_choice"));
  const job = await harness.store.getRecommendationJob(current.id);
  assert.equal(job?.status, "done");
  assert.equal(job?.attempts, 1);

  // Done: later advances do not analyze it again.
  time += 60 * 60_000;
  await harness.settle(project);
  assert.equal((await harness.store.getRecommendationJob(current.id))?.attempts, 1);
});

test("completion hook: a failed analysis is retried with backoff until it succeeds, and given up after the last attempt", async () => {
  let time = Date.parse("2026-09-28T10:00:00.000Z");
  let failures = 2;
  const calls: string[] = [];
  const harness = createHarness({
    now: () => new Date(time),
    recommend: async (missionId) => {
      calls.push(missionId);
      if (failures-- > 0) throw new Error("store down");
    },
  });
  const project = await harness.createProject();
  const number = await harness.request(project, "Show a word count on each note");
  const current = (await harness.store.getMissionByNumber(project.id, number))!;
  await harness.service.executeMerge(OWNER, project.slug, current.id);
  await harness.orchestrator.idle();
  assert.equal(calls.length, 1);
  let job = (await harness.store.getRecommendationJob(current.id))!;
  assert.deepEqual([job.status, job.attempts, job.lastError, job.dueAt], ["pending", 1, "store down", new Date(time + analysisRetryDelayMs(1)).toISOString()]);

  // Not due yet: nothing runs.
  await harness.settle(project);
  assert.equal(calls.length, 1);

  time += analysisRetryDelayMs(1);
  await harness.settle(project);
  assert.equal(calls.length, 2);
  assert.equal((await harness.store.getRecommendationJob(current.id))?.attempts, 2);

  time += analysisRetryDelayMs(2);
  await harness.settle(project);
  assert.equal(calls.length, 3);
  job = (await harness.store.getRecommendationJob(current.id))!;
  assert.deepEqual([job.status, job.attempts], ["done", 3]);

  // One that keeps failing is given up after the last attempt.
  const failing = createHarness({ now: () => new Date(time), recommend: async () => Promise.reject(new Error("broken")) });
  const other = await failing.createProject();
  const second = (await failing.store.getMissionByNumber(other.id, await failing.request(other, "Show a word count on each note")))!;
  await failing.service.executeMerge(OWNER, other.slug, second.id);
  await failing.orchestrator.idle();
  for (let attempt = 1; attempt < ANALYSIS_MAX_ATTEMPTS; attempt += 1) {
    time += analysisRetryDelayMs(attempt);
    await failing.settle(other);
  }
  job = (await failing.store.getRecommendationJob(second.id))!;
  assert.deepEqual([job.status, job.attempts], ["failed", ANALYSIS_MAX_ATTEMPTS]);
  time += 24 * 60 * 60_000;
  await failing.settle(other);
  assert.equal((await failing.store.getRecommendationJob(second.id))?.attempts, ANALYSIS_MAX_ATTEMPTS);
});

test("scheduled processor: a lost analysis is recovered without the project advancing again", async () => {
  let time = Date.parse("2026-09-28T10:00:00.000Z");
  const dropped: Array<() => Promise<void>> = [];
  // The background task is dropped: the invocation ended before it ran.
  const harness = createHarness({ now: () => new Date(time), background: (task) => dropped.push(task) });
  const project = await harness.createProject();
  const number = await harness.request(project, "Show a word count on each note");
  const current = (await harness.store.getMissionByNumber(project.id, number))!;
  await harness.store.saveRun(run({ role: "qa", projectId: project.id, missionId: current.id, startedAt: at(1), model: "claude-opus-5-5", usage: usage(6, { inputTokens: 1_000_000, outputTokens: 100_000 }) }));
  await harness.service.executeMerge(OWNER, project.slug, current.id);
  assert.equal(dropped.length, 2, "the analysis, and the look for repeated defects (skill-learning.ts)");

  // Only the scheduled call from here on: the project never advances again.
  const secret = "cron-secret-for-tests";
  const call = () => processRecommendationJobsResponse(harness.orchestrator, secret, `Bearer ${secret}`);
  let response = await call();
  assert.deepEqual([response.status, await response.json()], [200, { processed: 0 }]);
  assert.equal((await harness.store.getRecommendationJob(current.id))?.status, "pending");

  time += ANALYSIS_GRACE_MS;
  response = await call();
  assert.deepEqual([response.status, await response.json()], [200, { processed: 1 }]);
  const job = await harness.store.getRecommendationJob(current.id);
  assert.deepEqual([job?.status, job?.attempts], ["done", 1]);
  assert.ok((await harness.store.listRecommendations([project.id], { missionId: current.id })).some((entry) => entry.category === "model_choice"));

  // Done: the next scheduled calls leave it alone.
  time += 24 * 60 * 60_000;
  response = await call();
  assert.deepEqual(await response.json(), { processed: 0 });
  assert.equal((await harness.store.getRecommendationJob(current.id))?.attempts, 1);
});

test("scheduled processor: retries a failed job once due, and refuses calls without the cron secret", async () => {
  let time = Date.parse("2026-09-28T10:00:00.000Z");
  let failures = 1;
  const calls: string[] = [];
  const harness = createHarness({
    now: () => new Date(time),
    recommend: async (missionId) => {
      calls.push(missionId);
      if (failures-- > 0) throw new Error("store down");
    },
  });
  const project = await harness.createProject();
  const current = (await harness.store.getMissionByNumber(project.id, await harness.request(project, "Show a word count on each note")))!;
  await harness.service.executeMerge(OWNER, project.slug, current.id);
  await harness.orchestrator.idle();
  assert.equal((await harness.store.getRecommendationJob(current.id))?.status, "pending");

  assert.equal((await processRecommendationJobsResponse(harness.orchestrator, undefined, "Bearer anything")).status, 503);
  assert.equal((await processRecommendationJobsResponse(harness.orchestrator, "right-secret", "Bearer wrong-secret")).status, 401);
  assert.equal((await processRecommendationJobsResponse(harness.orchestrator, "right-secret", null)).status, 401);
  assert.equal(calls.length, 1);

  time += analysisRetryDelayMs(1);
  assert.equal(await harness.orchestrator.processDueRecommendationJobs(), 1);
  assert.equal(calls.length, 2);
  assert.equal((await harness.store.getRecommendationJob(current.id))?.status, "done");
});

test("reconciliation analyzes a merged mission that has no job at all", async () => {
  const analyzed: string[] = [];
  const harness = createHarness({ recommend: async (missionId) => analyzed.push(missionId) });
  const project = await harness.createProject();
  const merged = makeMission(7, { id: "old", projectId: project.id, status: "released", history: [change("ready_to_merge", "merged", 1), change("merged", "ready_for_release", 2)] });
  await harness.store.createMission(merged);
  await harness.orchestrator.reconcileRecommendations(project.id);
  assert.deepEqual(analyzed, ["old"]);
  assert.equal((await harness.store.getRecommendationJob("old"))?.status, "done");
});

test("GET /api/recommendations: the owner's list, narrowed by project and mission, with its errors", async () => {
  const listed: Array<{ project?: string; mission?: number }> = [];
  const recommendation = { id: "mission-1:rework:rounds", projectSlug: "snapnotes" } as Recommendation & { projectSlug: string };
  const service = {
    recommendations: async (_owner: string, filter: { project?: string; mission?: number } = {}) => {
      listed.push(filter);
      if (filter.project === "gone") throw new NotFoundError("Project not found");
      return [recommendation];
    },
  };
  const all = await listRecommendationsResponse(service, OWNER, "https://kairen.test/api/recommendations");
  assert.equal(all.status, 200);
  assert.deepEqual(await all.json(), { recommendations: [recommendation] });
  assert.equal((await listRecommendationsResponse(service, OWNER, "https://kairen.test/api/recommendations?project=snapnotes&mission=3")).status, 200);
  assert.deepEqual(listed, [
    { project: undefined, mission: undefined },
    { project: "snapnotes", mission: 3 },
  ]);
  assert.equal((await listRecommendationsResponse(service, OWNER, "https://kairen.test/api/recommendations?project=snapnotes&mission=x")).status, 400);
  assert.equal((await listRecommendationsResponse(service, OWNER, "https://kairen.test/api/recommendations?mission=3")).status, 400);
  assert.equal((await listRecommendationsResponse(service, OWNER, "https://kairen.test/api/recommendations?project=gone")).status, 404);
});

test("the service lists only the owner's recommendations", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  const number = await harness.request(project, "Show a word count on each note");
  const current = (await harness.store.getMissionByNumber(project.id, number))!;
  const stamped: Recommendation = { id: `${current.id}:timeline:blocked`, projectId: project.id, missionId: current.id, missionNumber: number, category: "timeline", title: "t", rationale: "r", createdAt: at(1) };
  await harness.store.saveRecommendations(current.id, [stamped]);
  assert.deepEqual(await harness.service.recommendations(OWNER), [{ ...stamped, projectSlug: project.slug }]);
  assert.equal((await harness.service.recommendations(OWNER, { project: project.slug, mission: number })).length, 1);
  assert.deepEqual(await harness.service.recommendations("someone-else"), []);
  await assert.rejects(harness.service.recommendations("someone-else", { project: project.slug }), NotFoundError);
});

test("every listed recommendation carries its project's slug, so it can link to its mission", async () => {
  const harness = createHarness();
  const snapnotes = await harness.createProject();
  const atlas = await harness.createProject({ name: "Atlas" });
  const made = (project: Project, number: number): Recommendation => ({ id: `${project.id}-${number}:timeline:blocked`, projectId: project.id, missionId: `${project.id}-${number}`, missionNumber: number, category: "timeline", title: "t", rationale: "r", createdAt: at(number) });
  await harness.store.saveRecommendations(`${snapnotes.id}-1`, [made(snapnotes, 1)]);
  await harness.store.saveRecommendations(`${atlas.id}-2`, [made(atlas, 2)]);
  // A recommendation whose project the owner's list doesn't know is left out rather than listed without a route.
  const listRecommendations = harness.store.listRecommendations.bind(harness.store);
  harness.store.listRecommendations = async (ids, options) => [...(await listRecommendations(ids, options)), { ...made(snapnotes, 3), projectId: "unknown" }];
  const listed = await harness.service.recommendations(OWNER);
  assert.deepEqual(
    listed.map((recommendation) => [recommendation.missionNumber, recommendation.projectSlug]),
    [
      [2, atlas.slug],
      [1, snapnotes.slug],
    ],
  );
  assert.ok(listed.every((recommendation) => recommendation.projectSlug.length > 0));
});

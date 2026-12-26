import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse } from "@/lib/council/providers";
import type { BusinessCoachAction, BusinessCoachOutput } from "./agents/contracts";
import { createLanguageModelProvider } from "./agents/language-model";
import { hasNoRevenue, maxTechnicalActions, validateCoachOutput } from "./business-coach";
import type { AgentRole, Project } from "./domain/types";
import { NotFoundError, ValidationError } from "./service";
import { createHarness, OWNER, simulationTeam, type Harness } from "./test-harness";
import { makeMission } from "./testing";

const MODEL = { id: "anthropic.sonnet", label: "Claude Sonnet 5", provider: "anthropic" as const, model: "claude-sonnet-5", effort: true };

function action(rank: number, overrides: Partial<BusinessCoachAction> = {}): BusinessCoachAction {
  return {
    rank,
    kind: "commercial",
    title: `Action ${rank}`,
    rationale: `Why action ${rank}.`,
    estimatedMonthlyRevenueUsd: 1000 - rank * 100,
    unblocksSelling: "",
    ...overrides,
  };
}

function output(actions: BusinessCoachAction[], summary = "You have spent $12.50 and earned nothing so far."): BusinessCoachOutput {
  return { summary, actions };
}

/** A language-model coach on a fake model that answers `outputs` in turn. */
function scriptedCoach(outputs: unknown[]) {
  const requests: ModelRequest<unknown>[] = [];
  const adapter: ModelAdapter = {
    provider: "anthropic",
    async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
      requests.push(request as ModelRequest<unknown>);
      const next = outputs.shift();
      const parsed = request.response?.validate ? request.response.validate(next) : (next as T);
      return { output: parsed, rawText: JSON.stringify(next), provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, usage: { inputTokens: 1000, outputTokens: 200 } };
    },
  };
  const registry = new ModelRegistry([{ id: MODEL.id, label: MODEL.label, provider: "anthropic", model: MODEL.model, family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }]);
  return { provider: createLanguageModelProvider(new ModelGateway(registry, [adapter])), requests };
}

/** Seats `agentId` as the Business Coach, straight in the store: the service would refuse an agent that cannot act as one. */
async function seatCoach(harness: Harness, agentId?: string): Promise<void> {
  const current = (await harness.store.getOwnerTeam(OWNER))!;
  const team = current.team.filter((seat) => seat.role !== "business_coach");
  await harness.store.saveOwnerTeam({ ...current, team: agentId ? [...team, { role: "business_coach" as AgentRole, agentId }] : team });
}

/** A project that shipped one release, spent $12.50 and states no revenue. */
async function coachedProject(harness: Harness, revenue = "$0"): Promise<Project> {
  const created = await harness.createProject({ brief: "Snapnotes turns screenshots into searchable notes for freelance designers." });
  const project = await harness.store.updateProject({ ...created, businessContext: { stage: "launched", targetCustomer: "freelance designers", plannedPrice: "$9/month", currentRevenue: revenue } });
  const mission = makeMission(1, { projectId: project.id, status: "released", title: "Share notes by link", spec: { summary: "Notes can be shared by a public link.", acceptanceCriteria: [], impactedAreas: [], designRequired: false, strategy: "", outOfScope: [] } });
  await harness.store.createMission(mission);
  await harness.store.createMission(makeMission(2, { id: "m-2", projectId: project.id, status: "in_progress", title: "Dark mode" }));
  await harness.store.createRelease({ id: "r-1", projectId: project.id, version: "1.0.0", status: "released", missionIds: [mission.id], createdAt: "2026-09-01T00:00:00.000Z", releasedAt: "2026-09-02T00:00:00.000Z", revision: 1 });
  await harness.store.saveRun({
    id: "run-1",
    projectId: project.id,
    missionId: mission.id,
    role: "product_owner",
    agentId: "claude",
    status: "succeeded",
    activity: "Refining",
    usage: { calls: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 12.5, unpricedCalls: 0 },
    startedAt: "2026-09-01T00:00:00.000Z",
  });
  return project;
}

function coachHarness(outputs: unknown[]) {
  const coach = scriptedCoach(outputs);
  const harness = createHarness({ models: [MODEL], providers: { anthropic: coach.provider } });
  return { harness, requests: coach.requests };
}

// ----- validation --------------------------------------------------------------------

test("an output of 3 to 5 actions, at least half commercial and ranked by estimated revenue, is kept in rank order", () => {
  const five = validateCoachOutput(output([action(2), action(1), action(3, { kind: "technical", unblocksSelling: "Nobody can pay without checkout" }), action(4), action(5, { kind: "technical", unblocksSelling: "Invoices" })]));
  assert.deepEqual(five.actions.map((kept) => kept.rank), [1, 2, 3, 4, 5]);
  assert.equal(five.actions[0].unblocksSelling, undefined, "a commercial action carries no unblocksSelling");
  assert.equal(five.actions[2].unblocksSelling, "Nobody can pay without checkout");
  assert.equal(validateCoachOutput(output([action(1), action(2), action(3)])).actions.length, 3);
  assert.deepEqual([3, 4, 5].map(maxTechnicalActions), [1, 2, 2]);
});

test("an output with fewer than 3 or more than 5 actions, too many technical ones or a rank that does not follow the revenue estimate is rejected", () => {
  assert.throws(() => validateCoachOutput(output([action(1), action(2)])), /proposed 2 actions; 3 to 5 are required/);
  assert.throws(() => validateCoachOutput(output([1, 2, 3, 4, 5, 6].map((rank) => action(rank)))), /proposed 6 actions; 3 to 5 are required/);
  const technical = (rank: number) => action(rank, { kind: "technical", unblocksSelling: "Checkout" });
  assert.throws(() => validateCoachOutput(output([action(1), technical(2), technical(3)])), /2 technical actions out of 3; at most 1/);
  assert.throws(() => validateCoachOutput(output([action(1), technical(2), technical(3), technical(4)])), /3 technical actions out of 4; at most 2/);
  assert.throws(() => validateCoachOutput(output([action(1), action(2), action(3, { kind: "technical" })])), /does not say what selling it unblocks/);
  assert.throws(() => validateCoachOutput(output([action(1), action(2), action(2)])), /ranks must run from 1 to 3/);
  assert.throws(() => validateCoachOutput(output([action(1), action(2, { estimatedMonthlyRevenueUsd: 5000 }), action(3)])), /not ranked by their estimated revenue impact/);
  assert.throws(() => validateCoachOutput(output([action(1), action(2), action(3)], "  ")), /no summary/);
});

test("no revenue is none stated or a stated zero; a non-zero figure is revenue", () => {
  for (const none of [undefined, "", "0", "$0", "0 € MRR", "none", "No revenue yet"]) assert.equal(hasNoRevenue(none), true, String(none));
  for (const some of ["$1,200 MRR", "10 customers", "$0.50"]) assert.equal(hasNoRevenue(some), false, some);
});

// ----- running the coach -------------------------------------------------------------------

test("launching the coach sends the business context, the cumulative cost and what shipped, and stores its ranked actions for the next read", async () => {
  const answer = output([action(1), action(2, { kind: "technical", unblocksSelling: "Nobody can pay: there is no checkout" }), action(3), action(4)]);
  const { harness, requests } = coachHarness([answer]);
  const project = await coachedProject(harness);
  await seatCoach(harness, "claude");

  const { run } = await harness.service.runBusinessCoach(OWNER, project.slug);
  assert.deepEqual(run.actions.map((kept) => [kept.rank, kept.kind]), [[1, "commercial"], [2, "technical"], [3, "commercial"], [4, "commercial"]]);
  assert.equal(run.spentUsd, 12.5);
  assert.equal(run.noRevenue, true);
  assert.equal(run.revenue, "$0");
  assert.equal(run.agentId, "claude");

  const [request] = requests;
  assert.equal(request.response?.name, "business_coach");
  assert.match(request.system ?? "", /at least half of the actions are kind "commercial"/);
  assert.match(request.system ?? "", /Always state the amount spent so far/);
  const prompt = request.user;
  assert.match(prompt, /The project has cost \$12\.50 in agent runs so far\. It has earned no revenue yet: \$12\.50 spent, \$0 earned\./);
  assert.match(prompt, /Stage: launched/);
  assert.match(prompt, /Target customer: freelance designers/);
  assert.match(prompt, /Planned price: \$9\/month/);
  assert.match(prompt, /Current revenue: \$0/);
  assert.match(prompt, /1\.0\.0 \(2026-09-02\): 1 missions/);
  assert.match(prompt, /#1 \[feature\] Share notes by link: Notes can be shared by a public link\./);
  assert.doesNotMatch(prompt, /Dark mode/, "a mission not released is not what shipped");
  assert.match(prompt, /freelance designers\./, "the brief");

  // After a reload: the same run, read back.
  const view = await harness.service.businessCoach(OWNER, project.slug);
  assert.deepEqual(view.latest, run);
  assert.deepEqual(view.seat, { available: true, agent: "Claude" });
  const runs = await harness.store.listRuns(project.id);
  assert.equal(runs.find((agentRun) => agentRun.role === "business_coach")?.status, "succeeded");
});

test("with revenue stated, the prompt does not claim there is none", async () => {
  const { harness, requests } = coachHarness([output([action(1), action(2), action(3)])]);
  const project = await coachedProject(harness, "$1,200 MRR");
  await seatCoach(harness, "claude");
  const { run } = await harness.service.runBusinessCoach(OWNER, project.slug);
  assert.equal(run.noRevenue, false);
  assert.doesNotMatch(requests[0].user, /earned no revenue/);
});

test("an output out of bounds is rejected with its reason and nothing is stored", async () => {
  const technical = (rank: number) => action(rank, { kind: "technical", unblocksSelling: "Checkout" });
  const { harness } = coachHarness([output([action(1), action(2)]), output([1, 2, 3, 4, 5, 6].map((rank) => action(rank))), output([action(1), technical(2), technical(3)])]);
  const project = await coachedProject(harness);
  await seatCoach(harness, "claude");

  await assert.rejects(harness.service.runBusinessCoach(OWNER, project.slug), (error: unknown) => error instanceof ValidationError && /Claude: The coach proposed 2 actions/.test(error.message));
  await assert.rejects(harness.service.runBusinessCoach(OWNER, project.slug), /proposed 6 actions/);
  await assert.rejects(harness.service.runBusinessCoach(OWNER, project.slug), /2 technical actions out of 3/);
  assert.deepEqual(await harness.store.listCoachRuns(project.id), []);
  assert.equal((await harness.service.businessCoach(OWNER, project.slug)).latest, undefined);
  const coachRuns = (await harness.store.listRuns(project.id)).filter((agentRun) => agentRun.role === "business_coach");
  assert.deepEqual(coachRuns.map((agentRun) => agentRun.status), ["failed", "failed", "failed"]);
});

test("when the Coach seat's agent is unavailable, the run fails with the reason and no other agent or simulation runs", async () => {
  // Claude is seated, but this deployment has no language model.
  const bare = createHarness();
  const project = await coachedProject(bare);
  await seatCoach(bare, "claude");
  await assert.rejects(bare.service.runBusinessCoach(OWNER, project.slug), /^ValidationError: Sofia · Business Coach cannot run: Claude is unavailable/);
  assert.equal((await bare.service.businessCoach(OWNER, project.slug)).seat.available, false);

  // No seat at all.
  await seatCoach(bare);
  await assert.rejects(bare.service.runBusinessCoach(OWNER, project.slug), /Sofia · Business Coach cannot run: Sofia · Business Coach has no seat on the team/);

  // The simulation cannot stand in.
  await seatCoach(bare, "simulation");
  await assert.rejects(bare.service.runBusinessCoach(OWNER, project.slug), /Sofia · Business Coach cannot run: Simulation cannot act as Sofia · Business Coach/);

  assert.deepEqual(await bare.store.listCoachRuns(project.id), []);
  assert.equal((await bare.store.listRuns(project.id)).some((agentRun) => agentRun.role === "business_coach"), false, "no agent ran");
  assert.equal(simulationTeam().some((seat) => seat.role === "business_coach"), false);
});

test("'Open an exploration' opens one on the project whose first message is the recommendation, and the action stays as it was", async () => {
  const { harness } = coachHarness([output([action(1, { title: "Call ten freelance designers", rationale: "They are the target customer." }), action(2, { kind: "technical", unblocksSelling: "Taking the first payment" }), action(3)])]);
  const project = await coachedProject(harness);
  await seatCoach(harness, "claude");
  const { run } = await harness.service.runBusinessCoach(OWNER, project.slug);

  const { exploration } = await harness.service.exploreCoachAction(OWNER, project.slug, run.id, 1);
  assert.equal(exploration.projectId, project.id);
  const [first] = exploration.messages;
  assert.equal(first.author, "human");
  assert.match(first.content, /The Business Coach recommends: Call ten freelance designers/);
  assert.match(first.content, /Why: They are the target customer\./);
  assert.equal((await harness.service.exploration(OWNER, project.slug, exploration.number)).exploration.id, exploration.id);

  const technical = await harness.service.exploreCoachAction(OWNER, project.slug, run.id, 2);
  assert.match(technical.exploration.messages[0].content, /Unblocks selling: Taking the first payment/);

  assert.deepEqual((await harness.service.businessCoach(OWNER, project.slug)).latest, run, "the actions are unchanged and still listed");
});

test("'Keep as idea' creates an idea with the action's title and rationale, listed in the Ideas list; the action stays as it was", async () => {
  const { harness } = coachHarness([output([action(1), action(2, { title: "Publish the price", rationale: "Anchor the offer before the first call." }), action(3)])]);
  const project = await coachedProject(harness);
  await seatCoach(harness, "claude");
  const { run } = await harness.service.runBusinessCoach(OWNER, project.slug);

  const { idea } = await harness.service.keepCoachActionAsIdea(OWNER, project.slug, run.id, 2);
  assert.equal(idea.title, "Publish the price");
  assert.equal(idea.summary, "Anchor the offer before the first call.");
  assert.equal(idea.status, "saved");
  const listed = (await harness.service.ideas(OWNER)).find((candidate) => candidate.id === idea.id);
  assert.equal(listed?.title, "Publish the price");
  assert.equal(listed?.projectSlug, project.slug);
  const backing = await harness.service.exploration(OWNER, project.slug, idea.exploration.number);
  assert.match(backing.exploration.messages[0].content, /The Business Coach recommends: Publish the price/);

  assert.deepEqual((await harness.service.businessCoach(OWNER, project.slug)).latest, run, "the actions are unchanged and still listed");
});

test("the language-model coach implements assessBacklog and returns a value and rationale per item", async () => {
  const coach = scriptedCoach([{ values: [{ id: "i-1", monthlyValueUsd: 250, rationale: "Designers pay for it" }] }]);
  assert.equal(typeof coach.provider.assessBacklog, "function");
  const harness = createHarness({ models: [MODEL] });
  const project = await harness.createProject();
  const result = await coach.provider.assessBacklog!(
    { project, assignment: { role: "business_coach", agentId: "claude" }, model: MODEL.id },
    { brief: "b", knowledge: "k", items: [{ id: "i-1", title: "Export", summary: "PDF", size: "small", files: [], estimatedCostUsd: 2 }] },
  );
  assert.deepEqual(result.values, [{ id: "i-1", monthlyValueUsd: 250, rationale: "Designers pay for it" }]);
  assert.equal(coach.requests[0].response?.name, "backlog_assessment");
});

test("a coach action that does not exist, or is another owner's, is not found and creates nothing", async () => {
  const { harness } = coachHarness([output([action(1), action(2), action(3)])]);
  const project = await coachedProject(harness);
  await seatCoach(harness, "claude");
  const { run } = await harness.service.runBusinessCoach(OWNER, project.slug);

  await assert.rejects(harness.service.exploreCoachAction(OWNER, project.slug, run.id, 9), NotFoundError);
  await assert.rejects(harness.service.keepCoachActionAsIdea(OWNER, project.slug, "another-run", 1), NotFoundError);
  await assert.rejects(harness.service.keepCoachActionAsIdea("someone-else", project.slug, run.id, 1), NotFoundError);
  assert.deepEqual(await harness.store.listExplorations(project.id), []);
  assert.deepEqual(await harness.service.ideas(OWNER), []);
});

import assert from "node:assert/strict";
import test from "node:test";
import type { AgentProvider, FrictionLeadOutput, FrictionReviewOutput } from "./agents/contracts";
import { createSimulationProvider } from "./agents/simulation";
import type { Project } from "./domain/types";
import { validateFrictionOutput } from "./friction-review";
import { KAIREN_PLATFORM_PROJECT_SLUG } from "./recommendations";
import { NotFoundError, ValidationError } from "./service";
import { createHarness, OWNER } from "./test-harness";
import { makeMission } from "./testing";

const NOW = new Date("2026-10-03T12:00:00.000Z");

function lead(index: number, overrides: Partial<FrictionLeadOutput> = {}): FrictionLeadOutput {
  return { title: `Lead ${index}`, friction: `Friction ${index}`, signals: [`Signal ${index}`], improvement: `Improve ${index}`, ...overrides };
}

function leads(count: number): FrictionReviewOutput {
  return { leads: Array.from({ length: count }, (_, index) => lead(index + 1)) };
}

/** A simulation provider whose friction review answers `answer` and counts its calls. */
function counting(answer: () => Promise<FrictionReviewOutput> | FrictionReviewOutput) {
  const calls = { count: 0 };
  const provider: AgentProvider = {
    ...createSimulationProvider(),
    async reviewFriction(context) {
      calls.count += 1;
      context.onUsage?.({ provider: "anthropic", model: "claude-sonnet-5", inputTokens: 100, outputTokens: 20 } as Parameters<NonNullable<typeof context.onUsage>>[0]);
      return answer();
    },
  };
  return { provider, calls };
}

/** A project whose mission was sent back three times in the window: the digest has a signal. */
async function withFriction(harness: ReturnType<typeof createHarness>): Promise<Project> {
  const project = await harness.createProject();
  await harness.store.createMission(makeMission(1, { projectId: project.id, corrections: 3, updatedAt: "2026-10-01T00:00:00.000Z" }));
  return project;
}

function harnessWith(provider?: AgentProvider) {
  return createHarness({ now: () => NOW, providers: provider ? { simulation: provider } : undefined });
}

test("launching the review stores 3 to 5 leads with their date and a Product Owner run that is recorded", async () => {
  const { provider } = counting(() => leads(3));
  const harness = harnessWith(provider);
  const project = await withFriction(harness);

  const review = await harness.service.runFrictionReview(OWNER);
  assert.equal(review.leads.length, 3);
  assert.equal(review.createdAt, NOW.toISOString());
  assert.equal(review.status, "done");
  assert.ok(review.leads.every((stored) => stored.title && stored.friction && stored.signals.length > 0 && stored.improvement));

  const view = await harness.service.frictionReview(OWNER);
  assert.deepEqual(view.latest?.leads, review.leads);
  assert.equal(view.running, false);

  const runs = (await harness.store.listRuns(project.id)).filter((run) => run.role === "product_owner");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "succeeded");
  assert.equal(runs[0].id, review.id);
  assert.equal((await harness.store.listRunUsage(project.id)).some((run) => run.role === "product_owner" && !run.missionId), true, "the run is among those costs reads");
});

test("output with fewer than 3 or more than 5 leads, or a lead the schema rejects, is rejected and nothing is stored", async () => {
  for (const answer of [leads(2), leads(6), { leads: [lead(1), lead(2), lead(3, { signals: [] })] }, { leads: [lead(1), lead(2), lead(3, { improvement: " " })] }]) {
    const { provider } = counting(() => answer);
    const harness = harnessWith(provider);
    const project = await withFriction(harness);
    await assert.rejects(harness.service.runFrictionReview(OWNER), ValidationError);
    assert.deepEqual(await harness.store.listFrictionReviews(OWNER), []);
    assert.equal((await harness.service.frictionReview(OWNER)).running, false, "the marker is released");
    const runs = (await harness.store.listRuns(project.id)).filter((run) => run.role === "product_owner");
    assert.deepEqual(runs.map((run) => run.status), ["failed"]);
  }
  assert.throws(() => validateFrictionOutput({ leads: [] }), /proposed 0 leads; 3 to 5 are required/);
  assert.equal(validateFrictionOutput(leads(5)).length, 5);
});

test("a model output that fails the schema is rejected and a later launch can run", async () => {
  let answer: () => FrictionReviewOutput = () => {
    throw new Error("leads: expected an array");
  };
  const { provider } = counting(() => answer());
  const harness = harnessWith(provider);
  await withFriction(harness);
  await assert.rejects(harness.service.runFrictionReview(OWNER), /leads: expected an array/);
  assert.deepEqual(await harness.store.listFrictionReviews(OWNER), []);
  answer = () => leads(4);
  assert.equal((await harness.service.runFrictionReview(OWNER)).leads.length, 4);
});

test("with the Product Owner seat unavailable the review fails with an explicit message and no simulation stands in", async () => {
  const { provider, calls } = counting(() => leads(3));
  const unavailable = harnessWith(provider);
  await withFriction(unavailable);
  // Seated on Claude, which has no model configured in this deployment: the simulation is not substituted.
  const team = (await unavailable.store.getOwnerTeam(OWNER))!;
  await unavailable.store.saveOwnerTeam({ ...team, team: team.team.map((seat) => (seat.role === "product_owner" ? { ...seat, agentId: "claude" } : seat)) });

  await assert.rejects(unavailable.service.runFrictionReview(OWNER), (error: unknown) => error instanceof ValidationError && /friction review cannot run: .*unavailable/.test(error.message));
  assert.deepEqual(await unavailable.store.listFrictionReviews(OWNER), []);
  const view = await unavailable.service.frictionReview(OWNER);
  assert.equal(view.seat.available, false);
  assert.equal(calls.count, 0, "no other agent was called");
});

test("a Product Owner whose provider has no reviewFriction cannot run the review", async () => {
  const harness = harnessWith({ ...createSimulationProvider(), reviewFriction: undefined });
  await withFriction(harness);
  await assert.rejects(harness.service.runFrictionReview(OWNER), /no reviewFriction/);
});

test("with an empty digest the agent is not called and the page says there is not enough usage data", async () => {
  const { provider, calls } = counting(() => leads(3));
  const harness = harnessWith(provider);
  await harness.createProject();

  const view = await harness.service.frictionReview(OWNER);
  assert.equal(view.enoughData, false);
  await assert.rejects(harness.service.runFrictionReview(OWNER), /not enough usage data/);
  assert.equal(calls.count, 0);
  assert.deepEqual(await harness.store.listFrictionReviews(OWNER), []);
});

test("a launch while a review is running is refused without a second run; the lease expiring frees it", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { provider, calls } = counting(async () => {
    await gate;
    return leads(3);
  });
  const harness = harnessWith(provider);
  await withFriction(harness);

  const first = harness.service.runFrictionReview(OWNER);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal((await harness.service.frictionReview(OWNER)).running, true);
  await assert.rejects(harness.service.runFrictionReview(OWNER), /already running/);
  assert.equal(calls.count, 1);
  release();
  assert.equal((await first).leads.length, 3);
  assert.equal(calls.count, 1);
  assert.equal((await harness.service.frictionReview(OWNER)).running, false);

  // An abandoned marker whose lease expired does not block.
  const stale = { id: "stale", ownerId: OWNER, status: "running" as const, leaseExpiresAt: "2026-10-03T11:00:00.000Z", agentId: "simulation", leads: [], createdAt: "2026-10-03T10:50:00.000Z" };
  assert.equal(await harness.store.startFrictionReview(stale, "2026-10-03T10:50:00.000Z"), true);
  assert.equal(await harness.store.hasRunningFrictionReview(OWNER, NOW.toISOString()), false);
  assert.equal((await harness.service.runFrictionReview(OWNER)).leads.length, 3);
});

async function reviewed(options: { platform?: boolean } = {}) {
  const { provider } = counting(() => leads(3));
  const harness = harnessWith(provider);
  const platform = options.platform === false ? undefined : await harness.createProject({ name: "Kairen", slug: KAIREN_PLATFORM_PROJECT_SLUG });
  const project = await withFriction(harness);
  const review = await harness.service.runFrictionReview(OWNER);
  return { harness, platform, project, review };
}

test("'Ouvrir une exploration' opens an exploration in the Kairen platform project seeded with the lead; the lead stays and no mission is created", async () => {
  const { harness, platform, project, review } = await reviewed();
  const missions = (await harness.store.listMissions(project.id)).length;

  const { project: opened, exploration } = await harness.service.exploreFrictionLead(OWNER, review.id, 1);
  assert.equal(opened.id, platform!.id);
  assert.equal(exploration.projectId, platform!.id);
  const [first] = exploration.messages;
  assert.equal(first.author, "human");
  assert.match(first.content, /friction review proposes: Lead 2/);
  assert.match(first.content, /Friction observed: Friction 2/);
  assert.match(first.content, /Proposed improvement: Improve 2/);

  assert.deepEqual((await harness.service.frictionReview(OWNER)).latest, review, "the leads are unchanged and still listed");
  assert.equal((await harness.store.listMissions(project.id)).length, missions);
  assert.deepEqual(await harness.store.listMissions(platform!.id), []);
});

test("'Garder en idée' creates an idea with the lead's title and rationale; the lead stays and no mission is created", async () => {
  const { harness, platform, project, review } = await reviewed();
  const missions = (await harness.store.listMissions(project.id)).length;

  const { idea } = await harness.service.keepFrictionLeadAsIdea(OWNER, review.id, 0);
  assert.equal(idea.title, "Lead 1");
  assert.match(idea.summary, /Friction 1/);
  assert.match(idea.summary, /Improve 1/);
  assert.equal(idea.status, "saved");
  assert.equal(idea.projectId, platform!.id);
  const listed = (await harness.service.ideas(OWNER)).find((candidate) => candidate.id === idea.id);
  assert.equal(listed?.title, "Lead 1");

  assert.deepEqual((await harness.service.frictionReview(OWNER)).latest, review, "the leads are unchanged and still listed");
  assert.equal((await harness.store.listMissions(project.id)).length, missions);
  assert.deepEqual(await harness.store.listMissions(platform!.id), []);
});

test("without the Kairen platform project, opening an exploration fails with an explicit message and creates nothing", async () => {
  const { harness, project, review } = await reviewed({ platform: false });

  await assert.rejects(harness.service.exploreFrictionLead(OWNER, review.id, 0), (error) => error instanceof ValidationError && /Create the Kairen project/.test(error.message));
  await assert.rejects(harness.service.keepFrictionLeadAsIdea(OWNER, review.id, 0), ValidationError);
  assert.deepEqual(await harness.store.listExplorations(project.id), []);
  assert.deepEqual(await harness.service.ideas(OWNER), []);
  assert.deepEqual((await harness.service.frictionReview(OWNER)).latest, review);
});

test("an unknown review, a lead out of range or another owner's review is not found", async () => {
  const { harness, review } = await reviewed();

  await assert.rejects(harness.service.exploreFrictionLead(OWNER, "nope", 0), NotFoundError);
  await assert.rejects(harness.service.exploreFrictionLead(OWNER, review.id, 9), NotFoundError);
  await assert.rejects(harness.service.keepFrictionLeadAsIdea("someone-else", review.id, 0), NotFoundError);
  assert.deepEqual(await harness.service.ideas(OWNER), []);
});

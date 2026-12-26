import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry } from "@/lib/council/providers";
import { createLanguageModelProvider } from "./agents/language-model";
import { ValidationError } from "./service";
import { RevisionConflictError } from "./store/store";
import { createHarness as baseHarness, OWNER, simulationTeam } from "./test-harness";

/** Opus first, so a seat naming no model would land on it: the Business Coach still defaults to Sonnet. */
const MODELS = [
  { id: "anthropic.opus", label: "Claude Opus 5", provider: "anthropic" as const, model: "claude-opus-5", effort: true },
  { id: "anthropic.sonnet", label: "Claude Sonnet 5", provider: "anthropic" as const, model: "claude-sonnet-5", effort: true },
  { id: "anthropic.haiku", label: "Claude Haiku 4.5", provider: "anthropic" as const, model: "claude-haiku-4-5", effort: false },
];

/** Claude is configured, so it may fill a seat; nothing here calls a model. */
function createHarness() {
  return baseHarness({ models: MODELS, providers: { anthropic: createLanguageModelProvider(new ModelGateway(new ModelRegistry([]), [])) } });
}

// ----- one seat's agent, model and effort from its agent page ---------------------------------

test("saving one seat from its agent page replaces only that role's seat, keeping its instructions", async () => {
  const harness = createHarness();
  await harness.service.updateTeam(OWNER, simulationTeam().map((seat) => (seat.role === "qa" ? { ...seat, instructions: "Be strict." } : seat)));
  const before = await harness.service.teamEditor(OWNER);

  const saved = await harness.service.updateSeat(OWNER, "qa", { agentId: "claude", model: "anthropic.opus", effort: "high" }, before.revision);
  assert.equal(saved.revision, before.revision + 1);
  assert.deepEqual(
    saved.team.find((seat) => seat.role === "qa"),
    { role: "qa", agentId: "claude", model: "anthropic.opus", effort: "high", instructions: "Be strict." },
  );
  for (const seat of saved.team) {
    if (seat.role !== "qa") assert.deepEqual(seat, before.team.find((candidate) => candidate.role === seat.role), `${seat.role} is unchanged`);
  }

  // An effort the model takes none of is dropped, as the team's validation always did.
  const light = await harness.service.updateSeat(OWNER, "qa", { agentId: "claude", model: "anthropic.haiku", effort: "high" }, saved.revision);
  assert.deepEqual(light.team.find((seat) => seat.role === "qa"), { role: "qa", agentId: "claude", model: "anthropic.haiku", instructions: "Be strict." });
});

test("a seat saved at a stale team revision is refused with a conflict and changes nothing", async () => {
  const harness = createHarness();
  await harness.service.updateTeam(OWNER, simulationTeam());
  const stale = await harness.service.teamEditor(OWNER);
  const current = await harness.service.updateSeatInstructions(OWNER, "developer", "Prefer small commits.", stale.revision);

  await assert.rejects(harness.service.updateSeat(OWNER, "qa", { agentId: "claude", model: "anthropic.opus" }, stale.revision), RevisionConflictError);
  assert.deepEqual(await harness.service.ownerTeam(OWNER), current, "nothing was saved");
});

test("the Business Coach seat can be filled, on the lightest model by default, and emptied again; a required seat cannot be emptied", async () => {
  const harness = createHarness();
  await harness.service.updateTeam(OWNER, simulationTeam());
  const start = await harness.service.teamEditor(OWNER);
  assert.equal(start.team.some((seat) => seat.role === "business_coach"), false);

  const seated = await harness.service.updateSeat(OWNER, "business_coach", { agentId: "claude" }, start.revision);
  assert.deepEqual(seated.team.find((seat) => seat.role === "business_coach"), { role: "business_coach", agentId: "claude", model: "anthropic.haiku" });
  assert.equal(seated.team.length, start.team.length + 1, "the other seats stay");

  const emptied = await harness.service.updateSeat(OWNER, "business_coach", { agentId: "" }, seated.revision);
  assert.equal(emptied.team.some((seat) => seat.role === "business_coach"), false);
  assert.deepEqual(emptied.team, start.team.map(({ role, agentId }) => ({ role, agentId })), "the team is as it was");

  await assert.rejects(harness.service.updateSeat(OWNER, "qa", { agentId: "" }, emptied.revision), (error: unknown) => error instanceof ValidationError && error.field === "qa");
  assert.equal((await harness.service.ownerTeam(OWNER)).revision, emptied.revision, "nothing was saved");
});

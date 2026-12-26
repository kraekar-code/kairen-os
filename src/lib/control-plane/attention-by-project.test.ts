import assert from "node:assert/strict";
import test from "node:test";
import type { Decision } from "./domain/types";
import { createHarness, OWNER, simulationTeam } from "./test-harness";
import { at } from "./testing";

/** Veqi's opening message in the Assistant dock reads each project's attention items with attentionByProject (Missions #234, #242). */

function decision(id: string, projectId: string, createdAt: string): Decision {
  return { id, projectId, kind: "clarification", question: `Question ${id}?`, options: [{ id: "yes", label: "Yes" }], allowFreeText: false, status: "open", createdAt };
}

test("attentionByProject gives each of the owner's projects its own attention items, by slug", async () => {
  const harness = createHarness();
  const alpha = await harness.createProject({ name: "Alpha" }, simulationTeam());
  const beta = await harness.createProject({ name: "Beta" }, simulationTeam());
  await harness.store.saveDecision(decision("d-1", alpha.id, at(1)));
  await harness.store.saveDecision(decision("d-2", alpha.id, at(2)));

  const byProject = await harness.service.attentionByProject(OWNER);
  assert.deepEqual(byProject[alpha.slug].map((item) => item.key).sort(), ["decision:d-1", "decision:d-2"]);
  assert.equal(byProject[alpha.slug][0].category, "clarification");
  assert.deepEqual(byProject[beta.slug], []);
  assert.deepEqual(await harness.service.attentionByProject("someone-else"), {});
});

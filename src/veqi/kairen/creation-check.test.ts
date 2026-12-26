import assert from "node:assert/strict";
import test from "node:test";
import { EXECUTE_CREATE_MISSION_TOOL } from "@/lib/control-plane/assistant";
import { claimedCreations, creationWarning, emptyCreationLedger, recordCreation } from "./creation-check";

const missing = async () => false;

test("claimedCreations reads the mission numbers an answer says were created", () => {
  assert.deepEqual(claimedCreations("C'est fait : la mission #430 « Autopilot » est créée."), [430]);
  assert.deepEqual(claimedCreations("Mission n°12 created — the Product Owner is refining it."), [12]);
  assert.deepEqual(claimedCreations("La mission #12 est en revue."), []);
});

test("an answer announcing a mission no call created, and that does not exist, gets a warning", async () => {
  const warning = await creationWarning("J'ai créé la mission #430.", emptyCreationLedger(), missing);
  assert.equal(warning, '⚠️ Check: mission #430 does not exist, nothing was created. Try again, or create it from "+ New mission".');
  assert.match((await creationWarning("Missions created: mission #430, mission #431.", emptyCreationLedger(), missing)) ?? "", /missions #430, #431 do not exist/);
});

test("a mission the turn created, or one that exists already, gets no warning", async () => {
  const ledger = emptyCreationLedger();
  recordCreation(ledger, EXECUTE_CREATE_MISSION_TOOL, { kind: "result", content: { status: "done", message: "ok", number: 430 } });
  assert.equal(await creationWarning("Mission #430 créée.", ledger, missing), undefined);
  assert.equal(await creationWarning("La mission #12 créée hier avance.", emptyCreationLedger(), async () => true), undefined);
});

test("a failed creation the answer keeps quiet about gets a warning with its reason", async () => {
  const ledger = emptyCreationLedger();
  recordCreation(ledger, EXECUTE_CREATE_MISSION_TOOL, { kind: "result", content: { status: "error", message: "Error: database timeout" } });
  assert.match((await creationWarning("C'est noté, je m'en occupe.", ledger, missing)) ?? "", /creating the mission failed \(Error: database timeout\), nothing was created/);
  assert.equal(await creationWarning("La création a échoué : database timeout.", ledger, missing), undefined);
});

test("other tools do not count", () => {
  const ledger = emptyCreationLedger();
  recordCreation(ledger, "list_missions", { kind: "error", message: "boom" });
  assert.deepEqual(ledger.failures, []);
});

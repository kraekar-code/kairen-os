import assert from "node:assert/strict";
import test from "node:test";
import { createControlPlane } from "./control-plane/runtime";
import { MemoryControlStore } from "./control-plane/store/store";
import { accountLimits } from "./account-limits";

const environment = (values: Record<string, string> = {}) => ({ KAIREN_ACCOUNTS: "separate", AUTH_SECRET: "s", ...values }) as unknown as NodeJS.ProcessEnv;
const quiet = { log() {} };
const ADA = "google_ada";
const BOB = "google_bob";
const project = (name: string) => ({ name, description: "", brief: "" });

test("limits exist only with separate accounts, and a mistyped one is refused rather than ignored", () => {
  assert.equal(accountLimits({ KAIREN_LIMIT_PROJECTS: "1" }), undefined);
  assert.deepEqual(accountLimits(environment()), { projects: 3, missions: 30, storageMb: 500 });
  assert.deepEqual(accountLimits(environment({ KAIREN_LIMIT_PROJECTS: "0", KAIREN_LIMIT_MISSIONS: "7", KAIREN_LIMIT_STORAGE_MB: "20" })), { projects: 0, missions: 7, storageMb: 20 });
  for (const wrong of ["-1", "ten", "1.5", "1e3"]) assert.throws(() => accountLimits(environment({ KAIREN_LIMIT_MISSIONS: wrong })), /KAIREN_LIMIT_MISSIONS/);
});

test("an account at its limit creates no project and brings none back; archiving one makes room, and the next account has its own", async () => {
  const { service } = createControlPlane({ store: new MemoryControlStore(), env: environment({ KAIREN_LIMIT_PROJECTS: "2" }), logger: quiet });
  await service.createProject(ADA, project("One"));
  await service.createProject(ADA, project("Two"));
  await assert.rejects(service.createProject(ADA, project("Three")), /You have 2 active projects, the most an account can have here/);
  await service.createProject(BOB, project("One"));
  await service.archiveProject(ADA, "one");
  await service.createProject(ADA, project("Three"));
  await assert.rejects(service.unarchiveProject(ADA, "one"), /Archive one first/);
});

test("an account at its limit opens no mission in any project, until one is cancelled", async () => {
  const store = new MemoryControlStore();
  const { service, orchestrator } = createControlPlane({ store, env: environment({ KAIREN_LIMIT_MISSIONS: "2" }), logger: quiet });
  const [one, two] = [await service.createProject(ADA, project("One")), await service.createProject(ADA, project("Two"))];
  const first = await service.submitRequest(ADA, one.slug, "Add a search field to the list");
  await service.submitRequest(ADA, two.slug, "Add a dark theme to the settings");
  await assert.rejects(service.submitRequest(ADA, two.slug, "Add an export button to the list"), (error: Error) => error.name === "ValidationError" && /You have 2 open missions/.test(error.message));
  // The repair Kairen opens by itself is what the open missions wait on.
  await orchestrator.submitRequest(two, "Fix the failing test on main", "autopilot");
  assert.equal((await store.listMissions(two.id)).length, 2);
  // So is the one the owner accepts.
  await orchestrator.submitRequest(two, "Fix the failing test on main", ADA, [], { title: "Repair main", type: "bug", repair: true });
  assert.equal((await store.listMissions(two.id)).length, 3);
  await orchestrator.cancelMission(one, (first.result as { mission: { id: string } }).mission.id);
  await assert.rejects(service.submitRequest(ADA, one.slug, "Add an export button to the list"), /open missions/);
  const shared = createControlPlane({ store, env: { AUTH_SECRET: "s", KAIREN_LIMIT_MISSIONS: "2" } as unknown as NodeJS.ProcessEnv, logger: quiet });
  assert.equal((await shared.service.submitRequest(ADA, one.slug, "Add an export button to the list")).result.kind, "mission");
});

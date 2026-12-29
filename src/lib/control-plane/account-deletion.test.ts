import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { extensionSchema } from "@/extensions/registry";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { deletionSweepResponse, eraseAccount, finishDeletions, removePerson, SWEEP_AFTER_MS, type AccountDeletionDeps } from "./account-deletion";
import { createControlPlane } from "./runtime";
import { FileControlStore, MemoryControlStore } from "./store/store";
import { OWNER_TABLES, PostgresControlStore } from "./store/postgres-store";
import { at, makeMission, makeProject } from "./testing";

const ADA = "github_ada";
const BOB = "github_bob";
const HOSTED = { KAIREN_ACCOUNTS: "separate", AUTH_SECRET: "s" } as unknown as NodeJS.ProcessEnv;
const quiet = { log() {} };

test("Postgres: erasing an account empties every table that names its owner, and leaves the other account whole", async () => {
  const { client, close } = await createPgliteSqlClient();
  try {
    const store = new PostgresControlStore({ client });
    for (const owner of [ADA, BOB]) await store.createProject(makeProject({ id: `p-${owner}`, ownerId: owner }));
    const columns = await client.query<{ table_name: string; column_name: string; data_type: string }>(
      `SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND is_generated = 'NEVER' AND is_identity = 'NO' AND (is_nullable = 'NO' OR column_name = 'owner_id') AND (column_default IS NULL OR column_name = 'owner_id')`,
    );
    // The extensions, and so their tables, are off where accounts are separate.
    const extensions = extensionSchema().join("\n");
    const owned = [...new Set(columns.filter(({ column_name }) => column_name === "owner_id").map(({ table_name }) => table_name))].filter((table) => !["kairen_projects", "kairen_invitations", "kairen_erasures"].includes(table) && !extensions.includes(` ${table} `));
    assert.deepEqual([...OWNER_TABLES].sort(), owned.sort(), "a table that names an owner must be in OWNER_TABLES");
    // One row for each owner in each of them, and in the agency's, keyed otherwise.
    for (const table of [...owned, "kairen_agency_profiles"]) {
      const wanted = columns.filter(({ table_name }) => table_name === table);
      for (const owner of [ADA, BOB]) {
        const values = wanted.map(({ column_name, data_type }) =>
          column_name === "owner_id" || column_name === "workspace_id" ? owner : column_name === "project_id" ? `p-${owner}` : data_type === "jsonb" ? "{}" : data_type.startsWith("timestamp") ? at(1) : /int|numeric|double/.test(data_type) ? 1 : `${table}-${owner}`,
        );
        await client.query(`INSERT INTO ${table} (${wanted.map(({ column_name }) => column_name).join(", ")}) VALUES (${values.map((_, index) => `$${index + 1}`).join(", ")})`, values);
      }
    }
    const left = async (owner: string) => {
      const found: string[] = [];
      for (const table of [...owned, "kairen_projects"]) if ((await client.query(`SELECT 1 FROM ${table} WHERE owner_id = $1`, [owner])).length) found.push(table);
      if ((await client.query(`SELECT 1 FROM kairen_agency_profiles WHERE workspace_id = $1`, [owner])).length) found.push("kairen_agency_profiles");
      return found.sort();
    };
    const all = [...owned, "kairen_projects", "kairen_agency_profiles"].sort();
    assert.deepEqual([await left(ADA), await left(BOB)], [all, all]);
    await store.deleteOwner(ADA);
    await store.deleteOwner(ADA);
    assert.deepEqual([await left(ADA), await left(BOB)], [[], all]);
  } finally {
    await close();
  }
});

test("file store: nothing of the erased account is left in the file", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "kairen-erase-"));
  try {
    const file = path.join(directory, "control.json");
    const both = <T>(make: (owner: string) => T) => [ADA, BOB].map(make);
    const row = (owner: string) => ({ id: `x-${owner}`, ownerId: owner, projectId: `p-${owner}` });
    const keyed = ["ideaSessions", "frictionReviews", "notifications", "mockupVersions", "projectVisits", "planTasks", "ownerTeams", "ownerSettings", "expandedProjects", "usageEvents", "modelCalls"];
    writeFileSync(
      file,
      JSON.stringify({
        projects: both((owner) => makeProject({ id: `p-${owner}`, ownerId: owner })),
        missions: both((owner) => makeMission(1, { id: `m-${owner}`, projectId: `p-${owner}` })),
        ...Object.fromEntries(keyed.map((name) => [name, both(row)])),
        mockupScreens: both((owner) => ({ ownerId: owner, conversationId: `c-${owner}`, screenKey: "s" })),
        pushSubscriptions: both((owner) => ({ ownerId: owner, endpoint: `https://push/${owner}` })),
        channelNumbers: both((owner) => ({ ownerId: owner, channel: "sms", address: owner })),
        agencyProfiles: both((owner) => ({ workspaceId: owner })),
        accountAiConnections: both((owner) => ({ ownerId: owner, record: { mode: "api", keys: {}, updatedAt: "" } })),
        githubIdentities: both((owner) => ({ ownerId: owner, identity: { id: 1, login: owner, connectedAt: "" } })),
      }),
    );
    const store = new FileControlStore(file);
    return store.deleteOwner(ADA).then(() => {
      const saved = readFileSync(file, "utf8");
      const kept = JSON.parse(saved) as Record<string, unknown[]>;
      assert.ok(!saved.includes(ADA), saved.slice(0, 2000));
      for (const name of [...keyed, "projects", "missions", "mockupScreens", "pushSubscriptions", "channelNumbers", "agencyProfiles", "accountAiConnections", "githubIdentities"]) assert.equal(kept[name].length, 1, name);
    }).finally(() => rmSync(directory, { recursive: true, force: true }));
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
});

/** A hosted Kairen with Ada and Bob in it, each with a project, an open mission and a key. */
async function hosted() {
  const store = new MemoryControlStore();
  const plane = createControlPlane({ store, env: HOSTED, logger: quiet });
  for (const [owner, login] of [[ADA, "ada"], [BOB, "bob"]]) {
    await store.inviteMember({ ownerId: owner, login, invitedAt: at(0) });
    await store.joinMember(owner, login, at(1));
    await store.createProject(makeProject({ id: `p-${owner}`, ownerId: owner }));
    await store.createMission(makeMission(1, { id: `m-${owner}`, projectId: `p-${owner}` }));
    await plane.connections.of(owner).setKey("anthropic", `sk-${owner}-1234567890`);
  }
  const steps: string[] = [];
  const deps: AccountDeletionDeps = {
    store,
    service: plane.service,
    forgetKeys: () => plane.connections.refresh(true),
    veqiAccountId: async (owner) => `v-${owner}`,
    deleteVeqiAccount: async (owner) => void steps.push(`veqi ${owner}`),
    deleteUploads: async (owner) => void steps.push(`files ${owner}`),
  };
  return { store, plane, steps, deps };
}

test("removing someone erases their projects, files, Veqi and keys, then the invitation; the others notice nothing", async () => {
  const { store, plane, steps, deps } = await hosted();
  await removePerson((await store.getMember(ADA))!, deps);
  assert.deepEqual(steps, [`files ${ADA}`, `veqi v-${ADA}`]);
  assert.deepEqual([await store.listProjects(ADA), await store.getMission(`m-${ADA}`), await store.getMember(ADA), await store.getAccountAiConnection(ADA)], [[], undefined, undefined, undefined]);
  assert.equal(plane.connections.of(ADA).env().ANTHROPIC_API_KEY, undefined, "this process forgot the key too");
  assert.deepEqual([(await store.listProjects(BOB)).length, (await store.getMission(`m-${BOB}`))?.status, (await store.getMember(BOB))?.ownerId], [1, "inbox", BOB]);
  assert.equal(plane.connections.of(BOB).env().ANTHROPIC_API_KEY, `sk-${BOB}-1234567890`);
});

test("a deletion cut off keeps the person out and in the list, and a second one finishes it", async () => {
  const { store, deps } = await hosted();
  const member = (await store.getMember(ADA))!;
  await assert.rejects(removePerson(member, { ...deps, deleteUploads: async () => Promise.reject(new Error("storage is down")) }), /storage is down/);
  const stuck = (await store.getMember(ADA))!;
  assert.ok(stuck.leavingAt);
  assert.ok(await store.getAccountAiConnection(ADA), "what comes after the failure is still there");
  await removePerson(stuck, deps);
  assert.deepEqual([await store.getMember(ADA), await store.getAccountAiConnection(ADA)], [undefined, undefined]);
});

test("an invitation nobody took up is withdrawn without erasing anything, and a host's own account is erased without one", async () => {
  const { store, steps, deps } = await hosted();
  await store.inviteMember({ ownerId: "github_eve", login: "eve", invitedAt: at(0) });
  await removePerson((await store.getMember("github_eve"))!, deps);
  assert.deepEqual([steps, await store.getMember("github_eve")], [[], undefined]);
  await eraseAccount(BOB, true, deps);
  assert.deepEqual(await store.listProjects(BOB), []);
  assert.equal((await store.listProjects(ADA)).length, 1);
});

const call = (id: string, ownerId: string) => ({ id, ownerId }) as unknown as Parameters<MemoryControlStore["appendModelCall"]>[0];
const later = (deps: AccountDeletionDeps): AccountDeletionDeps => ({ ...deps, now: () => new Date(Date.now() + SWEEP_AFTER_MS + 1000) });

test("what a running request wrote behind a deletion is swept twenty minutes later, once", async () => {
  const { store, steps, deps } = await hosted();
  await removePerson((await store.getMember(ADA))!, deps);
  await store.appendModelCall(call("late", ADA));
  steps.length = 0;
  assert.deepEqual([await finishDeletions(deps), steps], [{ finished: 0, swept: 0, failed: 0 }, []], "too early");
  assert.deepEqual(await finishDeletions(later(deps)), { finished: 0, swept: 1, failed: 0 });
  assert.deepEqual(steps, [`veqi v-${ADA}`, `files ${ADA}`]);
  assert.ok(!JSON.stringify((store as unknown as { snapshot(): unknown }).snapshot()).includes(ADA));
  assert.equal((await store.listProjects(BOB)).length, 1);
  assert.deepEqual(await finishDeletions(later(deps)), { finished: 0, swept: 0, failed: 0 });
});

test("the sweep leaves alone the new account of someone who came back, invited again or as a host", async () => {
  const { store, steps, deps } = await hosted();
  await removePerson((await store.getMember(ADA))!, deps);
  await eraseAccount(BOB, true, deps);
  await store.inviteMember({ ownerId: ADA, login: "ada", invitedAt: at(2) });
  await store.joinMember(ADA, "ada", at(3));
  for (const owner of [ADA, BOB]) await store.createProject(makeProject({ id: `new-${owner}`, ownerId: owner }));
  steps.length = 0;
  assert.equal((await finishDeletions(later(deps))).swept, 2);
  assert.deepEqual([steps, (await store.listProjects(ADA)).length, (await store.listProjects(BOB)).length], [[`veqi v-${ADA}`, `veqi v-${BOB}`], 1, 1]);
});

test("a deletion cut off among the projects leaves none running, and the schedule finishes it", async () => {
  const { store, plane, deps } = await hosted();
  await store.createProject(makeProject({ id: "p-second", ownerId: ADA, slug: "second", name: "Second" }));
  const cut = { ...deps, service: { archiveProject: plane.service.archiveProject.bind(plane.service), deleteProject: async () => Promise.reject(new Error("cut off")) } };
  await assert.rejects(removePerson((await store.getMember(ADA))!, cut), /cut off/);
  assert.deepEqual((await store.listProjects(ADA)).map(({ status }) => status), ["archived", "archived"]);
  assert.equal((await finishDeletions(later(cut))).failed, 1);
  assert.equal((await store.listProjects(ADA)).length, 2);
  // The attempt that failed moved the date: the next pass is due later still.
  assert.equal((await finishDeletions({ ...deps, now: () => new Date(Date.now() + 3 * SWEEP_AFTER_MS) })).finished, 1);
  assert.deepEqual([await store.listProjects(ADA), await store.getMember(ADA)], [[], undefined]);
});

test("the scheduled call needs its secret, and does nothing with shared accounts", async () => {
  const status = async (secret: string | undefined, authorization: string | null) => (await deletionSweepResponse(() => assert.fail("reached"), secret, authorization)).status;
  assert.deepEqual([await status(undefined, null), await status("s", null), await status("s", "Bearer x")], [503, 401, 401]);
  assert.deepEqual(await (await deletionSweepResponse(undefined, "s", "Bearer s")).json(), { finished: 0, swept: 0, failed: 0 });
});

test("Postgres: an erasure keeps Veqi's account when noted again without it", async () => {
  const { client, close } = await createPgliteSqlClient();
  try {
    const store = new PostgresControlStore({ client });
    await store.saveErasure({ ownerId: ADA, at: at(1), host: false, veqiAccountId: "v" });
    await store.saveErasure({ ownerId: ADA, at: at(2), host: false });
    assert.deepEqual(await store.listErasures(), [{ ownerId: ADA, at: new Date(at(2)).toISOString(), host: false, veqiAccountId: "v" }]);
    await store.deleteErasure(ADA);
    assert.deepEqual(await store.listErasures(), []);
  } finally {
    await close();
  }
});

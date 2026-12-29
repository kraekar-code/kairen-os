import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { PostgresVeqiStore, VEQI_POSTGRES_SCHEMA_STATEMENTS } from "./postgres-store";
import { MemoryVeqiStore, type VeqiStore } from "./store";
import { IdentityTakenError, type VeqiAccount } from "./types";

/** The same contract, run on the memory store and on Postgres (PGlite). */
async function contract(store: VeqiStore): Promise<void> {
  const at = "2026-10-21T10:00:00.000Z";
  const account: VeqiAccount = { id: "acc-1", createdAt: at, identities: [{ provider: "kairen", subject: "google_1", linkedAt: at }] };
  await store.createAccount(account);
  assert.deepEqual(await store.findAccountByIdentity("kairen", "google_1"), account);
  assert.equal(await store.findAccountByIdentity("kairen", "google_2"), undefined);
  await assert.rejects(store.createAccount({ ...account, id: "acc-2" }), IdentityTakenError);
  await store.linkIdentity("acc-1", { provider: "google", subject: "1", linkedAt: at });
  await store.linkIdentity("acc-1", { provider: "google", subject: "1", linkedAt: at });
  assert.deepEqual((await store.findAccountByIdentity("google", "1"))?.identities.map((identity) => identity.provider), ["kairen", "google"]);
  await store.createAccount({ id: "acc-3", createdAt: at, identities: [{ provider: "github", subject: "x", linkedAt: at }] });
  await assert.rejects(store.linkIdentity("acc-3", { provider: "google", subject: "1", linkedAt: at }), IdentityTakenError);
  // A creation that loses one identity leaves none of the others behind.
  await assert.rejects(store.createAccount({ id: "acc-4", createdAt: at, identities: [{ provider: "slack", subject: "s", linkedAt: at }, { provider: "kairen", subject: "google_1", linkedAt: at }] }), IdentityTakenError);
  await store.createAccount({ id: "acc-5", createdAt: at, identities: [{ provider: "slack", subject: "s", linkedAt: at }] });

  await store.saveProfile({ accountId: "acc-1", instructions: "Be brief.", memoryEnabled: true, updatedAt: at });
  assert.deepEqual(await store.getProfile("acc-1"), { accountId: "acc-1", instructions: "Be brief.", memoryEnabled: true, updatedAt: at });

  await store.saveConnection({ accountId: "acc-1", connector: "kairen", subject: "google_1", status: "active", grants: { read: true, propose: true, write: true, execute: false }, createdAt: at, updatedAt: at });
  assert.equal((await store.getConnection("acc-1", "kairen"))?.grants.execute, false);
  assert.equal(await store.getConnection("acc-x", "kairen"), undefined);

  await store.saveMemory({ id: "m1", accountId: "acc-1", scope: { kind: "personal" }, content: "Likes tea", source: { kind: "user" }, createdAt: at });
  assert.equal((await store.listMemory("acc-1")).length, 1);
  assert.equal(await store.deleteMemory("acc-x", "m1"), false, "another account cannot delete it");
  assert.equal(await store.deleteMemory("acc-1", "m1"), true);

  await store.saveConversation({ id: "c1", accountId: "acc-1", surface: "api", title: "Hi", createdAt: at, updatedAt: at });
  await store.saveConversation({ id: "c2", accountId: "acc-1", surface: "api", title: "Later", createdAt: at, updatedAt: "2026-10-21T11:00:00.000Z" });
  assert.deepEqual((await store.listConversations("acc-1", 10)).map((c) => c.id), ["c2", "c1"]);
  assert.equal(await store.getConversation("acc-x", "c1"), undefined);
  for (const content of ["one", "two", "three"]) await store.appendMessage("acc-1", { conversationId: "c1", role: "user", content, createdAt: at });
  const lastTwo = await store.listMessages("acc-1", "c1", 2);
  assert.deepEqual(lastTwo.map((m) => [m.seq, m.content]), [[2, "two"], [3, "three"]]);
  assert.deepEqual(await store.listMessages("acc-x", "c1", 10), []);

  // Deleting removes the conversation and its messages, for its own account only.
  assert.equal(await store.deleteConversation("acc-x", "c1"), false, "another account cannot delete it");
  assert.equal((await store.getConversation("acc-1", "c1"))?.id, "c1");
  assert.equal(await store.deleteConversation("acc-1", "c1"), true);
  assert.equal(await store.deleteConversation("acc-1", "c1"), false, "a second deletion finds nothing");
  assert.equal(await store.getConversation("acc-1", "c1"), undefined);
  assert.deepEqual((await store.listConversations("acc-1", 10)).map((c) => c.id), ["c2"]);
  assert.deepEqual(await store.listMessages("acc-1", "c1", 10), []);
  await store.saveConversation({ id: "c1", accountId: "acc-1", surface: "api", title: "Hi", createdAt: at, updatedAt: at });
  assert.equal((await store.appendMessage("acc-1", { conversationId: "c1", role: "user", content: "again", createdAt: at })).seq, 1, "a recreated conversation starts its messages over");

  // Erasing an account leaves nothing of it, its identities free again, and the others whole.
  await store.saveMemory({ id: "m2", accountId: "acc-1", scope: { kind: "personal" }, content: "Likes tea", source: { kind: "user" }, createdAt: at });
  await store.saveMemory({ id: "m3", accountId: "acc-3", scope: { kind: "personal" }, content: "Likes coffee", source: { kind: "user" }, createdAt: at });
  await store.deleteAccount("acc-1");
  await store.deleteAccount("acc-1");
  assert.deepEqual([await store.getAccount("acc-1"), await store.findAccountByIdentity("kairen", "google_1"), await store.getProfile("acc-1"), await store.getConnection("acc-1", "kairen")], [undefined, undefined, undefined, undefined]);
  assert.deepEqual([await store.listMemory("acc-1"), await store.listConversations("acc-1", 10), await store.listMessages("acc-1", "c1", 10)], [[], [], []]);
  assert.deepEqual([(await store.findAccountByIdentity("github", "x"))?.id, (await store.listMemory("acc-3")).length], ["acc-3", 1]);
  await store.createAccount({ id: "acc-6", createdAt: at, identities: [{ provider: "google", subject: "1", linkedAt: at }] });
  assert.equal((await store.findAccountByIdentity("google", "1"))?.id, "acc-6");
}

test("the memory store keeps Veqi's contract", async () => {
  await contract(new MemoryVeqiStore());
});

test("the Postgres store keeps Veqi's contract, applying its own schema on first use", async () => {
  const handle = await createPgliteSqlClient();
  try {
    await contract(new PostgresVeqiStore({ client: handle.client }));
  } finally {
    await handle.close();
  }
});

test("an identity left by an account whose creation was cut off is claimed by the next one", async () => {
  const handle = await createPgliteSqlClient();
  try {
    const store = new PostgresVeqiStore({ client: handle.client });
    await store.getAccount("warm-up");
    await handle.client.query(`INSERT INTO veqi_identities (provider, subject, account_id) VALUES ('kairen', 'google_1', 'never-written')`);
    await store.createAccount({ id: "acc-1", createdAt: "2026-10-21T10:00:00.000Z", identities: [{ provider: "kairen", subject: "google_1", linkedAt: "2026-10-21T10:00:00.000Z" }] });
    assert.equal((await store.findAccountByIdentity("kairen", "google_1"))?.id, "acc-1");
  } finally {
    await handle.close();
  }
});

test("Veqi's schema is replayable and touches only veqi_ tables", () => {
  for (const statement of VEQI_POSTGRES_SCHEMA_STATEMENTS) {
    assert.match(statement, /^\s*(CREATE (UNIQUE )?(TABLE|INDEX) IF NOT EXISTS|ALTER TABLE \w+ ADD COLUMN IF NOT EXISTS) /i);
    assert.ok(!statement.includes(";"));
    for (const table of statement.matchAll(/(?:TABLE IF NOT EXISTS|ON|ALTER TABLE)\s+(\w+)/g)) assert.match(table[1], /^veqi_/);
  }
});

test("Veqi Core imports nothing outside src/veqi/core, so it can leave Kairen unchanged", () => {
  // The tests run from the repository root.
  const dir = path.join(process.cwd(), "src", "veqi", "core");
  const sources = readdirSync(dir).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && file !== "test-support.ts");
  assert.ok(sources.length >= 8);
  for (const file of sources) {
    const imports = [...readFileSync(path.join(dir, file), "utf8").matchAll(/\bfrom\s+"([^"]+)"/g)].map((match) => match[1]);
    for (const specifier of imports) assert.ok(specifier.startsWith("./") || specifier.startsWith("node:"), `${file} imports ${specifier}`);
  }
});

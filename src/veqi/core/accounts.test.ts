import assert from "node:assert/strict";
import test from "node:test";
import { hashToken } from "./accounts";
import { testCore } from "./test-support";
import { MemoryVeqiStore } from "./store";
import { VeqiConflictError, VeqiValidationError, type VeqiPersonality } from "./types";

const PERSONALITY: VeqiPersonality = { preset: "visionary", sliders: { warmth: 65, humor: 50, criticalThinking: 35, creativity: 95, energy: 80 }, customInstructions: "Use metaphors." };

test("the first sign-in creates one account, connects the application and starts an empty profile; the next ones find it", async () => {
  const core = testCore({ connectorForProvider: { app: "app" } });
  const first = await core.accounts.resolve({ provider: "app", subject: "google_1", email: "o@example.com", displayName: "Owner" });
  const again = await core.accounts.resolve({ provider: "app", subject: "google_1" });
  assert.equal(again.id, first.id);
  assert.deepEqual(first.identities.map((identity) => [identity.provider, identity.subject]), [["app", "google_1"]]);
  const [connection] = await core.accounts.connections(first.id);
  assert.deepEqual([connection.connector, connection.subject, connection.status], ["app", "google_1", "active"]);
  const profile = await core.accounts.profile(first.id);
  assert.deepEqual([profile.personality, profile.instructions, profile.memoryEnabled], [undefined, undefined, true]);
});

test("a profile read gives Veqi's fields only, whatever an older save left in the stored row", async () => {
  const store = new MemoryVeqiStore();
  const core = testCore({ store });
  const account = await core.accounts.resolve({ provider: "app", subject: "u" });
  // The shape profiles were saved in while Kairen still edited them.
  await store.saveProfile({ accountId: account.id, instructions: "Kept.", memoryEnabled: false, managedBy: { connector: "app" }, updatedAt: "2026-10-01T00:00:00.000Z" } as never);
  assert.deepEqual(await core.accounts.profile(account.id), { accountId: account.id, instructions: "Kept.", memoryEnabled: false, updatedAt: "2026-10-01T00:00:00.000Z" });
});

test("a profile save based on a version read before another save is a conflict, and saves nothing", async () => {
  const core = testCore();
  const account = await core.accounts.resolve({ provider: "app", subject: "u" });
  const read = await core.accounts.updateProfile(account.id, { instructions: "First." });
  const saved = await core.accounts.updateProfile(account.id, { instructions: "Second." }, { basedOn: read.updatedAt });
  await assert.rejects(core.accounts.updateProfile(account.id, { personality: PERSONALITY }, { basedOn: read.updatedAt }), VeqiConflictError);
  const current = await core.accounts.profile(account.id);
  assert.deepEqual([current.instructions, current.personality, current.updatedAt], ["Second.", undefined, saved.updatedAt]);
});

test("a profile edit is validated: an unknown preset, a long instruction or a non-boolean memory switch is refused", async () => {
  const core = testCore();
  const account = await core.accounts.resolve({ provider: "app", subject: "u" });
  await assert.rejects(core.accounts.updateProfile(account.id, { personality: { preset: "pirate", sliders: {} } }), VeqiValidationError);
  await assert.rejects(core.accounts.updateProfile(account.id, { instructions: "x".repeat(4001) }), VeqiValidationError);
  await assert.rejects(core.accounts.updateProfile(account.id, { memoryEnabled: "yes" }), VeqiValidationError);
  assert.equal((await core.accounts.updateProfile(account.id, { memoryEnabled: false })).memoryEnabled, false);
  assert.deepEqual((await core.accounts.updateProfile(account.id, { voice: { provider: "elevenlabs" } })).voice, { provider: "elevenlabs", elevenLabsVoiceId: "qFjcP4hHD9WIdODvuJOJ" });
  await assert.rejects(core.accounts.updateProfile(account.id, { voice: { provider: "elevenlabs", elevenLabsVoiceId: "ps -o pid,etime" } }), VeqiValidationError);
  await assert.rejects(core.accounts.updateProfile(account.id, { voice: { provider: "azure" } }), VeqiValidationError);
  const live = await core.accounts.updateProfile(account.id, { voice: { provider: "openai", openAiModel: "gpt-live-1.2", openAiVoice: " sillage " } });
  assert.deepEqual([live.voice?.openAiModel, live.voice?.openAiVoice], ["gpt-live-1.2", "sillage"]);
  assert.equal((await core.accounts.updateProfile(account.id, { voice: { provider: "openai", openAiModel: "", openAiVoice: "" } })).voice?.openAiModel, undefined);
  await assert.rejects(core.accounts.updateProfile(account.id, { voice: { provider: "openai", openAiVoice: "not a voice!" } }), VeqiValidationError);
  const voiced = await core.accounts.updateProfile(account.id, { voice: { provider: "elevenlabs", elevenLabsVoiceId: " 21m00Tcm4TlvDq8ikWAM " } });
  assert.deepEqual(voiced.voice, { provider: "elevenlabs", elevenLabsVoiceId: "21m00Tcm4TlvDq8ikWAM" });
  assert.deepEqual((await core.accounts.profile(account.id)).voice, voiced.voice);
  assert.deepEqual((await core.accounts.updateProfile(account.id, { voice: { provider: "openai", elevenLabsVoiceId: "21m00Tcm4TlvDq8ikWAM" } })).voice, { provider: "openai", elevenLabsVoiceId: "21m00Tcm4TlvDq8ikWAM" });
  // The agent created on first use survives a later save from the settings form.
  await core.accounts.updateProfile(account.id, { voice: { provider: "elevenlabs", elevenLabsAgentId: "agent_01abc" } });
  assert.equal((await core.accounts.updateProfile(account.id, { voice: { provider: "elevenlabs", elevenLabsVoiceId: "21m00Tcm4TlvDq8ikWAM" } })).voice?.elevenLabsAgentId, "agent_01abc");
  await assert.rejects(core.accounts.updateProfile(account.id, { voice: { provider: "elevenlabs", elevenLabsAgentId: "no spaces" } }), VeqiValidationError);
});

test("grants change one level at a time, unknown levels are refused, and a connection can be revoked and restored", async () => {
  const core = testCore({ connectorForProvider: { app: "app" } });
  const account = await core.accounts.resolve({ provider: "app", subject: "u" });
  const updated = await core.accounts.updateConnection(account.id, "app", { grants: { execute: false } });
  assert.deepEqual(updated.grants, { read: true, propose: true, write: true, execute: false });
  await assert.rejects(core.accounts.updateConnection(account.id, "app", { grants: { delete: true } }), /Unknown access level/);
  assert.equal((await core.accounts.updateConnection(account.id, "app", { status: "revoked" })).status, "revoked");
  assert.equal((await core.accounts.updateConnection(account.id, "app", { status: "active" })).status, "active");
  await assert.rejects(core.accounts.updateConnection(account.id, "github", { status: "revoked" }), /No connection to 'github'/);
});

test("a device token authenticates its account until revoked or expired, and only its hash is stored", async () => {
  let now = "2026-10-21T10:00:00.000Z";
  const core = testCore({ now: () => now });
  const account = await core.accounts.resolve({ provider: "app", subject: "u" });
  const { token, record } = await core.accounts.issueToken(account.id, "Chrome extension");
  assert.match(token, /^veqi_[A-Za-z0-9_-]{43}$/);
  assert.equal(record.hash, hashToken(token));
  assert.ok(!JSON.stringify(await core.store.listTokens(account.id)).includes(token));
  assert.equal((await core.accounts.authenticate(token))?.account.id, account.id);
  assert.equal(await core.accounts.authenticate("veqi_forged"), undefined);
  assert.equal(await core.accounts.authenticate("not-a-veqi-token"), undefined);

  now = "2027-02-01T10:00:00.000Z";
  assert.equal(await core.accounts.authenticate(token), undefined, "expired after 90 days");

  now = "2026-10-22T10:00:00.000Z";
  const second = await core.accounts.issueToken(account.id, "Laptop");
  await core.accounts.revokeToken(account.id, second.record.id);
  assert.equal(await core.accounts.authenticate(second.token), undefined);
  const other = await core.accounts.resolve({ provider: "app", subject: "someone-else" });
  await assert.rejects(core.accounts.revokeToken(other.id, record.id), /Token not found/);
});

test("an account found through an alias links the new identity: signing in with Google after Kairen reaches the same account", async () => {
  const core = testCore({ connectorForProvider: { app: "app" } });
  const viaApp = await core.accounts.resolve({ provider: "app", subject: "google_42", email: "o@example.com", aliases: [{ provider: "google", subject: "42" }] });
  const viaGoogle = await core.accounts.resolve({ provider: "google", subject: "42", email: "o@example.com", aliases: [{ provider: "app", subject: "google_42" }] });
  assert.equal(viaGoogle.id, viaApp.id);
  assert.deepEqual(viaGoogle.identities.map((identity) => `${identity.provider}:${identity.subject}`), ["app:google_42", "google:42"]);
  assert.equal((await core.accounts.connections(viaApp.id)).length, 1);
});

test("a Google-first account links the application it vouches for and connects it", async () => {
  const core = testCore({ connectorForProvider: { app: "app" } });
  const account = await core.accounts.resolve({ provider: "google", subject: "7", email: "g@example.com", aliases: [{ provider: "app", subject: "google_7" }] });
  const [connection] = await core.accounts.connections(account.id);
  assert.deepEqual([connection.connector, connection.subject], ["app", "google_7"]);

  // Linked later, an application identity connects then, without overriding a connection the user revoked.
  const later = testCore({ connectorForProvider: { app: "app" } });
  const googleOnly = await later.accounts.resolve({ provider: "google", subject: "8" });
  assert.deepEqual(await later.accounts.connections(googleOnly.id), []);
  await later.accounts.resolve({ provider: "google", subject: "8", aliases: [{ provider: "app", subject: "google_8" }] });
  await later.accounts.updateConnection(googleOnly.id, "app", { status: "revoked" });
  await later.accounts.resolve({ provider: "app", subject: "google_8" });
  assert.equal((await later.accounts.connection(googleOnly.id, "app")).status, "revoked");
});

test("an alias already linked to another account is never merged into this one", async () => {
  const core = testCore();
  const first = await core.accounts.resolve({ provider: "app", subject: "shared" });
  const second = await core.accounts.resolve({ provider: "google", subject: "9" });
  // The caller claims both: the account found first is used, and nothing moves between accounts.
  const found = await core.accounts.resolve({ provider: "google", subject: "9", aliases: [{ provider: "app", subject: "shared" }] });
  assert.equal(found.id, second.id);
  assert.equal((await core.store.findAccountByIdentity("app", "shared"))?.id, first.id);
});

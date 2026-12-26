import assert from "node:assert/strict";
import test from "node:test";
import { conversationMockups, parseScreenRevision, setMockupVersionRetained } from "./mockup-versions";
import { NotFoundError, ValidationError } from "./service";
import { MemoryControlStore, RevisionConflictError } from "./store/store";
import { at } from "./testing";

async function drawnTwice() {
  const store = new MemoryControlStore();
  for (const [id, minute] of [["v-1", 1], ["v-2", 2]] as const) {
    await store.saveMockupVersion({ id, ownerId: "owner-1", conversationId: "session-1", screen: "Accueil", title: "Accueil", html: `<main>${id}</main>`, width: 390, height: 844, createdAt: at(minute) });
  }
  return store;
}

test("Retenir cet écran retains one version per screen: retaining v2 releases v1", async () => {
  const store = await drawnTwice();
  const first = await setMockupVersionRetained(store, "owner-1", "v-1", true, 0);
  assert.equal(first.retainedVersionId, "v-1");
  const second = await setMockupVersionRetained(store, "owner-1", "v-2", true, first.revision);
  assert.deepEqual(second.versions.map((version) => [version.version, version.retained]), [[1, false], [2, true]]);
  const [screen] = await conversationMockups(store, "owner-1", "session-1");
  assert.equal(screen.versions.filter((version) => version.retained).length, 1);
});

test("Retenir cet écran refuses a stale revision and another owner's version", async () => {
  const store = await drawnTwice();
  await setMockupVersionRetained(store, "owner-1", "v-1", true, 0);
  await assert.rejects(setMockupVersionRetained(store, "owner-1", "v-2", true, 0), RevisionConflictError);
  await assert.rejects(setMockupVersionRetained(store, "owner-2", "v-2", true, 1), NotFoundError);
  assert.equal((await conversationMockups(store, "owner-1", "session-1"))[0].retainedVersionId, "v-1");
});

test("a screen revision is a non-negative integer", () => {
  assert.equal(parseScreenRevision(0), 0);
  assert.equal(parseScreenRevision("3"), 3);
  for (const bad of [-1, 1.5, "", "x", undefined, null]) assert.throws(() => parseScreenRevision(bad), ValidationError, String(bad));
});

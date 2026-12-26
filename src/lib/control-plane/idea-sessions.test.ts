import assert from "node:assert/strict";
import test from "node:test";
import { appendIdeaSessionMessage, createIdeaSession, deleteIdeaSession, getIdeaSession, listIdeaSessions, updateIdeaSession } from "./idea-sessions";
import { NotFoundError } from "./service";
import { MemoryControlStore } from "./store/store";

const now = () => new Date("2026-10-16T09:00:00.000Z");

test("creating an idea session stores its id, owner, title, no messages, its creation date and status en_cours", async () => {
  const store = new MemoryControlStore();
  const session = await createIdeaSession(store, "owner-1", { title: "  Un CRM pour artisans " }, { now, newId: () => "session-1" });
  const expected = { id: "session-1", ownerId: "owner-1", title: "Un CRM pour artisans", messages: [], status: "en_cours", createdAt: "2026-10-16T09:00:00.000Z", updatedAt: "2026-10-16T09:00:00.000Z" };
  assert.deepEqual(session, expected);
  assert.deepEqual(await getIdeaSession(store, "owner-1", "session-1"), expected);
  assert.equal((await createIdeaSession(store, "owner-1", {}, { now, newId: () => "session-2" })).title, "New idea");
});

test("messages are read back in the order they were saved", async () => {
  const store = new MemoryControlStore();
  await createIdeaSession(store, "owner-1", {}, { now, newId: () => "session-1" });
  let n = 0;
  for (const content of ["un", "deux", "trois"]) await appendIdeaSessionMessage(store, "owner-1", "session-1", { author: n % 2 ? "ren" : "human", content }, { now, newId: () => `m-${++n}` });
  assert.deepEqual((await getIdeaSession(store, "owner-1", "session-1")).messages.map((message) => message.content), ["un", "deux", "trois"]);
});

test("another owner's idea session is not found (404), for reads and writes alike", async () => {
  const store = new MemoryControlStore();
  await createIdeaSession(store, "owner-1", {}, { now, newId: () => "session-1" });
  await assert.rejects(getIdeaSession(store, "owner-2", "session-1"), NotFoundError);
  await assert.rejects(appendIdeaSessionMessage(store, "owner-2", "session-1", { author: "human", content: "x" }), NotFoundError);
  await assert.rejects(updateIdeaSession(store, "owner-2", "session-1", { status: "archivée" }), NotFoundError);
  await assert.rejects(deleteIdeaSession(store, "owner-2", "session-1"), NotFoundError);
  await assert.rejects(getIdeaSession(store, "owner-1", "missing"), NotFoundError);
  assert.deepEqual(await listIdeaSessions(store, "owner-2"), []);
  assert.equal((await getIdeaSession(store, "owner-1", "session-1")).status, "en_cours");
});

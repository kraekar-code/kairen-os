import assert from "node:assert/strict";
import test from "node:test";
import type { CouncilLogger } from "@/lib/council/logger";
import type { Decision } from "./domain/types";
import { listNotifications } from "./notifications";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { FileControlStore, MemoryControlStore, type ControlStore } from "./store/store";
import { PostgresControlStore } from "./store/postgres-store";
import { createHarness, OWNER, simulationTeam } from "./test-harness";
import { at } from "./testing";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

function decision(id: string, projectId: string, createdAt: string): Decision {
  return {
    id,
    projectId,
    kind: "clarification",
    question: `Question ${id}?`,
    options: [{ id: "yes", label: "Yes" }],
    allowFreeText: false,
    status: "open",
    createdAt,
  };
}

test("a new attention item produces exactly one notification, and repeated syncs add none", async () => {
  const harness = createHarness();
  const project = await harness.createProject({}, simulationTeam());
  await harness.store.saveDecision(decision("d-1", project.id, at(1)));

  const first = await harness.service.syncNotifications(project.id);
  assert.equal(first.length, 1);
  assert.equal(first[0].itemKey, "decision:d-1");
  assert.equal(first[0].title, "Question d-1?");
  assert.equal(first[0].href, `/projects/${project.slug}`);
  assert.equal(first[0].ownerId, project.ownerId);
  assert.equal(first[0].readAt, undefined);

  assert.deepEqual(await harness.service.syncNotifications(project.id), []);
  assert.deepEqual(await harness.service.syncNotifications(project.id), []);
  assert.equal((await harness.service.notifications(OWNER)).notifications.length, 1);

  await harness.store.saveDecision(decision("d-2", project.id, at(2)));
  assert.equal((await harness.service.syncNotifications(project.id)).length, 1);
  assert.equal((await harness.service.notifications(OWNER)).notifications.length, 2);
});

test("advancing a project notifies its owner of what waits for them", async () => {
  const harness = createHarness();
  const project = await harness.createProject({}, simulationTeam());
  await harness.store.saveDecision(decision("d-1", project.id, at(1)));
  await harness.service.advance(project.id);
  await harness.service.advance(project.id);
  assert.deepEqual((await harness.service.notifications(OWNER)).notifications.map((notification) => notification.itemKey), ["decision:d-1"]);
});

test("notifications are listed newest first with the owner's unread count, and mark-read lowers it", async () => {
  let clock = Date.parse(at(10));
  const harness = createHarness({ now: () => new Date(clock) });
  const project = await harness.createProject({}, simulationTeam());
  for (const id of ["d-1", "d-2", "d-3"]) {
    await harness.store.saveDecision(decision(id, project.id, at(1)));
    await harness.service.syncNotifications(project.id);
    clock += 60_000;
  }
  const listed = await harness.service.notifications(OWNER);
  assert.deepEqual(listed.notifications.map((notification) => notification.itemKey), ["decision:d-3", "decision:d-2", "decision:d-1"]);
  assert.equal(listed.unread, 3);
  assert.equal(await harness.service.unreadNotificationCount("someone-else"), 0);

  assert.equal(await harness.service.markNotificationRead(OWNER, listed.notifications[0].id), true);
  assert.equal(await harness.service.markNotificationRead(OWNER, listed.notifications[0].id), false);
  assert.equal(await harness.service.markNotificationRead("someone-else", listed.notifications[1].id), false);
  const afterOne = await harness.service.notifications(OWNER);
  assert.equal(afterOne.unread, 2);
  assert.equal(afterOne.notifications[0].readAt, new Date(clock).toISOString());

  assert.equal(await harness.service.markAllNotificationsRead(OWNER), 2);
  const afterAll = await harness.service.notifications(OWNER);
  assert.equal(afterAll.unread, 0);
  assert.ok(afterAll.notifications.every((notification) => notification.readAt));
  assert.equal(await harness.service.markAllNotificationsRead(OWNER), 0);
});

test("a sync failure is logged and does not interrupt the advance", async () => {
  const logged: Array<{ level: string; event: string }> = [];
  const logger: CouncilLogger = { log: (level, event) => void logged.push({ level, event }) };
  const harness = createHarness({ logger });
  const project = await harness.createProject({}, simulationTeam());
  harness.store.addNotifications = async () => {
    throw new Error("boom");
  };
  await harness.store.saveDecision(decision("d-1", project.id, at(1)));
  await harness.service.advance(project.id);
  assert.ok(logged.some((entry) => entry.level === "error" && entry.event === "control.notifications_sync_failed"));
});

test("splitting a mission marks its decision's notification read, keeps others unread, and adds no duplicate", async () => {
  const harness = createHarness();
  const project = await harness.createProject();
  await harness.request(project, ["Build the workshop foundation.", "Part: Add a design system with colour tokens", "Part: Add an app shell with the main navigation"].join("\n"));
  const [split] = await harness.store.listDecisions([project.id], { status: "open" });
  assert.equal(split.kind, "split");
  await harness.store.saveDecision(decision("other", project.id, at(1)));
  await harness.service.syncNotifications(project.id);
  const before = await harness.service.notifications(OWNER);
  assert.equal(before.unread, 2);
  assert.ok(before.notifications.some((notification) => notification.itemKey === `decision:${split.id}`));

  await harness.service.answerDecision(OWNER, split.id, { optionId: "split" });
  const after = await harness.service.notifications(OWNER);
  assert.equal(after.unread, 1);
  assert.ok(after.notifications.find((notification) => notification.itemKey === `decision:${split.id}`)?.readAt);
  assert.equal(after.notifications.find((notification) => notification.itemKey === "decision:other")?.readAt, undefined);

  await harness.settle(project);
  await harness.service.syncNotifications(project.id);
  const later = await harness.service.notifications(OWNER);
  assert.equal(later.notifications.filter((notification) => notification.itemKey === `decision:${split.id}`).length, 1);
  assert.equal(later.notifications.filter((notification) => notification.itemKey === `decision:${split.id}` && !notification.readAt).length, 0);
});

test("answering a decision marks its notification read on the next sync, leaving other notifications unread", async () => {
  const harness = createHarness();
  const project = await harness.createProject({}, simulationTeam());
  await harness.store.saveDecision(decision("d-1", project.id, at(1)));
  await harness.store.saveDecision(decision("d-2", project.id, at(2)));
  await harness.service.syncNotifications(project.id);
  assert.equal((await harness.service.notifications(OWNER)).unread, 2);

  await harness.store.saveDecision({ ...decision("d-1", project.id, at(1)), status: "resolved" });
  assert.deepEqual(await harness.service.syncNotifications(project.id), []);
  const after = await harness.service.notifications(OWNER);
  assert.equal(after.unread, 1);
  assert.equal(after.notifications.length, 2);
  assert.ok(after.notifications.find((notification) => notification.itemKey === "decision:d-1")?.readAt);
  assert.equal(after.notifications.find((notification) => notification.itemKey === "decision:d-2")?.readAt, undefined);
});

test("syncing with a resolved item that has no stored notification does not throw or change others", async () => {
  const harness = createHarness();
  const project = await harness.createProject({}, simulationTeam());
  await harness.store.saveDecision({ ...decision("gone", project.id, at(1)), status: "resolved" });
  await harness.store.saveDecision(decision("d-2", project.id, at(2)));
  await harness.service.syncNotifications(project.id);
  assert.deepEqual(await harness.service.syncNotifications(project.id), []);
  const listed = await harness.service.notifications(OWNER);
  assert.deepEqual(listed.notifications.map((notification) => notification.itemKey), ["decision:d-2"]);
  assert.equal(listed.unread, 1);
});

/** The notification contract, over the three stores. */
function contract(name: string, open: () => Promise<{ store: ControlStore; reopen?: () => ControlStore; close(): Promise<void> }>) {
  test(`${name}: notifications are owner-scoped, unique per item, newest first, and read state is kept`, async () => {
    const { store, reopen, close } = await open();
    try {
      assert.deepEqual(await store.listNotifications("owner-1"), []);
      assert.equal(await store.countUnreadNotifications("owner-1"), 0);

      const make = (id: string, ownerId: string, itemKey: string, createdAt: string) => ({ id, ownerId, itemKey, title: `T ${id}`, href: "/projects/snapnotes", createdAt });
      const added = await store.addNotifications([make("n-1", "owner-1", "decision:a", at(1)), make("n-2", "owner-1", "decision:b", at(2)), make("n-3", "owner-2", "decision:a", at(3))]);
      assert.equal(added.length, 3);
      assert.deepEqual(await store.addNotifications([make("n-4", "owner-1", "decision:a", at(4))]), []);

      const list = await listNotifications(store, "owner-1");
      assert.deepEqual(list.notifications.map((notification) => notification.id), ["n-2", "n-1"]);
      assert.equal(list.unread, 2);
      assert.equal(await store.countUnreadNotifications("owner-2"), 1);

      assert.equal(await store.markNotificationRead("owner-1", "n-3", at(5)), false);
      assert.equal(await store.markNotificationRead("owner-1", "n-1", at(5)), true);
      assert.equal(await store.markNotificationRead("owner-1", "n-1", at(6)), false);
      assert.equal(await store.countUnreadNotifications("owner-1"), 1);
      const read = (await store.listNotifications("owner-1")).find((notification) => notification.id === "n-1");
      assert.equal(new Date(read!.readAt!).toISOString(), new Date(at(5)).toISOString());

      assert.equal(await store.markAllNotificationsRead("owner-1", at(7)), 1);
      assert.equal(await store.countUnreadNotifications("owner-1"), 0);
      assert.equal(await store.countUnreadNotifications("owner-2"), 1);
      if (reopen) assert.equal(await reopen().countUnreadNotifications("owner-1"), 0);
    } finally {
      await close();
    }
  });
}

contract("memory", async () => ({ store: new MemoryControlStore(), close: async () => {} }));

contract("file", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "kairen-notifications-"));
  const file = path.join(directory, "control.json");
  return { store: new FileControlStore(file), reopen: () => new FileControlStore(file), close: async () => rmSync(directory, { recursive: true, force: true }) };
});

contract("postgres", async () => {
  const handle = await createPgliteSqlClient();
  return { store: new PostgresControlStore({ client: handle.client }), close: () => handle.close() };
});

test("a file store written before notifications loads, reads none and saves unchanged", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "kairen-notifications-"));
  try {
    const file = path.join(directory, "control.json");
    writeFileSync(file, JSON.stringify({ projects: [], missions: [] }));
    const store = new FileControlStore(file);
    assert.deepEqual(await store.listNotifications("owner-1"), []);
    assert.equal(await store.countUnreadNotifications("owner-1"), 0);
    await store.addNotifications([{ id: "n-1", ownerId: "owner-1", itemKey: "decision:a", title: "T", href: "/", createdAt: at(1) }]);
    assert.equal((await new FileControlStore(file).listNotifications("owner-1")).length, 1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a blocked mission's notification is marked read once the mission is cancelled, though finished missions are not read in bulk", async () => {
  const harness = createHarness();
  const project = await harness.createProject({}, simulationTeam());
  await harness.request(project, "Fix the crash when a screenshot is empty.");
  const [created] = await harness.store.listMissions(project.id);
  const blocked = await harness.store.updateMission({
    ...created,
    status: "blocked",
    blocker: { kind: "failure", message: "Waiting on access.", since: at(1), resumeStatus: created.status },
  });
  await harness.service.syncNotifications(project.id);
  const before = await harness.service.notifications(OWNER);
  assert.equal(before.notifications.find((notification) => notification.itemKey === `blocked:${blocked.id}`)?.readAt, undefined);

  await harness.store.updateMission({ ...blocked, status: "cancelled", blocker: undefined });
  await harness.service.syncNotifications(project.id);
  const after = await harness.service.notifications(OWNER);
  assert.ok(after.notifications.find((notification) => notification.itemKey === `blocked:${blocked.id}`)?.readAt);
});

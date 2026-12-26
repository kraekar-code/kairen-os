import assert from "node:assert/strict";
import test from "node:test";
import { mobileItemPath } from "./attention";
import type { DecisionKind, Notification } from "./domain/types";
import { PUSH_TITLE, createWebPushSender, isSubscriptionGone, pushNotifications, pushPayload, shouldPushAttention, vapidFromEnv, type PushPayload, type PushSender, type PushTarget } from "./push";
import { MemoryControlStore } from "./store/store";
import { createHarness, OWNER, simulationTeam } from "./test-harness";
import { at } from "./testing";

const notification: Notification = { id: "n1", ownerId: "owner", itemKey: "decision:d1", title: "Answer the decision", href: "/projects/alpha/missions/1", createdAt: "2026-10-02T10:00:00.000Z" };

const item = { key: "decision:d1", decision: { id: "d1", options: [], kind: "clarification" as DecisionKind } };

const PUSHED: DecisionKind[] = ["agent_failure", "stalled_development", "correction_limit", "cost_limit", "autopilot_suspended", "release_approval", "clarification"];
const NOT_PUSHED: DecisionKind[] = ["split", "duplicate", "architecture", "pull_request_closed", "knowledge_update"];

const decisionItem = (kind: DecisionKind) => ({ key: `decision:${kind}`, decision: { id: kind, options: [], kind } });

for (const kind of PUSHED) {
  test(`shouldPushAttention pushes a ${kind} decision`, () => assert.equal(shouldPushAttention(decisionItem(kind)), true));
}

for (const kind of NOT_PUSHED) {
  test(`shouldPushAttention does not push a ${kind} decision`, () => assert.equal(shouldPushAttention(decisionItem(kind)), false));
}

test("shouldPushAttention pushes the manual merge-queue head", () => {
  assert.equal(shouldPushAttention({ key: "merge:m1", merge: { missionId: "m1", prNumber: 4, kind: "merge", simulated: false } }), true);
});

test("shouldPushAttention does not push a blocked mission no decision covers", () => {
  assert.equal(shouldPushAttention({ key: "blocked:m1" }), false);
});

test("pushPayload carries only a neutral title and the /m url", () => {
  const payload = pushPayload({ key: "decision:abc", title: "Secret product", explanation: "Details" } as { key: string });
  assert.deepEqual(payload, { title: PUSH_TITLE, url: mobileItemPath({ key: "decision:abc" }) });
  assert.ok(payload.url.startsWith("/m/"));
  assert.deepEqual(pushPayload({ key: "decision:abc" }, 3), { title: PUSH_TITLE, url: mobileItemPath({ key: "decision:abc" }), badge: 3 });
});

test("a notification for a non-pushed item is not sent, one for a pushed item is", async () => {
  const store = await storeWith(["owner", "https://push/a"]);
  const { sender, sent } = fakeSender();
  await pushNotifications({ store, sender, notifications: [notification], items: [decisionItem("split")] });
  await pushNotifications({ store, sender, notifications: [notification], items: [] });
  assert.equal(sent.length, 0);
  await pushNotifications({ store, sender, notifications: [notification], items: [item] });
  assert.equal(sent.length, 1);
});

async function storeWith(...endpoints: [owner: string, endpoint: string][]) {
  const store = new MemoryControlStore();
  for (const [ownerId, endpoint] of endpoints) {
    await store.savePushSubscription({ id: endpoint, ownerId, endpoint, p256dh: "key", auth: "auth", createdAt: "2026-10-01T00:00:00.000Z" });
  }
  return store;
}

function fakeSender(fail: Record<string, unknown> = {}) {
  const sent: { target: PushTarget; payload: PushPayload }[] = [];
  const sender: PushSender = {
    async send(target, payload) {
      if (target.endpoint in fail) throw fail[target.endpoint];
      sent.push({ target, payload });
    },
  };
  return { sender, sent };
}

test("a notification is pushed once per subscription of its owner, with its title and target", async () => {
  const store = await storeWith(["owner", "https://push/a"], ["owner", "https://push/b"], ["other", "https://push/c"]);
  const { sender, sent } = fakeSender();
  await pushNotifications({ store, sender, notifications: [notification], items: [item] });
  assert.deepEqual(sent.map((entry) => entry.target.endpoint).sort(), ["https://push/a", "https://push/b"]);
  assert.deepEqual(sent[0].payload, { title: PUSH_TITLE, url: mobileItemPath(item), badge: 0 });
  assert.deepEqual(sent[0].target.keys, { p256dh: "key", auth: "auth" });
});

test("the push carries the owner's unread count for the app badge, and leaves it out when the count fails", async () => {
  const store = await storeWith(["owner", "https://push/a"]);
  const { sender, sent } = fakeSender();
  await pushNotifications({ store: { ...pushStore(store), countUnreadNotifications: async () => 4 }, sender, notifications: [notification], items: [item] });
  assert.equal(sent[0].payload.badge, 4);
  await pushNotifications({ store: { ...pushStore(store), countUnreadNotifications: async () => { throw new Error("db down"); } }, sender, notifications: [notification], items: [item] });
  assert.equal(sent.length, 2, "a failed count does not stop the push");
  assert.equal("badge" in sent[1].payload, false);
});

function pushStore(store: MemoryControlStore) {
  return { listPushSubscriptions: store.listPushSubscriptions.bind(store), deletePushSubscription: store.deletePushSubscription.bind(store), countUnreadNotifications: store.countUnreadNotifications.bind(store) };
}

test("subscriptions answering 404 or 410 are deleted, others are kept", async () => {
  const store = await storeWith(["owner", "https://push/gone"], ["owner", "https://push/missing"], ["owner", "https://push/ok"]);
  const { sender, sent } = fakeSender({ "https://push/gone": { statusCode: 410 }, "https://push/missing": { statusCode: 404 } });
  await pushNotifications({ store, sender, notifications: [notification], items: [item] });
  assert.deepEqual((await store.listPushSubscriptions("owner")).map((subscription) => subscription.endpoint), ["https://push/ok"]);
  assert.equal(sent.length, 1);
});

test("other send errors are logged, keep the subscription and never throw", async () => {
  const store = await storeWith(["owner", "https://push/a"], ["owner", "https://push/b"]);
  const { sender, sent } = fakeSender({ "https://push/a": Object.assign(new Error("boom"), { statusCode: 500 }) });
  const logs: string[] = [];
  await pushNotifications({ store, sender, notifications: [notification], items: [item], logger: { log: (_level, event) => void logs.push(event) } });
  assert.equal((await store.listPushSubscriptions("owner")).length, 2);
  assert.equal(sent.length, 1);
  assert.deepEqual(logs, ["control.push_failed"]);

  const broken = { ...pushStore(store), listPushSubscriptions: async () => { throw new Error("db down"); } };
  await assert.doesNotReject(pushNotifications({ store: broken, sender, notifications: [notification], items: [item] }));
});

test("without a sender nothing is sent and nothing fails", async () => {
  const store = await storeWith(["owner", "https://push/a"]);
  await assert.doesNotReject(pushNotifications({ store, sender: undefined, notifications: [notification], items: [item] }));
});

test("without VAPID keys there is no configuration and no sender", () => {
  assert.equal(vapidFromEnv({}), undefined);
  assert.equal(vapidFromEnv({ VAPID_PUBLIC_KEY: "pub" }), undefined);
  assert.equal(createWebPushSender({}), undefined);
  assert.equal(createWebPushSender({ VAPID_PUBLIC_KEY: "invalid", VAPID_PRIVATE_KEY: "invalid" }), undefined);
  assert.deepEqual(vapidFromEnv({ VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv", VAPID_SUBJECT: "mailto:a@b.c" }), { publicKey: "pub", privateKey: "priv", subject: "mailto:a@b.c" });
});

test("only 404 and 410 mean the subscription is gone", () => {
  assert.equal(isSubscriptionGone({ statusCode: 410 }), true);
  assert.equal(isSubscriptionGone({ statusCode: 404 }), true);
  assert.equal(isSubscriptionGone({ statusCode: 500 }), false);
  assert.equal(isSubscriptionGone(new Error("x")), false);
  assert.equal(isSubscriptionGone(null), false);
});

test("a newly created notification is pushed on advance, even when the push fails", async () => {
  const { sender, sent } = fakeSender();
  const harness = createHarness({ push: { sender, publicKey: "pub" } });
  const project = await harness.createProject({}, simulationTeam());
  assert.equal(await harness.service.subscribePush(OWNER, { endpoint: "https://push/a", p256dh: "k", auth: "a" }), true);
  await harness.store.saveDecision({ id: "d-1", projectId: project.id, kind: "clarification", question: "Which way?", options: [{ id: "y", label: "Y" }], allowFreeText: false, status: "open", createdAt: at(1) });
  await harness.service.advance(project.id);
  await harness.service.advance(project.id);
  assert.equal(sent.length, 1, "one push for the one new notification");
  assert.deepEqual(sent[0].payload, { title: PUSH_TITLE, url: mobileItemPath({ key: "decision:d-1" }), badge: 1 });

  const failing = createHarness({ push: { sender: { send: async () => { throw new Error("offline"); } }, publicKey: "pub" } });
  const other = await failing.createProject({}, simulationTeam());
  await failing.service.subscribePush(OWNER, { endpoint: "https://push/a", p256dh: "k", auth: "a" });
  await failing.store.saveDecision({ id: "d-2", projectId: other.id, kind: "clarification", question: "Q?", options: [{ id: "y", label: "Y" }], allowFreeText: false, status: "open", createdAt: at(1) });
  await assert.doesNotReject(failing.service.advance(other.id));
  assert.equal((await failing.service.notifications(OWNER)).notifications.length, 1);
});

test("without VAPID configuration subscribing stores nothing and there is no public key", async () => {
  const harness = createHarness();
  assert.equal(harness.service.pushPublicKey(), undefined);
  assert.equal(await harness.service.subscribePush(OWNER, { endpoint: "https://push/a", p256dh: "k", auth: "a" }), false);
  assert.deepEqual(await harness.store.listPushSubscriptions(OWNER), []);
});

test("subscribing and unsubscribing store and remove the owner's subscription", async () => {
  const harness = createHarness({ push: { sender: fakeSender().sender, publicKey: "pub" } });
  assert.equal(harness.service.pushPublicKey(), "pub");
  await harness.service.subscribePush(OWNER, { endpoint: "https://push/a", p256dh: "k", auth: "a" });
  assert.equal((await harness.store.listPushSubscriptions(OWNER)).length, 1);
  await assert.rejects(harness.service.subscribePush(OWNER, { endpoint: "", p256dh: "k", auth: "a" }));
  assert.equal(await harness.service.unsubscribePush(OWNER, "https://push/a"), true);
  assert.deepEqual(await harness.store.listPushSubscriptions(OWNER), []);
});

test("an endpoint is only reported as subscribed for the owner it is stored for", async () => {
  const harness = createHarness({ push: { sender: fakeSender().sender, publicKey: "pub" } });
  const endpoint = "https://push/a";
  assert.equal(await harness.service.hasPushSubscription(OWNER, endpoint), false, "nothing stored after a failed save");
  await assert.rejects(harness.service.subscribePush(OWNER, { endpoint, p256dh: "", auth: "a" }));
  assert.equal(await harness.service.hasPushSubscription(OWNER, endpoint), false);
  await harness.service.subscribePush(OWNER, { endpoint, p256dh: "k", auth: "a" });
  assert.equal(await harness.service.hasPushSubscription(OWNER, endpoint), true);
  assert.equal(await harness.service.hasPushSubscription("other-owner", endpoint), false, "another account in the same browser is not enabled");
  await harness.service.subscribePush("other-owner", { endpoint, p256dh: "k", auth: "a" });
  assert.equal(await harness.service.hasPushSubscription(OWNER, endpoint), false, "the endpoint moved to the new owner");
  assert.equal(await harness.service.hasPushSubscription("other-owner", endpoint), true);
  assert.equal(await createHarness().service.hasPushSubscription(OWNER, endpoint), false, "without VAPID nothing is subscribed");
});

test("the store keeps one subscription per endpoint and only deletes the owner's", async () => {
  const store = await storeWith(["owner", "https://push/a"]);
  await store.savePushSubscription({ id: "2", ownerId: "owner", endpoint: "https://push/a", p256dh: "new", auth: "auth", createdAt: "2026-10-02T00:00:00.000Z" });
  assert.deepEqual((await store.listPushSubscriptions("owner")).map((subscription) => subscription.p256dh), ["new"]);
  assert.equal(await store.deletePushSubscription("other", "https://push/a"), false);
  assert.equal(await store.deletePushSubscription("owner", "https://push/a"), true);
  assert.deepEqual(await store.listPushSubscriptions("owner"), []);
});

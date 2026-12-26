import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry } from "@/lib/council/providers";
import { defaultCommunicationPreferences, defaultTelegramNotifications, validateCommunicationPreferences } from "../agents/communication-preferences";
import { createLanguageModelProvider } from "../agents/language-model";
import type { AttentionItem } from "../attention";
import type { Decision, DecisionKind, Notification, TelegramNotificationType } from "../domain/types";
import { telegramNotificationsFromEnv } from "../runtime";
import { MemoryControlStore } from "../store/store";
import { createHarness, OWNER, simulationTeam } from "../test-harness";
import { makeMission } from "../testing";
import type { TelegramKeyboard, TelegramSendResult } from "./telegram";
import { decodeTelegramAction } from "./telegram-attention";
import { dispatchTelegramNotifications, ownerActiveOnWeb, telegramNotificationMessage, telegramNotificationType, type TelegramNotificationSender } from "./telegram-notifications";

const NOW = new Date("2026-10-20T10:00:00.000Z");
const TELEGRAM_USER = "123456789";

function fakeTelegram(fail = false): TelegramNotificationSender & { sent: { chatId: string; text: string; keyboard?: TelegramKeyboard }[] } {
  const sent: { chatId: string; text: string; keyboard?: TelegramKeyboard }[] = [];
  return {
    sent,
    async deliver(chatId, text, options = {}): Promise<TelegramSendResult> {
      if (fail) return { ok: false, error: "Telegram refused the message: blocked" };
      sent.push({ chatId, text, keyboard: options.keyboard });
      return { ok: true, messageIds: [sent.length] };
    },
  };
}

function item(kind: DecisionKind | undefined, overrides: Partial<AttentionItem> = {}): AttentionItem {
  return {
    key: kind ? `decision:${kind}` : "blocked:m1",
    category: kind === "release_approval" ? "release_decision" : kind ? "approval" : "blocked_mission",
    title: "Question?",
    explanation: "Why it waits.",
    at: NOW.toISOString(),
    href: "/projects/kairen/missions/12",
    ...(kind ? { decision: { id: `d-${kind}`, kind, options: [{ id: "yes", label: "Yes" }] } } : {}),
    ...overrides,
  };
}

test("each attention item has its Telegram notification type, a closed pull request by its rounds", () => {
  const cases: [Partial<AttentionItem>, TelegramNotificationType][] = [
    [item("correction_limit"), "correction_limit"],
    [item("agent_failure"), "agent_failure"],
    [item("cost_limit"), "cost_limit"],
    [item("knowledge_update"), "knowledge_update"],
    [item("release_approval"), "release_ready"],
    [item("stalled_development"), "mission_blocked"],
    [item(undefined), "mission_blocked"],
    [item("pull_request_closed", { rounds: 3 }), "pull_request_closed"],
    [item("pull_request_closed", { rounds: 1 }), "review_send_back"],
    [item("pull_request_closed", { rounds: 2 }), "review_send_back"],
    [item("clarification"), "other"],
    [{ key: "merge:m1", category: "merge_approval" }, "other"],
  ];
  for (const [candidate, type] of cases) assert.equal(telegramNotificationType(candidate as AttentionItem), type, candidate.key);
});

test("the high-signal types go to Telegram by default, the low-signal ones do not", () => {
  const defaults = defaultTelegramNotifications();
  for (const type of ["mission_blocked", "correction_limit", "agent_failure", "pull_request_closed", "cost_limit", "release_ready", "knowledge_update"] as const) assert.equal(defaults[type], true, type);
  assert.equal(defaults.review_send_back, false);
  assert.equal(defaults.other, false);
});

test("the message carries the title, the mission number, the reason, the link and the card's buttons", () => {
  const candidate = item("correction_limit", { mission: { id: "m12", number: 12, title: "Mission 12" } });
  const { text, keyboard } = telegramNotificationMessage(candidate, { title: "Accept the work as it is?", href: candidate.href }, "https://kairen.test/");
  assert.match(text, /^Mission #12: Accept the work as it is\?/);
  assert.match(text, /Reason: blocked by review/);
  assert.match(text, /Why it waits\./);
  assert.match(text, /Open in Kairen: https:\/\/kairen\.test\/projects\/kairen\/missions\/12/);
  assert.deepEqual(keyboard.flat().map((button) => button.text), ["Yes"]);
  assert.equal(decodeTelegramAction(keyboard[0][0].callback_data)?.a, "d");

  const release = item("release_approval", { href: "/projects/kairen/releases" });
  const releaseMessage = telegramNotificationMessage(release, { title: "Ship release 1.4?", href: release.href });
  assert.match(releaseMessage.text, /^Release: Ship release 1\.4\?/);
  assert.match(releaseMessage.text, /Reason: release waiting for approval/);
});

function notification(id: string, itemKey: string, overrides: Partial<Notification> = {}): Notification {
  return { id, ownerId: OWNER, itemKey, title: "Question?", href: "/projects/kairen/missions/12", createdAt: NOW.toISOString(), ...overrides };
}

test("dispatch sends an enabled type once to every linked chat, and skips disabled, read and resolved ones", async () => {
  const sender = fakeTelegram();
  const store = new MemoryControlStore();
  const input = {
    store,
    sender,
    chatIds: ["111", "222"],
    preferences: { telegramNotifications: { cost_limit: false } },
    notifications: [notification("n1", "decision:correction_limit"), notification("n2", "decision:cost_limit"), notification("n3", "decision:clarification"), notification("n4", "decision:agent_failure", { readAt: NOW.toISOString() }), notification("n5", "blocked:gone")],
    items: [item("correction_limit"), item("cost_limit"), item("clarification"), item("agent_failure")],
    now: NOW,
  };
  const outcomes = await dispatchTelegramNotifications(input);
  assert.deepEqual(outcomes, [
    { notificationId: "n1", status: "sent", chats: ["111", "222"] },
    { notificationId: "n2", status: "disabled" },
    { notificationId: "n3", status: "disabled" },
  ]);
  assert.deepEqual(await dispatchTelegramNotifications(input), [
    { notificationId: "n1", status: "duplicate" },
    { notificationId: "n2", status: "disabled" },
    { notificationId: "n3", status: "disabled" },
  ]);
  assert.equal(sender.sent.length, 2);
});

test("a refused send is reported as failed, never thrown", async () => {
  const outcomes = await dispatchTelegramNotifications({ store: new MemoryControlStore(), sender: fakeTelegram(true), chatIds: ["111"], preferences: {}, notifications: [notification("n1", "blocked:m1")], items: [item(undefined)], now: NOW });
  assert.deepEqual(outcomes, [{ notificationId: "n1", status: "failed", errors: ["Telegram refused the message: blocked"] }]);
});

test("the owner opts in to low-signal types and out of high-signal ones", () => {
  const base = { ...defaultCommunicationPreferences() };
  assert.equal(validateCommunicationPreferences(base, false).telegramNotifications, undefined);
  const saved = validateCommunicationPreferences({ ...base, telegramNotifications: { review_send_back: true, other: true, cost_limit: false } }, false);
  assert.deepEqual(saved.telegramNotifications, { ...defaultTelegramNotifications(), review_send_back: true, other: true, cost_limit: false });
  assert.throws(() => validateCommunicationPreferences({ ...base, telegramNotifications: { other: "yes" } }, false), /must be on or off/);
});

function decision(id: string, projectId: string, kind: DecisionKind, missionId?: string): Decision {
  return { id, projectId, kind, ...(missionId ? { missionId } : {}), question: `Question ${id}?`, options: [{ id: "yes", label: "Yes" }], allowFreeText: false, status: "open", createdAt: NOW.toISOString() };
}

async function setup(options: { linked?: boolean; telegram?: boolean } = {}) {
  const sender = fakeTelegram();
  const harness = createHarness({
    now: () => NOW,
    models: [{ id: "anthropic.opus", label: "Claude Opus 5", provider: "anthropic" as const, model: "claude-opus-5", effort: true }],
    providers: { anthropic: createLanguageModelProvider(new ModelGateway(new ModelRegistry([]), [])) },
    ...(options.telegram === false ? {} : { telegram: { sender, baseUrl: "https://kairen.test" } }),
  });
  const project = await harness.createProject();
  await harness.service.updateTeam(OWNER, [...simulationTeam(), { role: "assistant", agentId: "claude", model: "anthropic.opus" }]);
  if (options.linked !== false) await harness.store.saveChannelNumber({ channel: "telegram", address: TELEGRAM_USER, ownerId: OWNER, verifiedAt: NOW.toISOString() });
  const saveTelegram = async (telegramNotifications: Partial<Record<TelegramNotificationType, boolean>>) => {
    const { preferences, revision } = await harness.service.communicationSettings(OWNER);
    await harness.service.updateCommunication(OWNER, { ...preferences, telegramNotifications }, revision);
  };
  return { harness, project, sender, saveTelegram };
}

test("a high-signal item reaches the owner's Telegram on sync, once, and the bell keeps one web copy", async () => {
  const { harness, project, sender } = await setup();
  await harness.store.saveDecision(decision("d-1", project.id, "agent_failure"));
  assert.equal((await harness.service.syncNotifications(project.id)).length, 1);
  await harness.service.syncNotifications(project.id);
  assert.equal(sender.sent.length, 1);
  assert.equal(sender.sent[0].chatId, TELEGRAM_USER);
  assert.match(sender.sent[0].text, /Reason: blocked by an agent failure/);
  assert.deepEqual(sender.sent[0].keyboard?.flat().map((button) => button.text), ["Yes"]);
  const { notifications, unread } = await harness.service.notifications(OWNER);
  assert.equal(notifications.length, 1);
  assert.equal(unread, 1);
});

test("a type the owner turned off is not sent; a low-signal one is sent once opted in", async () => {
  const { harness, project, sender, saveTelegram } = await setup();
  await saveTelegram({ agent_failure: false });
  await harness.store.saveDecision(decision("d-1", project.id, "agent_failure"));
  await harness.service.syncNotifications(project.id);
  assert.equal(sender.sent.length, 0);

  const mission = makeMission(7, { projectId: project.id, status: "blocked", corrections: 1 });
  await harness.store.createMission(mission);
  await harness.store.saveDecision(decision("d-2", project.id, "pull_request_closed", mission.id));
  await harness.service.syncNotifications(project.id);
  assert.equal(sender.sent.length, 0, "a single send-back stays off Telegram by default");

  await saveTelegram({ agent_failure: false, review_send_back: true });
  await harness.service.syncNotifications(project.id);
  assert.equal(sender.sent.length, 1);
  assert.match(sender.sent[0].text, /^Mission #7: Question d-2\?/);
});

test("a send is held, not claimed, while the owner was active on the web less than 5 minutes ago", async () => {
  const store = new MemoryControlStore();
  const sender = fakeTelegram();
  const input = { store, sender, chatIds: ["111"], preferences: {}, notifications: [notification("n1", "blocked:m1")], items: [item(undefined)], now: NOW };
  const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
  assert.deepEqual(await dispatchTelegramNotifications({ ...input, ownerLastActiveAt: minutesAgo(4) }), [{ notificationId: "n1", status: "held" }]);
  assert.equal(sender.sent.length, 0);
  assert.deepEqual(await dispatchTelegramNotifications({ ...input, ownerLastActiveAt: minutesAgo(6) }), [{ notificationId: "n1", status: "sent", chats: ["111"] }]);
  assert.equal(sender.sent.length, 1);
  assert.equal(ownerActiveOnWeb(undefined, NOW), false);
  assert.equal(ownerActiveOnWeb("not a date", NOW), false);
});

test("no Telegram copy while the owner uses Kairen on the web; it goes out once they have left, if still unread", async () => {
  const { harness, project, sender } = await setup();
  await harness.service.recordOwnerActivity(OWNER);
  await harness.store.saveDecision(decision("d-1", project.id, "agent_failure"));
  assert.equal((await harness.service.syncNotifications(project.id)).length, 1, "the web copy is stored");
  assert.equal(sender.sent.length, 0, "the owner sees it on the web");

  await harness.store.saveOwnerLastActiveAt(OWNER, new Date(NOW.getTime() - 10 * 60_000).toISOString());
  await harness.service.syncNotifications(project.id);
  assert.equal(sender.sent.length, 1);
  const { notifications } = await harness.service.notifications(OWNER);
  assert.equal(notifications.length, 1);

  await harness.store.saveDecision(decision("d-2", project.id, "agent_failure"));
  await harness.service.recordOwnerActivity(OWNER);
  await harness.service.syncNotifications(project.id);
  const [added] = (await harness.service.notifications(OWNER)).notifications.filter((entry) => entry.itemKey === "decision:d-2");
  await harness.store.markNotificationRead(OWNER, added.id, NOW.toISOString());
  await harness.store.saveOwnerLastActiveAt(OWNER, new Date(NOW.getTime() - 10 * 60_000).toISOString());
  await harness.service.syncNotifications(project.id);
  assert.equal(sender.sent.length, 1, "read on the web while active: never copied to Telegram");
});

test("nothing goes to Telegram without a linked account or without the Telegram sender", async () => {
  for (const options of [{ linked: false }, { telegram: false }]) {
    const { harness, project, sender } = await setup(options);
    await harness.store.saveDecision(decision("d-1", project.id, "agent_failure"));
    assert.equal((await harness.service.syncNotifications(project.id)).length, 1, "the in-app notification is kept");
    assert.equal(sender.sent.length, 0);
  }
});

test("the Telegram sender is built only with the ren-multi-channel flag on and Veqi's bot configured", () => {
  const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;
  assert.equal(telegramNotificationsFromEnv(env({ TELEGRAM_BOT_TOKEN: "1:abc", FEATURE_FLAG_REN_MULTI_CHANNEL: "false" })), undefined);
  assert.equal(telegramNotificationsFromEnv(env({ TELEGRAM_BOT_TOKEN_IDEALAB: "1:abc", FEATURE_FLAG_REN_MULTI_CHANNEL: "true" })), undefined);
  const built = telegramNotificationsFromEnv(env({ TELEGRAM_BOT_TOKEN: "1:abc", KAIREN_PUBLIC_URL: "https://kairen.test", FEATURE_FLAG_REN_MULTI_CHANNEL: "true" }));
  assert.ok(built?.sender);
  assert.equal(built?.baseUrl, "https://kairen.test");
});

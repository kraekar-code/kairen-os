import assert from "node:assert/strict";
import test from "node:test";
import { ANSWERABLE_DECISION_KINDS, type AssistantEvent } from "../assistant";
import { buildAttentionCard } from "../attention-card";
import type { Decision, Project } from "../domain/types";
import { createHarness, OWNER, type Harness } from "../test-harness";
import { makeMission } from "../testing";
import { ChannelConversationService } from "./conversation-service";
import { TELEGRAM_SECRET_HEADER, type TelegramBotConfig, TelegramBotProvider, type TelegramKeyboard } from "./telegram";
import { ACTION_CLAIMED, TelegramActionHandler } from "./telegram-actions";
import { decodeTelegramAction, encodeTelegramAction, RETRY_LABEL, TELEGRAM_CALLBACK_DATA_BYTES, TELEGRAM_DECISION_KINDS, telegramActionToken, telegramAttentionKeyboard } from "./telegram-attention";
import { handleTelegramWebhook, type TelegramWebhookDeps } from "./telegram-webhook";

const WEBHOOK_URL = "https://kairen.test/api/channels/telegram";
const BOT: TelegramBotConfig = { id: "veqi", token: "111:veqi-token", secret: "veqi-secret" };
const OWNER_TELEGRAM_ID = 424242;
const STRANGER_TELEGRAM_ID = 777;
const NOW = "2026-10-28T12:00:00.000Z";

type Call = { method: string; body: Record<string, unknown> };

/** Telegram's Bot API, faked: records every call (its method and body) and answers `ok`. */
function fakeTelegram() {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: String(url).split("/").at(-1) ?? "", body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return Response.json({ ok: true, result: { message_id: 100 + calls.length } });
  }) as typeof fetch;
  return { calls, provider: (bot: TelegramBotConfig) => new TelegramBotProvider(bot, fetchImpl) };
}

function decision(project: Project, id: string, extra: Partial<Decision>): Decision {
  return { id, projectId: project.id, kind: "correction_limit", question: `Question ${id}?`, context: `Why ${id}.`, options: [], allowFreeText: false, status: "open", createdAt: "2026-10-01T10:00:00.000Z", ...extra };
}

/** Mission `number` blocked on a decision of `kind`. */
async function blockedOn(harness: Harness, project: Project, number: number, id: string, kind: Decision["kind"], options: Decision["options"]) {
  const mission = makeMission(number, { id: `mission-${number}`, projectId: project.id, title: `Mission ${number}`, status: "blocked", blocker: { kind: "decision", message: "Waiting for you", since: "2026-10-01T10:00:00.000Z", resumeStatus: "in_progress", decisionId: id } });
  await harness.store.createMission(mission);
  await harness.store.saveDecision(decision(project, id, { kind, missionId: mission.id, options }));
  return mission;
}

const CORRECTION_OPTIONS = [
  { id: "more", label: "Allow another round" },
  { id: "cancel", label: "Cancel the mission" },
];

let nextUpdateId = 5000;

function press(data: string, fields: { messageId?: number; from?: number } = {}): Request {
  const from = fields.from ?? OWNER_TELEGRAM_ID;
  const update = { update_id: nextUpdateId++, callback_query: { id: `cb-${nextUpdateId}`, from: { id: from, is_bot: false }, data, message: { message_id: fields.messageId ?? 9, chat: { id: from, type: "private" } } } };
  return new Request(WEBHOOK_URL, { method: "POST", headers: { [TELEGRAM_SECRET_HEADER]: BOT.secret }, body: JSON.stringify(update) });
}

function message(text: string): Request {
  const update = { update_id: nextUpdateId++, message: { message_id: 7, date: 1_790_000_000, from: { id: OWNER_TELEGRAM_ID, is_bot: false }, chat: { id: OWNER_TELEGRAM_ID, type: "private" }, text } };
  return new Request(WEBHOOK_URL, { method: "POST", headers: { [TELEGRAM_SECRET_HEADER]: BOT.secret }, body: JSON.stringify(update) });
}

async function setup(events: AssistantEvent[] = []) {
  const harness = createHarness();
  const project = await harness.createProject({ name: "Atlas" });
  await harness.store.saveChannelNumber({ channel: "telegram", address: String(OWNER_TELEGRAM_ID), ownerId: OWNER, verifiedAt: "2026-10-01T00:00:00.000Z" });
  const telegram = fakeTelegram();
  const chat = {
    ask(): AsyncGenerator<AssistantEvent> {
      return (async function* (): AsyncGenerator<AssistantEvent> {
        yield* events;
        yield { type: "done" };
      })();
    },
  };
  const pending: Promise<void>[] = [];
  const deps: TelegramWebhookDeps = {
    bots: [BOT],
    provider: telegram.provider,
    store: harness.store,
    conversations: () => new ChannelConversationService({ service: harness.service, chat }),
    callbacks: (input) => new TelegramActionHandler({ service: harness.service, store: harness.store, now: () => NOW }).handle(input),
    defer: (task) => void pending.push(task()),
    now: () => NOW,
  };
  async function deliver(...requests: Request[]) {
    const responses = await Promise.all(requests.map((request) => handleTelegramWebhook(request, deps)));
    await Promise.all(pending.splice(0));
    return responses;
  }
  return { harness, project, telegram, deliver };
}

function keyboardOf(call: Call | undefined): TelegramKeyboard {
  return ((call?.body.reply_markup as { inline_keyboard?: TelegramKeyboard } | undefined)?.inline_keyboard ?? []) as TelegramKeyboard;
}

async function cardKeyboard(harness: Harness, project: Project, key: string): Promise<TelegramKeyboard> {
  const built = buildAttentionCard(await harness.service.workspace(OWNER, project.slug), key, NOW, "telegram");
  assert.ok(built.found, key);
  return built.telegram.keyboard;
}

test("Telegram's decision kinds cover every kind execute_answer_decision answers, the documentation updates and the release approvals", () => {
  for (const kind of [...ANSWERABLE_DECISION_KINDS, "knowledge_update", "release_approval"] as const) assert.ok(TELEGRAM_DECISION_KINDS.includes(kind), kind);
});

test("a decision card on the telegram surface has one button per option, labeled with it, whose data fits Telegram's 64 bytes and names the decision", async () => {
  const { harness, project } = await setup();
  for (const [number, kind] of (["correction_limit", "agent_failure", "pull_request_closed", "cost_limit", "clarification"] as const).entries()) {
    await blockedOn(harness, project, number + 2, `decision-${kind}-${"x".repeat(40)}`, kind, CORRECTION_OPTIONS);
    const keyboard = await cardKeyboard(harness, project, `decision:decision-${kind}-${"x".repeat(40)}`);
    assert.deepEqual(
      keyboard.map((row) => row.map((button) => button.text)),
      [["Allow another round"], ["Cancel the mission"]],
      kind,
    );
    for (const [o, [button]] of keyboard.entries()) {
      assert.ok(Buffer.byteLength(button.callback_data) <= TELEGRAM_CALLBACK_DATA_BYTES, button.callback_data);
      assert.deepEqual(decodeTelegramAction(button.callback_data), { a: "d", p: telegramActionToken(project.slug), d: telegramActionToken(`decision-${kind}-${"x".repeat(40)}`), o });
    }
  }
});

test("the merge queue's head renders a Merge button, a release approval its options, and an architecture decision no button", () => {
  const base = { missionNumber: 4, decision: null };
  assert.deepEqual(telegramAttentionKeyboard("atlas", { ...base, merge: { missionId: "m4", prNumber: 12, kind: "merge", simulated: false } }), [[{ text: "Merge", callback_data: encodeTelegramAction({ a: "m", p: telegramActionToken("atlas"), n: 4 }) }]]);
  assert.equal(telegramAttentionKeyboard("atlas", { ...base, merge: { missionId: "m4", prNumber: 12, kind: "update_then_merge", simulated: false } })[0][0].text, "Update branch");
  const release = { id: "rel", kind: "release_approval" as const, options: [{ id: "approve", label: "Publish the release" }, { id: "later", label: "Not yet" }] };
  assert.deepEqual(
    telegramAttentionKeyboard("atlas", { missionNumber: null, merge: null, decision: release }).map(([button]) => button.text),
    ["Publish the release", "Not yet"],
  );
  assert.deepEqual(telegramAttentionKeyboard("atlas", { missionNumber: null, merge: null, decision: { id: "a", kind: "architecture", options: [{ id: "x", label: "X" }] } }), []);
  assert.equal(decodeTelegramAction("cv:p:abc"), undefined);
  assert.equal(decodeTelegramAction('{"a":"d","p":"x"}'), undefined);
});

test("Veqi's attention card in a Telegram answer is sent as its own message with the decision's buttons", async () => {
  const harness = createHarness();
  const project = await harness.createProject({ name: "Atlas" });
  await blockedOn(harness, project, 2, "rounds", "correction_limit", CORRECTION_OPTIONS);
  const built = buildAttentionCard(await harness.service.workspace(OWNER, project.slug), "decision:rounds", NOW);
  assert.ok(built.found);
  const { telegram, deliver } = await setup([
    { type: "text", text: "Mission #2 needs you." },
    { type: "proposal", proposal: { kind: "attention", card: built.card } },
  ]);
  await deliver(message("What is waiting on Atlas?"));
  const sent = telegram.calls.filter((call) => call.method === "sendMessage");
  assert.equal(sent.length, 2);
  assert.equal(sent[0].body.text, "Mission #2 needs you.");
  assert.ok(String(sent[1].body.text).includes(built.card.title));
  assert.deepEqual(
    keyboardOf(sent[1]).map(([button]) => button.text),
    ["Allow another round", "Cancel the mission"],
  );
});

test("pressing a decision's button answers it through Veqi's execute tool, takes the card's buttons off and confirms in the chat", async () => {
  const { harness, project, telegram, deliver } = await setup();
  await blockedOn(harness, project, 2, "rounds", "correction_limit", CORRECTION_OPTIONS);
  const [, cancel] = await cardKeyboard(harness, project, "decision:rounds");
  await deliver(press(cancel[0].callback_data, { messageId: 41 }));

  const stored = await harness.store.getDecision("rounds");
  assert.equal(stored?.status, "resolved");
  assert.equal(stored?.answer?.optionId, "cancel");
  assert.deepEqual(telegram.calls.find((call) => call.method === "editMessageReplyMarkup")?.body, { chat_id: String(OWNER_TELEGRAM_ID), message_id: 41, reply_markup: { inline_keyboard: [] } });
  const reply = telegram.calls.filter((call) => call.method === "sendMessage");
  assert.equal(reply.length, 1);
  assert.match(String(reply[0].body.text), /"Cancel the mission" \(Question rounds\?\): done by you/);
  assert.deepEqual(keyboardOf(reply[0]), []);
});

test("approving a release from its button publishes it and says so", async () => {
  const { harness, project, telegram, deliver } = await setup();
  for (const open of (await harness.store.listReleases(project.id)).filter((release) => release.status !== "released")) await harness.store.updateRelease({ ...open, status: "released", releasedAt: "2026-01-01T00:00:00.000Z" });
  await harness.store.createMission(makeMission(7, { id: "mission-7", projectId: project.id, title: "Shipped", status: "merged" }));
  await harness.store.createRelease({ projectId: project.id, missionIds: ["mission-7"], revision: 0, id: "rel-1", version: "0.3.0", status: "ready", notes: "", createdAt: "2026-03-01T00:00:00.000Z" });
  await harness.store.saveDecision(decision(project, "release-approval", { kind: "release_approval", releaseId: "rel-1", options: [{ id: "approve", label: "Publish the release" }, { id: "later", label: "Not yet" }] }));
  const [approve] = await cardKeyboard(harness, project, "decision:release-approval");
  assert.equal(approve[0].text, "Publish the release");
  await deliver(press(approve[0].callback_data));
  assert.equal((await harness.store.getRelease("rel-1"))?.status, "released");
  const reply = telegram.calls.filter((call) => call.method === "sendMessage");
  assert.match(String(reply.at(-1)?.body.text), /^Release v0\.3\.0 approved.*\n"Publish the release" \(.*\): done by you, from Telegram\.$/);
});

test("a failed action tells the chat why, under a Retry button that runs the same action again", async () => {
  const { harness, project, telegram, deliver } = await setup();
  await harness.store.createMission(makeMission(3, { id: "mission-3", projectId: project.id, title: "Not queued", status: "in_progress" }));
  const data = encodeTelegramAction({ a: "m", p: telegramActionToken(project.slug), n: 3 });
  await deliver(press(data, { messageId: 50 }));
  const failure = telegram.calls.filter((call) => call.method === "sendMessage").at(-1);
  assert.match(String(failure?.body.text), /^Could not "Merge Mission #3" \(Atlas\): .+\nPress Retry to try again\.$/);
  assert.deepEqual(keyboardOf(failure), [[{ text: RETRY_LABEL, callback_data: data }]]);

  // Retry, pressed under the failure's message, runs again (and fails again, with the same offer).
  await deliver(press(data, { messageId: 102 }));
  const sent = telegram.calls.filter((call) => call.method === "sendMessage");
  assert.equal(sent.length, 2);
  assert.deepEqual(keyboardOf(sent[1]), [[{ text: RETRY_LABEL, callback_data: data }]]);
});

test("a decision gone since the card was sent is a failure with its reason and a Retry button", async () => {
  const { project, telegram, deliver } = await setup();
  await deliver(press(encodeTelegramAction({ a: "d", p: telegramActionToken(project.slug), d: telegramActionToken("gone"), o: 0 })));
  const failure = telegram.calls.filter((call) => call.method === "sendMessage").at(-1);
  assert.match(String(failure?.body.text), /This decision is no longer on the project/);
  assert.equal(keyboardOf(failure)[0][0].text, RETRY_LABEL);
});

test("two presses on the same card at once answer the decision once: the second is told the card was answered", async () => {
  const { harness, project, telegram, deliver } = await setup();
  await blockedOn(harness, project, 2, "rounds", "correction_limit", CORRECTION_OPTIONS);
  const [more, cancel] = await cardKeyboard(harness, project, "decision:rounds");
  await deliver(press(more[0].callback_data, { messageId: 60 }), press(cancel[0].callback_data, { messageId: 60 }), press(more[0].callback_data, { messageId: 60 }));
  assert.equal(telegram.calls.filter((call) => call.method === "sendMessage").length, 1);
  assert.equal(telegram.calls.filter((call) => call.method === "editMessageReplyMarkup").length, 1);
  assert.equal(telegram.calls.filter((call) => call.method === "answerCallbackQuery" && call.body.text === ACTION_CLAIMED).length, 2);
  assert.equal((await harness.store.getDecision("rounds"))?.status, "resolved");
});

test("a press from a Telegram account no owner linked gets no answer at all and changes nothing", async () => {
  const { harness, project, telegram, deliver } = await setup();
  await blockedOn(harness, project, 2, "rounds", "correction_limit", CORRECTION_OPTIONS);
  const [more] = await cardKeyboard(harness, project, "decision:rounds");
  await deliver(press(more[0].callback_data, { from: STRANGER_TELEGRAM_ID }));
  assert.deepEqual(telegram.calls, []);
  assert.equal((await harness.store.getDecision("rounds"))?.status, "open");
});

test("a button naming a project that is not one of the owner's acts on nothing and says so", async () => {
  const { telegram, deliver } = await setup();
  await deliver(press(encodeTelegramAction({ a: "r", p: telegramActionToken("not-the-owners") })));
  assert.match(String(telegram.calls.filter((call) => call.method === "sendMessage").at(-1)?.body.text), /This project is no longer one of yours in Kairen/);
});

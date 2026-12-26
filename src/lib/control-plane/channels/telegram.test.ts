import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import type { VeqiQuestion } from "@/veqi/kairen/assistant-adapter";
import type { AssistantEvent } from "../assistant";
import { defaultCommunicationPreferences } from "../agents/communication-preferences";
import { PostgresControlStore } from "../store/postgres-store";
import type { ControlStore } from "../store/store";
import { createHarness, OWNER } from "../test-harness";
import { ChannelConversationService } from "./conversation-service";
import { parseTelegramUpdate, splitTelegramText, TELEGRAM_SECRET_HEADER, type TelegramBotConfig, TelegramBotProvider, telegramBots, telegramPhone, telegramWebhookSecret, verifyTelegramInitData } from "./telegram";
import { handleTelegramMe, handleTelegramWebhook, TELEGRAM_LINKED_REPLY, type TelegramWebhookDeps } from "./telegram-webhook";
import { TEXT_ONLY_REPLY } from "./webhook";

const WEBHOOK_URL = "https://kairen.test/api/channels/telegram";
const VEQI_BOT: TelegramBotConfig = { id: "veqi", token: "111:veqi-token", secret: "veqi-secret" };
const IDEA_BOT: TelegramBotConfig = { id: "idealab", token: "222:idea-token", secret: "idea-secret" };
const OWNER_TELEGRAM_ID = 424242;
const OWNER_PHONE = "+33612345678";

/** Telegram's Bot API, faked: records each `sendMessage`, answers `ok` unless `fail` is set. */
function fakeTelegram(fail?: string) {
  const sent: { bot: string; url: string; chatId: unknown; text: unknown }[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { chat_id: unknown; text: unknown };
    sent.push({ bot: String(url).split("/bot")[1]?.split("/")[0] ?? "", url: String(url), chatId: body.chat_id, text: body.text });
    if (fail) return Response.json({ ok: false, error_code: 403, description: fail }, { status: 403 });
    return Response.json({ ok: true, result: { message_id: sent.length } });
  }) as typeof fetch;
  return { sent, provider: (bot: TelegramBotConfig) => new TelegramBotProvider(bot, fetchImpl) };
}

let nextUpdateId = 1000;

/** A private-chat message as Telegram posts it, with the bot's secret unless `secret` is given. */
function inbound(fields: { text?: string; from?: number; updateId?: number; secret?: string | null; contact?: { phone: string; userId?: number }; chatType?: string } = {}): Request {
  const from = fields.from ?? OWNER_TELEGRAM_ID;
  const update = {
    update_id: fields.updateId ?? nextUpdateId++,
    message: {
      message_id: 7,
      date: 1_790_000_000,
      from: { id: from, is_bot: false, first_name: "Owner" },
      chat: { id: from, type: fields.chatType ?? "private" },
      ...(fields.text !== undefined ? { text: fields.text } : {}),
      ...(fields.contact ? { contact: { phone_number: fields.contact.phone, first_name: "Owner", user_id: fields.contact.userId ?? from } } : {}),
    },
  };
  const secret = fields.secret === undefined ? VEQI_BOT.secret : fields.secret;
  return new Request(WEBHOOK_URL, { method: "POST", headers: { "content-type": "application/json", ...(secret ? { [TELEGRAM_SECRET_HEADER]: secret } : {}) }, body: JSON.stringify(update) });
}

function fakeAssistant() {
  const questions: VeqiQuestion[] = [];
  return {
    questions,
    ask(question: VeqiQuestion) {
      questions.push(question);
      return (async function* (): AsyncGenerator<AssistantEvent> {
        yield { type: "text", text: `About ${question.slug}.` };
        yield { type: "done" };
      })();
    },
  };
}

async function setup(options: { fail?: string; linked?: boolean } = {}) {
  const harness = createHarness();
  await harness.createProject();
  const atlas = await harness.createProject({ name: "Atlas", description: "Maps", brief: "Atlas draws maps." });
  if (options.linked !== false) await harness.store.saveChannelNumber({ channel: "telegram", address: String(OWNER_TELEGRAM_ID), ownerId: OWNER, verifiedAt: "2026-10-01T00:00:00.000Z" });
  const assistant = fakeAssistant();
  const telegram = fakeTelegram(options.fail);
  const conversations = new ChannelConversationService({ service: harness.service, chat: assistant });
  let reached = 0;
  const pending: Promise<void>[] = [];
  const deps: TelegramWebhookDeps = {
    bots: [VEQI_BOT, IDEA_BOT],
    provider: telegram.provider,
    store: harness.store,
    conversations: () => {
      reached++;
      return conversations;
    },
    defer: (task) => void pending.push(task()),
  };
  async function deliver(request: Request, overrides: Partial<TelegramWebhookDeps> = {}) {
    const response = await handleTelegramWebhook(request, { ...deps, ...overrides });
    await Promise.all(pending.splice(0));
    return response;
  }
  return { harness, atlas, assistant, telegram, deliver, reached: () => reached };
}

test("a Telegram message from a linked owner is answered by the assistant through the Bot API, in the owner's chat", async () => {
  const { harness, atlas, assistant, telegram, deliver } = await setup();
  const response = await deliver(inbound({ text: "How is Atlas going?" }));
  assert.equal(response.status, 200);
  assert.deepEqual(assistant.questions, [{ ownerId: OWNER, slug: atlas.slug, message: "How is Atlas going?", surface: "telegram" }]);
  assert.equal(telegram.sent.length, 1);
  assert.equal(telegram.sent[0].url, `https://api.telegram.org/bot${VEQI_BOT.token}/sendMessage`);
  assert.equal(telegram.sent[0].chatId, String(OWNER_TELEGRAM_ID));
  assert.equal(telegram.sent[0].text, `About ${atlas.slug}.`);
  assert.equal((await harness.store.getChannelNumber("telegram", String(OWNER_TELEGRAM_ID)))?.lastProjectId, atlas.id);
  await deliver(inbound({ text: "And what is blocked?" }));
  assert.equal(assistant.questions[1].slug, atlas.slug);
});

test("each bot answers from its own token: the Idea lab bot replies through itself", async () => {
  const { telegram, deliver, assistant } = await setup();
  await deliver(inbound({ text: "Atlas?", secret: IDEA_BOT.secret, updateId: 5 }));
  // The same update id on another bot is another delivery.
  await deliver(inbound({ text: "Atlas?", secret: VEQI_BOT.secret, updateId: 5 }));
  assert.equal(assistant.questions.length, 2);
  assert.deepEqual(
    telegram.sent.map((sent) => sent.bot),
    [IDEA_BOT.token, VEQI_BOT.token],
  );
});

test("a webhook without a configured bot's secret token is rejected before the store and the assistant", async () => {
  const { assistant, telegram, deliver, reached } = await setup();
  assert.equal((await deliver(inbound({ text: "Atlas?", secret: "forged" }))).status, 403);
  assert.equal((await deliver(inbound({ text: "Atlas?", secret: null }))).status, 403);
  assert.equal(reached(), 0);
  assert.equal(assistant.questions.length, 0);
  assert.equal(telegram.sent.length, 0);
});

test("a Telegram user no owner linked is dropped with no reply, and nothing reaches the assistant", async () => {
  const { harness, assistant, telegram, deliver, reached } = await setup();
  const response = await deliver(inbound({ from: 999, text: "How is Atlas going?", updateId: 77 }));
  assert.equal(response.status, 200);
  assert.equal(reached(), 0);
  assert.equal(assistant.questions.length, 0);
  assert.equal(telegram.sent.length, 0);
  assert.equal(await harness.store.getChannelNumber("telegram", "999"), undefined);
  // Not even its delivery is recorded.
  assert.equal(await harness.store.claimChannelDelivery("telegram", "veqi:77", "2026-10-28T00:00:00.000Z"), true);
});

test("sharing one's own phone number links the Telegram id to the owner who verified it on WhatsApp", async () => {
  const { harness, assistant, telegram, deliver } = await setup({ linked: false });
  await harness.store.saveChannelNumber({ channel: "whatsapp", address: OWNER_PHONE, ownerId: OWNER, verifiedAt: "2026-10-01T00:00:00.000Z" });
  await deliver(inbound({ contact: { phone: "33612345678" } }), { now: () => "2026-10-28T09:00:00.000Z" });
  assert.deepEqual(await harness.store.getChannelNumber("telegram", String(OWNER_TELEGRAM_ID)), { channel: "telegram", address: String(OWNER_TELEGRAM_ID), ownerId: OWNER, verifiedAt: "2026-10-28T09:00:00.000Z" });
  assert.deepEqual(telegram.sent.map((sent) => sent.text), [TELEGRAM_LINKED_REPLY]);
  assert.equal(assistant.questions.length, 0);
  // A second Telegram account of the same owner is linked apart.
  await deliver(inbound({ from: 515151, contact: { phone: OWNER_PHONE } }));
  assert.equal((await harness.store.getChannelNumber("telegram", "515151"))?.ownerId, OWNER);
  assert.equal((await harness.store.getChannelNumber("telegram", String(OWNER_TELEGRAM_ID)))?.ownerId, OWNER);
});

/** Saves the owner's team with a Veqi seat that has `number` as its Communication number. */
async function claimNumber(store: Pick<ControlStore, "getOwnerTeam" | "saveOwnerTeam">, ownerId: string, number: string) {
  const revision = (await store.getOwnerTeam(ownerId))?.revision ?? 0;
  await store.saveOwnerTeam({ ownerId, revision, updatedAt: "2026-10-01T00:00:00.000Z", team: [{ role: "assistant", agentId: "claude", model: "anthropic.opus", communication: { ...defaultCommunicationPreferences(), number } }] });
}

test("a shared phone number matches the Communication number of exactly one owner, and someone else's contact links nothing", async () => {
  const { harness, telegram, deliver } = await setup({ linked: false });
  await claimNumber(harness.store, OWNER, OWNER_PHONE);
  // A contact that is not the sender's own number proves nothing.
  await deliver(inbound({ contact: { phone: OWNER_PHONE, userId: 1 } }));
  assert.equal(await harness.store.getChannelNumber("telegram", String(OWNER_TELEGRAM_ID)), undefined);
  assert.equal(telegram.sent.length, 0);
  await deliver(inbound({ from: 31, contact: { phone: "+15550001111" } }));
  assert.equal(await harness.store.getChannelNumber("telegram", "31"), undefined);
  assert.equal(telegram.sent.length, 0);

  await deliver(inbound({ contact: { phone: OWNER_PHONE } }));
  assert.equal((await harness.store.getChannelNumber("telegram", String(OWNER_TELEGRAM_ID)))?.ownerId, OWNER);

  await claimNumber(harness.store, "someone-else", "+19292910331");
  await claimNumber(harness.store, "third-owner", "+19292910331");
  await deliver(inbound({ from: 32, contact: { phone: "+19292910331" } }));
  assert.equal(await harness.store.getChannelNumber("telegram", "32"), undefined);
});

test("a repeated delivery is answered once, group chats are ignored, and a message without text gets the text-only reply", async () => {
  const { assistant, telegram, deliver } = await setup();
  await deliver(inbound({ text: "Atlas?", updateId: 9 }));
  await deliver(inbound({ text: "Atlas?", updateId: 9 }));
  assert.equal(assistant.questions.length, 1);
  assert.equal((await deliver(inbound({ text: "Atlas?", chatType: "group" }))).status, 200);
  assert.equal(assistant.questions.length, 1);
  await deliver(inbound({}));
  assert.equal(assistant.questions.length, 1);
  assert.equal(telegram.sent.at(-1)?.text, TEXT_ONLY_REPLY);
});

test("a button press from a linked owner is routed to the callback handler with the owner resolved", async () => {
  const { assistant, deliver } = await setup();
  const pressed: { ownerId: string; bot: string; data: string }[] = [];
  const update = { update_id: 4000, callback_query: { id: "cb1", from: { id: OWNER_TELEGRAM_ID, is_bot: false }, data: "decision:42:yes", message: { message_id: 3, chat: { id: OWNER_TELEGRAM_ID, type: "private" } } } };
  const request = new Request(WEBHOOK_URL, { method: "POST", headers: { [TELEGRAM_SECRET_HEADER]: VEQI_BOT.secret }, body: JSON.stringify(update) });
  await deliver(request, { callbacks: async ({ ownerId, bot, update }) => void pressed.push({ ownerId, bot: bot.id, data: update.data }) });
  assert.deepEqual(pressed, [{ ownerId: OWNER, bot: "veqi", data: "decision:42:yes" }]);
  assert.equal(assistant.questions.length, 0);
});

test("the webhook is a 503 without a bot", async () => {
  const { deliver, reached } = await setup();
  assert.equal((await deliver(inbound({ text: "Atlas?" }), { bots: [] })).status, 503);
  assert.equal(reached(), 0);
});

test("sending reports success with Telegram's message ids, and failure with its reason", async () => {
  const ok = fakeTelegram();
  assert.deepEqual(await ok.provider(VEQI_BOT).deliver("42", "Hello"), { ok: true, messageIds: [1] });
  assert.deepEqual(await ok.provider(VEQI_BOT).deliver("42", `${"a ".repeat(2500)}`), { ok: true, messageIds: [2, 3] });
  const refused = fakeTelegram("Forbidden: bot was blocked by the user");
  assert.deepEqual(await refused.provider(VEQI_BOT).deliver("42", "Hello"), { ok: false, error: "Telegram refused the message: Forbidden: bot was blocked by the user" });
  await assert.rejects(refused.provider(VEQI_BOT).send("42", "Hello"), /blocked by the user/);
  const offline = new TelegramBotProvider(VEQI_BOT, (async () => {
    throw new Error("ECONNRESET");
  }) as typeof fetch);
  assert.deepEqual(await offline.deliver("42", "Hello"), { ok: false, error: "Telegram could not be reached: ECONNRESET" });
});

test("a delivery failure is logged and does not throw out of the webhook", async () => {
  const { deliver, telegram } = await setup({ fail: "Bad Request: chat not found" });
  const logs: { event: string; fields: unknown }[] = [];
  const logger = { log: (_level: string, event: string, fields: unknown) => void logs.push({ event, fields }) } as unknown as TelegramWebhookDeps["logger"];
  assert.equal((await deliver(inbound({ text: "Atlas?" }), { logger })).status, 200);
  assert.equal(telegram.sent.length, 1);
  assert.equal(logs.at(-1)?.event, "channels.reply_failed");
});

test("bots, secrets and phone numbers are read from the environment and Telegram's formats", () => {
  assert.deepEqual(telegramBots({}), []);
  assert.deepEqual(telegramBots({ TELEGRAM_BOT_TOKEN: " 1:a ", TELEGRAM_BOT_TOKEN_IDEA_LAB: "2:b", TELEGRAM_WEBHOOK_SECRET_IDEA_LAB: "s3cret" }), [
    { id: "idea-lab", token: "2:b", secret: "s3cret" },
    { id: "veqi", token: "1:a", secret: telegramWebhookSecret("1:a") },
  ]);
  assert.match(telegramWebhookSecret("1:a"), /^[A-Za-z0-9_-]{1,256}$/);
  assert.notEqual(telegramWebhookSecret("1:a"), telegramWebhookSecret("1:b"));
  assert.equal(telegramPhone("33 6 12-34-56-78"), OWNER_PHONE);
  assert.equal(parseTelegramUpdate("not json"), undefined);
  assert.equal(parseTelegramUpdate(JSON.stringify({ update_id: 1, edited_message: {} })), undefined);
  assert.equal(parseTelegramUpdate(JSON.stringify({ update_id: 1, message: { from: { id: 5, is_bot: true }, chat: { id: 5, type: "private" }, text: "hi" } })), undefined);
  assert.deepEqual(splitTelegramText("one two", 4), ["one", "two"]);
});

/** Init data as a Mini App of `bot` gets it from Telegram. */
function initData(bot: TelegramBotConfig, userId: number, authDate: number, tamper = false): string {
  const params = new URLSearchParams({ auth_date: String(authDate), query_id: "AAH", user: JSON.stringify({ id: userId, first_name: "Owner" }) });
  const check = [...params.entries()].map(([name, value]) => `${name}=${value}`).sort().join("\n");
  const key = createHmac("sha256", "WebAppData").update(bot.token).digest();
  params.set("hash", createHmac("sha256", key).update(check).digest("hex"));
  if (tamper) params.set("user", JSON.stringify({ id: userId + 1, first_name: "Owner" }));
  return params.toString();
}

test("GET /api/channels/telegram/me returns the owner linked to the Telegram user the init data proves, else 401", async () => {
  const { harness } = await setup();
  const now = 1_790_000_000;
  const deps = { bots: [VEQI_BOT, IDEA_BOT], store: harness.store, nowSeconds: () => now };
  const me = (headers: Record<string, string>) => handleTelegramMe(new Request(`${WEBHOOK_URL}/me`, { headers }), deps);

  const ok = await me({ authorization: `tma ${initData(IDEA_BOT, OWNER_TELEGRAM_ID, now - 60)}` });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { owner: { id: OWNER }, telegram: { userId: String(OWNER_TELEGRAM_ID), bot: "idealab", linkedAt: "2026-10-01T00:00:00.000Z" } });
  assert.equal((await me({ "x-telegram-init-data": initData(VEQI_BOT, OWNER_TELEGRAM_ID, now) })).status, 200);

  assert.equal((await me({})).status, 401);
  assert.equal((await me({ authorization: `tma ${initData(VEQI_BOT, OWNER_TELEGRAM_ID, now, true)}` })).status, 401);
  assert.equal((await me({ authorization: `tma ${initData({ ...VEQI_BOT, token: "other" }, OWNER_TELEGRAM_ID, now)}` })).status, 401);
  assert.equal((await me({ authorization: `tma ${initData(VEQI_BOT, OWNER_TELEGRAM_ID, now - 2 * 24 * 60 * 60)}` })).status, 401);
  assert.equal((await me({ authorization: `tma ${initData(VEQI_BOT, 999, now)}` })).status, 401);
  assert.equal(verifyTelegramInitData("hash=zz", VEQI_BOT.token, now), undefined);
});

test("postgres: Telegram ids are stored as channel numbers, several per owner", async () => {
  const handle = await createPgliteSqlClient();
  try {
    const store = new PostgresControlStore({ client: handle.client });
    await store.saveChannelNumber({ channel: "telegram", address: "424242", ownerId: OWNER, verifiedAt: "2026-10-01T00:00:00.000Z" });
    await store.saveChannelNumber({ channel: "telegram", address: "515151", ownerId: OWNER, verifiedAt: "2026-10-02T00:00:00.000Z" });
    assert.equal((await store.getChannelNumber("telegram", "424242"))?.ownerId, OWNER);
    assert.equal((await store.getChannelNumber("telegram", "515151"))?.ownerId, OWNER);
    assert.equal(await store.getChannelNumber("whatsapp", "424242"), undefined);
    assert.equal(await store.claimChannelDelivery("telegram", "veqi:1", "2026-10-28T00:00:00.000Z"), true);
    assert.equal(await store.claimChannelDelivery("telegram", "idealab:1", "2026-10-28T00:00:00.000Z"), true);
    assert.equal(await store.claimChannelDelivery("telegram", "veqi:1", "2026-10-28T00:00:01.000Z"), false);
  } finally {
    await handle.close();
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { ConversationService } from "@/veqi/core/conversations";
import { MemoryVeqiStore } from "@/veqi/core/store";
import type { VeqiAccount } from "@/veqi/core/types";
import { projectThreadId, VeqiAssistant } from "@/veqi/kairen/assistant-adapter";
import { FOCUS_SURFACE } from "../veqi-focus-wire";
import { createHarness, OWNER } from "../test-harness";
import { ChannelConversationService } from "./conversation-service";
import { TELEGRAM_SECRET_HEADER, type TelegramBotConfig, TelegramBotProvider } from "./telegram";
import { conversationsOfProject, PICK_PROJECT_TEXT, pickerToken, TelegramConversationPicker } from "./telegram-conversations";
import { handleTelegramWebhook } from "./telegram-webhook";

const WEBHOOK_URL = "https://kairen.test/api/channels/telegram";
const BOT: TelegramBotConfig = { id: "veqi", token: "111:veqi-token", secret: "veqi-secret" };
const TELEGRAM_ID = 424242;
const FOCUS_ID = "focus:atlas-roadmap-1";

type Keyboard = { text: string; callback_data: string }[][];
type Sent = { method: string; text?: string; keyboard?: Keyboard; notice?: string };

/** Telegram's Bot API, faked: records `sendMessage` (with its keyboard) and `answerCallbackQuery`. */
function fakeTelegram() {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { text?: string; reply_markup?: { inline_keyboard: Keyboard } };
    const method = String(url).split("/").pop() ?? "";
    sent.push(method === "answerCallbackQuery" ? { method, ...(body.text ? { notice: body.text } : {}) } : { method, text: body.text, ...(body.reply_markup ? { keyboard: body.reply_markup.inline_keyboard } : {}) });
    return Response.json({ ok: true, result: { message_id: sent.length } });
  }) as typeof fetch;
  return { sent, provider: (bot: TelegramBotConfig) => new TelegramBotProvider(bot, fetchImpl) };
}

let nextUpdateId = 5000;

function post(payload: Record<string, unknown>): Request {
  return new Request(WEBHOOK_URL, { method: "POST", headers: { "content-type": "application/json", [TELEGRAM_SECRET_HEADER]: BOT.secret }, body: JSON.stringify({ update_id: nextUpdateId++, ...payload }) });
}

const chat = { id: TELEGRAM_ID, type: "private" };
const message = (text: string) => post({ message: { message_id: 1, date: 1_790_000_000, from: { id: TELEGRAM_ID, is_bot: false, first_name: "Owner" }, chat, text } });
const press = (data: string) => post({ callback_query: { id: `cb-${nextUpdateId}`, from: { id: TELEGRAM_ID, is_bot: false }, data, message: { message_id: 2, chat } } });

/**
 * Veqi with its real conversation store and an engine that keeps each turn
 * the way Veqi Core does: the conversation is opened by its id, the owner's
 * message and the answer appended. Records the history each turn was given.
 */
function veqiFake() {
  let clock = Date.parse("2026-10-28T10:00:00.000Z");
  const now = () => new Date((clock += 60_000)).toISOString();
  const store = new MemoryVeqiStore();
  const conversations = new ConversationService(store, now);
  const account = { id: "account-owner" } as VeqiAccount;
  const turns: { conversationId: string; surface: string; workspace?: string; workspaces?: string[]; history: string[] }[] = [];
  const engine = {
    ask(request: { conversationId: string; message: string; context: { surface: string; app?: { connector: string; workspace?: string; workspaces?: string[] } } }) {
      return (async function* () {
        const conversation = await conversations.open(account.id, { id: request.conversationId, surface: request.context.surface, firstMessage: request.message, ...(request.context.app ? { app: request.context.app } : {}) });
        const history = (await conversations.messages(account.id, conversation.id)).map((stored) => `${stored.role}: ${stored.content}`);
        turns.push({ conversationId: conversation.id, surface: request.context.surface, workspace: request.context.app?.workspace, workspaces: request.context.app?.workspaces, history });
        await conversations.append(account.id, conversation, { role: "user", content: request.message });
        const answer = `Answer to "${request.message}"`;
        await conversations.append(account.id, conversation, { role: "assistant", content: answer });
        yield { type: "text" as const, text: answer };
        yield { type: "done" as const };
      })();
    },
  };
  const veqi = { accounts: { find: async () => account, resolve: async () => account }, engine, conversations } as unknown as ConstructorParameters<typeof VeqiAssistant>[0]["veqi"];
  return { assistant: new VeqiAssistant({ veqi }), conversations, account, turns, now };
}

async function setup() {
  const harness = createHarness();
  const atlas = await harness.createProject({ name: "Atlas", description: "Maps", brief: "Atlas draws maps." });
  const borealis = await harness.createProject({ name: "Borealis", description: "Lights", brief: "Borealis lights things." });
  await harness.store.saveChannelNumber({ channel: "telegram", address: String(TELEGRAM_ID), ownerId: OWNER, verifiedAt: "2026-10-01T00:00:00.000Z" });
  const veqi = veqiFake();
  const telegram = fakeTelegram();
  const pending: Promise<void>[] = [];
  const now = veqi.now;
  async function deliver(request: Request) {
    const response = await handleTelegramWebhook(request, {
      bots: [BOT],
      provider: telegram.provider,
      store: harness.store,
      conversations: () => new ChannelConversationService({ service: harness.service, chat: veqi.assistant, now }),
      picker: () => new TelegramConversationPicker({ service: harness.service, chat: veqi.assistant, store: harness.store }),
      defer: (task) => void pending.push(task()),
    });
    await Promise.all(pending.splice(0));
    assert.equal(response.status, 200);
  }
  const telegramNumber = () => harness.store.getChannelNumber("telegram", String(TELEGRAM_ID));
  return { harness, atlas, borealis, veqi, telegram, deliver, telegramNumber };
}

/** A Focus conversation about Atlas, as the web left it: the owner's question and Veqi's answer, unread. */
async function focusOnWeb(veqi: ReturnType<typeof veqiFake>, slug: string) {
  const conversation = await veqi.conversations.open(veqi.account.id, { id: FOCUS_ID, surface: FOCUS_SURFACE, firstMessage: "Plan the Atlas roadmap", app: { connector: "kairen", workspaces: [slug] } });
  await veqi.conversations.append(veqi.account.id, conversation, { role: "user", content: "Plan the Atlas roadmap" });
  await veqi.conversations.append(veqi.account.id, conversation, { role: "assistant", content: "Here is a roadmap in three steps." });
}

test("a conversation started on Telegram continues on the web with its history, and back on Telegram", async () => {
  const { atlas, veqi, deliver, telegramNumber } = await setup();
  await deliver(message("How is Atlas going?"));
  const thread = projectThreadId(atlas.slug);
  assert.equal((await telegramNumber())?.conversationId, thread);
  assert.deepEqual(veqi.turns[0], { conversationId: thread, surface: "telegram", workspace: atlas.slug, workspaces: undefined, history: [] });

  // The web Assistant continues the project's thread: the Telegram turn is in its history.
  for await (const event of veqi.assistant.ask({ ownerId: OWNER, slug: atlas.slug, message: "What is blocked?", surface: "kairen-web" })) void event;
  assert.equal(veqi.turns[1].conversationId, thread);
  assert.deepEqual(veqi.turns[1].history, ["user: How is Atlas going?", 'assistant: Answer to "How is Atlas going?"']);

  // Back on Telegram, the turn reads the web's messages too.
  await deliver(message("And the next release?"));
  assert.equal(veqi.turns[2].conversationId, thread);
  assert.deepEqual(veqi.turns[2].history.slice(2), ["user: What is blocked?", 'assistant: Answer to "What is blocked?"']);
  const messages = await veqi.assistant.thread(OWNER, thread);
  assert.deepEqual(
    messages.map((stored) => stored.role),
    ["user", "assistant", "user", "assistant", "user", "assistant"],
  );
  assert.ok(messages.every((stored) => /^2026-10-28T/.test(stored.createdAt)));
});

test("the picker lists the owner's projects, then a project's conversations with unread answers and last message", async () => {
  const { atlas, borealis, veqi, telegram, deliver } = await setup();
  await focusOnWeb(veqi, atlas.slug);
  await deliver(message("/conversations"));
  const projects = telegram.sent.at(-1)!;
  assert.equal(projects.text, PICK_PROJECT_TEXT);
  assert.deepEqual(projects.keyboard, [
    [{ text: "Atlas (1)", callback_data: `cv:p:${pickerToken(atlas.id)}` }],
    [{ text: "Borealis", callback_data: `cv:p:${pickerToken(borealis.id)}` }],
  ]);

  await deliver(press(`cv:p:${pickerToken(atlas.id)}`));
  assert.deepEqual(telegram.sent.at(-2), { method: "answerCallbackQuery" });
  const list = telegram.sent.at(-1)!;
  assert.match(list.text ?? "", /^Atlas: pick the conversation to continue\./);
  assert.match(list.text ?? "", /• Plan the Atlas roadmap — 1 unread · last message 2026-10-28 10:03 UTC/);
  assert.match(list.text ?? "", /• Atlas — no unread · no messages yet/);
  assert.deepEqual(
    list.keyboard?.map((row) => row[0].text),
    ["Plan the Atlas roadmap (1)", "Atlas", "‹ Projects"],
  );
});

test("picking a Focus conversation on Telegram shows its last messages and the next message continues it", async () => {
  const { atlas, veqi, telegram, deliver, telegramNumber } = await setup();
  await focusOnWeb(veqi, atlas.slug);
  await deliver(press(`cv:c:${pickerToken(atlas.id)}:${pickerToken(FOCUS_ID)}`));
  assert.deepEqual(telegram.sent.at(-2), { method: "answerCallbackQuery", notice: "Now in Plan the Atlas roadmap" });
  assert.match(telegram.sent.at(-1)?.text ?? "", /Now in "Plan the Atlas roadmap" \(Atlas\)\.\n\nLast messages:\n\nYou · 2026-10-28 10:02 UTC\nPlan the Atlas roadmap\n\nVeqi · 2026-10-28 10:03 UTC\nHere is a roadmap in three steps\./);
  assert.equal((await telegramNumber())?.conversationId, FOCUS_ID);
  assert.equal((await telegramNumber())?.lastProjectId, atlas.id);

  await deliver(message("Shorten step two"));
  const turn = veqi.turns.at(-1)!;
  assert.equal(turn.conversationId, FOCUS_ID);
  assert.deepEqual(turn.workspaces, [atlas.slug]);
  assert.deepEqual(turn.history, ["user: Plan the Atlas roadmap", "assistant: Here is a roadmap in three steps."]);
  assert.equal(telegram.sent.at(-1)?.text, 'Answer to "Shorten step two"');
  // Delivered on Telegram, the answers are read on the web too.
  assert.equal((await veqi.assistant.conversation(OWNER, FOCUS_ID))?.unread, 0);
});

test("naming another project leaves the picked Focus conversation for that project's thread", async () => {
  const { atlas, borealis, veqi, deliver, telegramNumber } = await setup();
  await focusOnWeb(veqi, atlas.slug);
  await deliver(press(`cv:c:${pickerToken(atlas.id)}:${pickerToken(FOCUS_ID)}`));
  await deliver(message("How is Borealis doing?"));
  assert.equal(veqi.turns.at(-1)?.conversationId, projectThreadId(borealis.slug));
  assert.equal((await telegramNumber())?.conversationId, projectThreadId(borealis.slug));
  assert.equal((await telegramNumber())?.lastProjectId, borealis.id);
});

test("a stale button is answered with a notice and the projects again, and the picked conversation is kept", async () => {
  const { atlas, telegram, deliver, telegramNumber } = await setup();
  await deliver(press(`cv:c:${pickerToken(atlas.id)}:${pickerToken("focus:gone-conversation")}`));
  assert.deepEqual(telegram.sent.at(-2), { method: "answerCallbackQuery", notice: "This is no longer available: pick again." });
  assert.equal(telegram.sent.at(-1)?.text, PICK_PROJECT_TEXT);
  assert.equal((await telegramNumber())?.conversationId, undefined);
});

test("a project lists its thread and the Focus conversations about it, the most recent first, others left out", () => {
  const project = { id: "p1", slug: "atlas", name: "Atlas" };
  const entries = conversationsOfProject(project, [
    { id: "focus:other-project", kind: "focus", title: "Other", projects: ["borealis"], lastMessageAt: "2026-10-28T12:00:00.000Z", unread: 0 },
    { id: projectThreadId("atlas"), kind: "project", title: "How is it going", projects: ["atlas"], lastMessageAt: "2026-10-28T09:00:00.000Z", unread: 2 },
    { id: "focus:atlas-idea", kind: "focus", title: "", projects: ["atlas", "borealis"], lastMessageAt: "2026-10-28T11:00:00.000Z", unread: 0 },
  ]);
  assert.deepEqual(entries, [
    { id: "focus:atlas-idea", name: "Atlas", unread: 0, lastMessageAt: "2026-10-28T11:00:00.000Z" },
    { id: projectThreadId("atlas"), name: "Atlas", unread: 2, lastMessageAt: "2026-10-28T09:00:00.000Z" },
  ]);
});

import type { CouncilLogger } from "@/lib/council/logger";
import type { ChannelNumber } from "../domain/types";
import type { ControlStore } from "../store/store";
import type { ChannelConversationService } from "./conversation-service";
import { telegramBotForRequest, type TelegramBotConfig, TelegramBotProvider, telegramDeliveryId, type TelegramKeyboard, parseTelegramUpdate, type TelegramUpdate, verifyTelegramInitData } from "./telegram";
import { hasTelegramButtons, telegramProposalMessage } from "./telegram-attention";
import { TELEGRAM_CONVERSATIONS_COMMAND, TELEGRAM_PICKER_PREFIX, type TelegramConversationPicker } from "./telegram-conversations";
import { TEXT_ONLY_REPLY } from "./webhook";
import { errorMessage } from "@/lib/error-message";

/**
 * Telegram's inbound webhook (POST /api/channels/telegram), apart from Next
 * so the Node test runner can reach it. In order:
 *
 * 1. no bot configured, 503;
 * 2. a call without one bot's webhook secret, 403;
 * 3. an update Kairen does not serve (a group chat, an edit), acknowledged;
 * 4. a sender whose Telegram id no owner linked is acknowledged and gets no
 *    answer at all, unless they share their own phone number (Telegram's
 *    contact button) and it is an owner's: the WhatsApp number the owner
 *    verified, or the Communication number exactly one owner entered. The
 *    Telegram id is then linked to that owner (`kairen_channel_numbers`,
 *    channel `telegram`), one record per id: an owner can link several;
 * 5. a delivery already received (same bot and update id), acknowledged and
 *    dropped;
 * 6. else Telegram is acknowledged at once and the message answered after
 *    the response (`defer`) through the conversation service, on the
 *    conversation the owner's Telegram id continues (`conversationId`), the
 *    reply sent by the bot written to. Veqi's attention cards (and the open
 *    release's approval) follow it, each as a message with its buttons
 *    (telegram-attention.ts). /conversations opens the conversation picker
 *    (`picker`), whose buttons (`cv:…`) it handles; any other button press
 *    (`callback_query`) goes to `callbacks` with the owner resolved: the
 *    attention cards' buttons (`TelegramActionHandler`, telegram-actions.ts).
 *
 * Nothing reaches the conversation service before step 6. No feature flag
 * gates it: configuring a bot is what turns Telegram on.
 */

export interface TelegramWebhookDeps {
  bots: readonly TelegramBotConfig[];
  /** The adapter for a bot; tests pass one with a fake Telegram. */
  provider?: (bot: TelegramBotConfig) => TelegramBotProvider;
  store: Pick<ControlStore, "getChannelNumber" | "saveChannelNumber" | "listOwnersWithCommunicationNumber" | "claimChannelDelivery">;
  /** Resolved only for an accepted message. */
  conversations: () => Pick<ChannelConversationService, "converse">;
  /** The conversation picker (/conversations and its `cv:` buttons); absent, the command goes to Veqi as any message. */
  picker?: () => Pick<TelegramConversationPicker, "showProjects" | "handle">;
  /** Handles an owner's button press; absent, presses are acknowledged and dropped. */
  callbacks?: (input: { ownerId: string; bot: TelegramBotConfig; update: Extract<TelegramUpdate, { kind: "callback" }>; provider: TelegramBotProvider }) => Promise<void>;
  /** Runs the answer after the response is sent (Next's `after`); tests await it. */
  defer: (task: () => Promise<void>) => void;
  now?: () => string;
  logger?: CouncilLogger;
}

/** Said once a shared phone number links the Telegram account to the owner. */
export const TELEGRAM_LINKED_REPLY = "Your Telegram account is now linked to Kairen. Ask me about any of your projects.";

/** The owner whose verified WhatsApp number or Communication number `phone` is; undefined when none, or several, claim it. */
async function ownerForPhone(store: TelegramWebhookDeps["store"], phone: string): Promise<string | undefined> {
  const verified = await store.getChannelNumber("whatsapp", phone);
  if (verified) return verified.ownerId;
  const claimants = await store.listOwnersWithCommunicationNumber(phone);
  return claimants.length === 1 ? claimants[0] : undefined;
}

export async function handleTelegramWebhook(request: Request, deps: TelegramWebhookDeps): Promise<Response> {
  if (deps.bots.length === 0) return Response.json({ error: "Telegram is not configured" }, { status: 503 });
  const bot = telegramBotForRequest(deps.bots, request);
  if (!bot) {
    deps.logger?.log("warn", "channels.webhook_unsigned", { channel: "telegram" });
    return Response.json({ error: "Invalid secret token" }, { status: 403 });
  }
  const provider = deps.provider?.(bot) ?? new TelegramBotProvider(bot);
  const update = parseTelegramUpdate(await request.text());
  if (!update) return provider.acknowledgement();

  const { store } = deps;
  const at = (deps.now ?? (() => new Date().toISOString()))();
  let number: ChannelNumber | undefined = await store.getChannelNumber("telegram", update.userId);
  let linked = false;
  if (!number && update.kind === "message" && update.contact?.own) {
    const ownerId = await ownerForPhone(store, update.contact.phone);
    if (ownerId) {
      number = { channel: "telegram", address: update.userId, ownerId, verifiedAt: at };
      await store.saveChannelNumber(number);
      linked = true;
    }
  }
  if (!number) {
    deps.logger?.log("warn", "channels.webhook_unknown_sender", { channel: "telegram", bot: bot.id });
    return provider.acknowledgement();
  }
  if (!(await store.claimChannelDelivery("telegram", telegramDeliveryId(bot, update), at))) return provider.acknowledgement();

  const owner = number;
  deps.defer(async () => {
    try {
      if (update.kind === "callback") {
        const picked = update.data.startsWith(TELEGRAM_PICKER_PREFIX) && deps.picker ? await deps.picker().handle({ ownerId: owner.ownerId, userId: update.userId, chatId: update.chatId, callbackId: update.callbackId, data: update.data, provider }) : false;
        if (!picked) await deps.callbacks?.({ ownerId: owner.ownerId, bot, update, provider });
        return;
      }
      if (linked) {
        await report(provider, update.chatId, TELEGRAM_LINKED_REPLY, deps.logger);
        return;
      }
      if (!update.text.trim()) {
        await report(provider, update.chatId, TEXT_ONLY_REPLY, deps.logger);
        return;
      }
      if (deps.picker && TELEGRAM_CONVERSATIONS_COMMAND.test(update.text.trim())) {
        await deps.picker().showProjects({ ownerId: owner.ownerId, userId: update.userId, chatId: update.chatId, provider });
        return;
      }
      const reply = await deps.conversations().converse({
        ownerId: owner.ownerId,
        channel: "telegram",
        text: update.text,
        ...(owner.lastProjectId ? { lastProjectId: owner.lastProjectId } : {}),
        ...(owner.conversationId ? { conversationId: owner.conversationId } : {}),
        buttons: hasTelegramButtons,
      });
      const lastProjectId = reply.project?.id ?? owner.lastProjectId;
      const conversationId = reply.conversationId ?? owner.conversationId;
      if (lastProjectId !== owner.lastProjectId || conversationId !== owner.conversationId) {
        await store.saveChannelNumber({ ...owner, ...(lastProjectId ? { lastProjectId } : {}), ...(conversationId ? { conversationId } : {}) });
      }
      if (reply.text.trim()) await report(provider, update.chatId, reply.text, deps.logger);
      for (const proposal of reply.proposals ?? []) {
        const card = telegramProposalMessage(proposal, reply.project?.slug);
        if (card) await report(provider, update.chatId, card.text, deps.logger, card.keyboard);
      }
    } catch (error) {
      deps.logger?.log("error", "channels.reply_failed", { channel: "telegram", message: errorMessage(error) });
    }
  });
  return provider.acknowledgement();
}

async function report(provider: TelegramBotProvider, chatId: string, text: string, logger?: CouncilLogger, keyboard?: TelegramKeyboard): Promise<void> {
  const result = await provider.deliver(chatId, text, keyboard?.length ? { keyboard } : {});
  if (!result.ok) logger?.log("error", "channels.reply_failed", { channel: "telegram", bot: provider.bot.id, message: result.error });
}

export interface TelegramMeDeps {
  bots: readonly TelegramBotConfig[];
  store: Pick<ControlStore, "getChannelNumber">;
  /** Unix seconds. */
  nowSeconds?: () => number;
}

/** The Mini App's init data: `Authorization: tma <initData>` or `X-Telegram-Init-Data`. */
function initDataOf(request: Request): string | undefined {
  const authorization = request.headers.get("authorization")?.trim();
  if (authorization && /^tma\s+/i.test(authorization)) return authorization.replace(/^tma\s+/i, "");
  return request.headers.get("x-telegram-init-data")?.trim() || undefined;
}

/**
 * GET /api/channels/telegram/me: the Kairen owner the Telegram user proves
 * to be, from a Mini App's init data signed by one of the bots; 401 when the
 * data is missing, forged or stale, or the Telegram id is linked to no owner.
 */
export async function handleTelegramMe(request: Request, deps: TelegramMeDeps): Promise<Response> {
  const unauthorized = Response.json({ error: "Not authenticated with Telegram" }, { status: 401 });
  const initData = initDataOf(request);
  if (!initData) return unauthorized;
  const nowSeconds = (deps.nowSeconds ?? (() => Math.floor(Date.now() / 1000)))();
  for (const bot of deps.bots) {
    const proven = verifyTelegramInitData(initData, bot.token, nowSeconds);
    if (!proven) continue;
    const number = await deps.store.getChannelNumber("telegram", proven.userId);
    if (!number) return unauthorized;
    return Response.json({ owner: { id: number.ownerId }, telegram: { userId: proven.userId, bot: bot.id, linkedAt: number.verifiedAt } });
  }
  return unauthorized;
}

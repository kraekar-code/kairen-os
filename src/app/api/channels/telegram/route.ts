import { deploymentEnvironment } from "@/lib/accounts";
import { after } from "next/server";
import { ChannelConversationService } from "@/lib/control-plane/channels/conversation-service";
import { telegramBots } from "@/lib/control-plane/channels/telegram";
import { TelegramActionHandler } from "@/lib/control-plane/channels/telegram-actions";
import { TelegramConversationPicker } from "@/lib/control-plane/channels/telegram-conversations";
import { handleTelegramWebhook } from "@/lib/control-plane/channels/telegram-webhook";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { kairenChat } from "@/veqi/kairen/runtime";

/**
 * Telegram's webhook for every configured bot
 * (lib/control-plane/channels/telegram-webhook.ts), on whenever a bot is
 * configured, with no feature flag. Not behind the sign-in: each bot's webhook is set
 * with its secret token, and only Telegram ids linked to an owner are read.
 * Veqi answers after Telegram is acknowledged, so the route takes the
 * platform's whole ceiling. Telegram posts every update of a bot to its one
 * webhook, the attention cards' button presses (`callback_query`) included:
 * they are run here too (`TelegramActionHandler`).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request) {
  const { service, store, logger } = getControlPlane();
  return handleTelegramWebhook(request, {
    bots: telegramBots(deploymentEnvironment()),
    store,
    conversations: () => new ChannelConversationService({ service, chat: kairenChat() }),
    picker: () => new TelegramConversationPicker({ service, chat: kairenChat(), store }),
    callbacks: (input) => new TelegramActionHandler({ service, store, logger }).handle(input),
    defer: (task) => after(task),
    logger,
  });
}

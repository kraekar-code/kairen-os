import type { CouncilLogger } from "@/lib/council/logger";
import { telegramNotificationSettings } from "../agents/communication-preferences";
import { attentionCardOf } from "../attention-card";
import type { AttentionItem } from "../attention";
import type { CommunicationPreferences, Notification, TelegramNotificationType } from "../domain/types";
import type { ControlStore } from "../store/store";
import { PROACTIVE_MAX_AGE_HOURS } from "./escalation";
import type { TelegramKeyboard, TelegramSendResult } from "./telegram";
import { attentionCardProjectSlug, telegramAttentionKeyboard } from "./telegram-attention";

/**
 * Kairen's notifications on Telegram (Mission #477): a new Needs your
 * attention notification goes to each Telegram account the owner linked to
 * Veqi, when its type is on in their Communication settings, as the
 * WhatsApp/SMS escalation (`escalation.ts`) does for a number.
 *
 * - `telegramNotificationType` tells the item's type; the high-signal ones
 *   (blocked missions, correction limits, agent failures, a pull request
 *   closed after more than `PULL_REQUEST_ROUNDS_THRESHOLD` rounds, cost
 *   limits, releases ready, documentation updates) are on by default, the
 *   others off until the owner opts in.
 * - The message carries the item's title, its mission number (or the
 *   release), the reason and the attention card's buttons
 *   (`telegramAttentionKeyboard`), pressed through the bot's webhook.
 * - Each notification goes out at most once: its send is claimed in the
 *   Telegram delivery ledger (`notify:<id>`) before the first attempt.
 *   Nothing is stored for the Telegram copy: the bell keeps showing the one
 *   web notification, and reading it there (or resolving the item) stops a
 *   send that has not happened yet.
 * - While the owner is using Kairen on the web (a visible, focused tab
 *   reported activity less than `OWNER_ACTIVE_WINDOW_MS` ago), nothing goes
 *   to Telegram: they see the web copy. The notification is held, not
 *   claimed, and goes out on a later sync once they have left, if it is
 *   still unread.
 */

/** Activity on the web more recent than this means the owner is using Kairen: their notifications stay on the web. */
export const OWNER_ACTIVE_WINDOW_MS = 5 * 60_000;

/** Whether the owner's last web activity is recent enough that they see their notifications in Kairen. */
export function ownerActiveOnWeb(lastActiveAt: string | undefined, now: Date): boolean {
  if (!lastActiveAt) return false;
  const at = Date.parse(lastActiveAt);
  return Number.isFinite(at) && now.getTime() - at < OWNER_ACTIVE_WINDOW_MS;
}

/** A pull request closed after more correction rounds than this is high-signal; at or below it, a single QA send-back. */
export const PULL_REQUEST_ROUNDS_THRESHOLD = 2;

/** Sends a message with buttons to a Telegram chat (`TelegramBotProvider.deliver`); never throws. */
export interface TelegramNotificationSender {
  deliver(chatId: string, text: string, options?: { keyboard?: TelegramKeyboard }): Promise<TelegramSendResult>;
}

/** What an attention item is, as the owner routes it to Telegram. */
export function telegramNotificationType(item: Pick<AttentionItem, "key" | "category" | "decision" | "rounds">): TelegramNotificationType {
  switch (item.decision?.kind) {
    case "correction_limit":
    case "agent_failure":
    case "cost_limit":
    case "knowledge_update":
      return item.decision.kind;
    case "pull_request_closed":
      return (item.rounds ?? 0) > PULL_REQUEST_ROUNDS_THRESHOLD ? "pull_request_closed" : "review_send_back";
    case "release_approval":
      return "release_ready";
    case "stalled_development":
      return "mission_blocked";
  }
  if (item.key.startsWith("blocked:")) return "mission_blocked";
  return "other";
}

/** Why the item waits for the owner, in a few words. */
export const TELEGRAM_NOTIFICATION_REASON: Record<TelegramNotificationType, string> = {
  mission_blocked: "mission blocked",
  correction_limit: "blocked by review: correction limit reached",
  agent_failure: "blocked by an agent failure",
  pull_request_closed: "pull request closed after several correction rounds",
  cost_limit: "cost limit reached",
  release_ready: "release waiting for approval",
  knowledge_update: "documentation update waiting for review",
  review_send_back: "pull request sent back by review",
  other: "waiting for your decision",
};

/** The item as a Telegram message: title, mission or release, reason, explanation, link, and the card's buttons. */
export function telegramNotificationMessage(item: AttentionItem, notification: Pick<Notification, "title" | "href">, baseUrl?: string): { text: string; keyboard: TelegramKeyboard } {
  const type = telegramNotificationType(item);
  const card = attentionCardOf(item);
  const slug = attentionCardProjectSlug(card);
  const keyboard = slug ? telegramAttentionKeyboard(slug, card) : [];
  const subject = item.mission ? `Mission #${item.mission.number}` : item.category === "release_decision" ? "Release" : undefined;
  const link = baseUrl && notification.href.startsWith("/") ? `${baseUrl.replace(/\/+$/, "")}${notification.href}` : notification.href;
  const text = [
    `${subject ? `${subject}: ` : ""}${notification.title}`,
    `Reason: ${TELEGRAM_NOTIFICATION_REASON[type]}`,
    item.explanation,
    `Open in Kairen: ${link}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { text, keyboard };
}

/** The Telegram delivery ledger's key for a notification. */
export function telegramNotificationDeliveryId(notificationId: string): string {
  return `notify:${notificationId}`;
}

export type TelegramNotificationOutcome =
  | { notificationId: string; status: "disabled" | "duplicate" | "held" }
  | { notificationId: string; status: "sent"; chats: string[] }
  | { notificationId: string; status: "failed"; errors: string[] };

export interface TelegramNotificationDispatchInput {
  store: Pick<ControlStore, "claimChannelDelivery">;
  sender: TelegramNotificationSender;
  /** The owner's linked Telegram accounts (their user ids, which are also their private chats with the bot). */
  chatIds: readonly string[];
  preferences: Pick<CommunicationPreferences, "telegramNotifications">;
  /** The owner's notifications to consider; read ones, old ones and those whose item is gone are skipped. */
  notifications: readonly Notification[];
  items: readonly AttentionItem[];
  now: Date;
  /** When the owner last used Kairen on the web (`ControlStore.getOwnerLastActiveAt`); recent activity holds every send. */
  ownerLastActiveAt?: string;
  baseUrl?: string;
  logger?: Pick<CouncilLogger, "log">;
}

/** Sends each due notification whose type is on to every linked chat. Never throws for a send. */
export async function dispatchTelegramNotifications(input: TelegramNotificationDispatchInput): Promise<TelegramNotificationOutcome[]> {
  const { store, sender, chatIds, now, logger } = input;
  if (chatIds.length === 0) return [];
  const enabled = telegramNotificationSettings(input.preferences);
  const active = ownerActiveOnWeb(input.ownerLastActiveAt, now);
  const itemsByKey = new Map(input.items.map((item) => [item.key, item]));
  const oldest = now.getTime() - PROACTIVE_MAX_AGE_HOURS * 3_600_000;
  const outcomes: TelegramNotificationOutcome[] = [];
  for (const notification of input.notifications) {
    const item = itemsByKey.get(notification.itemKey);
    if (!item || notification.readAt || Date.parse(notification.createdAt) < oldest) continue;
    if (!enabled[telegramNotificationType(item)]) {
      outcomes.push({ notificationId: notification.id, status: "disabled" });
      continue;
    }
    if (active) {
      outcomes.push({ notificationId: notification.id, status: "held" });
      continue;
    }
    if (!(await store.claimChannelDelivery("telegram", telegramNotificationDeliveryId(notification.id), now.toISOString()))) {
      outcomes.push({ notificationId: notification.id, status: "duplicate" });
      continue;
    }
    const { text, keyboard } = telegramNotificationMessage(item, notification, input.baseUrl);
    const chats: string[] = [];
    const errors: string[] = [];
    for (const chatId of chatIds) {
      const result = await sender.deliver(chatId, text, { keyboard });
      if (result.ok) chats.push(chatId);
      else {
        errors.push(result.error);
        logger?.log("warn", "channels.telegram_notification_failed", { ownerId: notification.ownerId, notificationId: notification.id, message: result.error });
      }
    }
    outcomes.push(chats.length ? { notificationId: notification.id, status: "sent", chats } : { notificationId: notification.id, status: "failed", errors });
  }
  return outcomes;
}

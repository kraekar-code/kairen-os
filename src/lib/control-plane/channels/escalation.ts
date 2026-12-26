import type { CouncilLogger } from "@/lib/council/logger";
import { effectivePriorityChannel } from "../agents/communication-preferences";
import type { AttentionItem } from "../attention";
import type { CommunicationPreferences, Notification, NotificationPriority } from "../domain/types";
import type { ControlStore } from "../store/store";
import { errorMessage } from "@/lib/error-message";

/**
 * Proactive Veqi (Mission #362): a new Needs your attention notification
 * reaches the owner outside Kairen, on the channel their Communication
 * settings give its priority, behind the `ren-multi-channel` flag.
 *
 * - The item says what happened (`proactiveEvent`) and how urgent it is
 *   (`EVENT_PRIORITY`).
 * - `resolveEscalation` picks the channels, in order, or holds the message
 *   while Do Not Disturb is on outside the working hours; a critical one is
 *   never held. An important or critical WhatsApp message falls back to SMS
 *   when SMS is enabled.
 * - `dispatchProactiveNotifications` sends what is due. Each notification
 *   goes out at most once: its send is claimed in the channel delivery
 *   ledger (`notify:<id>`) before the first attempt. A held one is not
 *   claimed, so a later sync, once the window opens, sends it; one read or
 *   resolved in the meantime is never sent.
 */

export const PROACTIVE_EVENTS = ["critical_failure", "mission_blocked", "decision_needed", "release_ready", "milestone_completed"] as const;
export type ProactiveEvent = (typeof PROACTIVE_EVENTS)[number];

export const EVENT_PRIORITY: Record<ProactiveEvent, NotificationPriority> = {
  critical_failure: "critical",
  mission_blocked: "important",
  decision_needed: "important",
  release_ready: "normal",
  milestone_completed: "normal",
};

export const EVENT_LABEL: Record<ProactiveEvent, string> = {
  critical_failure: "Critical failure",
  mission_blocked: "Mission blocked",
  decision_needed: "Decision needed",
  release_ready: "Ready to ship",
  milestone_completed: "Completed",
};

/**
 * The channels a proactive message goes out on. Veqi calls (`phone`, through
 * `voice.ts`) for a critical event only, and only when the owner allows
 * proactive calls with the Phone channel on; a message on the priority's
 * channel follows when the call cannot be placed. Otherwise a priority set
 * to Phone goes to WhatsApp, else SMS.
 */
export type OutboundChannel = "phone" | "whatsapp" | "sms";

/** Sends text to a number (E.164); throws when the provider refuses it. */
export interface OutboundSender {
  send(to: string, text: string): Promise<void>;
}

export type ProactiveSenders = Partial<Record<OutboundChannel, OutboundSender>>;

/** What an attention item tells the owner about. */
export function proactiveEvent(item: Pick<AttentionItem, "category" | "decision">): ProactiveEvent {
  if (item.decision?.kind === "agent_failure") return "critical_failure";
  switch (item.category) {
    case "blocked_mission":
      return "mission_blocked";
    case "merge_approval":
    case "release_decision":
      return "release_ready";
    default:
      return "decision_needed";
  }
}

export type EscalationPlan = { kind: "app" } | { kind: "hold"; until: string } | { kind: "send"; channels: OutboundChannel[] };

function minutesOf(time: string): number {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

/** The minute of the day it is at `now` in `timezone` (0 to 1439). */
export function localMinute(now: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return value("hour") * 60 + value("minute");
}

/** Whether `now` falls in the working hours (an end before the start spans midnight). */
export function withinWorkingHours(hours: CommunicationPreferences["workingHours"], now: Date): boolean {
  const minute = localMinute(now, hours.timezone);
  const start = minutesOf(hours.start);
  const end = minutesOf(hours.end);
  if (start === end) return true;
  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

/** When the working hours next open after `now`, to the minute. */
export function nextWindowOpening(hours: CommunicationPreferences["workingHours"], now: Date): Date {
  const wait = (minutesOf(hours.start) - localMinute(now, hours.timezone) + 1440) % 1440 || 1440;
  const opening = new Date(now.getTime() + wait * 60_000);
  opening.setUTCSeconds(0, 0);
  return opening;
}

/**
 * Where and when a notification of this priority goes: the Kairen app alone
 * (no number, or the priority set to the app), held until the working hours
 * open (Do Not Disturb, not critical), or sent on these channels in order.
 */
export function resolveEscalation(preferences: CommunicationPreferences, priority: NotificationPriority, now: Date): EscalationPlan {
  if (!preferences.number) return { kind: "app" };
  const choice = effectivePriorityChannel(preferences, preferences.priorityChannels[priority]);
  const primary: OutboundChannel | undefined = choice === "app" ? undefined : choice === "phone" ? (preferences.channels.whatsapp ? "whatsapp" : preferences.channels.sms ? "sms" : undefined) : choice;
  const call = priority === "critical" && preferences.proactiveCalls && preferences.channels.phone;
  if (!primary && !call) return { kind: "app" };
  const channels: OutboundChannel[] = call ? ["phone"] : [];
  if (primary) channels.push(primary);
  if (primary === "whatsapp" && priority !== "normal" && preferences.channels.sms) channels.push("sms");
  if (preferences.doNotDisturb && priority !== "critical" && !withinWorkingHours(preferences.workingHours, now)) {
    return { kind: "hold", until: nextWindowOpening(preferences.workingHours, now).toISOString() };
  }
  return { kind: "send", channels };
}

/** The message: what happened, the item, and where to act on it in Kairen. */
export function proactiveMessage(event: ProactiveEvent, notification: Pick<Notification, "title" | "href">, baseUrl?: string): string {
  const link = baseUrl && notification.href.startsWith("/") ? `${baseUrl.replace(/\/+$/, "")}${notification.href}` : notification.href;
  return `${EVENT_LABEL[event]}: ${notification.title}\nOpen in Kairen: ${link}`;
}

/** The delivery ledger's key for a notification's proactive send. */
export function proactiveDeliveryId(notificationId: string): string {
  return `notify:${notificationId}`;
}

/** A notification older than this is no longer sent: turning the flag on does not replay the owner's backlog. */
export const PROACTIVE_MAX_AGE_HOURS = 72;

export type ProactiveOutcome =
  | { notificationId: string; status: "app" | "duplicate" }
  | { notificationId: string; status: "held"; until: string }
  | { notificationId: string; status: "sent"; channel: OutboundChannel; attempts: OutboundChannel[] }
  | { notificationId: string; status: "failed"; attempts: OutboundChannel[] };

export interface ProactiveDispatchInput {
  store: Pick<ControlStore, "claimChannelDelivery">;
  senders: ProactiveSenders;
  preferences: CommunicationPreferences;
  /** The owner's notifications to consider; read ones, old ones and those without an item are skipped. */
  notifications: readonly Notification[];
  /** The current attention items: a notification whose item is gone is resolved, and not sent. */
  items: readonly Pick<AttentionItem, "key" | "category" | "decision">[];
  now: Date;
  baseUrl?: string;
  logger?: Pick<CouncilLogger, "log">;
}

/** Sends each due notification on its channels, falling back to the next on a failure. Never throws for a send. */
export async function dispatchProactiveNotifications(input: ProactiveDispatchInput): Promise<ProactiveOutcome[]> {
  const { store, senders, preferences, now, logger } = input;
  const itemsByKey = new Map(input.items.map((item) => [item.key, item]));
  const oldest = now.getTime() - PROACTIVE_MAX_AGE_HOURS * 3_600_000;
  const outcomes: ProactiveOutcome[] = [];
  for (const notification of input.notifications) {
    const item = itemsByKey.get(notification.itemKey);
    if (!item || notification.readAt || Date.parse(notification.createdAt) < oldest) continue;
    const event = proactiveEvent(item);
    const plan = resolveEscalation(preferences, EVENT_PRIORITY[event], now);
    if (plan.kind === "app") {
      outcomes.push({ notificationId: notification.id, status: "app" });
      continue;
    }
    if (plan.kind === "hold") {
      outcomes.push({ notificationId: notification.id, status: "held", until: plan.until });
      continue;
    }
    if (!(await store.claimChannelDelivery("whatsapp", proactiveDeliveryId(notification.id), now.toISOString()))) {
      outcomes.push({ notificationId: notification.id, status: "duplicate" });
      continue;
    }
    const text = proactiveMessage(event, notification, input.baseUrl);
    const attempts: OutboundChannel[] = [];
    let sent: OutboundChannel | undefined;
    for (const channel of plan.channels) {
      const sender = senders[channel];
      if (!sender) continue;
      attempts.push(channel);
      try {
        await sender.send(preferences.number!, text);
        sent = channel;
        break;
      } catch (error) {
        logger?.log("warn", "channels.proactive_send_failed", { channel, ownerId: notification.ownerId, message: errorMessage(error) });
      }
    }
    outcomes.push(sent ? { notificationId: notification.id, status: "sent", channel: sent, attempts } : { notificationId: notification.id, status: "failed", attempts });
  }
  return outcomes;
}

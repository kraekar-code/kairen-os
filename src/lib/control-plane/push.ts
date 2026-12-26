import webpush from "web-push";
import type { CouncilLogger } from "@/lib/council/logger";
import { mobileItemPath, type AttentionItem } from "./attention";
import type { DecisionKind, Notification, PushSubscriptionRecord } from "./domain/types";
import type { ControlStore } from "./store/store";
import { errorMessage } from "@/lib/error-message";

/**
 * Browser push (Web Push) for new notifications (Mission #101). The sender is
 * a small port so tests use a fake; the real one signs with the VAPID keys from
 * the environment. Without them push is off: nothing is sent and nothing fails.
 */

export interface PushPayload {
  title: string;
  /** Where clicking the push goes. */
  url: string;
  /** The owner's unread notifications, shown on the installed app's icon (Dock badge); absent when it could not be read. */
  badge?: number;
}

export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushSender {
  send(target: PushTarget, payload: PushPayload): Promise<void>;
}

/** The push services of Chrome and Edge, Firefox, Windows and Safari. */
const PUSH_HOSTS = /^(?:fcm\.googleapis\.com|.+\.push\.services\.mozilla\.com|.+\.notify\.windows\.com|.+\.push\.apple\.com)$/;

/** Whether an endpoint is a browser's push service, and not an address someone wants Kairen's server to call. */
export function isPushServiceUrl(endpoint: string): boolean {
  if (!URL.canParse(endpoint)) return false;
  const { protocol, hostname, port, username, password } = new URL(endpoint);
  return protocol === "https:" && !port && !username && !password && PUSH_HOSTS.test(hostname);
}

/** A push service answering that the subscription is gone (404 Not Found, 410 Gone). */
export function isSubscriptionGone(error: unknown): boolean {
  const status = (error as { statusCode?: unknown } | null)?.statusCode;
  return status === 404 || status === 410;
}

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/** The VAPID keys, or undefined unless both are set. The subject defaults to the app's public URL, else a placeholder mailto. */
export function vapidFromEnv(env: Record<string, string | undefined>): VapidConfig | undefined {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return undefined;
  const subject = env.VAPID_SUBJECT?.trim() || env.NEXT_PUBLIC_APP_URL?.trim() || env.AUTH_URL?.trim() || "mailto:admin@kairen.invalid";
  return { publicKey, privateKey, subject };
}

/** The web-push sender, or undefined without (valid) VAPID configuration. */
export function createWebPushSender(env: Record<string, string | undefined>): PushSender | undefined {
  const vapid = vapidFromEnv(env);
  if (!vapid) return undefined;
  try {
    webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  } catch {
    return undefined;
  }
  return {
    async send(target, payload) {
      await webpush.sendNotification(target, JSON.stringify(payload), { TTL: 60 * 60 * 24 });
    },
  };
}

/** The decision kinds that interrupt the owner. Every other notification stays in the bell without a push. */
export const PUSHED_DECISION_KINDS: readonly DecisionKind[] = [
  "agent_failure",
  "stalled_development",
  "correction_limit",
  "cost_limit",
  "autopilot_suspended",
  "release_approval",
  "clarification",
];

/** The seven pushed decision kinds plus the manual merge-queue head (`attentionItems` leaves out a head Kairen merges itself). */
export function shouldPushAttention(item: Pick<AttentionItem, "key" | "decision" | "merge">): boolean {
  if (item.decision) return item.decision.kind !== undefined && PUSHED_DECISION_KINDS.includes(item.decision.kind);
  return item.merge !== undefined && item.key.startsWith("merge:");
}

/** Neutral on purpose: a lock screen must not show product details, mission titles or explanations. */
export const PUSH_TITLE = "Kairen needs you";

/** The push for an item: a neutral title, its /m screen, which the service worker opens on tap, and the unread count for the app badge when known. */
export function pushPayload(item: Pick<AttentionItem, "key">, badge?: number): PushPayload {
  return badge === undefined ? { title: PUSH_TITLE, url: mobileItemPath(item) } : { title: PUSH_TITLE, url: mobileItemPath(item), badge };
}

/**
 * Sends each notification to every subscription of its owner. Best effort:
 * subscriptions answering 404/410 are deleted, any other error is logged and
 * skipped, and the function never throws.
 */
export async function pushNotifications(input: {
  store: Pick<ControlStore, "listPushSubscriptions" | "deletePushSubscription" | "countUnreadNotifications">;
  sender: PushSender | undefined;
  notifications: readonly Notification[];
  /** The attention items the notifications were created from; only those `shouldPushAttention` accepts are pushed. */
  items: readonly Pick<AttentionItem, "key" | "decision" | "merge">[];
  logger?: Pick<CouncilLogger, "log">;
}): Promise<void> {
  const { store, sender, notifications, items, logger } = input;
  if (!sender) return;
  const itemsByKey = new Map(items.map((item) => [item.key, item]));
  const subscriptionsByOwner = new Map<string, Promise<PushSubscriptionRecord[]>>();
  // Read once per owner after the notifications are stored; the badge is optional, so a failed count only leaves it out.
  const unreadByOwner = new Map<string, Promise<number | undefined>>();
  for (const notification of notifications) {
    const item = itemsByKey.get(notification.itemKey);
    if (!item || !shouldPushAttention(item)) continue;
    try {
      let pending = subscriptionsByOwner.get(notification.ownerId);
      if (!pending) {
        pending = store.listPushSubscriptions(notification.ownerId);
        subscriptionsByOwner.set(notification.ownerId, pending);
      }
      const subscriptions = await pending;
      if (subscriptions.length === 0) continue;
      let unread = unreadByOwner.get(notification.ownerId);
      if (!unread) {
        unread = store.countUnreadNotifications(notification.ownerId).catch(() => undefined);
        unreadByOwner.set(notification.ownerId, unread);
      }
      const payload = pushPayload(item, await unread);
      await Promise.all(
        subscriptions.map(async (subscription) => {
          try {
            await sender.send({ endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } }, payload);
          } catch (error) {
            if (isSubscriptionGone(error)) {
              await store.deletePushSubscription(subscription.ownerId, subscription.endpoint).catch(() => undefined);
            } else {
              logger?.log("warn", "control.push_failed", { ownerId: subscription.ownerId, message: errorMessage(error) });
            }
          }
        }),
      );
    } catch (error) {
      logger?.log("warn", "control.push_failed", { ownerId: notification.ownerId, message: errorMessage(error) });
    }
  }
}

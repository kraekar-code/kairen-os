import { randomUUID } from "node:crypto";
import type { AttentionItem } from "./attention";
import type { Notification } from "./domain/types";
import type { ControlStore } from "./store/store";

/**
 * One stored notification per Needs your attention item (Mission #99), for the
 * owner of the project it belongs to. The sync runs at the end of each advance
 * cycle; it keys each notification on the item's stable identity
 * (`decision:<id>`, `blocked:<mission id>`, `merge:<mission id>`), so seeing
 * the same item again creates nothing.
 */

export interface NotificationSyncInput {
  store: Pick<ControlStore, "addNotifications">;
  ownerId: string;
  items: readonly Pick<AttentionItem, "key" | "title" | "href">[];
  now: string;
  newId?: () => string;
}

/** Stores a notification for each item the owner has none for yet; returns the new ones. */
export async function syncNotifications({ store, ownerId, items, now, newId = randomUUID }: NotificationSyncInput): Promise<Notification[]> {
  const unique = new Map(items.map((item) => [item.key, item]));
  const notifications = [...unique.values()].map((item): Notification => ({ id: newId(), ownerId, itemKey: item.key, title: item.title, href: item.href, createdAt: now }));
  return notifications.length > 0 ? store.addNotifications(notifications) : [];
}

/**
 * Marks read the owner's unread notifications for the given item keys, for
 * items that are resolved (a split mission's decision). The notification is
 * kept, so the next sync finds its `itemKey` and creates no duplicate.
 * Returns how many it marked.
 */
export async function markNotificationsReadForItems(
  store: Pick<ControlStore, "listUnreadNotifications" | "markNotificationRead">,
  ownerId: string,
  itemKeys: readonly string[],
  readAt: string,
): Promise<number> {
  const keys = new Set(itemKeys);
  if (keys.size === 0) return 0;
  const stale = (await store.listUnreadNotifications(ownerId)).filter((notification) => keys.has(notification.itemKey));
  const marked = await Promise.all(stale.map((notification) => store.markNotificationRead(ownerId, notification.id, readAt)));
  return marked.filter(Boolean).length;
}

/**
 * Marks read the owner's unread notifications for a project's items that are
 * no longer in its Needs your attention list (answered, merged, cancelled…).
 * `candidateKeys` bounds it to that project's items; notifications of other
 * items and keys with no stored notification are left alone.
 */
export async function markResolvedNotificationsRead(
  store: Pick<ControlStore, "listUnreadNotifications" | "markNotificationRead">,
  ownerId: string,
  candidateKeys: readonly string[],
  currentItems: readonly Pick<AttentionItem, "key">[],
  readAt: string,
): Promise<number> {
  const current = new Set(currentItems.map((item) => item.key));
  return markNotificationsReadForItems(store, ownerId, candidateKeys.filter((key) => !current.has(key)), readAt);
}

export interface NotificationList {
  notifications: Notification[];
  unread: number;
}

/** The owner's notifications, newest first, with how many are unread. */
export async function listNotifications(store: Pick<ControlStore, "listNotifications" | "countUnreadNotifications">, ownerId: string, options: { limit?: number } = {}): Promise<NotificationList> {
  const [notifications, unread] = await Promise.all([store.listNotifications(ownerId, options), store.countUnreadNotifications(ownerId)]);
  return { notifications, unread };
}

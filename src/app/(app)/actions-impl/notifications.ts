import { refresh } from "next/cache";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { ownerId } from "../action-helpers";

/** Notifications and browser push. */

export async function markNotificationReadAction(id: string): Promise<void> {
  const owner = await ownerId();
  await getControlPlane().service.markNotificationRead(owner, id);
  refresh();
}

/** Stores this browser's push subscription for the owner; false when push is not configured. */
export async function subscribePushAction(subscription: { endpoint: string; p256dh: string; auth: string }): Promise<boolean> {
  const owner = await ownerId();
  return getControlPlane().service.subscribePush(owner, subscription);
}

export async function hasPushSubscriptionAction(endpoint: string): Promise<boolean> {
  const owner = await ownerId();
  return getControlPlane().service.hasPushSubscription(owner, endpoint);
}

export async function unsubscribePushAction(endpoint: string): Promise<void> {
  const owner = await ownerId();
  await getControlPlane().service.unsubscribePush(owner, endpoint);
}

export async function markAllNotificationsReadAction(): Promise<void> {
  const owner = await ownerId();
  await getControlPlane().service.markAllNotificationsRead(owner);
  refresh();
}

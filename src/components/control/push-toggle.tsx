"use client";

import { useEffect, useState, useSyncExternalStore, useTransition } from "react";

export interface PushControls {
  /** The VAPID public key; null when push is not configured on the server. */
  publicKey: string | null;
  subscribeAction: (subscription: { endpoint: string; p256dh: string; auth: string }) => Promise<boolean>;
  /** Whether the endpoint is stored for the signed-in owner. */
  hasSubscriptionAction: (endpoint: string) => Promise<boolean>;
  unsubscribeAction: (endpoint: string) => Promise<void>;
}

/** The VAPID key in the byte form `pushManager.subscribe` expects. */
export function urlBase64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = (value + "=".repeat((4 - (value.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function toBase64Url(buffer: ArrayBuffer | null): string {
  if (!buffer) return "";
  return btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The subscription in the shape the server stores. */
export function subscriptionParts(subscription: PushSubscription): { endpoint: string; p256dh: string; auth: string } {
  return { endpoint: subscription.endpoint, p256dh: toBase64Url(subscription.getKey("p256dh")), auth: toBase64Url(subscription.getKey("auth")) };
}

/** Why the toggle is disabled, or null when push can be turned on. */
export function pushUnavailableReason(publicKey: string | null, supported: boolean): string | null {
  if (!publicKey) return "Browser notifications are not configured on this server.";
  if (!supported) return "This browser does not support push notifications.";
  return null;
}

const subscribeNothing = () => () => undefined;
const browserSupportsPush = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** Opt in or out of browser push from the notification panel. */
export function PushToggle({ publicKey, subscribeAction, hasSubscriptionAction, unsubscribeAction }: PushControls) {
  const supported = useSyncExternalStore(subscribeNothing, browserSupportsPush, () => true);
  const [enabled, setEnabled] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    if (!supported || !publicKey) return;
    navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => registration.pushManager.getSubscription())
      .then((subscription) => (subscription ? hasSubscriptionAction(subscription.endpoint) : false))
      .then(setEnabled)
      .catch(() => undefined);
  }, [publicKey, supported, hasSubscriptionAction]);

  const reason = pushUnavailableReason(publicKey, supported);

  const enable = async () => {
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setMessage("Notifications are blocked for this site in the browser.");
        return;
      }
      const registration = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      const subscription = existing ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(publicKey ?? "") }));
      try {
        const stored = await subscribeAction(subscriptionParts(subscription));
        if (!stored) {
          if (!existing) await subscription.unsubscribe();
          setMessage("Browser notifications are not configured on this server.");
          return;
        }
      } catch (error) {
        // Do not leave a browser subscription behind that no owner has stored.
        if (!existing) await subscription.unsubscribe().catch(() => false);
        throw error;
      }
      setEnabled(true);
      setMessage(null);
    } catch {
      setMessage("Could not turn on browser notifications.");
    }
  };

  const disable = async () => {
    try {
      const registration = await navigator.serviceWorker.getRegistration("/sw.js");
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await unsubscribeAction(subscription.endpoint);
        await subscription.unsubscribe();
      }
      setEnabled(false);
      setMessage(null);
    } catch {
      setMessage("Could not turn off browser notifications.");
    }
  };

  return (
    <div className="border-t border-surface-border px-2.5 py-2">
      <label className="flex items-center gap-2 text-xs font-medium text-foreground pointer-coarse:min-h-11">
        <input
          type="checkbox"
          checked={enabled}
          disabled={reason !== null || pending}
          onChange={(event) => startTransition(() => (event.target.checked ? enable() : disable()))}
          className="h-4 w-4 accent-accent disabled:cursor-not-allowed"
        />
        Browser notifications
      </label>
      {reason || message ? <p className="mt-1 text-xs text-muted-foreground">{reason ?? message}</p> : null}
    </div>
  );
}

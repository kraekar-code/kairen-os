"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { subscriptionParts, urlBase64ToBytes } from "@/components/control/push-toggle";
import { needsHomeScreenInstall } from "@/lib/pocket/standalone";

type Status = "idle" | "working" | "done" | "denied" | "error";

export interface NotificationOptInProps {
  /** The VAPID public key; null when push is not configured on the server. */
  publicKey: string | null;
  /** #101's owner-scoped subscription action; true once the subscription is stored. */
  subscribeAction: (subscription: { endpoint: string; p256dh: string; auth: string }) => Promise<boolean>;
  /** Whether the endpoint is already stored for the signed-in owner. */
  hasSubscriptionAction: (endpoint: string) => Promise<boolean>;
}

export interface NotificationCardProps {
  iosHint: boolean;
  /** A stored subscription exists: the card shows "Notifications enabled" instead of the button. */
  subscribed: boolean;
  status: Status;
  disabled: boolean;
  onEnable: () => void;
}

/** The notifications card: the markup only, so every state renders without a browser. */
export function NotificationCard({ iosHint, subscribed, status, disabled, onEnable }: NotificationCardProps) {
  return (
    <section className="flex min-w-0 flex-col gap-3 break-words rounded-xl border border-surface-border bg-surface p-4">
      <h2 className="text-sm font-semibold text-foreground">Notifications</h2>
      {subscribed ? (
        <>
          <p role="status" className="flex items-center gap-2 text-sm font-medium text-success-strong">
            <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-success" />
            Notifications enabled
          </p>
          <p className="text-xs leading-5 text-muted-foreground">This phone gets a notification for each new item waiting for you.</p>
        </>
      ) : (
        <>
          <p className="text-xs leading-5 text-muted-foreground">Get notified on this phone as soon as a decision is waiting for you.</p>
          {iosHint ? (
            <p role="note" className="rounded-xl border border-surface-border bg-info-soft px-4 py-3 text-xs leading-5 text-info-strong">
              On iPhone, first add Kairen to your home screen (Share, then &ldquo;Add to Home Screen&rdquo;), then reopen it to enable notifications.
            </p>
          ) : null}
          <button
            type="button"
            onClick={onEnable}
            disabled={disabled}
            className="inline-flex min-h-11 items-center justify-center rounded-xl border border-surface-border-strong bg-surface px-4 text-sm font-medium text-foreground hover:bg-surface-alt disabled:opacity-60"
          >
            Enable notifications
          </button>
          <p role="status" className="text-xs text-muted-foreground">
            {status === "denied" ? "Permission denied" : status === "error" ? "Activation failed" : ""}
          </p>
        </>
      )}
    </section>
  );
}

/** Asks for permission only from the button click, then stores the subscription through #101's action and service worker. */
export function NotificationOptIn({ publicKey, subscribeAction, hasSubscriptionAction }: NotificationOptInProps) {
  const iosHint = useSyncExternalStore(
    () => () => {},
    () =>
      needsHomeScreenInstall({
        userAgent: navigator.userAgent,
        maxTouchPoints: navigator.maxTouchPoints,
        navigatorStandalone: (navigator as Navigator & { standalone?: boolean }).standalone,
        displayModeStandalone: window.matchMedia("(display-mode: standalone)").matches,
      }),
    () => false,
  );
  const [status, setStatus] = useState<Status>("idle");
  const [subscribed, setSubscribed] = useState(false);

  // Like PushToggle: a subscription already stored for this owner replaces the button.
  useEffect(() => {
    if (!publicKey || !("serviceWorker" in navigator) || !("PushManager" in window)) return;
    navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => registration.pushManager.getSubscription())
      .then((subscription) => (subscription ? hasSubscriptionAction(subscription.endpoint) : false))
      .then(setSubscribed)
      .catch(() => undefined);
  }, [publicKey, hasSubscriptionAction]);

  async function enable() {
    setStatus("working");
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return setStatus("denied");
      // The same worker file #101's notification toggle registers: one registration per scope.
      const registration = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      const subscription = existing ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(publicKey ?? "") }));
      try {
        if (!(await subscribeAction(subscriptionParts(subscription)))) throw new Error("subscription not stored");
      } catch (error) {
        // Do not leave a browser subscription behind that no owner has stored.
        if (!existing) await subscription.unsubscribe().catch(() => false);
        throw error;
      }
      setStatus("done");
      setSubscribed(true);
    } catch {
      setStatus("error");
    }
  }

  return <NotificationCard iosHint={iosHint} subscribed={subscribed} status={status} disabled={!publicKey || status === "working"} onEnable={enable} />;
}

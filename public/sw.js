// Kairen's service worker: shows the Web Push notifications of new attention
// items, keeps the app icon's badge in step and opens their target when one
// is clicked.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const title = data.title || "Kairen";
  const shown = self.registration.showNotification(title, { body: "Needs your attention", data: { url: data.url || "/" }, tag: data.url || undefined });
  // The unread count on the installed app's icon (the Dock on macOS), where the Badging API exists.
  const badged = typeof data.badge === "number" && self.navigator.setAppBadge ? self.navigator.setAppBadge(data.badge).catch(() => undefined) : Promise.resolve();
  event.waitUntil(Promise.all([shown, badged]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "/", self.location.origin);
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => new URL(client.url).origin === target.origin);
      if (open) {
        return open.focus().then((focused) => (focused || open).navigate(target.href));
      }
      return self.clients.openWindow(target.href);
    }),
  );
});

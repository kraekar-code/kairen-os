/** The App Badging API, where the browser has it (Safari and Chrome web apps). */
export interface BadgingNavigator {
  setAppBadge?: (count?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

/**
 * Shows the unread count on the installed app's icon (the Dock on macOS) and
 * clears it at zero. A no-op in a browser tab or without the API; never throws.
 */
export function syncAppBadge(navigator: BadgingNavigator | undefined, count: number): void {
  if (!navigator?.setAppBadge) return;
  const update = count > 0 ? navigator.setAppBadge(count) : (navigator.clearAppBadge?.() ?? navigator.setAppBadge(0));
  update.catch(() => undefined);
}

/**
 * The Kairen macOS app (`desktop/`, Tauri) loads this web app in its windows
 * and marks the page with `__KAIREN_DESKTOP__`. Its only command the page may
 * call is `report_attention` (desktop/src-tauri/capabilities/remote.json),
 * which turns the bell's count into the Dock badge, the menu bar count and a
 * notification when it grows.
 */

interface TauriInternals {
  invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
}

export interface DesktopWindow {
  __KAIREN_DESKTOP__?: boolean;
  __TAURI_INTERNALS__?: TauriInternals;
}

/** How often the app re-reads the page while it runs, even hidden, so that notifications arrive. Long enough to let the database sleep between reads. */
export const DESKTOP_REFRESH_MS = 10 * 60_000;

export function isDesktopApp(win: DesktopWindow | undefined): boolean {
  return Boolean(win?.__KAIREN_DESKTOP__ && typeof win.__TAURI_INTERNALS__?.invoke === "function");
}

/** Hands the unread count to the app; a no-op in a browser. Never throws. */
export function reportAttentionToDesktop(win: DesktopWindow | undefined, unread: number): void {
  if (!win || !isDesktopApp(win)) return;
  win.__TAURI_INTERNALS__!.invoke("report_attention", { unread: Math.max(0, Math.floor(unread)) }).catch(() => undefined);
}

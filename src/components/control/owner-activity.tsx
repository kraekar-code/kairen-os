"use client";

import { useEffect } from "react";

/** How often a visible, focused tab reports that the owner is here; under the server's `OWNER_ACTIVE_WINDOW_MS`. */
export const OWNER_ACTIVITY_REPORT_MS = 60_000;

/**
 * Tells the server the owner is using Kairen, while this tab is visible and
 * focused: on load, when the tab comes back, and every
 * `OWNER_ACTIVITY_REPORT_MS`. While they are, their notifications are not
 * copied to Telegram. A hidden or background window (the macOS app's
 * refresh included) reports nothing.
 */
export function OwnerActivity({ reportAction }: { reportAction: () => Promise<void> }) {
  useEffect(() => {
    let last = 0;
    const report = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      const now = Date.now();
      if (now - last < OWNER_ACTIVITY_REPORT_MS / 2) return;
      last = now;
      reportAction().catch(() => {
        last = 0;
      });
    };
    report();
    const timer = window.setInterval(report, OWNER_ACTIVITY_REPORT_MS);
    window.addEventListener("focus", report);
    document.addEventListener("visibilitychange", report);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", report);
      document.removeEventListener("visibilitychange", report);
    };
  }, [reportAction]);
  return null;
}

"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { DESKTOP_REFRESH_MS, isDesktopApp, type DesktopWindow } from "./desktop-bridge";

/**
 * In the macOS app only: re-reads the shell every `DESKTOP_REFRESH_MS`, hidden
 * or not, and when the window comes back, so the bell's count (and with it the
 * app's badge and notifications) follows Kairen while the window is closed.
 */
export function DesktopRefresh() {
  const router = useRouter();
  useEffect(() => {
    if (!isDesktopApp(window as DesktopWindow)) return;
    const refresh = () => router.refresh();
    const timer = window.setInterval(refresh, DESKTOP_REFRESH_MS);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [router]);
  return null;
}

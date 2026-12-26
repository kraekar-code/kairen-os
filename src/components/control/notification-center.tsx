"use client";

import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { syncAppBadge } from "./app-badge";
import { assistantProjectOfHref, useSelectProject } from "./assistant-provider";
import { reportAttentionToDesktop, type DesktopWindow } from "./desktop-bridge";
import { useOutsideDismiss } from "./outside-dismiss";
import { PushToggle, type PushControls } from "./push-toggle";

export interface NotificationItem {
  id: string;
  title: string;
  href: string;
  createdAt: string;
  readAt?: string;
}

export interface NotificationCenterProps {
  /** Newest first. */
  notifications: NotificationItem[];
  unread: number;
  markReadAction: (id: string) => Promise<void>;
  markAllReadAction: () => Promise<void>;
  /** The browser-push toggle; absent, the panel has none. */
  push?: PushControls;
  /** Which edge of the bell the desktop panel lines up with: "end" (the default) opens leftwards, "start" rightwards, as from the sidebar. */
  align?: "start" | "end";
}

/** The unread count once the notifications read in this session are taken off. */
export function unreadAfter(unread: number, notifications: NotificationItem[], readIds: ReadonlySet<string>, allRead = false): number {
  if (allRead) return 0;
  const locallyRead = notifications.filter((notification) => !notification.readAt && readIds.has(notification.id)).length;
  return Math.max(0, unread - locallyRead);
}

/** Identifies the server snapshot (unread count and loaded notifications) the props describe. */
export function snapshotKey(unread: number, notifications: NotificationItem[]): string {
  return `${unread}|${notifications.map((notification) => `${notification.id}:${notification.readAt ?? ""}`).join(",")}`;
}

/** The optimistic mark-all state only holds for the snapshot it was made on. */
export function allReadFor(markedAt: string | null, unread: number, notifications: NotificationItem[]): boolean {
  return markedAt !== null && markedAt === snapshotKey(unread, notifications);
}

/** Marks one notification read (its link then navigates to the target). */
export async function openNotification(markRead: (id: string) => Promise<void>, id: string): Promise<void> {
  await markRead(id);
}

/** The bell and the panel listing the owner's notifications. */
export function NotificationCenter({ notifications, unread, markReadAction, markAllReadAction, push, align = "end" }: NotificationCenterProps) {
  const [readIds, setReadIds] = useState<ReadonlySet<string>>(new Set());
  const [allReadAt, setAllReadAt] = useState<string | null>(null);
  const allRead = allReadFor(allReadAt, unread, notifications);
  const [, startTransition] = useTransition();
  const panel = useRef<HTMLDetailsElement>(null);
  useOutsideDismiss(panel);
  const isRead = (notification: NotificationItem) => allRead || Boolean(notification.readAt) || readIds.has(notification.id);
  const count = unreadAfter(unread, notifications, readIds, allRead);
  const label = count > 0 ? `Notifications, ${count} unread` : "Notifications";

  // The installed app's icon (the Dock on macOS) shows the same count as the bell; in the macOS app, the app does.
  useEffect(() => {
    syncAppBadge(navigator, count);
    reportAttentionToDesktop(window as DesktopWindow, count);
  }, [count]);

  const selectProject = useSelectProject();
  const open = (notification: NotificationItem) => {
    if (panel.current) panel.current.open = false;
    // A notification on Veqi's page makes its project the dock's before the target shows; other targets carry their own project.
    const slug = assistantProjectOfHref(notification.href);
    if (slug) selectProject(slug, notification.href.split(/[?#]/)[0]);
    if (isRead(notification)) return;
    setReadIds((current) => new Set(current).add(notification.id));
    startTransition(() => openNotification(markReadAction, notification.id));
  };

  const markAll = () => {
    setAllReadAt(snapshotKey(unread, notifications));
    startTransition(() => markAllReadAction());
  };

  return (
    <details ref={panel} className="group relative">
      <summary
        aria-label={label}
        className="relative flex h-9 w-9 cursor-pointer list-none items-center justify-center rounded-full text-muted-foreground hover:bg-surface-alt hover:text-foreground pointer-coarse:h-11 pointer-coarse:w-11 [&::-webkit-details-marker]:hidden"
      >
        <svg viewBox="0 0 16 16" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 6.5a4 4 0 0 1 8 0c0 3 1 4 1 4H3s1-1 1-4Z" />
          <path d="M6.5 12.5a1.5 1.5 0 0 0 3 0" />
        </svg>
        {count > 0 ? (
          <span data-unread-count className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent-emphasis px-1 text-[10px] font-bold leading-none text-white" aria-hidden="true">
            {count > 99 ? "99+" : count}
          </span>
        ) : null}
      </summary>
      {/* Below lg the bell is not at the header's right edge: the panel spans the viewport under the 48 px header instead of overflowing its left side. */}
      <div className={`absolute ${align === "start" ? "left-0" : "right-0"} top-full z-30 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl max-lg:fixed max-lg:inset-x-4 max-lg:top-12 max-lg:w-auto max-lg:max-w-none border border-surface-border bg-surface-elevated p-1.5 shadow-lg`}>
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
          <p className="text-xs font-semibold text-foreground">Notifications</p>
          <button
            type="button"
            onClick={markAll}
            disabled={count === 0}
            className="rounded-md px-1.5 py-1 text-xs font-medium text-accent-strong hover:bg-surface-alt disabled:cursor-not-allowed disabled:text-muted pointer-coarse:min-h-11"
          >
            Mark all as read
          </button>
        </div>
        {notifications.length === 0 ? (
          <p className="px-2.5 py-3 text-sm text-muted-foreground">No notifications yet.</p>
        ) : (
          <ul className="max-h-96 overflow-y-auto">
            {notifications.map((notification) => {
              const read = isRead(notification);
              return (
                <li key={notification.id}>
                  <Link
                    href={notification.href}
                    onClick={() => open(notification)}
                    data-read={read ? "true" : "false"}
                    className={`flex items-start gap-2 rounded-lg px-2.5 py-2 text-sm hover:bg-surface-alt pointer-coarse:min-h-11 ${read ? "text-muted-foreground" : "bg-accent-soft font-medium text-foreground"}`}
                  >
                    <span aria-hidden="true" className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${read ? "bg-transparent" : "bg-accent"}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block">{notification.title}</span>
                      <time dateTime={notification.createdAt} className="block text-xs font-normal text-muted-foreground">
                        {notification.createdAt.slice(0, 16).replace("T", " ")}
                      </time>
                    </span>
                    {read ? null : <span className="sr-only">Unread</span>}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        {push ? <PushToggle {...push} /> : null}
      </div>
    </details>
  );
}

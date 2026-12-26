import Link from "next/link";
import { mobileItemPath, POCKET_ATTENTION_LABEL } from "@/lib/control-plane/attention";
import { relativeTime } from "@/components/control/ui";
import type { MobileEntry } from "./entries";
import { NotificationOptIn, type NotificationOptInProps } from "./notification-optin";

export interface PocketHomeProps {
  entries: MobileEntry[];
  /** The `?done=` confirmation after an action, already cut to length. */
  confirmation?: string;
  notifications: NotificationOptInProps;
  now?: number;
}

/** The Pocket home: summary, confirmation, item cards, notifications card and the fixed capture bar. */
export function PocketHome({ entries, confirmation, notifications, now }: PocketHomeProps) {
  return (
    <>
      <p className="flex items-baseline gap-1.5">
        <span className={`text-xl font-semibold tabular-nums ${entries.length > 0 ? "text-warning-strong" : "text-foreground"}`}>{entries.length}</span>
        <span className="text-sm text-muted-foreground">waiting</span>
        <span className="ml-auto text-xs text-muted-foreground">all projects</span>
      </p>

      {confirmation ? (
        <p role="status" className="rounded-xl border border-surface-border bg-success-soft px-4 py-3 text-sm font-medium text-success-strong">
          {confirmation}
        </p>
      ) : null}

      {entries.length === 0 ? (
        <div role="status" className="flex flex-col gap-1 rounded-xl border border-surface-border bg-surface px-4 py-8 text-center">
          <p className="text-sm font-medium text-foreground">Nothing waiting</p>
          <p className="text-xs leading-5 text-muted-foreground">Your missions move on their own. Kairen will tell you when a decision comes back to you.</p>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {entries.map(({ item, projectName }) => (
            <li key={`${projectName}:${item.key}`}>
              <Link href={mobileItemPath(item)} className="flex min-h-11 items-center gap-3 rounded-xl border border-surface-border bg-surface py-3 pl-4 pr-3 hover:bg-surface-alt">
                <span className="flex min-w-0 flex-1 flex-col gap-1 break-words">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{projectName}</span>
                    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-warning-soft px-2 py-px text-[11px] font-semibold text-warning-strong">{POCKET_ATTENTION_LABEL[item.category]}</span>
                    <span className="ml-auto shrink-0 whitespace-nowrap text-[11px] text-muted-foreground">{relativeTime(item.at, now)}</span>
                  </span>
                  <span className="text-sm font-semibold leading-5 text-foreground">{item.title}</span>
                  <span className="line-clamp-2 text-xs leading-5 text-muted-foreground">{item.explanation}</span>
                </span>
                <span aria-hidden="true" className="w-4 shrink-0 text-center text-xl text-muted-foreground">
                  ›
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <NotificationOptIn {...notifications} />

      {/* Room for the fixed bar below (3 rows of 12 + 44 + 12 px) plus the iOS home indicator. */}
      <div aria-hidden="true" className="h-[calc(4.5rem+env(safe-area-inset-bottom))] shrink-0" />

      <div className="fixed inset-x-0 bottom-0 z-20 mx-auto w-full max-w-lg border-t border-surface-border bg-surface px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <Link href="/m/capture" className="flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl bg-accent text-sm font-semibold text-accent-foreground hover:bg-accent-emphasis">
          <span aria-hidden="true">+</span> Capture an idea
        </Link>
      </div>
    </>
  );
}

"use client";

import type { ActionState } from "./action-state";
import { ActionButton } from "./forms";
import { buttonClass, cx } from "./ui";

/** Who the person is on GitHub, on an installation where each account is separate: connect, or disconnect. */
export function GitHubAccount({ login, configured, notice, disconnect }: { login?: string; configured: boolean; notice?: { text: string; ok: boolean }; disconnect: () => Promise<ActionState> }) {
  return (
    <div className="space-y-3 border-t border-surface-border px-5 py-4">
      {notice ? (
        <p role="status" className={cx("text-xs", notice.ok ? "text-success-strong" : "text-warning-strong")}>
          {notice.text}
        </p>
      ) : null}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {login ? (
          <p className="min-w-0 truncate text-sm text-foreground">
            Connected as <span className="font-medium">{login}</span>
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">{configured ? "Connect your GitHub account before you add a project's repository." : "This installation cannot connect GitHub yet: its GitHub App has no client ID and secret."}</p>
        )}
        {configured || login ? (
          <div className="flex shrink-0 gap-2">
            {configured ? (
              // A plain link: the route answers with GitHub's page, which the router must not fetch ahead.
              <a href="/api/github/connect" className={buttonClass(login ? "secondary" : "primary", "sm")}>
                {login ? "Connect another account" : "Connect GitHub"}
              </a>
            ) : null}
            {login ? <ActionButton action={disconnect} label="Disconnect" pendingLabel="Disconnecting…" variant="ghost" size="sm" confirm="Disconnect GitHub? Kairen then opens none of your repositories, and your missions stop until you connect again." /> : null}
          </div>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">Kairen keeps your GitHub name, never a token of yours.</p>
    </div>
  );
}

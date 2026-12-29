"use client";

import { useState } from "react";
import type { ActionState } from "./action-state";
import { ActionButton } from "./forms";
import { buttonClass, cx } from "./ui";

/** The connector's address, to paste in Claude. */
export function ConnectorAddress({ address }: { address: string }) {
  const [copied, setCopied] = useState<"yes" | "no">();
  return (
    <span className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
      <code className="min-w-0 select-all break-all rounded-lg bg-surface-alt px-3 py-2 font-mono text-xs text-foreground">{address}</code>
      <button
        type="button"
        className={cx(buttonClass("primary", "sm"), "shrink-0 self-start sm:self-auto")}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(address);
            setCopied("yes");
          } catch {
            setCopied("no");
          }
        }}
      >
        Copy address
      </button>
      <span role="status" className="text-xs text-muted-foreground">
        {copied === "yes" ? "Copied" : copied === "no" ? "Couldn’t copy: select the address instead" : ""}
      </span>
    </span>
  );
}

const day = (at: string) => new Date(at).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** One app that acts in the account, and the way to stop it. */
export function AppRow({ app, createdAt, lastUsedAt, disconnect }: { app: string; createdAt: string; lastUsedAt?: string; disconnect: () => Promise<ActionState> }) {
  return (
    <li className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-foreground">{app}</p>
        <p className="text-xs text-muted-foreground">
          Connected {day(createdAt)}
          {lastUsedAt ? `, last used ${day(lastUsedAt)}` : ""}
        </p>
      </div>
      <ActionButton action={disconnect} label="Disconnect" pendingLabel="Disconnecting…" variant="secondary" size="sm" confirm={`Disconnect ${app}? It stops at its next call. The missions it created stay.`} className="shrink-0" />
    </li>
  );
}

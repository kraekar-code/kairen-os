"use client";

import { useState, useTransition } from "react";
import { BACKLOG_PRIORITIES, type BacklogPriority } from "@/lib/control-plane/domain/types";
import type { ActionState } from "./action-state";
import { ActionResult } from "./forms";

/** What each priority means, as the select offers it. */
export const PRIORITY_LABEL: Record<BacklogPriority, string> = {
  P0: "P0 · Immediate",
  P1: "P1 · Urgent",
  P2: "P2 · Planned",
  P3: "P3 · When there is room",
};

/**
 * The owner's priority for one backlog item, saved as soon as it changes.
 * `clearable` offers "None" (an audit finding always keeps a priority). The
 * page keys it on the stored value, so a refresh shows what was saved.
 */
export function BacklogPrioritySelect({ value, clearable, action }: { value?: BacklogPriority; clearable: boolean; action: (priority: string) => Promise<ActionState> }) {
  const [state, setState] = useState<ActionState>({});
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex flex-col gap-1">
      <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
        Priority
        <select
          defaultValue={value ?? ""}
          disabled={pending}
          aria-busy={pending || undefined}
          onChange={(event) => {
            const next = event.target.value;
            startTransition(async () => setState(await action(next)));
          }}
          className="rounded-md border border-surface-border-strong bg-surface px-1.5 py-0.5 text-xs text-foreground disabled:opacity-80 pointer-coarse:min-h-11"
        >
          {clearable ? <option value="">None</option> : null}
          {BACKLOG_PRIORITIES.map((priority) => (
            <option key={priority} value={priority}>
              {PRIORITY_LABEL[priority]}
            </option>
          ))}
        </select>
      </label>
      <ActionResult state={state} errorsOnly />
    </div>
  );
}

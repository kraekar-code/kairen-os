"use client";

import { useState } from "react";
import type { MissionMode } from "@/lib/control-plane/domain/types";
import type { ActionState } from "./action-state";
import { ActionResult, MissionModeSelect, useFormActionState } from "./forms";
import { buttonClass } from "./ui";

/**
 * The mission's mode, changeable once it is launched: from Guided to
 * Autopilot to let the agents finish it on their own, or back. The server
 * says when a switch is refused (Pair once development started).
 */
export function MissionModeSwitch({ action, mode }: { action: (state: ActionState, form: FormData) => Promise<ActionState>; mode: MissionMode }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  const [picked, setPicked] = useState<MissionMode>(mode);
  return (
    <form action={formAction} onSubmit={onSubmit} className="flex flex-col items-end gap-1" data-field="mission-mode">
      <div className="flex items-center gap-2">
        <MissionModeSelect name="mode" value={picked} onChange={setPicked} />
        {picked !== mode ? (
          <button type="submit" disabled={pending} className={buttonClass("secondary", "sm")}>
            {pending ? "Switching…" : "Switch"}
          </button>
        ) : null}
      </div>
      <ActionResult state={state} className="max-w-xs text-right" />
    </form>
  );
}

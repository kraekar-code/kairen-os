"use client";

import { createContext, type ReactNode, useActionState, useContext, useEffect, useMemo, useState } from "react";
import type { ActionState } from "../action-state";

/** What the parts of an exploration's page share. */

/**
 * The exploration's way-out actions — draft/create the mission, save as
 * idea, set aside — share one lock: while one is submitting, the others wait, so a
 * save and a mission never race each other.
 */
export const DecisionLock = createContext<{ busy: boolean; setBusy: (busy: boolean) => void; direction: string; setDirection: (direction: string) => void }>({
  busy: false,
  setBusy: () => {},
  direction: "",
  setDirection: () => {},
});

export function DecisionActions({ children }: { children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  // The owner's optional direction, shared by the draft and save-as-idea actions.
  const [direction, setDirection] = useState("");
  const value = useMemo(() => ({ busy, setBusy, direction, setDirection }), [busy, direction]);
  return <DecisionLock.Provider value={value}>{children}</DecisionLock.Provider>;
}

export function Spinner() {
  return (
    <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 animate-spin" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path d="M14 8a6 6 0 0 0-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/** A submission of the exploration's way out, holding the shared lock while it runs. */
export function useLockedAction(action: (direction: string) => Promise<ActionState>, onDone?: (result: ActionState) => void) {
  const lock = useContext(DecisionLock);
  const direction = lock.direction;
  const [state, formAction, pending] = useActionState(async () => {
    const result = await action(direction);
    onDone?.(result);
    return result;
  }, {} as ActionState);
  // Updates made inside the action only commit when it ends: the lock follows `pending` instead.
  const { setBusy } = lock;
  useEffect(() => setBusy(pending), [pending, setBusy]);
  return { state, formAction, pending, locked: lock.busy && !pending };
}

/** The Next step panel's buttons: full width below `sm`, with a touch target on coarse pointers. */
export const PANEL_FORM = "flex w-full flex-col items-start gap-1 sm:inline-flex sm:w-auto";

export const PANEL_BUTTON = "w-full sm:w-auto pointer-coarse:min-h-11";

"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

/**
 * Confirmation that outlives the control that caused it. Merging a PR or
 * approving a release removes its own button from the screen; the message
 * lives here, in the layout, so it is still seen after the re-render.
 */

const FlashContext = createContext<(message: string) => void>(() => {});

export function useFlash(): (message: string) => void {
  return useContext(FlashContext);
}

export function FlashProvider({ children }: { children: ReactNode }) {
  const [messages, setMessages] = useState<Array<{ id: number; text: string }>>([]);
  const flash = useCallback((text: string) => setMessages((current) => [...current.slice(-2), { id: Date.now() + Math.random(), text }]), []);

  useEffect(() => {
    if (messages.length === 0) return;
    const timer = window.setTimeout(() => setMessages((current) => current.slice(1)), 5000);
    return () => window.clearTimeout(timer);
  }, [messages]);

  return (
    <FlashContext.Provider value={flash}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex flex-col items-end gap-2 sm:inset-x-auto sm:right-6">
        {messages.map((message) => (
          <p key={message.id} role="status" className="pointer-events-auto max-w-sm rounded-xl bg-navy px-4 py-2.5 text-sm text-white shadow-lg dark:bg-navy-raised dark:ring-1 dark:ring-surface-border-strong">
            {message.text}
          </p>
        ))}
      </div>
    </FlashContext.Provider>
  );
}

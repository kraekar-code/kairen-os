"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { buttonClass, cx } from "./ui";

/**
 * The Next Release panel's ⋯ menu: the release actions that are not the
 * primary one. Its items stay mounted while it is closed (`hidden`), so an
 * action started from it keeps its pending state and its error once the menu
 * closes; each item keeps its own confirmation.
 */
export function ReleaseActionsMenu({ children, label = "More release actions" }: { children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  const items = () => Array.from(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const list = items();
    if (list.length === 0) return;
    event.preventDefault();
    if (!open) setOpen(true);
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? (at + 1) % list.length : (at <= 0 ? list.length : at) - 1;
    // Focus after the menu is shown: a hidden button takes no focus.
    requestAnimationFrame(() => list[next]?.focus());
  };

  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={label}
        onClick={() => setOpen((value) => !value)}
        className={cx(buttonClass("secondary", "md"), "pointer-coarse:min-h-11")}
      >
        <span aria-hidden="true">⋯</span>
      </button>
      <div
        id={menuId}
        role="menu"
        aria-label={label}
        hidden={!open}
        className="absolute right-0 top-full z-30 mt-2 w-64 max-w-[calc(100vw-2rem)] space-y-0.5 rounded-xl border border-surface-border bg-surface-elevated p-1.5 shadow-lg"
      >
        {children}
      </div>
    </div>
  );
}

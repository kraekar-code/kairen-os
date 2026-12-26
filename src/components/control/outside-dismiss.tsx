"use client";

import Link from "next/link";
import { useEffect, useRef, type ComponentPropsWithoutRef, type RefObject } from "react";

/** The parts of a `<details>` element the outside dismissal touches. */
export interface DismissibleElement {
  open: boolean;
  contains(node: Node | null): boolean;
  addEventListener(type: "toggle", listener: () => void): void;
  removeEventListener(type: "toggle", listener: () => void): void;
}

/** The parts of the document the outside dismissal listens on. */
export interface DismissDocument {
  addEventListener(type: "pointerdown" | "focusin", listener: (event: Event) => void): void;
  removeEventListener(type: "pointerdown" | "focusin", listener: (event: Event) => void): void;
}

const OUTSIDE_EVENTS = ["pointerdown", "focusin"] as const;

/**
 * Closes `details` when a pointer press or the focus lands outside it (its
 * summary included), listening on the document only while it is open.
 * Presses inside the panel and on its summary are left alone, so their own
 * handlers and the native summary toggle keep working. Returns the cleanup.
 */
export function bindOutsideDismiss(details: DismissibleElement, doc: DismissDocument): () => void {
  let listening = false;
  const dismiss = (event: Event) => {
    if (details.open && !details.contains(event.target as Node | null)) details.open = false;
  };
  const listen = (on: boolean) => {
    if (on === listening) return;
    listening = on;
    for (const type of OUTSIDE_EVENTS) {
      if (on) doc.addEventListener(type, dismiss);
      else doc.removeEventListener(type, dismiss);
    }
  };
  const sync = () => listen(details.open);
  details.addEventListener("toggle", sync);
  sync();
  return () => {
    details.removeEventListener("toggle", sync);
    listen(false);
  };
}

/** Closes the referenced `<details>` on a click or focus outside it. */
export function useOutsideDismiss(ref: RefObject<HTMLDetailsElement | null>) {
  useEffect(() => {
    if (!ref.current) return;
    return bindOutsideDismiss(ref.current, document);
  }, [ref]);
}

/** A link inside a `<details>` menu that folds the menu away when followed: the shell stays mounted across the navigation. */
export function MenuLink({ onClick, ...props }: ComponentPropsWithoutRef<typeof Link>) {
  return (
    <Link
      {...props}
      onClick={(event) => {
        event.currentTarget.closest("details")?.removeAttribute("open");
        onClick?.(event);
      }}
    />
  );
}

/** A `<details>` that closes on a click or focus outside it, for server components. */
export function DismissibleDetails(props: ComponentPropsWithoutRef<"details">) {
  const ref = useRef<HTMLDetailsElement>(null);
  useOutsideDismiss(ref);
  return <details ref={ref} {...props} />;
}

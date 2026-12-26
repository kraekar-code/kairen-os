"use client";

import { createContext, useContext, useSyncExternalStore } from "react";

/**
 * The dock's `open` on its own, for controls that only open a conversation
 * (Ask Veqi): importing it does not pull in the whole Assistant provider.
 * Undefined outside the provider.
 */
export interface OpenAssistant {
  open: (slug: string, title: string, message?: string) => string;
  /** Like `open`, then starts a spoken conversation in the dock. */
  openWithVoice: (slug: string, title: string, message?: string) => string;
}

export const AssistantOpenContext = createContext<OpenAssistant | undefined>(undefined);

export function useOpenAssistant(): OpenAssistant | undefined {
  return useContext(AssistantOpenContext);
}

/**
 * The field Ask Veqi was clicked from: the dock offers to put Veqi's last
 * reply in it. One at a time, the last click wins; the field clears it when
 * it goes away.
 */
export interface FieldTarget {
  slug: string;
  /** "a mission brief", "an exploration question". */
  field: string;
  insert: (text: string) => void;
  /** A voice brief: each framed reply goes into the field by itself, no click needed. */
  live?: boolean;
}

let fieldTarget: FieldTarget | null = null;
const listeners = new Set<() => void>();

export function setFieldTarget(target: FieldTarget | null): void {
  fieldTarget = target;
  for (const listener of listeners) listener();
}

/** Clears the target only if it is still `target` (a later click on another field keeps its own). */
export function clearFieldTarget(target: FieldTarget): void {
  if (fieldTarget === target) setFieldTarget(null);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useFieldTarget(): FieldTarget | null {
  // Only ever set in the browser (a click), so the server snapshot is the same null there.
  return useSyncExternalStore(subscribe, () => fieldTarget, () => fieldTarget);
}

/** The text of a reply to put in the field: what sits between `---` lines when Veqi framed it, the whole reply otherwise. */
export function insertableText(reply: string): string {
  return framedText(reply) ?? reply.trim();
}

/** What sits between the first two `---` lines of a reply; undefined when Veqi did not frame any text. */
export function framedText(reply: string): string | undefined {
  const parts = reply.split(/^\s*---+\s*$/m);
  return parts.length >= 3 && parts[1].trim() ? parts[1].trim() : undefined;
}

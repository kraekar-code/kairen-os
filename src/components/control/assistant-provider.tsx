"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import type { VoiceSendOptions } from "@/components/speech/useVeqiVoice";

/** What the dock sends with a message: a spoken question's effort, and the projects picked in its selector (none: multi-project mode). */
export type DockSendOptions = Partial<VoiceSendOptions> & { projects?: readonly string[] };
import { AssistantOpenContext } from "./assistant-open-context";
import { assistantReducer, AssistantStreams, initialAssistantState, latestConversation, pageItemFromPath, type AssistantState } from "./assistant-conversations";

/**
 * Keeps the Assistant conversations in the app shell, above the pages: a
 * stream goes on while the owner navigates, and `router.refresh()` leaves it
 * alone. Only closing a conversation aborts its fetch.
 */

interface AssistantContextValue {
  state: AssistantState;
  /** Opens (or activates) the project's conversation; `message` is sent as soon as it is in the state. */
  open: (slug: string, title: string, message?: string) => string;
  /**
   * The header's search field: shows the dock with `text` waiting to be sent
   * in the conversation of its target project (`pendingAsk`). Blank text does
   * nothing.
   */
  ask: (text: string) => void;
  /** The question `ask` left for the dock, until it takes it with `takeAsk`. */
  pendingAsk: PendingAsk | null;
  takeAsk: () => void;
  /** Shows the dock on the conversation with the latest activity: of the project `slug` when given. */
  openDock: (slug?: string) => void;
  activate: (id: string) => void;
  minimize: (id: string, minimized: boolean) => void;
  close: (id: string) => void;
  send: (id: string, text: string, options?: DockSendOptions) => void;
  /** The dock is showing (the side panel from lg:, the sheet below); false when minimised. */
  dockOpen: boolean;
  setDockOpen: (open: boolean) => void;
  /** The project a notification opened Veqi on, until the dock takes it with `takeSelection`. */
  selection: ProjectSelection | null;
  /** Makes `slug` the dock's project on the page `pathname` (the notification's target) and shows the dock on it. */
  selectProject: (slug: string, pathname: string) => void;
  takeSelection: () => void;
  /** The launcher asked for the dock to open on a spoken conversation, until the voice button takes it with `takeVoiceLaunch`. */
  voiceLaunch: boolean;
  /** Shows the dock like `openDock` and asks for a spoken conversation to start in it. */
  openDockWithVoice: (slug?: string) => void;
  takeVoiceLaunch: () => void;
}

/** `seq` tells two selections of the same project apart. */
export interface ProjectSelection {
  slug: string;
  pathname: string;
  seq: number;
}

/** The project of a notification whose target is Veqi's page (`/projects/[slug]/assistant`); undefined for any other target. */
export function assistantProjectOfHref(href: string): string | undefined {
  const match = /^\/projects\/([^/?#]+)\/assistant(?:[/?#]|$)/.exec(href);
  return match ? decodeURIComponent(match[1]) : undefined;
}

/** `seq` tells two identical questions apart. */
export interface PendingAsk {
  text: string;
  seq: number;
}

const AssistantContext = createContext<AssistantContextValue | null>(null);

/** The id of a project's conversation: one per project, its thread. */
export const conversationId = (slug: string) => `assistant:${slug}`;

export function AssistantProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(assistantReducer, initialAssistantState);
  const [streams] = useState(() => new AssistantStreams(dispatch));
  // The page item is read when the message is sent, so each message carries the page it was sent from.
  const pathname = usePathname();
  const currentPath = useRef(pathname);
  useEffect(() => {
    currentPath.current = pathname;
  }, [pathname]);
  // First messages of conversations just started, by id: the streams only send to a conversation they have observed.
  const queued = useRef(new Map<string, string>());
  useEffect(() => {
    streams.observe(state);
    for (const [id, text] of queued.current) {
      if (!state.conversations.some((conversation) => conversation.id === id)) continue;
      queued.current.delete(id);
      void streams.send(id, text, pageItemFromPath(currentPath.current ?? ""), undefined, []);
    }
  }, [streams, state]);

  // The shell going away (sign-out) is the only other end of a stream.
  useEffect(() => () => streams.closeAll(), [streams]);

  const [dockOpen, setDockOpenState] = useState(false);
  const [voiceLaunch, setVoiceLaunch] = useState(false);
  // A voice request the dock never honoured (minimised before the voice button showed) must not fire on a later open.
  const setDockOpen = useCallback((next: boolean) => {
    setDockOpenState(next);
    if (!next) setVoiceLaunch(false);
  }, []);

  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  }, [state]);
  // Route entry, a project picked, a question asked: the project's conversation, its thread loaded the first time it opens. Shows the dock.
  const open = useCallback(
    (slug: string, title: string, message?: string) => {
      const id = conversationId(slug);
      const created = !latest.current.conversations.some((conversation) => conversation.id === id);
      if (message) queued.current.set(id, message);
      dispatch({ type: "open", id, slug, title });
      if (created) void streams.load(id, slug);
      setDockOpen(true);
      return id;
    },
    [streams, setDockOpen],
  );
  // The launcher: shows the dock on the target project's conversation with the latest activity (any project's without a
  // target). A project with none gets its new empty one from the dock itself (`autoStartProject`).
  const openDock = useCallback((slug?: string) => {
    const id = latestConversation(latest.current.conversations, slug)?.id;
    if (id) dispatch({ type: "activate", id });
    setDockOpen(true);
  }, [setDockOpen]);
  const [pendingAsk, setPendingAsk] = useState<PendingAsk | null>(null);
  const asked = useRef(0);
  const ask = useCallback((text: string) => {
    const question = text.trim();
    if (!question) return;
    asked.current += 1;
    setPendingAsk({ text: question, seq: asked.current });
    setDockOpen(true);
  }, [setDockOpen]);
  const takeAsk = useCallback(() => setPendingAsk(null), []);
  const [selection, setSelection] = useState<ProjectSelection | null>(null);
  const selected = useRef(0);
  const selectProject = useCallback((slug: string, pathname: string) => {
    selected.current += 1;
    setSelection({ slug, pathname, seq: selected.current });
  }, []);
  const takeSelection = useCallback(() => setSelection(null), []);
  const activate = useCallback((id: string) => dispatch({ type: "activate", id }), []);
  const minimize = useCallback((id: string, minimized: boolean) => dispatch({ type: "minimize", id, minimized }), []);
  const close = useCallback((id: string) => streams.close(id), [streams]);
  const send = useCallback(
    (id: string, text: string, options?: DockSendOptions) => void streams.send(id, text, pageItemFromPath(currentPath.current ?? ""), options?.effort, options?.projects ?? []),
    [streams],
  );

  const openDockWithVoice = useCallback(
    (slug?: string) => {
      openDock(slug);
      setVoiceLaunch(true);
    },
    [openDock],
  );
  const takeVoiceLaunch = useCallback(() => setVoiceLaunch(false), []);
  const openWithVoice = useCallback(
    (slug: string, title: string, message?: string) => {
      const id = open(slug, title, message);
      setVoiceLaunch(true);
      return id;
    },
    [open],
  );
  const openers = useMemo(() => ({ open, openWithVoice }), [open, openWithVoice]);

  const value = useMemo(
    () => ({ state, open, ask, pendingAsk, takeAsk, openDock, activate, minimize, close, send, dockOpen, setDockOpen, selection, selectProject, takeSelection, voiceLaunch, openDockWithVoice, takeVoiceLaunch }),
    [state, open, ask, pendingAsk, takeAsk, openDock, activate, minimize, close, send, dockOpen, setDockOpen, selection, selectProject, takeSelection, voiceLaunch, openDockWithVoice, takeVoiceLaunch],
  );
  return (
    <AssistantContext.Provider value={value}>
      <AssistantOpenContext.Provider value={openers}>{children}</AssistantOpenContext.Provider>
    </AssistantContext.Provider>
  );
}

/** The launcher's pending request for a spoken conversation; inert outside a provider. */
export function useVoiceLaunch(): { pending: boolean; take: () => void } {
  const context = useContext(AssistantContext);
  return { pending: context?.voiceLaunch ?? false, take: context?.takeVoiceLaunch ?? (() => {}) };
}

/** True while the dock is open; false outside a provider, so pages render the same without a shell. */
export function useDockOpen(): boolean {
  return useContext(AssistantContext)?.dockOpen ?? false;
}

/** The provider's `selectProject`; outside a provider selecting does nothing. */
export function useSelectProject(): (slug: string, pathname: string) => void {
  return useContext(AssistantContext)?.selectProject ?? noSelect;
}
const noSelect = () => {};

export function useAssistant(): AssistantContextValue {
  const value = useContext(AssistantContext);
  if (!value) throw new Error("useAssistant needs an <AssistantProvider> above it.");
  return value;
}

/** Opens (or activates) the project's conversation in the dock when the page shows. */
export function OpenInAssistantDock({ slug, title }: { slug: string; title: string }) {
  const { open, dockOpen, setDockOpen } = useAssistant();
  useEffect(() => {
    open(slug, title);
  }, [open, slug, title]);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="text-sm text-muted-foreground">The conversation about {title} is in the Veqi dock.</p>
      {dockOpen ? null : (
        <button type="button" onClick={() => setDockOpen(true)} className="rounded-lg px-2.5 py-1 text-sm font-medium text-accent-strong hover:bg-surface-alt pointer-coarse:min-h-11">
          Open the dock
        </button>
      )}
    </div>
  );
}

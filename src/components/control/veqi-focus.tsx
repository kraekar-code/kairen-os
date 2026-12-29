"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useMissingVoiceKey, useVeqiVoice, type VoiceSendOptions } from "@/components/speech/useVeqiVoice";
import { FOCUS_MAX_PROJECTS, type FocusAttachment, type FocusConversationSummary, type FocusMessage } from "@/lib/control-plane/veqi-focus-wire";
import { VEQI_EFFORTS, type VeqiEffort } from "@/veqi/core/types";
import type { ActionState } from "./action-state";
import { AttentionCardActionsProvider, type ChatMessage, mockupHistory } from "./assistant-chat";
import type { AttentionActionHandlers } from "./attention-buttons";
import { DeleteConversationDialog } from "./DeleteConversationDialog";
import { cx, WorkingDot } from "./ui";
import { useFocusAttachments } from "./veqi-focus-attachments";
import { VeqiFocusAvatar } from "./veqi-focus-avatar";
import { VEQI_FOCUS_NEW, VEQI_FOCUS_PARAM, VEQI_FOCUS_PROJECT_PARAM } from "./veqi-focus-href";
import { type FocusConversation, focusReducer, type FocusState, FocusStreams, incognitoFiles, incognitoHistory, listedConversations, NEW_CONVERSATION_TITLE, newConversationId, notStarted, sortConversations } from "./veqi-focus-state";
import { Composer } from "./veqi-focus/composer";
import { AssistantMessage, UserMessage } from "./veqi-focus/messages";
import { type FocusProject, Icon, ICONS, useMinute } from "./veqi-focus/shared";
import { ConversationMenu, Sidebar } from "./veqi-focus/sidebar";
import { pollWhileVisible } from "./visible-poll";

/**
 * Veqi Focus (/veqi): Kairen's conversation space with Veqi. The history on
 * the left (collapsible, searchable, several conversations answering at
 * once), Veqi's face in the middle (a click starts or ends the spoken
 * conversation, transcribed live into the thread), and the thread with its
 * composer: a message, the projects it brings in, and how hard Veqi works.
 */

export type { FocusProject } from "./veqi-focus/shared";
export { ContextPicker, EFFORT_COPY } from "./veqi-focus/composer";
export { UserMessage } from "./veqi-focus/messages";

const EFFORT_KEY = "veqi-focus-effort";

const SIDEBAR_KEY = "veqi-focus-sidebar";

/** While an answer runs on the server and not in this browser, the list is read this often. */
const POLL_MS = 4_000;

/** The list is read again this often anyway, for what changed elsewhere. */
const REFRESH_MS = 30_000;

function readStored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const value = window.localStorage.getItem(key);
    return value && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // A private window: the choice holds until the page closes.
  }
}

async function patchConversation(id: string, body: Record<string, unknown>): Promise<FocusConversationSummary | undefined> {
  const response = await fetch(`/api/veqi/focus/conversations/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) return undefined;
  return ((await response.json()) as { conversation: FocusConversationSummary }).conversation;
}

/** Reads a conversation again from the server; `read` marks it read too. */
async function fetchConversation(id: string): Promise<{ conversation: FocusConversationSummary; messages: FocusMessage[] } | undefined> {
  const response = await fetch(`/api/veqi/focus/conversations/${encodeURIComponent(id)}`, { headers: { accept: "application/json" } });
  return response.ok ? ((await response.json()) as { conversation: FocusConversationSummary; messages: FocusMessage[] }) : undefined;
}

// ----- icons --------------------------------------------------------------------------------

/**
 * The switch a new conversation offers in its header before its first message:
 * on, the conversation is incognito (kept by no server, listed nowhere) and
 * Focus turns orange. Off by default; it flips here at once, nothing is asked
 * of the server.
 */
export function IncognitoToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      id="veqi-focus-incognito"
      type="button"
      role="switch"
      aria-checked={on}
      aria-label="Incognito mode"
      title={on ? "Incognito: nothing of this conversation is kept" : "Start a conversation that is never saved"}
      onClick={() => onChange(!on)}
      className={cx(
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-px text-[11px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-coarse:min-h-11",
        on ? "border-accent/60 bg-accent-soft text-accent-strong" : "border-surface-border bg-surface-alt text-muted-foreground hover:text-foreground",
      )}
    >
      <Icon path={ICONS.eyeOff} className="h-3 w-3 shrink-0" />
      Incognito
    </button>
  );
}

/** Says, for as long as the session runs, that the open conversation is incognito: informational, not a status. */
export function IncognitoBadge() {
  return (
    <span data-veqi-incognito="" title="Incognito: this conversation is not saved" className="inline-flex min-w-0 shrink items-center gap-1 rounded-full border border-surface-border bg-surface-alt px-2 py-px text-[11px] font-semibold text-foreground">
      <Icon path={ICONS.eyeOff} className="h-3 w-3 shrink-0" />
      <span className="truncate">Incognito</span>
    </span>
  );
}

/** Deletes the files of an incognito session from the store; `keepalive`, so it still leaves with a page being closed. */
function discardIncognitoFiles(urls: readonly string[]): void {
  if (urls.length === 0) return;
  void fetch("/api/veqi/focus/incognito", { method: "DELETE", keepalive: true, headers: { "content-type": "application/json" }, body: JSON.stringify({ urls }) }).catch(() => undefined);
}

// ----- the page -----------------------------------------------------------------------------

export function VeqiFocus({
  projects,
  initial,
  initialConversations,
  initialId,
  initialProjects = [],
  confirmAction,
  attentionActions,
  serverNow,
  onClose,
  attachments: attachmentsEnabled = false,
}: {
  /** A Blob store is connected: the owner may attach files to the conversation. */
  attachments?: boolean;
  /** Closes the layer Focus is shown in. */
  onClose?: () => void;
  /** The request's time, for the times shown before the browser takes over. */
  serverNow: string;
  projects: readonly FocusProject[];
  /** The owner's initial, on their messages. */
  initial: string;
  initialConversations: FocusConversationSummary[];
  /** The conversation to open (`?veqi=<id>`); absent, a new one. */
  initialId?: string;
  /** The projects a new conversation starts with (`?veqi-project=`). */
  initialProjects?: string[];
  /** Confirms a card, given its project first. */
  confirmAction: (slug: string, state: ActionState, form: FormData) => Promise<ActionState>;
  attentionActions?: AttentionActionHandlers;
}) {
  const [state, dispatch] = useReducer(focusReducer, undefined, (): FocusState => {
    const conversations = sortConversations(initialConversations.map((summary): FocusConversation => ({ ...summary, streaming: false })));
    const opened = initialId && conversations.some((conversation) => conversation.id === initialId) ? initialId : null;
    return { conversations, activeId: opened };
  });
  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  });
  const [draft, setDraft] = useState("");
  const [effort, setEffort] = useState<VeqiEffort>("balanced");
  const [sidebar, setSidebar] = useState(true);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const cancelDelete = useCallback(() => setDeleting(null), []);
  const searchRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const minute = useMinute();
  const now = useMemo(() => new Date(minute ? minute * 60_000 : serverNow), [minute, serverNow]);

  // Preferences kept in the browser: the effort, and whether the history is shown (hidden on a phone).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from the browser, which the server cannot know
    setEffort(readStored(EFFORT_KEY, VEQI_EFFORTS, "simple"));
    const narrow = window.matchMedia?.("(max-width: 1023px)").matches ?? false;
    setSidebar(narrow ? false : readStored(SIDEBAR_KEY, ["open", "closed"] as const, "open") === "open");
  }, []);

  const reloadConversation = useCallback(async (id: string, read: boolean) => {
    const body = await fetchConversation(id).catch(() => undefined);
    if (!body) return;
    dispatch({ type: "loaded", id, conversation: body.conversation, messages: body.messages });
    if (read) void patchConversation(id, { read: true });
  }, []);

  // The answers being streamed, owned outside React so a stream outlives a render.
  const streamsRef = useRef<FocusStreams | null>(null);
  useEffect(() => {
    const streams = new FocusStreams(dispatch, {
      isBackground: (id) => latest.current.activeId !== id || document.visibilityState === "hidden",
      onAnswered: (id) => {
        const conversation = latest.current.conversations.find((candidate) => candidate.id === id);
        // An incognito answer is only here: there is nothing to read back, and no notification tells of it.
        if (conversation?.incognito) return;
        if (latest.current.activeId === id) {
          // The stored answer, with its cards' keys, replaces the streamed one.
          void reloadConversation(id, document.visibilityState === "visible");
        } else {
          dispatch({ type: "stale", id });
        }
        if (latest.current.activeId === id && document.visibilityState === "visible") return;
        if (typeof Notification !== "undefined" && Notification.permission === "granted" && conversation) {
          const notice = new Notification("Veqi answered", { body: conversation.title, tag: id });
          notice.onclick = () => {
            window.focus();
            dispatch({ type: "activate", id });
          };
        }
      },
    });
    streamsRef.current = streams;
    return () => {
      streams.stopAll();
      streamsRef.current = null;
    };
  }, [reloadConversation]);

  const active = state.conversations.find((conversation) => conversation.id === state.activeId);

  // No conversation open: a new one, with the projects the page was opened for.
  useEffect(() => {
    if (!state.activeId) dispatch({ type: "new", id: newConversationId(), at: new Date().toISOString(), projects: initialProjects });
  }, [state.activeId, initialProjects]);

  // The open conversation's messages, loaded once; reading it marks it read.
  const activeId = active?.id;
  const needsLoad = Boolean(active && !active.draft && active.messages === undefined && !active.loading);
  useEffect(() => {
    if (!activeId || !needsLoad) return;
    dispatch({ type: "loading", id: activeId });
    void (async () => {
      try {
        const response = await fetch(`/api/veqi/focus/conversations/${encodeURIComponent(activeId)}`, { headers: { accept: "application/json" } });
        if (!response.ok) throw new Error(String(response.status));
        const body = (await response.json()) as { conversation: FocusConversationSummary; messages: FocusMessage[] };
        dispatch({ type: "loaded", id: activeId, conversation: body.conversation, messages: body.messages });
        if (body.conversation.unread) void patchConversation(activeId, { read: true });
      } catch {
        dispatch({ type: "notice", id: activeId, message: "This conversation could not be loaded. Try again in a moment." });
      }
    })();
  }, [activeId, needsLoad]);

  // The open conversation in the address, so a reload or a shared link comes back to it.
  useEffect(() => {
    if (!active) return;
    const url = new URL(window.location.href);
    // An incognito conversation leaves no address to come back to.
    url.searchParams.set(VEQI_FOCUS_PARAM, active.draft || active.incognito ? VEQI_FOCUS_NEW : active.id);
    url.searchParams.delete(VEQI_FOCUS_PROJECT_PARAM);
    window.history.replaceState(null, "", url);
  }, [active?.id, active?.draft, active?.incognito]); // eslint-disable-line react-hooks/exhaustive-deps

  // Answers running on the server and not here (sent before a reload, or from elsewhere): followed until they end.
  const serverAnswering = state.conversations.some((conversation) => conversation.answering && !conversation.streaming);
  useEffect(() => {
    let stopped = false;
    const refresh = async () => {
      try {
        const response = await fetch("/api/veqi/focus/conversations", { headers: { accept: "application/json" } });
        if (!response.ok || stopped) return;
        const { conversations } = (await response.json()) as { conversations: FocusConversationSummary[] };
        const before = latest.current;
        dispatch({ type: "listed", conversations });
        // The open conversation finished elsewhere: its messages are read again.
        const open = before.conversations.find((conversation) => conversation.id === before.activeId);
        const now = conversations.find((conversation) => conversation.id === before.activeId);
        if (open && now && open.answering && !open.streaming && !now.answering) {
          const reply = await fetch(`/api/veqi/focus/conversations/${encodeURIComponent(open.id)}`);
          if (reply.ok && !stopped) {
            const body = (await reply.json()) as { conversation: FocusConversationSummary; messages: FocusMessage[] };
            dispatch({ type: "loaded", id: open.id, conversation: body.conversation, messages: body.messages });
            void patchConversation(open.id, { read: true });
          }
        }
      } catch {
        // Offline for a moment: the next round tries again.
      }
    };
    // A tab left in the background reads nothing; shown again, it catches up at once.
    const stop = pollWhileVisible(() => void refresh(), serverAnswering ? POLL_MS : REFRESH_MS);
    return () => {
      stopped = true;
      stop();
    };
  }, [serverAnswering]);

  // The tab's title counts what waits: answers unread and decisions.
  const waiting = listedConversations(state.conversations).filter((conversation) => conversation.unread || conversation.awaiting).length;
  useEffect(() => {
    const base = "Veqi — Kairen";
    document.title = waiting ? `(${waiting}) ${base}` : base;
  }, [waiting]);

  // An incognito session ends (another conversation, Focus closed, the page left): its answer stops and its files leave the store.
  const endIncognito = useCallback((keepId?: string) => {
    for (const conversation of latest.current.conversations) {
      if (!conversation.incognito || conversation.id === keepId) continue;
      streamsRef.current?.stop(conversation.id);
      discardIncognitoFiles(incognitoFiles(conversation));
    }
  }, []);
  useEffect(() => {
    const onPageHide = () => endIncognito();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      endIncognito();
    };
  }, [endIncognito]);

  const openConversation = useCallback(
    (id: string) => {
      endIncognito(id);
      dispatch({ type: "activate", id });
      if (window.matchMedia?.("(max-width: 1023px)").matches) setSidebar(false);
      const conversation = latest.current.conversations.find((candidate) => candidate.id === id);
      if (conversation?.unread && conversation.messages !== undefined) void patchConversation(id, { read: true });
    },
    [endIncognito],
  );

  const newConversation = useCallback(() => {
    endIncognito();
    dispatch({ type: "new", id: newConversationId(), at: new Date().toISOString(), projects: [] });
    setDraft("");
    if (window.matchMedia?.("(max-width: 1023px)").matches) setSidebar(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [endIncognito]);

  const send = useCallback(
    // A question asked out loud brings its own effort ("simple" unless asked for more); a typed one takes the picker's.
    (text: string, options?: VoiceSendOptions) => {
      const conversation = latest.current.conversations.find((candidate) => candidate.id === latest.current.activeId);
      const streams = streamsRef.current;
      if (!streams || !conversation || !text.trim() || streams.isStreaming(conversation.id)) return;
      // The first browser notification permission is asked when the owner sends, not before.
      if (typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission().catch(() => undefined);
      void streams.send(conversation.id, { text, effort: options?.effort ?? effort, projects: conversation.projects, ...(conversation.incognito ? { incognito: { history: incognitoHistory(conversation.messages ?? []) } } : {}) });
    },
    [effort],
  );

  // A file goes to the conversation open when it was picked, whatever is open once it has uploaded.
  const attachments = useFocusAttachments();
  const attachFiles = (files: File[]) => {
    const conversation = latest.current.conversations.find((candidate) => candidate.id === latest.current.activeId);
    if (!conversation) return;
    const { id, projects } = conversation;
    if (conversation.incognito) {
      // Checked, then kept in this browser only; a file the session no longer needs leaves the store at once.
      attachments.add(files, async (reference) => {
        try {
          const response = await fetch("/api/veqi/focus/incognito", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ attachment: reference }) });
          const body = (await response.json().catch(() => ({}))) as { attachment?: FocusAttachment; error?: string };
          if (!response.ok || !body.attachment) {
            discardIncognitoFiles([reference.url]);
            return body.error ?? `Not attached (status ${response.status})`;
          }
          if (!latest.current.conversations.some((candidate) => candidate.id === id)) {
            discardIncognitoFiles([body.attachment.url]);
            return undefined;
          }
          const at = new Date().toISOString();
          dispatch({ type: "attachedHere", id, message: { id: `f-${crypto.randomUUID()}`, role: "user", content: `[Attached file: ${body.attachment.name}]`, createdAt: at, proposals: [], attachments: [body.attachment], status: "done" } });
          return undefined;
        } catch {
          discardIncognitoFiles([reference.url]);
          return "Not attached: the connection broke";
        }
      });
      return;
    }
    attachments.add(files, async (reference) => {
      try {
        const response = await fetch(`/api/veqi/focus/conversations/${encodeURIComponent(id)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ attachment: reference, projects }) });
        const body = (await response.json().catch(() => ({}))) as { conversation?: FocusConversationSummary; message?: FocusMessage; error?: string };
        if (!response.ok || !body.conversation || !body.message) return body.error ?? `Not kept (status ${response.status})`;
        dispatch({ type: "attached", id, conversation: body.conversation, message: body.message });
        return undefined;
      } catch {
        return "Not kept: the connection broke";
      }
    });
  };

  const voice = useVeqiVoice({ messages: (active?.messages ?? []) as readonly Pick<ChatMessage, "role" | "content" | "status">[], busy: Boolean(active?.streaming), onSend: send });
  const missingKey = useMissingVoiceKey();
  const toggleVoice = useCallback(() => {
    if (voice.state === "live" || voice.state === "connecting") voice.stop();
    else void voice.start();
  }, [voice]);

  // The layer closed another way (Esc, the backdrop): the call ends with it.
  const voiceRef = useRef(voice);
  useEffect(() => {
    voiceRef.current = voice;
  });
  useEffect(() => () => voiceRef.current.stop(), []);

  // Close: hang up the call, abort the pending answers, then the layer closes over the page.
  const closeFocus = useCallback(() => {
    voice.stop();
    endIncognito();
    streamsRef.current?.closeSession();
    onClose?.();
  }, [voice, onClose, endIncognito]);

  // Keyboard: ⌘K searches, ⇧⌘O starts a conversation.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSidebar(true);
        requestAnimationFrame(() => searchRef.current?.focus());
      } else if (mod && event.shiftKey && event.key.toLowerCase() === "o") {
        event.preventDefault();
        newConversation();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newConversation]);

  // The thread follows the answer while the owner is near the bottom; sending always goes back down.
  const activeMessages = active?.messages;
  const messages = useMemo(() => activeMessages ?? [], [activeMessages]);
  const lastLength = messages.at(-1)?.content.length ?? 0;
  const following = useRef(true);
  useEffect(() => {
    const element = scroller.current;
    // An empty conversation opens at its top.
    if (element && following.current) element.scrollTop = messages.length || voice.transcript ? element.scrollHeight : 0;
  }, [messages.length, lastLength, voice.transcript, activeId]);
  useEffect(() => {
    following.current = true;
  }, [activeId, messages.length]);

  const toggleSidebar = (open: boolean) => {
    setSidebar(open);
    if (!window.matchMedia?.("(max-width: 1023px)").matches) writeStored(SIDEBAR_KEY, open ? "open" : "closed");
  };
  const changeEffort = (value: VeqiEffort) => {
    setEffort(value);
    writeStored(EFFORT_KEY, value);
  };
  const toggleProject = (slug: string) => {
    if (!active) return;
    const next = active.projects.includes(slug) ? active.projects.filter((candidate) => candidate !== slug) : [...active.projects, slug].slice(0, FOCUS_MAX_PROJECTS);
    dispatch({ type: "local", id: active.id, change: { projects: next } });
    if (!active.draft && !active.incognito) void patchConversation(active.id, { projects: next }).then((summary) => summary && dispatch({ type: "patched", conversation: summary }));
  };
  const togglePin = () => {
    if (!active || active.draft) return;
    const pinned = !active.pinned;
    dispatch({ type: "local", id: active.id, change: { pinned } });
    void patchConversation(active.id, { pinned }).then((summary) => summary && dispatch({ type: "patched", conversation: summary }));
  };
  const deleteTarget = state.conversations.find((conversation) => conversation.id === deleting);
  const confirmDelete = async (): Promise<boolean> => {
    if (!deleteTarget) return true;
    const response = await fetch(`/api/veqi/focus/conversations/${encodeURIComponent(deleteTarget.id)}`, { method: "DELETE" });
    // Gone already (404) counts as deleted: the list should not keep it.
    if (!response.ok && response.status !== 404) return false;
    dispatch({ type: "deleted", id: deleteTarget.id });
    setDeleting(null);
    return true;
  };
  const rename = (title: string) => {
    if (!active || active.draft) return;
    setRenaming(null);
    const trimmed = title.trim();
    if (!trimmed || trimmed === active.title) return;
    dispatch({ type: "local", id: active.id, change: { title: trimmed } });
    void patchConversation(active.id, { title: trimmed }).then((summary) => summary && dispatch({ type: "patched", conversation: summary }));
  };

  // A card confirmed is remembered on the conversation, so it shows as done when it is opened again.
  const confirmFor = useCallback(
    (project: string | undefined, key: string | undefined) => {
      if (!project) return async (): Promise<ActionState> => ({ ok: false, error: "This card names no project." });
      const confirm = confirmAction.bind(null, project);
      return async (previous: ActionState, form: FormData): Promise<ActionState> => {
        const result = await confirm(previous, form);
        const id = latest.current.activeId;
        if (result.ok && key && id) {
          const handled = { message: result.message ?? "Done.", ...(result.href ? { href: result.href } : {}) };
          void patchConversation(id, { handled: { key, ...handled } }).then((summary) => {
            dispatch({ type: "handled", id, key, handled });
            if (summary) dispatch({ type: "patched", conversation: summary });
          });
        }
        return result;
      };
    },
    [confirmAction],
  );
  const history = useMemo(() => mockupHistory(messages as unknown as ChatMessage[]), [messages]);
  const referenceSlug = active?.projects.length === 1 ? active.projects[0] : undefined;
  const busy = Boolean(active?.streaming);
  const empty = messages.length === 0 && !voice.transcript;
  const sendDraft = () => {
    const text = draft;
    setDraft("");
    send(text);
  };

  const thread = (
    <ol role="log" aria-label="Conversation" aria-live="polite" aria-busy={busy} className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6">
      {messages.map((message) =>
        message.role === "user" ? (
          <UserMessage key={message.id} message={message} initial={initial} now={now} />
        ) : (
          <AssistantMessage key={message.id} message={message} active={true} now={now} confirmFor={confirmFor} slug={referenceSlug} history={history} />
        ),
      )}
      {voice.transcript ? (
        <li data-message-role="user" data-live-transcript="" className="flex justify-end gap-3 opacity-90">
          <div className="flex min-w-0 max-w-[85%] flex-col items-end gap-1">
            <p className="min-w-0 whitespace-pre-wrap rounded-2xl px-4 py-3 text-sm italic leading-6 text-foreground [overflow-wrap:anywhere]">{voice.transcript}</p>
            <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <WorkingDot />
              Listening…
            </span>
          </div>
          <span aria-hidden="true" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold text-accent-foreground">
            {initial}
          </span>
        </li>
      ) : null}
    </ol>
  );

  return (
    <div data-incognito={active?.incognito ? "" : undefined} className="veqi-focus relative flex h-full overflow-hidden">
      {deleteTarget ? <DeleteConversationDialog key={deleteTarget.id} title={deleteTarget.title} onConfirm={confirmDelete} onCancel={cancelDelete} /> : null}
      {sidebar ? (
        <>
          <button type="button" aria-label="Hide conversations" onClick={() => toggleSidebar(false)} className="absolute inset-0 z-30 bg-background/70 lg:hidden" />
          <aside aria-label="Veqi conversations" className="veqi-focus-panel absolute backdrop-blur-xl backdrop-saturate-150 inset-y-0 left-0 z-40 w-[min(20rem,88vw)] lg:static lg:z-auto lg:m-2 lg:w-72 lg:shrink-0">
            <Sidebar serverNow={serverNow} conversations={state.conversations} activeId={state.activeId} onOpen={openConversation} onDelete={setDeleting} onNew={newConversation} onCollapse={() => toggleSidebar(false)} searchRef={searchRef} />
          </aside>
        </>
      ) : null}

      <section aria-label="Conversation with Veqi" className="relative flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-surface-border/40 px-3 sm:px-5">
          {!sidebar ? (
            <button type="button" onClick={() => toggleSidebar(true)} aria-label="Show conversations" title="Show conversations" className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-surface-alt hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11 pointer-coarse:min-w-11">
              <Icon path={ICONS.expand} />
            </button>
          ) : null}
          <div className="min-w-0 flex-1">
            {renaming === active?.id && active ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  rename(new FormData(event.currentTarget).get("title")?.toString() ?? "");
                }}
              >
                <label className="sr-only" htmlFor="veqi-focus-title">
                  Conversation title
                </label>
                <input id="veqi-focus-title" name="title" defaultValue={active.title} autoFocus maxLength={80} onBlur={(event) => rename(event.currentTarget.value)} className="w-full max-w-md rounded-lg border border-accent bg-surface-alt px-3 py-1.5 text-sm text-foreground focus:outline-none" />
              </form>
            ) : (
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="min-w-0 truncate text-sm font-medium text-foreground">{active?.title ?? NEW_CONVERSATION_TITLE}</h1>
                {/* Offered only before a new conversation's first message: a conversation started stays what it is. */}
                {active && notStarted(active) ? <IncognitoToggle on={Boolean(active.incognito)} onChange={(on) => dispatch({ type: "incognito", id: active.id, on })} /> : active?.incognito ? <IncognitoBadge /> : null}
              </div>
            )}
          </div>
          {!empty ? (
            <div className="lg:hidden">
              <VeqiFocusAvatar voice={voice} busy={busy} onToggleVoice={toggleVoice} compact />
            </div>
          ) : null}
          {/* Nothing to pin or rename in a conversation no server keeps. */}
          {active?.incognito ? null : <ConversationMenu conversation={active} onPin={togglePin} onRename={() => active && setRenaming(active.id)} />}
          {onClose ? (
            <button type="button" onClick={closeFocus} aria-label="Close Veqi" title="Close (Esc)" className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-surface-alt hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11 pointer-coarse:min-w-11">
              <Icon path={ICONS.close} />
            </button>
          ) : null}
        </header>

        <div className="flex min-h-0 flex-1">
          {/* From lg, Veqi stays beside the thread: the spoken conversation is read as it goes. */}
          {!empty ? (
            <div data-veqi-focus-display-area="" className="hidden w-[50%] max-w-[42rem] shrink-0 items-center justify-center [container-type:size] border-r border-surface-border/40 px-6 pb-6 lg:flex">
              <VeqiFocusAvatar voice={voice} busy={busy} onToggleVoice={toggleVoice} missingKey={missingKey} />
            </div>
          ) : null}
          <div
            ref={scroller}
            onScroll={(event) => {
              const element = event.currentTarget;
              following.current = element.scrollHeight - element.scrollTop - element.clientHeight < 120;
            }}
            className={cx("min-h-0 min-w-0 flex-1 overflow-y-auto", empty && "[container-type:size]")}
          >
            {active?.notice ? (
              <p role="status" className="mx-auto mt-4 w-fit max-w-3xl rounded-xl border border-warning-soft bg-warning-soft px-3 py-2 text-xs text-warning-strong">
                {active.notice}
              </p>
            ) : null}
            {active?.loading ? (
              <p role="status" className="mx-auto mt-10 flex w-fit items-center gap-2 text-sm text-muted-foreground">
                <WorkingDot />
                Opening the conversation…
              </p>
            ) : empty ? (
              <div data-veqi-focus-display-area="" className="flex min-h-full items-center justify-center px-4 py-4">
                <VeqiFocusAvatar voice={voice} busy={busy} onToggleVoice={toggleVoice} missingKey={missingKey} size="md" />
              </div>
            ) : (
              <AttentionCardActionsProvider value={attentionActions ?? null}>{thread}</AttentionCardActionsProvider>
            )}
            {active && active.answering && !active.streaming ? (
              <p role="status" className="mx-auto mb-6 flex w-fit items-center gap-2 text-sm text-muted-foreground">
                <WorkingDot />
                Veqi is still working on this answer…
              </p>
            ) : null}
          </div>
        </div>

        <div className="shrink-0 px-3 pb-3 sm:px-6 sm:pb-5">
          <div className="mx-auto w-full max-w-3xl">
            <Composer value={draft} onChange={setDraft} onSend={sendDraft} busy={busy} effort={effort} onEffort={changeEffort} projects={projects} selected={active?.projects ?? []} onToggleProject={toggleProject} inputRef={inputRef} {...(voice.state === "live" ? { mic: { muted: voice.muted, onToggle: voice.toggleMute } } : {})} {...(attachmentsEnabled ? { attachments, onAttach: attachFiles } : {})} />
          </div>
        </div>
      </section>
    </div>
  );
}

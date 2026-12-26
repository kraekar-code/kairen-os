import type { AssistantMockup, AssistantProposal } from "@/lib/control-plane/assistant";
import { FOCUS_CONVERSATION_PREFIX, FOCUS_MAX_MESSAGE_CHARS, parseFocusSse, type FocusAttachment, type FocusConversationSummary, type FocusFrame, type FocusHandled, type FocusHistoryEntry, type FocusMessage } from "@/lib/control-plane/veqi-focus-wire";
import type { VeqiEffort } from "@/veqi/core/types";

/**
 * Veqi Focus in the browser: the conversations, the reducer that keeps them,
 * and the controller that owns the answers being streamed. No React here, so
 * the logic runs under plain tests. Several answers stream at once, one per
 * conversation; one that ends in a conversation the owner is not looking at
 * leaves it unread (and awaiting a decision when it holds a card).
 */

export interface FocusProposal {
  proposal: AssistantProposal;
  /** The project the card acts on; absent for Veqi's own instructions card. */
  project?: string;
  /** The card's key once the answer is stored (`<seq>:<index>`): acting on it is then remembered. */
  key?: string;
  /** What came of it, once the owner acted on it. */
  handled?: FocusHandled;
}

export interface FocusChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  proposals: FocusProposal[];
  mockups?: AssistantMockup[];
  /** The files the owner attached (a message of its own). */
  attachments?: FocusAttachment[];
  /** Screens being drawn. */
  drawing?: string[];
  /** What Veqi is doing while no text comes ("Reading src/app/page.tsx"). */
  step?: string;
  status: "streaming" | "done" | "failed";
  error?: string;
}

export interface FocusConversation extends FocusConversationSummary {
  /** Undefined until the conversation is opened and its messages loaded. */
  messages?: FocusChatMessage[];
  loading?: boolean;
  /** An answer is streaming into this browser. */
  streaming: boolean;
  /** Created here, not yet known to the server (no message sent). */
  draft?: boolean;
  /** Why the last action was refused, or the messages could not be loaded. */
  notice?: string;
  /**
   * An incognito conversation: chosen before its first message, kept by no
   * server, listed nowhere; it lives in this browser until the session ends
   * (another conversation opened, Focus closed, the page left).
   */
  incognito?: boolean;
}

export interface FocusState {
  conversations: FocusConversation[];
  activeId: string | null;
}

export const NEW_CONVERSATION_TITLE = "New conversation";
/** Answers streaming at once; one more waits for one to end. */
export const MAX_FOCUS_STREAMS = 5;
export const FOCUS_STREAM_LIMIT = `Only ${MAX_FOCUS_STREAMS} answers can run at once. Wait for one to finish, then send again.`;
export const FOCUS_STREAM_BROKEN = "The connection broke before the answer ended. Veqi keeps working on it: reopen the conversation in a moment.";
export const FOCUS_TOO_LONG = `This message is over ${FOCUS_MAX_MESSAGE_CHARS} characters. Shorten it or split it, then send again.`;

export function newConversationId(uuid: string = crypto.randomUUID()): string {
  return `${FOCUS_CONVERSATION_PREFIX}${uuid}`;
}

export function fromStored(message: FocusMessage): FocusChatMessage {
  return { id: message.id, role: message.role, content: message.content, createdAt: message.createdAt, proposals: message.proposals, ...(message.mockups?.length ? { mockups: message.mockups } : {}), ...(message.attachments?.length ? { attachments: message.attachments } : {}), status: "done" };
}

/** A new conversation not started yet: the only one that may still turn incognito, or back. */
export function notStarted(conversation: Pick<FocusConversation, "draft" | "messages"> | undefined): boolean {
  return Boolean(conversation?.draft && (conversation.messages?.length ?? 0) === 0);
}

/** The conversations the history lists: an incognito one never, a new one once its first message is sent. */
export function listedConversations<T extends Pick<FocusConversation, "draft" | "messages" | "incognito">>(conversations: readonly T[]): T[] {
  return conversations.filter((conversation) => !conversation.incognito && (!conversation.draft || (conversation.messages?.length ?? 0) > 0));
}

/**
 * An incognito thread as the server reads it with the next turn: what was
 * said and attached, an answer that failed or still streams left out. A
 * document's extract stays in the browser: the server reads the file again.
 */
export function incognitoHistory(messages: readonly FocusChatMessage[]): FocusHistoryEntry[] {
  return messages
    .filter((message) => message.status === "done" && (message.content || message.attachments?.length))
    .map((message) => ({
      role: message.role,
      content: message.content,
      ...(message.attachments?.length ? { attachments: message.attachments.map((attachment) => ({ url: attachment.url, name: attachment.name, contentType: attachment.contentType, size: attachment.size })) } : {}),
    }));
}

/** The files attached in an incognito conversation: deleted from the store when its session ends. */
export function incognitoFiles(conversation: Pick<FocusConversation, "messages"> | undefined): string[] {
  return (conversation?.messages ?? []).flatMap((message) => (message.attachments ?? []).map((attachment) => attachment.url));
}

/** Where the last answer is: a file attached while it streams comes after it, and the voice reads it by this index. */
function lastAnswerIndex(messages: readonly FocusChatMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) if (messages[index].role === "assistant") return index;
  return -1;
}

export type FocusAction =
  /** The list from the server: known conversations are refreshed, what is only here (drafts, streams) is kept. */
  | { type: "listed"; conversations: FocusConversationSummary[] }
  /** A new conversation; an incognito one open (whose session this ends) leaves the state. */
  | { type: "new"; id: string; at: string; projects: string[]; incognito?: boolean }
  /** The owner turned incognito on or off, before the conversation's first message. */
  | { type: "incognito"; id: string; on: boolean }
  /** A file attached in an incognito conversation: checked, kept here only. */
  | { type: "attachedHere"; id: string; message: FocusChatMessage }
  | { type: "activate"; id: string }
  | { type: "loading"; id: string }
  | { type: "loaded"; id: string; conversation: FocusConversationSummary; messages: FocusMessage[] }
  | { type: "patched"; conversation: FocusConversationSummary }
  /** The conversation was deleted: it leaves the list, and the thread shows a fresh draft when it was open. */
  | { type: "deleted"; id: string }
  /** Optimistic local changes, before the server answers. */
  | { type: "local"; id: string; change: Partial<Pick<FocusConversation, "pinned" | "title" | "projects" | "unread">> }
  | { type: "ask"; id: string; userId: string; assistantId: string; text: string; at: string }
  | { type: "frame"; id: string; frame: FocusFrame }
  | { type: "streamEnded"; id: string; background: boolean }
  /** The stored messages changed (an answer ended out of sight): they are read again when the conversation is opened. */
  | { type: "stale"; id: string }
  /** The owner acted on a card. */
  | { type: "handled"; id: string; key: string; handled: FocusHandled }
  /** A file the owner attached was kept by the server: it shows in the thread, a streaming answer goes on. */
  | { type: "attached"; id: string; conversation: FocusConversationSummary; message: FocusMessage }
  | { type: "notice"; id: string; message?: string };

function updateLast(messages: FocusChatMessage[], change: (message: FocusChatMessage) => FocusChatMessage): FocusChatMessage[] {
  const index = lastAnswerIndex(messages);
  const last = messages[index];
  if (!last || last.status !== "streaming") return messages;
  return messages.map((message, at) => (at === index ? change(last) : message));
}

function withoutDrawing(drawing: string[] | undefined, screen: string): string[] {
  const pending = drawing ?? [];
  const index = pending.indexOf(screen);
  return pending.filter((_, at) => at !== (index === -1 ? 0 : index));
}

/** One frame of an answer, applied to the thread's streaming message. */
export function applyFrame(messages: FocusChatMessage[], frame: FocusFrame): FocusChatMessage[] {
  switch (frame.type) {
    case "text":
      return updateLast(messages, (message) => ({ ...message, content: message.content + frame.text, step: undefined }));
    case "step":
      return updateLast(messages, (message) => ({ ...message, step: frame.label }));
    case "proposal":
      return updateLast(messages, (message) => ({ ...message, proposals: [...message.proposals, { proposal: frame.proposal, ...(frame.project ? { project: frame.project } : {}) }] }));
    case "drawing":
      return updateLast(messages, (message) => ({ ...message, drawing: [...(message.drawing ?? []), frame.screen] }));
    case "drawn":
      return updateLast(messages, (message) => ({ ...message, drawing: withoutDrawing(message.drawing, frame.screen), ...(frame.mockup ? { mockups: [...(message.mockups ?? []), frame.mockup] } : {}) }));
    case "failure":
      return updateLast(messages, (message) => ({ ...message, status: "failed", error: frame.message, drawing: [], step: undefined }));
    case "done":
      return updateLast(messages, (message) => ({ ...message, status: "done", drawing: [], step: undefined }));
  }
}

function update(state: FocusState, id: string, change: (conversation: FocusConversation) => FocusConversation): FocusState {
  if (!state.conversations.some((conversation) => conversation.id === id)) return state;
  return { ...state, conversations: state.conversations.map((conversation) => (conversation.id === id ? change(conversation) : conversation)) };
}

/** Pinned first, then the most recent. */
export function sortConversations<T extends Pick<FocusConversationSummary, "pinned" | "updatedAt">>(conversations: readonly T[]): T[] {
  return [...conversations].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
}

export function focusReducer(state: FocusState, action: FocusAction): FocusState {
  switch (action.type) {
    case "listed": {
      const known = new Map(state.conversations.map((conversation) => [conversation.id, conversation]));
      const listed = action.conversations.map((summary): FocusConversation => {
        const current = known.get(summary.id);
        if (!current) return { ...summary, streaming: false };
        // A stream here knows better than the list whether the answer is still coming.
        return { ...current, ...summary, draft: false, answering: current.streaming || summary.answering, unread: current.id === state.activeId ? false : summary.unread };
      });
      const ids = new Set(listed.map((conversation) => conversation.id));
      const onlyHere = state.conversations.filter((conversation) => !ids.has(conversation.id) && (conversation.draft || conversation.streaming || conversation.incognito));
      return { ...state, conversations: sortConversations([...onlyHere, ...listed]) };
    }
    case "new": {
      const conversation: FocusConversation = { id: action.id, title: NEW_CONVERSATION_TITLE, createdAt: action.at, updatedAt: action.at, pinned: false, projects: action.projects, answering: false, unread: false, awaiting: false, failed: false, streaming: false, draft: true, messages: [], ...(action.incognito ? { incognito: true } : {}) };
      // An untouched draft is replaced, not stacked; an incognito conversation ends with it.
      const others = state.conversations.filter((candidate) => !notStarted(candidate) && !candidate.incognito);
      return { conversations: [conversation, ...others], activeId: action.id };
    }
    case "incognito":
      return update(state, action.id, (conversation) => (notStarted(conversation) ? { ...conversation, incognito: action.on || undefined } : conversation));
    case "attachedHere":
      return update(state, action.id, (conversation) => ({ ...conversation, draft: false, updatedAt: action.message.createdAt, messages: [...(conversation.messages ?? []), action.message] }));
    case "activate": {
      if (!state.conversations.some((conversation) => conversation.id === action.id)) return state;
      // Opening another conversation ends an incognito session: nothing of it stays.
      const kept = { ...state, conversations: state.conversations.filter((conversation) => !conversation.incognito || conversation.id === action.id), activeId: action.id };
      return update(kept, action.id, (conversation) => ({ ...conversation, unread: false }));
    }
    case "loading":
      return update(state, action.id, (conversation) => ({ ...conversation, loading: true }));
    case "loaded":
      return update(state, action.id, (conversation) => ({
        ...conversation,
        ...action.conversation,
        loading: false,
        notice: undefined,
        // A stream started meanwhile keeps its messages: the server's catch up on the next load.
        messages: conversation.streaming ? conversation.messages : action.messages.map(fromStored),
        answering: conversation.streaming || action.conversation.answering,
        unread: conversation.id === state.activeId ? false : action.conversation.unread,
      }));
    case "patched":
      return { ...state, conversations: sortConversations(state.conversations.map((conversation) => (conversation.id === action.conversation.id ? { ...conversation, ...action.conversation, answering: conversation.streaming || action.conversation.answering, unread: conversation.unread && action.conversation.unread } : conversation))) };
    case "deleted":
      return { conversations: state.conversations.filter((conversation) => conversation.id !== action.id), activeId: state.activeId === action.id ? null : state.activeId };
    case "local":
      return { ...state, conversations: sortConversations(state.conversations.map((conversation) => (conversation.id === action.id ? { ...conversation, ...action.change } : conversation))) };
    case "ask": {
      const asked = update(state, action.id, (conversation) => ({
        ...conversation,
        title: conversation.draft && conversation.title === NEW_CONVERSATION_TITLE ? titleOf(action.text) : conversation.title,
        streaming: true,
        answering: true,
        notice: undefined,
        updatedAt: action.at,
        messages: [
          ...(conversation.messages ?? []),
          { id: action.userId, role: "user", content: action.text, createdAt: action.at, proposals: [], status: "done" },
          { id: action.assistantId, role: "assistant", content: "", createdAt: action.at, proposals: [], status: "streaming" },
        ],
      }));
      return { ...asked, conversations: sortConversations(asked.conversations) };
    }
    case "frame":
      return update(state, action.id, (conversation) => ({ ...conversation, messages: applyFrame(conversation.messages ?? [], action.frame) }));
    case "streamEnded":
      return update(state, action.id, (conversation) => {
        const last = conversation.messages?.[lastAnswerIndex(conversation.messages)];
        const failed = last?.status === "failed";
        const awaiting = !failed && (last?.proposals.length ?? 0) > 0;
        const preview = last?.content ? previewOf(last.content) : conversation.preview;
        return { ...conversation, draft: false, streaming: false, answering: false, failed, awaiting, ...(preview ? { preview } : {}), unread: action.background || conversation.id !== state.activeId };
      });
    case "attached": {
      const attached = update(state, action.id, (conversation) => ({
        ...conversation,
        title: conversation.draft ? action.conversation.title : conversation.title,
        updatedAt: action.conversation.updatedAt,
        draft: false,
        // At the end: an answer streaming meanwhile keeps its place, and its frames still land on it.
        messages: [...(conversation.messages ?? []), fromStored(action.message)],
      }));
      return { ...attached, conversations: sortConversations(attached.conversations) };
    }
    case "notice":
      return update(state, action.id, (conversation) => ({ ...conversation, loading: false, notice: action.message }));
    case "stale":
      return update(state, action.id, (conversation) => (conversation.streaming ? conversation : { ...conversation, messages: undefined, loading: false }));
    case "handled":
      return update(state, action.id, (conversation) => {
        const messages = conversation.messages?.map((message) => ({ ...message, proposals: message.proposals.map((proposal) => (proposal.key === action.key ? { ...proposal, handled: action.handled } : proposal)) }));
        const last = messages?.[lastAnswerIndex(messages)];
        return { ...conversation, ...(messages ? { messages } : {}), awaiting: Boolean(last?.proposals.some((proposal) => !proposal.handled && proposal.proposal.kind !== "instructions")) };
      });
  }
}

/** The title a first message gives a conversation, as the server writes it. */
export function titleOf(message: string): string {
  const line = message.trim().split("\n")[0] ?? "";
  return line.length > 80 ? `${line.slice(0, 79)}…` : line || NEW_CONVERSATION_TITLE;
}

function previewOf(content: string): string {
  const plain = content.replace(/```[\s\S]*?```/g, " ").replace(/[#>*_~`=|]+/g, " ").replace(/\s+/g, " ").trim();
  return plain.length > 140 ? `${plain.slice(0, 139)}…` : plain;
}

// ----- the sidebar ------------------------------------------------------------------------

export const FOCUS_FILTERS = ["all", "pinned", "today", "week"] as const;
export type FocusFilter = (typeof FOCUS_FILTERS)[number];
export const FILTER_LABELS: Record<FocusFilter, string> = { all: "All", pinned: "Pinned", today: "Today", week: "This week" };

function dayStart(at: Date): number {
  return new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
}

/** The sidebar's groups: Pinned, Today, Yesterday, This week, Older, each its conversations most recent first; empty groups left out. */
export function groupConversations<T extends Pick<FocusConversationSummary, "pinned" | "updatedAt" | "title" | "preview">>(conversations: readonly T[], now: Date, filter: FocusFilter = "all", query = ""): Array<{ label: string; conversations: T[] }> {
  const today = dayStart(now);
  const day = 24 * 60 * 60 * 1000;
  const needle = query.trim().toLowerCase();
  const matching = conversations.filter((conversation) => {
    if (needle && !`${conversation.title}\n${conversation.preview ?? ""}`.toLowerCase().includes(needle)) return false;
    const at = Date.parse(conversation.updatedAt);
    if (filter === "pinned") return conversation.pinned;
    if (filter === "today") return at >= today;
    if (filter === "week") return at >= today - 6 * day;
    return true;
  });
  const groups: Array<{ label: string; conversations: T[] }> = [
    { label: "Pinned", conversations: [] },
    { label: "Today", conversations: [] },
    { label: "Yesterday", conversations: [] },
    { label: "This week", conversations: [] },
    { label: "Older", conversations: [] },
  ];
  for (const conversation of [...matching].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    const at = Date.parse(conversation.updatedAt);
    const group = conversation.pinned && filter !== "pinned" ? 0 : at >= today ? 1 : at >= today - day ? 2 : at >= today - 6 * day ? 3 : 4;
    groups[filter === "pinned" ? 0 : group].conversations.push(conversation);
  }
  return groups.filter((group) => group.conversations.length > 0);
}

/** A time as the sidebar and the thread show it: 10:24 today and yesterday (their group says which), then "Oct 20". */
export function focusTime(at: string, now: Date): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  if (date.getTime() >= dayStart(now) - 24 * 60 * 60 * 1000) return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// ----- the streams ------------------------------------------------------------------------

/** Applies the frames of a Focus answer as they arrive; true when it ended with `done` or `failure`. */
export async function readFocusStream(body: ReadableStream<Uint8Array>, apply: (frame: FocusFrame) => void): Promise<boolean> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let ended = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseFocusSse(buffer);
    buffer = parsed.rest;
    for (const frame of parsed.frames) {
      if (frame.type === "failure" || frame.type === "done") ended = true;
      apply(frame);
    }
  }
  return ended;
}

export interface FocusSendInput {
  text: string;
  effort: VeqiEffort;
  projects: string[];
  /** An incognito turn: the server keeps nothing, so the thread so far goes with it. */
  incognito?: { history: FocusHistoryEntry[] };
}

/**
 * Owns the fetches: one answer per conversation at most, `MAX_FOCUS_STREAMS`
 * in all. Leaving the page only stops reading: the server goes on and keeps
 * the answer.
 */
export class FocusStreams {
  private readonly controllers = new Map<string, AbortController>();

  constructor(
    private readonly dispatch: (action: FocusAction) => void,
    private readonly hooks: { isBackground: (id: string) => boolean; onAnswered?: (id: string) => void; now?: () => string; fetch?: typeof fetch } = { isBackground: () => false },
  ) {}

  isStreaming(id: string): boolean {
    return this.controllers.has(id);
  }

  get activeCount(): number {
    return this.controllers.size;
  }

  /** Stops reading one conversation's answer; nothing more is dispatched for it. */
  stop(id: string): void {
    this.controllers.get(id)?.abort();
    this.controllers.delete(id);
  }

  stopAll(): void {
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
  }

  private closed = false;

  /** Ends the session: every pending request is aborted and nothing can be sent afterwards. */
  closeSession(): void {
    this.closed = true;
    this.stopAll();
  }

  async send(id: string, input: FocusSendInput): Promise<void> {
    if (this.closed || this.controllers.has(id)) return;
    if (this.controllers.size >= MAX_FOCUS_STREAMS) {
      this.dispatch({ type: "notice", id, message: FOCUS_STREAM_LIMIT });
      return;
    }
    if (input.text.length > FOCUS_MAX_MESSAGE_CHARS) {
      this.dispatch({ type: "notice", id, message: FOCUS_TOO_LONG });
      return;
    }
    const uid = crypto.randomUUID();
    const abort = new AbortController();
    this.controllers.set(id, abort);
    const at = this.hooks.now?.() ?? new Date().toISOString();
    this.dispatch({ type: "ask", id, userId: `u-${uid}`, assistantId: `a-${uid}`, text: input.text, at });
    const apply = (frame: FocusFrame) => this.dispatch({ type: "frame", id, frame });
    try {
      const response = await (this.hooks.fetch ?? fetch)("/api/veqi/focus/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversation: id, message: input.text, effort: input.effort, projects: input.projects, ...(input.incognito ? { incognito: true, history: input.incognito.history } : {}) }),
        signal: abort.signal,
      });
      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        apply({ type: "failure", message: body?.error ?? `Veqi answered with status ${response.status}.` });
        return;
      }
      const ended = await readFocusStream(response.body, apply);
      if (!ended) apply({ type: "failure", message: FOCUS_STREAM_BROKEN });
    } catch {
      if (!abort.signal.aborted) apply({ type: "failure", message: FOCUS_STREAM_BROKEN });
    } finally {
      if (this.controllers.get(id) === abort) {
        this.controllers.delete(id);
        if (!abort.signal.aborted) {
          this.dispatch({ type: "streamEnded", id, background: this.hooks.isBackground(id) });
          this.hooks.onAnswered?.(id);
        }
      }
    }
  }
}

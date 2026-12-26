import { ASSISTANT_MAX_MESSAGE_CHARS, parseAssistantSse, type AssistantPageItem } from "@/lib/control-plane/assistant-wire";
import type { VeqiEffort } from "@/veqi/core/types";
import { chatReducer, MESSAGE_TOO_LONG, STREAM_BROKEN, type ChatAction, type ChatMessage } from "./assistant-chat";

/**
 * The Assistant conversations kept in the app shell: the state, its reducer
 * and the controller that owns the fetches. No React in here, so a stream
 * outlives the page that started it and the logic runs under plain tests.
 * A project has one conversation, its thread, which Veqi keeps and shares
 * with WhatsApp and calls: opening it loads the thread's last messages.
 */

/** Said when the thread's earlier messages could not be loaded: the conversation goes on without them. */
export const THREAD_NOT_LOADED = "Veqi's earlier messages on this project could not be loaded. New ones work as usual.";

/** Simultaneous answers being streamed; a further question is refused until one ends. */
export const MAX_ACTIVE_STREAMS = 3;

export const STREAM_LIMIT_MESSAGE = `Only ${MAX_ACTIVE_STREAMS} Veqi answers can stream at once. Wait for one to finish or close a conversation, then send again.`;

export interface Conversation {
  id: string;
  slug: string;
  title: string;
  messages: ChatMessage[];
  status: "idle" | "streaming";
  minimized: boolean;
  /** When it was last active, as an ordinal across the conversations: set on creation and on each question. */
  activity: number;
  /** Why the last question was refused, shown beside the thread. */
  notice?: string;
}

export interface AssistantState {
  conversations: Conversation[];
  activeId: string | null;
}

export const initialAssistantState: AssistantState = { conversations: [], activeId: null };

/** The mission, exploration or idea a detail page shows; null on any other page. */
export function pageItemFromPath(pathname: string): AssistantPageItem | null {
  const path = pathname.split(/[?#]/)[0].replace(/\/+$/, "");
  const numbered = /^\/projects\/[^/]+\/(missions|explore)\/(\d+)$/.exec(path);
  if (numbered) {
    const number = Number(numbered[2]);
    if (!Number.isSafeInteger(number) || number < 1) return null;
    return { kind: numbered[1] === "missions" ? "mission" : "exploration", number };
  }
  const idea = /^\/ideas\/([^/]+)$/.exec(path);
  if (idea) {
    let id: string;
    try {
      id = decodeURIComponent(idea[1]);
    } catch {
      return null;
    }
    return id.trim() ? { kind: "idea", id } : null;
  }
  return null;
}

export type AssistantAction =
  | { type: "open"; id: string; slug: string; title: string }
  /** The thread's earlier messages, put before what the conversation holds already. */
  | { type: "loaded"; id: string; messages: ChatMessage[] }
  | { type: "activate"; id: string }
  | { type: "minimize"; id: string; minimized: boolean }
  | { type: "close"; id: string }
  | { type: "ask"; id: string; userId: string; assistantId: string; text: string }
  | { type: "chat"; id: string; action: ChatAction }
  | { type: "streamEnded"; id: string }
  | { type: "refuse"; id: string; message: string };

/** The activity ordinal of the next creation or question: above every conversation's. */
function nextActivity(state: AssistantState): number {
  return state.conversations.reduce((highest, conversation) => Math.max(highest, conversation.activity), 0) + 1;
}

/**
 * The conversation with the most recent activity (its last question, or its
 * creation before any), of one project when `slug` is given; the later one
 * in the list on a tie. Undefined when there is none.
 */
export function latestConversation(conversations: readonly Conversation[], slug?: string): Conversation | undefined {
  let latest: Conversation | undefined;
  for (const conversation of conversations) {
    if (slug !== undefined && conversation.slug !== slug) continue;
    if (!latest || conversation.activity >= latest.activity) latest = conversation;
  }
  return latest;
}

function update(state: AssistantState, id: string, change: (conversation: Conversation) => Conversation): AssistantState {
  if (!state.conversations.some((conversation) => conversation.id === id)) return state;
  return { ...state, conversations: state.conversations.map((conversation) => (conversation.id === id ? change(conversation) : conversation)) };
}

export function assistantReducer(state: AssistantState, action: AssistantAction): AssistantState {
  switch (action.type) {
    case "open": {
      if (state.conversations.some((conversation) => conversation.id === action.id)) {
        const opened = update(state, action.id, (conversation) => ({ ...conversation, title: action.title, minimized: false }));
        return { ...opened, activeId: action.id };
      }
      const conversation: Conversation = { id: action.id, slug: action.slug, title: action.title, messages: [], status: "idle", minimized: false, activity: nextActivity(state) };
      return { conversations: [...state.conversations, conversation], activeId: action.id };
    }
    case "loaded":
      return update(state, action.id, (conversation) => ({ ...conversation, messages: [...action.messages, ...conversation.messages] }));
    case "activate":
      return state.conversations.some((conversation) => conversation.id === action.id) ? { ...state, activeId: action.id } : state;
    case "minimize":
      return update(state, action.id, (conversation) => ({ ...conversation, minimized: action.minimized }));
    case "close": {
      const conversations = state.conversations.filter((conversation) => conversation.id !== action.id);
      const activeId = state.activeId === action.id ? (conversations[conversations.length - 1]?.id ?? null) : state.activeId;
      return { conversations, activeId };
    }
    case "ask": {
      const activity = nextActivity(state);
      return update(state, action.id, ({ notice: _notice, ...conversation }) => ({
        ...conversation,
        status: "streaming",
        activity,
        messages: chatReducer(conversation.messages, { type: "ask", userId: action.userId, assistantId: action.assistantId, text: action.text }),
      }));
    }
    case "chat":
      return update(state, action.id, (conversation) => ({ ...conversation, messages: chatReducer(conversation.messages, action.action) }));
    case "streamEnded":
      return update(state, action.id, (conversation) => ({ ...conversation, status: "idle" }));
    case "refuse":
      return update(state, action.id, (conversation) => ({ ...conversation, notice: action.message }));
  }
}

/** Owns the AbortController of each streaming conversation; only `close` and `closeAll` abort. */
/** Applies the frames of /api/assistant's stream as they arrive; true when it ended with `done` or `failure`. */
export async function readAssistantStream(body: ReadableStream<Uint8Array>, apply: (action: ChatAction) => void): Promise<boolean> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let ended = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseAssistantSse(buffer);
    buffer = parsed.rest;
    for (const frame of parsed.frames) {
      if (frame.type === "text") apply({ type: "text", text: frame.text });
      else if (frame.type === "proposal") apply({ type: "proposal", proposal: frame.proposal });
      else if (frame.type === "drawing") apply({ type: "drawing", screen: frame.screen });
      else if (frame.type === "drawn") apply({ type: "drawn", screen: frame.screen, ...(frame.mockup ? { mockup: frame.mockup } : {}) });
      else if (frame.type === "failure") {
        ended = true;
        apply({ type: "failure", message: frame.message });
      } else if (frame.type === "done") {
        ended = true;
        apply({ type: "done" });
      }
    }
  }
  return ended;
}

export class AssistantStreams {
  private readonly controllers = new Map<string, AbortController>();

  private latest: AssistantState = initialAssistantState;

  constructor(private readonly dispatch: (action: AssistantAction) => void) {}

  /** The owner of the state tells the controller what it holds now. */
  observe(state: AssistantState): void {
    this.latest = state;
  }

  get activeCount(): number {
    return this.controllers.size;
  }

  isStreaming(id: string): boolean {
    return this.controllers.has(id);
  }

  /** Aborts the conversation's fetch, if any, and removes the conversation. */
  close(id: string): void {
    this.controllers.get(id)?.abort();
    this.controllers.delete(id);
    this.dispatch({ type: "close", id });
  }

  closeAll(): void {
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
  }

  /** Loads the project's thread into its conversation; one that cannot be loaded says so and goes on empty. */
  async load(id: string, slug: string): Promise<void> {
    try {
      const response = await fetch(`/api/assistant?project=${encodeURIComponent(slug)}`, { headers: { accept: "application/json" } });
      const body = (await response.json().catch(() => null)) as { messages?: Array<{ role: "user" | "assistant"; content: string }> } | null;
      if (!response.ok || !Array.isArray(body?.messages)) throw new Error(`status ${response.status}`);
      const messages: ChatMessage[] = body.messages.map((message, index) => ({ id: `h-${slug}-${index}`, role: message.role, content: message.content, proposals: [], status: "done" }));
      if (messages.length > 0) this.dispatch({ type: "loaded", id, messages });
    } catch {
      this.dispatch({ type: "refuse", id, message: THREAD_NOT_LOADED });
    }
  }

  /**
   * `pageItem` is the item of the page the message is sent from, read by the caller at send time;
   * `effort` comes with a question asked out loud only, a typed message sends none;
   * `projects` are the ones picked for the message (none: multi-project mode), left out where the conversation is on its own project.
   */
  async send(id: string, text: string, pageItem?: AssistantPageItem | null, effort?: VeqiEffort, projects?: readonly string[]): Promise<void> {
    const conversation = this.latest.conversations.find((candidate) => candidate.id === id);
    if (!conversation || this.controllers.has(id)) return;
    if (this.controllers.size >= MAX_ACTIVE_STREAMS) {
      this.dispatch({ type: "refuse", id, message: STREAM_LIMIT_MESSAGE });
      return;
    }
    if (text.length > ASSISTANT_MAX_MESSAGE_CHARS) {
      this.dispatch({ type: "refuse", id, message: MESSAGE_TOO_LONG });
      return;
    }
    const uid = crypto.randomUUID();
    const abort = new AbortController();
    this.controllers.set(id, abort);
    this.dispatch({ type: "ask", id, userId: `u-${uid}`, assistantId: `a-${uid}`, text });
    const apply = (action: ChatAction) => this.dispatch({ type: "chat", id, action });
    let ended = false;
    try {
      const response = await fetch("/api/assistant", {
        method: "POST",
        headers: { "content-type": "application/json" },
        // Veqi keeps the project's thread: the message alone goes.
        body: JSON.stringify({ project: conversation.slug, message: text, ...(pageItem ? { pageItem } : {}), ...(effort ? { effort } : {}), ...(projects ? { projects } : {}) }),
        signal: abort.signal,
      });
      if (!response.ok || !response.body) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        apply({ type: "failure", message: body?.error ?? `Veqi answered with status ${response.status}.` });
        return;
      }
      ended = await readAssistantStream(response.body, apply);
      if (!ended) apply({ type: "failure", message: STREAM_BROKEN });
    } catch (error) {
      if (!abort.signal.aborted) apply({ type: "failure", message: STREAM_BROKEN });
      else if (error instanceof Error && error.name !== "AbortError") throw error;
    } finally {
      // A closed conversation already dropped its controller; a newer one may own the slot.
      if (this.controllers.get(id) === abort) {
        this.controllers.delete(id);
        this.dispatch({ type: "streamEnded", id });
      }
    }
  }
}

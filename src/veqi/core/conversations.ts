import type { VeqiStore } from "./store";
import { VeqiNotFoundError, VeqiValidationError, type VeqiCard, type VeqiConversation, type VeqiMessage, type VeqiSurface } from "./types";

/**
 * Conversations live in Veqi, per account, whatever surface they happen on:
 * the Kairen app, the browser extension, a channel. A surface that already
 * keeps its own copy (Kairen's web chat keeps it in the browser) sends its id
 * and its window; the conversation is created under that id on first sight,
 * so the history it had before Veqi carries over.
 */

export const CONVERSATION_ID_CHARS = 200;
/** Messages a turn reads from the stored conversation. */
export const CONVERSATION_WINDOW = 40;
const TITLE_CHARS = 80;
/** What `lastAnswer.preview` keeps of an answer: enough for a list's second line. */
export const PREVIEW_CHARS = 140;

/** An answer's first words, as a list shows them: Markdown marks dropped, on one line. */
export function answerPreview(content: string): string {
  const plain = content
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/:(?:success|warning|danger|info|accent)\[([^\]]*)\]/g, "$1")
    .replace(/<\/?(?:details|summary)>/g, " ")
    .replace(/[#>*_~`=|]+/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > PREVIEW_CHARS ? `${plain.slice(0, PREVIEW_CHARS - 1)}…` : plain;
}

/** What the user may change on a conversation of theirs. */
export interface ConversationPatch {
  title?: string;
  pinned?: boolean;
  readAt?: string;
  workspaces?: string[];
  /** A card the user acted on: `key` is `<message seq>:<card index>`. */
  handled?: { key: string; message: string; href?: string };
}

export function conversationTitle(message: string): string {
  const line = message.trim().split("\n")[0] ?? "";
  return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS - 1)}…` : line || "New conversation";
}

export function validConversationId(value: unknown): string | undefined {
  const id = typeof value === "string" ? value.trim() : "";
  return id && id.length <= CONVERSATION_ID_CHARS && !/[\u0000-\u001f]/.test(id) ? id : undefined;
}

function withoutAnswering(conversation: VeqiConversation): VeqiConversation {
  const copy = { ...conversation };
  delete copy.answering;
  return copy;
}

export class ConversationService {
  constructor(
    private readonly store: VeqiStore,
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly newId: () => string = () => crypto.randomUUID(),
  ) {}

  list(accountId: string, limit = 50): Promise<VeqiConversation[]> {
    return this.store.listConversations(accountId, Math.max(1, Math.min(limit, 200)));
  }

  get(accountId: string, id: string): Promise<VeqiConversation | undefined> {
    return this.store.getConversation(accountId, id);
  }

  messages(accountId: string, id: string, limit = CONVERSATION_WINDOW): Promise<VeqiMessage[]> {
    return this.store.listMessages(accountId, id, limit);
  }

  /**
   * The conversation a turn continues: the one with this id (created when the
   * account has none by that id), or a new one. Ids are per account, so the
   * same id on another account is another conversation.
   */
  async open(accountId: string, input: { id?: string; surface: VeqiSurface; firstMessage: string; app?: VeqiConversation["app"]; imported?: ReadonlyArray<{ role: "user" | "assistant"; content: string }> }): Promise<VeqiConversation> {
    const id = input.id === undefined ? this.newId() : validConversationId(input.id);
    if (!id) throw new VeqiValidationError("Invalid conversation id", "conversation");
    const existing = await this.store.getConversation(accountId, id);
    if (existing) return existing;
    const at = this.now();
    const conversation: VeqiConversation = { id, accountId, surface: input.surface, title: conversationTitle(input.imported?.find((m) => m.role === "user")?.content ?? input.firstMessage), ...(input.app ? { app: input.app } : {}), createdAt: at, updatedAt: at };
    await this.store.saveConversation(conversation);
    // What the surface held before Veqi kept the conversation.
    for (const message of input.imported ?? []) await this.store.appendMessage(accountId, { conversationId: id, role: message.role, content: message.content, createdAt: at });
    return conversation;
  }

  /**
   * Appends a message. An answer ends the turn: the conversation is no longer
   * answering, and its `lastAnswer` says what came. The conversation is read
   * again before it is saved, so a change made meanwhile (a pin) is kept.
   */
  async append(accountId: string, conversation: VeqiConversation, message: { role: "user" | "assistant"; content: string; cards?: VeqiCard[] }): Promise<VeqiMessage> {
    const at = this.now();
    const stored = await this.store.appendMessage(accountId, { conversationId: conversation.id, role: message.role, content: message.content, ...(message.cards?.length ? { cards: message.cards } : {}), createdAt: at });
    const current = (await this.store.getConversation(accountId, conversation.id)) ?? conversation;
    if (message.role === "assistant") {
      await this.store.saveConversation({ ...withoutAnswering(current), lastAnswer: { at, preview: answerPreview(message.content), cards: (message.cards ?? []).filter((card) => !card.record).length, seq: stored.seq }, updatedAt: at });
    } else {
      await this.store.saveConversation({ ...current, updatedAt: at });
    }
    return stored;
  }

  /** A turn started on the conversation; it counts as answering until it ends, or `until` passes. */
  async startAnswering(accountId: string, id: string, until: string): Promise<void> {
    const current = await this.store.getConversation(accountId, id);
    if (current) await this.store.saveConversation({ ...current, answering: { since: this.now(), until } });
  }

  /** A turn ended without an answer to keep: the conversation stops answering, and says the turn failed when it did. */
  async stopAnswering(accountId: string, id: string, failure?: string): Promise<void> {
    const current = await this.store.getConversation(accountId, id);
    if (!current?.answering) return;
    const rest = withoutAnswering(current);
    const at = this.now();
    await this.store.saveConversation(failure === undefined ? rest : { ...rest, lastAnswer: { at, preview: answerPreview(failure), cards: 0, failed: true }, updatedAt: at });
  }

  /** Removes a conversation of the account and its messages; one the account does not have is not found. */
  async delete(accountId: string, id: string): Promise<void> {
    if (!(await this.store.deleteConversation(accountId, id))) throw new VeqiNotFoundError("Conversation not found");
  }

  /** Changes what the user may change; a conversation the account does not have is not found. */
  async update(accountId: string, id: string, patch: ConversationPatch): Promise<VeqiConversation> {
    const current = await this.store.getConversation(accountId, id);
    if (!current) throw new VeqiNotFoundError("Conversation not found");
    const next: VeqiConversation = { ...current };
    if (patch.title !== undefined) {
      const title = patch.title.trim().replace(/\s+/g, " ");
      if (!title) throw new VeqiValidationError("A title cannot be empty", "title");
      next.title = title.length > TITLE_CHARS ? `${title.slice(0, TITLE_CHARS - 1)}…` : title;
    }
    if (patch.pinned !== undefined) {
      if (patch.pinned) next.pinned = true;
      else delete next.pinned;
    }
    if (patch.readAt !== undefined) next.readAt = patch.readAt;
    if (patch.handled !== undefined) {
      const { key, message, href } = patch.handled;
      if (!/^\d{1,9}:\d{1,3}$/.test(key)) throw new VeqiValidationError("Invalid card key", "handled");
      next.handled = { ...(next.handled ?? {}), [key]: { message: message.trim().slice(0, 300), ...(href && /^\/[^/]/.test(href) ? { href: href.slice(0, 300) } : {}), at: this.now() } };
    }
    if (patch.workspaces !== undefined) {
      if (!next.app) throw new VeqiValidationError("This conversation belongs to no application", "workspaces");
      const workspaces = [...new Set(patch.workspaces.map((workspace) => workspace.trim()).filter(Boolean))];
      const app = { ...next.app };
      delete app.workspaces;
      next.app = workspaces.length ? { ...app, workspaces } : app;
    }
    await this.store.saveConversation(next);
    return next;
  }
}

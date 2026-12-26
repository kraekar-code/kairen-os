import type { AssistantMockup, AssistantProposal } from "@/lib/control-plane/assistant";
import { FOCUS_HISTORY, FOCUS_SURFACE, isFocusConversationId, stepLabel, type FocusConversationSummary, type FocusFrame, type FocusHistoryEntry, type FocusMessage } from "@/lib/control-plane/veqi-focus-wire";
import type { VeqiCore } from "@/veqi/core";
import type { ConversationPatch } from "@/veqi/core/conversations";
import { INSTRUCTIONS_CARD, VEQI_CARD_CONNECTOR, type InstructionsProposal, type VeqiAttachmentContent, type VeqiEvent } from "@/veqi/core/engine";
import { VeqiValidationError, type VeqiAccount, type VeqiAttachment, type VeqiCard, type VeqiConversation, type VeqiEffort } from "@/veqi/core/types";
import { FOCUS_ATTACHMENT_CARD, FOCUS_MOCKUP_CARD, FOCUS_PROPOSAL_CARD, KAIREN_CONNECTOR_ID, kairenIdentity, type FocusProposalPayload, type KairenUser } from "./connector";
import { documentExtractText, documentFormat, extractDocument, type DocumentReader } from "./documents";
import { errorMessage } from "@/lib/error-message";

/**
 * Veqi Focus, Kairen's main conversation space with Veqi: the owner's
 * conversations, each a Veqi conversation (`focus:<uuid>`) tied to no single
 * project and able to bring several in. Every turn runs on Veqi Core's engine,
 * with the Kairen connector in its Focus mode (connector.ts), at the effort
 * level the owner picked. Nothing here is a second engine: it only names the
 * context, maps Veqi's events to Focus frames and reads the list back.
 */

export interface FocusQuestion {
  conversationId: string;
  message: string;
  effort: VeqiEffort;
  /** The projects brought into the conversation, already checked to be the owner's. */
  projects: string[];
  signal?: AbortSignal;
  /**
   * An incognito conversation: Veqi keeps nothing of it (no conversation, no
   * message, no attachment); the browser sends the thread so far in `history`.
   */
  incognito?: boolean;
  history?: readonly FocusHistoryEntry[];
}

/** An incognito thread as the engine reads it: each file attached rides on its message as it would once stored. */
export function incognitoHistory(history: readonly FocusHistoryEntry[]): Array<{ role: "user" | "assistant"; content: string; cards?: VeqiCard[] }> {
  return history.map((entry) => {
    const cards = (entry.attachments ?? []).map((attachment): VeqiCard => ({ connector: KAIREN_CONNECTOR_ID, type: FOCUS_ATTACHMENT_CARD, payload: attachment, record: true }));
    return { role: entry.role, content: entry.content, ...(cards.length ? { cards } : {}) };
  });
}

/** Listed conversations: enough for a long history, read in one query. */
export const FOCUS_LIST_LIMIT = 200;

function proposalOfCard(card: VeqiCard): { proposal: AssistantProposal; project?: string } | undefined {
  if (card.connector === KAIREN_CONNECTOR_ID && card.type === FOCUS_PROPOSAL_CARD) {
    const payload = card.payload as FocusProposalPayload;
    return { proposal: payload.proposal as AssistantProposal, project: payload.project };
  }
  if (card.connector === KAIREN_CONNECTOR_ID && card.type === "assistant_proposal") return { proposal: card.payload as AssistantProposal };
  if (card.connector === VEQI_CARD_CONNECTOR && card.type === INSTRUCTIONS_CARD) return { proposal: { kind: "instructions", card: card.payload as InstructionsProposal } };
  return undefined;
}

/** The files attached on a stored message. */
function attachmentsOf(cards: readonly VeqiCard[]): VeqiAttachment[] {
  return cards.filter((card) => card.record && card.connector === KAIREN_CONNECTOR_ID && card.type === FOCUS_ATTACHMENT_CARD).map((card) => card.payload as VeqiAttachment);
}

/** What an attachment's message says in the history Veqi reads: that a file came, by name; what it holds comes with it (`focusAttachmentContent`). */
export function attachmentNote(attachment: Pick<VeqiAttachment, "name">): string {
  return `[Attached file: ${attachment.name}]`;
}

/** The plain-text documents whose text Veqi reads as it is. */
const TEXT_CONTENT_TYPES: ReadonlySet<string> = new Set(["text/plain", "text/markdown", "text/csv"]);

/**
 * What the files attached on a stored message give the model: an image or a
 * PDF by its URL (the provider fetches it), a text document's text fetched
 * from the store, a Word, Excel or PowerPoint file's extract (read when it
 * was attached, or converted now when it was not: an incognito file, one
 * attached before). A file that cannot be read is left out: the message
 * still names it.
 */
export async function focusAttachmentContent(cards: readonly VeqiCard[], fetchFile: typeof fetch, signal?: AbortSignal): Promise<VeqiAttachmentContent[]> {
  const contents = await Promise.all(
    attachmentsOf(cards).map(async (attachment): Promise<VeqiAttachmentContent | undefined> => {
      const type = attachment.contentType.split(";")[0].trim().toLowerCase();
      if (type.startsWith("image/")) return { kind: "image", name: attachment.name, url: attachment.url };
      if (type === "application/pdf") return { kind: "pdf", name: attachment.name, url: attachment.url };
      if (documentFormat(type)) {
        const extract = attachment.extract ?? (await extractDocument(attachment, { fetch: fetchFile, ...(signal ? { signal } : {}) }).catch(() => undefined));
        return extract ? { kind: "text", name: attachment.name, text: documentExtractText(extract) } : undefined;
      }
      if (!TEXT_CONTENT_TYPES.has(type)) return undefined;
      try {
        const response = await fetchFile(attachment.url, signal ? { signal } : {});
        return response.ok ? { kind: "text", name: attachment.name, text: await response.text() } : undefined;
      } catch {
        return undefined;
      }
    }),
  );
  return contents.filter((content): content is VeqiAttachmentContent => content !== undefined);
}

/** Veqi's event as a Focus frame; undefined for what the thread does not show. */
export function toFocusFrame(event: VeqiEvent): FocusFrame | undefined {
  switch (event.type) {
    case "text":
      return { type: "text", text: event.text };
    case "card": {
      // A drawn screen already came with its `drawn` event.
      if (event.card.record) return undefined;
      const card = proposalOfCard(event.card);
      return card ? { type: "proposal", ...card } : undefined;
    }
    case "app_event": {
      if (event.event.connector !== KAIREN_CONNECTOR_ID) return undefined;
      const data = (event.event.data ?? {}) as { screen?: unknown; mockup?: unknown };
      const screen = typeof data.screen === "string" ? data.screen : "";
      if (event.event.name === "drawing") return { type: "drawing", screen };
      if (event.event.name === "drawn") return { type: "drawn", screen, ...(data.mockup ? { mockup: data.mockup as AssistantMockup } : {}) };
      return undefined;
    }
    // A drawing has its own indicator.
    case "step":
      return event.tool === "draw_mockup" ? undefined : { type: "step", label: stepLabel(event.tool, event.args) };
    case "failure":
      return { type: "failure", message: event.message };
    case "done":
      return { type: "done" };
    default:
      return undefined;
  }
}

/** A conversation as the sidebar lists it, at `now`. */
export function focusSummary(conversation: VeqiConversation, now: string): FocusConversationSummary {
  const last = conversation.lastAnswer;
  const answering = Boolean(conversation.answering && conversation.answering.until > now);
  // The last answer's decisions the owner has not acted on yet.
  const handled = last?.seq !== undefined ? Object.keys(conversation.handled ?? {}).filter((key) => key.startsWith(`${last.seq}:`)).length : 0;
  return {
    id: conversation.id,
    title: conversation.title,
    ...(last?.preview ? { preview: last.preview } : {}),
    updatedAt: conversation.updatedAt,
    createdAt: conversation.createdAt,
    pinned: conversation.pinned === true,
    projects: conversation.app?.workspaces ?? [],
    answering,
    unread: Boolean(last && !answering && (!conversation.readAt || last.at > conversation.readAt)),
    awaiting: Boolean(last && !answering && last.cards > handled),
    failed: last?.failed === true,
  };
}

export class VeqiFocus {
  constructor(
    private readonly deps: {
      veqi: Pick<VeqiCore, "accounts" | "engine" | "conversations">;
      user: KairenUser;
      now?: () => string;
      /** Reads an attached text document from the store; the global fetch by default. */
      fetch?: typeof fetch;
      /** Anthropic's Messages API reading a PDF or a presentation's pictures when attached; absent, a PDF is read with each turn only. */
      documents?: DocumentReader;
    },
  ) {}

  private now(): string {
    return this.deps.now?.() ?? new Date().toISOString();
  }

  private account(): Promise<VeqiAccount> {
    return this.deps.veqi.accounts.resolve(kairenIdentity(this.deps.user));
  }

  /** The owner's Focus conversations, pinned first, then the most recent. */
  async list(): Promise<FocusConversationSummary[]> {
    const account = await this.account();
    const now = this.now();
    const conversations = await this.deps.veqi.conversations.list(account.id, FOCUS_LIST_LIMIT);
    return conversations
      .filter((conversation) => conversation.surface === FOCUS_SURFACE && isFocusConversationId(conversation.id))
      .map((conversation) => focusSummary(conversation, now))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
  }

  /** One conversation and its messages; undefined when the owner has none by this id. */
  async get(id: string): Promise<{ conversation: FocusConversationSummary; messages: FocusMessage[] } | undefined> {
    if (!isFocusConversationId(id)) return undefined;
    const account = await this.account();
    const conversation = await this.deps.veqi.conversations.get(account.id, id);
    if (!conversation) return undefined;
    const stored = await this.deps.veqi.conversations.messages(account.id, id, FOCUS_HISTORY);
    const messages: FocusMessage[] = stored.map((message) => {
      const cards = message.cards ?? [];
      const proposals = cards.flatMap((card, index) => {
        const proposal = card.record ? undefined : proposalOfCard(card);
        if (!proposal) return [];
        const key = `${message.seq}:${index}`;
        const handled = conversation.handled?.[key];
        return [{ ...proposal, key, ...(handled ? { handled: { message: handled.message, ...(handled.href ? { href: handled.href } : {}) } } : {}) }];
      });
      const mockups = cards.filter((card) => card.record && card.type === FOCUS_MOCKUP_CARD).map((card) => card.payload as AssistantMockup);
      const attachments = attachmentsOf(cards);
      return { id: `${id}#${message.seq}`, role: message.role, content: message.content, createdAt: message.createdAt, proposals, ...(mockups.length ? { mockups } : {}), ...(attachments.length ? { attachments } : {}) };
    });
    return { conversation: focusSummary(conversation, this.now()), messages };
  }

  /** Deletes a conversation and its messages; false when the owner has none by this id. */
  async delete(id: string): Promise<boolean> {
    if (!isFocusConversationId(id)) return false;
    const account = await this.account();
    if (!(await this.deps.veqi.conversations.get(account.id, id))) return false;
    await this.deps.veqi.conversations.delete(account.id, id);
    return true;
  }

  /** Renames, pins, marks read or changes the projects of a conversation; undefined when the owner has none by this id. */
  async update(id: string, patch: ConversationPatch): Promise<FocusConversationSummary | undefined> {
    if (!isFocusConversationId(id)) return undefined;
    const account = await this.account();
    if (!(await this.deps.veqi.conversations.get(account.id, id))) return undefined;
    return focusSummary(await this.deps.veqi.conversations.update(account.id, id, patch), this.now());
  }

  /**
   * Keeps a file the owner attached, already checked against the store, on a
   * message of its own in the conversation (opened when it has none yet, with
   * the projects brought in). No turn runs: an answer streaming meanwhile goes
   * on. The message's words name the file; its content reaches the model with
   * the next turn (`focusAttachmentContent`). A document's content is
   * extracted first and kept on the attachment, for the thread to show it; a
   * document that cannot be read is kept all the same, without it.
   */
  async attach(input: { conversationId: string; attachment: VeqiAttachment; projects: string[] }): Promise<{ conversation: FocusConversationSummary; message: FocusMessage }> {
    if (!isFocusConversationId(input.conversationId)) throw new VeqiValidationError("Invalid conversation id", "conversation");
    const account = await this.account();
    const extract = await extractDocument(input.attachment, { fetch: this.deps.fetch ?? fetch, ...(this.deps.documents ? { reader: this.deps.documents } : {}) }).catch(() => undefined);
    const attachment: VeqiAttachment = extract ? { ...input.attachment, extract } : input.attachment;
    const { conversations } = this.deps.veqi;
    const conversation = await conversations.open(account.id, {
      id: input.conversationId,
      surface: FOCUS_SURFACE,
      firstMessage: attachment.name,
      app: { connector: KAIREN_CONNECTOR_ID, ...(input.projects.length ? { workspaces: input.projects } : {}) },
    });
    const card: VeqiCard = { connector: KAIREN_CONNECTOR_ID, type: FOCUS_ATTACHMENT_CARD, payload: attachment, record: true };
    const stored = await conversations.append(account.id, conversation, { role: "user", content: attachmentNote(attachment), cards: [card] });
    const current = (await conversations.get(account.id, input.conversationId)) ?? conversation;
    return {
      conversation: focusSummary(current, this.now()),
      message: { id: `${input.conversationId}#${stored.seq}`, role: "user", content: stored.content, createdAt: stored.createdAt, proposals: [], attachments: [attachment] },
    };
  }

  /** One turn: the owner's message, answered by Veqi at the chosen effort, with the projects brought in. */
  async *ask(question: FocusQuestion): AsyncGenerator<FocusFrame> {
    let account: VeqiAccount;
    try {
      account = await this.account();
    } catch (error) {
      yield { type: "failure", message: errorMessage(error) };
      return;
    }
    const events = this.deps.veqi.engine.ask({
      account,
      context: { surface: FOCUS_SURFACE, app: { connector: KAIREN_CONNECTOR_ID, item: { kind: "focus" }, workspaces: question.projects } },
      message: question.message,
      conversationId: question.conversationId,
      effort: question.effort,
      steps: true,
      // The files attached in the conversation reach the model with this turn: Veqi answers from what they hold.
      attachments: (message, signal) => focusAttachmentContent(message.cards, this.deps.fetch ?? fetch, signal),
      ...(question.signal ? { signal: question.signal } : {}),
      ...(question.incognito ? { incognito: true, history: incognitoHistory(question.history ?? []) } : {}),
    });
    try {
      for await (const event of events) {
        const frame = toFocusFrame(event);
        if (frame) yield frame;
      }
    } finally {
      await events.return(undefined);
    }
  }
}

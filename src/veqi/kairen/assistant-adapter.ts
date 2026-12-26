import type { AssistantEvent, AssistantMockup, AssistantProposal } from "@/lib/control-plane/assistant";
import type { AssistantPageItem } from "@/lib/control-plane/assistant-wire";
import type { VeqiCore } from "@/veqi/core";
import { INSTRUCTIONS_CARD, VEQI_CARD_CONNECTOR, type InstructionsProposal, type VeqiEvent } from "@/veqi/core/engine";
import type { VeqiAccount, VeqiConversation, VeqiEffort } from "@/veqi/core/types";
import { isFocusConversationId } from "@/lib/control-plane/veqi-focus-wire";
import { KAIREN_CONNECTOR_ID, KAIREN_IDENTITY_PROVIDER, kairenIdentity, type IdeaSessionItem, type KairenUser } from "./connector";
import { errorMessage } from "@/lib/error-message";

export type { KairenUser };

/**
 * Kairen's conversations with Veqi, answered by Veqi Core. `POST
 * /api/assistant` and the messaging channels read the same events, so
 * Kairen's chat, its cards, its drawings and the voice work unchanged.
 *
 * A project has one thread, whatever the surface: the Veqi conversation
 * `projectThreadId(slug)`, which the web chat, WhatsApp and calls all
 * continue, Veqi keeping it. An idea session's turn is a turn on the session
 * (`IdeaSessionItem`), its thread kept by Kairen with the session.
 */

/** Where a project turn comes from. */
export type KairenSurface = "kairen-web" | "whatsapp" | "telegram" | "voice";

export type VeqiQuestion =
  | {
      ownerId: string;
      /** The project, from the route or the channel. */
      slug: string;
      /** The owner's message. */
      message: string;
      surface: KairenSurface;
      /** The item of the page the owner sent the message from, already validated. */
      pageItem?: AssistantPageItem;
      /** What the channel knows beyond the words (a call cut off), for this turn only. */
      note?: string;
      /** How hard Veqi thinks: a question asked out loud names one; without, the seat's model answers. */
      effort?: VeqiEffort;
      /**
       * The projects the owner picked for this turn, already checked to be theirs. Given (even empty), the turn runs
       * as in Veqi Focus: on exactly these projects, or in multi-project mode with none. Absent, on `slug` alone.
       */
      projects?: string[];
      /**
       * The owner's conversation this turn continues (a Focus conversation picked on a channel), already checked to
       * be theirs. Absent, the project's thread (`projectThreadId(slug)`).
       */
      conversationId?: string;
      ideaSessionId?: undefined;
      signal?: AbortSignal;
      deadlineAt?: number;
    }
  | {
      ownerId: string;
      /** The owner's idea session, already checked to be theirs. */
      ideaSessionId: string;
      message: string;
      /** The session's thread before `message`, as Kairen keeps it. */
      history: ReadonlyArray<{ role: "user" | "assistant"; content: string }>;
      slug?: undefined;
      signal?: AbortSignal;
      deadlineAt?: number;
    };

export type ThreadMessage = { role: "user" | "assistant"; content: string };

/** A message of a conversation as any surface shows it: who said it, when, and what. */
export type ConversationMessage = ThreadMessage & { createdAt: string };

const PROJECT_THREAD_PREFIX = "kairen-project:";

/** The Veqi conversation that is a project's thread. */
export function projectThreadId(slug: string): string {
  return `${PROJECT_THREAD_PREFIX}${slug}`;
}

/** The project whose thread the conversation is; undefined for any other conversation. */
export function projectOfThread(conversationId: string): string | undefined {
  return conversationId.startsWith(PROJECT_THREAD_PREFIX) ? conversationId.slice(PROJECT_THREAD_PREFIX.length) || undefined : undefined;
}

/**
 * One of the owner's conversations with Veqi about their projects, the same
 * whatever surface it is continued on: a project's thread (the web Assistant,
 * the channels) or a Veqi Focus conversation. Keyed by the owner and its id.
 */
export interface ConversationSummary {
  id: string;
  kind: "project" | "focus";
  /** The conversation's title: its first message, as Veqi keeps it. */
  title: string;
  /** The slugs of the projects it is about: the thread's project, or those brought into the Focus conversation. */
  projects: string[];
  /** When its last message was written. */
  lastMessageAt: string;
  /** Veqi's answers since the owner last read it. */
  unread: number;
}

/** Conversations a channel's picker reads. */
export const CONVERSATION_LIST_LIMIT = 100;

/** Said when a channel reaches an owner who has no Veqi account yet: one is made on their first visit to Kairen. */
export const NO_VEQI_ACCOUNT = "Veqi does not know you yet: open Kairen and talk to Veqi there once, then message me again.";

/** Messages a project thread shows when it opens. */
export const THREAD_WINDOW = 40;

/** Kairen's chat events from Veqi's: Kairen's own cards and drawings, and Veqi's instructions card. */
export function toAssistantEvent(event: VeqiEvent): AssistantEvent | undefined {
  switch (event.type) {
    case "text":
      return { type: "text", text: event.text };
    case "card":
      if (event.card.connector === KAIREN_CONNECTOR_ID && event.card.type === "assistant_proposal") return { type: "proposal", proposal: event.card.payload as AssistantProposal };
      if (event.card.connector === VEQI_CARD_CONNECTOR && event.card.type === INSTRUCTIONS_CARD) return { type: "proposal", proposal: { kind: "instructions", card: event.card.payload as InstructionsProposal } };
      return undefined;
    case "app_event": {
      if (event.event.connector !== KAIREN_CONNECTOR_ID) return undefined;
      const data = (event.event.data ?? {}) as { screen?: unknown; mockup?: unknown };
      const screen = typeof data.screen === "string" ? data.screen : "";
      if (event.event.name === "drawing") return { type: "drawing", screen };
      if (event.event.name === "drawn") return { type: "drawn", screen, ...(data.mockup ? { mockup: data.mockup as AssistantMockup } : {}) };
      return undefined;
    }
    case "failure":
      return { type: "failure", message: event.message };
    case "done":
      return { type: "done" };
    default:
      return undefined;
  }
}

export class VeqiAssistant {
  constructor(
    private readonly deps: {
      veqi: Pick<VeqiCore, "accounts" | "engine" | "conversations">;
      /** The signed-in user, on the web. A channel has none: it reaches the owner's existing account only. */
      user?: KairenUser;
    },
  ) {}

  /** The owner's Veqi account: created and filled from Kairen on the web, found only on a channel. */
  private async account(ownerId: string): Promise<VeqiAccount | undefined> {
    const { user, veqi } = this.deps;
    if (user) return veqi.accounts.resolve(kairenIdentity({ ...user, id: ownerId }));
    return veqi.accounts.find(KAIREN_IDENTITY_PROVIDER, ownerId);
  }

  /** A project's thread, its last `THREAD_WINDOW` messages; none before its first turn. */
  async projectThread(ownerId: string, slug: string): Promise<ThreadMessage[]> {
    const account = await this.account(ownerId);
    if (!account) return [];
    return (await this.deps.veqi.conversations.messages(account.id, projectThreadId(slug), THREAD_WINDOW)).map((message) => ({ role: message.role, content: message.content }));
  }

  /** The conversation as a summary; undefined when it is no project thread nor Focus conversation. */
  private async summary(accountId: string, conversation: VeqiConversation): Promise<ConversationSummary | undefined> {
    const slug = projectOfThread(conversation.id);
    const focus = isFocusConversationId(conversation.id);
    if (!slug && !focus) return undefined;
    const lastAnswerAt = conversation.lastAnswer?.at;
    let unread = 0;
    if (lastAnswerAt && (!conversation.readAt || lastAnswerAt > conversation.readAt)) {
      const recent = await this.deps.veqi.conversations.messages(accountId, conversation.id, THREAD_WINDOW);
      unread = recent.filter((message) => message.role === "assistant" && (!conversation.readAt || message.createdAt > conversation.readAt)).length;
    }
    return {
      id: conversation.id,
      kind: slug ? "project" : "focus",
      title: conversation.title,
      projects: slug ? [slug] : (conversation.app?.workspaces ?? []),
      lastMessageAt: conversation.updatedAt,
      unread,
    };
  }

  /** The owner's project threads and Focus conversations, the most recent first; none before their first turn. */
  async conversations(ownerId: string): Promise<ConversationSummary[]> {
    const account = await this.account(ownerId);
    if (!account) return [];
    const listed = await this.deps.veqi.conversations.list(account.id, CONVERSATION_LIST_LIMIT);
    const summaries = await Promise.all(listed.map((conversation) => this.summary(account.id, conversation)));
    return summaries.filter((summary): summary is ConversationSummary => summary !== undefined).sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
  }

  /** One of the owner's conversations; undefined when they have none by this id, or it is no project thread nor Focus conversation. */
  async conversation(ownerId: string, id: string): Promise<ConversationSummary | undefined> {
    const account = await this.account(ownerId);
    if (!account) return undefined;
    const conversation = await this.deps.veqi.conversations.get(account.id, id);
    return conversation ? this.summary(account.id, conversation) : undefined;
  }

  /** A conversation's last `limit` messages, with who wrote them and when; none when the owner has none by this id. */
  async thread(ownerId: string, id: string, limit = THREAD_WINDOW): Promise<ConversationMessage[]> {
    const account = await this.account(ownerId);
    if (!account || !(await this.deps.veqi.conversations.get(account.id, id))) return [];
    return (await this.deps.veqi.conversations.messages(account.id, id, limit)).map((message) => ({ role: message.role, content: message.content, createdAt: message.createdAt }));
  }

  /** The owner read the conversation up to `at` (a channel delivered Veqi's answer): its answers until then are no longer unread. */
  async markRead(ownerId: string, id: string, at: string): Promise<void> {
    const account = await this.account(ownerId);
    if (!account || !(await this.deps.veqi.conversations.get(account.id, id))) return;
    await this.deps.veqi.conversations.update(account.id, id, { readAt: at });
  }

  async *ask(question: VeqiQuestion): AsyncGenerator<AssistantEvent> {
    const { veqi } = this.deps;
    let account: VeqiAccount | undefined;
    try {
      account = await this.account(question.ownerId);
    } catch (error) {
      yield { type: "failure", message: errorMessage(error) };
      return;
    }
    if (!account) {
      yield { type: "failure", message: NO_VEQI_ACCOUNT };
      return;
    }
    const idea: IdeaSessionItem | undefined = question.ideaSessionId !== undefined ? { kind: "idea_session", id: question.ideaSessionId } : undefined;
    const events = veqi.engine.ask({
      account,
      context:
        question.ideaSessionId !== undefined
          ? { surface: "kairen-web", app: { connector: KAIREN_CONNECTOR_ID, item: idea } }
          : question.projects
            ? { surface: question.surface, app: { connector: KAIREN_CONNECTOR_ID, item: { kind: "focus" }, workspaces: question.projects } }
            : { surface: question.surface, app: { connector: KAIREN_CONNECTOR_ID, workspace: question.slug, ...(question.pageItem ? { item: question.pageItem } : {}) } },
      message: question.message,
      conversationId: question.ideaSessionId !== undefined ? question.ideaSessionId : (question.conversationId ?? projectThreadId(question.slug)),
      ...(question.ideaSessionId !== undefined ? { history: question.history } : {}),
      ...(question.ideaSessionId === undefined && question.note ? { note: question.note } : {}),
      ...(question.ideaSessionId === undefined && question.effort ? { effort: question.effort } : {}),
      ...(question.signal ? { signal: question.signal } : {}),
      ...(question.deadlineAt !== undefined ? { deadlineAt: question.deadlineAt } : {}),
    });
    try {
      for await (const event of events) {
        const mapped = toAssistantEvent(event);
        if (mapped) yield mapped;
      }
    } finally {
      await events.return(undefined);
    }
  }
}

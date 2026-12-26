import { createHash } from "node:crypto";
import { projectThreadId, type ConversationMessage, type ConversationSummary, type VeqiAssistant } from "@/veqi/kairen/assistant-adapter";
import type { Project } from "../domain/types";
import type { ControlService } from "../service";
import type { ControlStore } from "../store/store";
import { NO_PROJECT_REPLY } from "./conversation-service";
import type { TelegramBotProvider, TelegramKeyboard } from "./telegram";

/**
 * The conversation picker on Telegram (Mission #475), as the web's: the owner
 * sends /conversations, picks one of their projects, then one of its open
 * conversations (the project's thread, and the Veqi Focus conversations that
 * bring the project in), each with its unread answers and when it last moved.
 * The pick is kept on the owner's Telegram id (`ChannelNumber.conversationId`)
 * and the next messages continue that conversation: Veqi keeps it by owner
 * and id, so the web Assistant and Focus show the same thread.
 *
 * Buttons carry `cv:p:<project>` and `cv:c:<project>:<conversation>`, each a
 * short hash (`callback_data` holds 64 bytes at most), and `cv:back`.
 */

export const TELEGRAM_PICKER_PREFIX = "cv:";
/** The commands that open the picker. */
export const TELEGRAM_CONVERSATIONS_COMMAND = /^\/(?:conversations|projects|switch)(?:@\w+)?$/i;
/** Conversations a project lists, the most recent first. */
export const PICKER_CONVERSATIONS = 8;
/** Messages shown again when the owner switches to a conversation. */
export const SWITCH_HISTORY = 4;
const LABEL_CHARS = 40;
const EXCERPT_CHARS = 500;

export const PICK_PROJECT_TEXT = "Pick a project, then the conversation to continue.";
export const GONE_REPLY = "This is no longer available: pick again.";

export interface TelegramConversationPickerDeps {
  service: Pick<ControlService, "listProjects">;
  chat: Pick<VeqiAssistant, "conversations" | "thread">;
  store: Pick<ControlStore, "getChannelNumber" | "saveChannelNumber">;
}

/** A conversation as the picker lists it under a project. */
export interface PickerConversation {
  id: string;
  /** The Focus conversation's title (its first message), or the project's name for its thread. */
  name: string;
  unread: number;
  /** Absent for a project thread nobody wrote in yet. */
  lastMessageAt?: string;
}

type PickerProject = Pick<Project, "id" | "slug" | "name">;

/** A short, stable stand-in for an id in a button's data. */
export function pickerToken(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64url").slice(0, 12);
}

/** The project's open conversations: its thread, then the Focus conversations about it, the most recent first. */
export function conversationsOfProject(project: PickerProject, summaries: readonly ConversationSummary[]): PickerConversation[] {
  const threadId = projectThreadId(project.slug);
  const thread = summaries.find((summary) => summary.id === threadId);
  const entries: PickerConversation[] = [
    { id: threadId, name: project.name, unread: thread?.unread ?? 0, ...(thread ? { lastMessageAt: thread.lastMessageAt } : {}) },
    ...summaries.filter((summary) => summary.kind === "focus" && summary.projects.includes(project.slug)).map((summary) => ({ id: summary.id, name: summary.title.trim() || project.name, unread: summary.unread, lastMessageAt: summary.lastMessageAt })),
  ];
  return entries.sort((a, b) => (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? "")).slice(0, PICKER_CONVERSATIONS);
}

/** `2026-10-28 14:05 UTC`. */
export function pickerTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function clipped(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** A conversation's line in the list: its name, unread answers and last message. */
export function conversationLine(entry: PickerConversation, current: boolean): string {
  const unread = entry.unread > 0 ? `${entry.unread} unread` : "no unread";
  const last = entry.lastMessageAt ? `last message ${pickerTime(entry.lastMessageAt)}` : "no messages yet";
  return `${current ? "▸" : "•"} ${clipped(entry.name, LABEL_CHARS * 2)} — ${unread} · ${last}`;
}

function label(name: string, unread: number, current: boolean): string {
  return `${current ? "✓ " : ""}${clipped(name, LABEL_CHARS)}${unread > 0 ? ` (${unread})` : ""}`;
}

/** The last messages of a conversation, who wrote each and when. */
export function historyText(messages: readonly ConversationMessage[]): string {
  return messages.map((message) => `${message.role === "user" ? "You" : "Veqi"} · ${pickerTime(message.createdAt)}\n${clipped(message.content, EXCERPT_CHARS)}`).join("\n\n");
}

export class TelegramConversationPicker {
  constructor(private readonly deps: TelegramConversationPickerDeps) {}

  private async projects(ownerId: string): Promise<PickerProject[]> {
    return (await this.deps.service.listProjects(ownerId)).filter((project) => project.status !== "archived");
  }

  /** The owner's projects as buttons, each with its unread answers. */
  async showProjects(input: { ownerId: string; userId: string; chatId: string; provider: TelegramBotProvider }): Promise<void> {
    const projects = await this.projects(input.ownerId);
    if (projects.length === 0) {
      await input.provider.deliver(input.chatId, NO_PROJECT_REPLY);
      return;
    }
    const [summaries, number] = await Promise.all([this.deps.chat.conversations(input.ownerId), this.deps.store.getChannelNumber("telegram", input.userId)]);
    const keyboard: TelegramKeyboard = projects.map((project) => {
      const entries = conversationsOfProject(project, summaries);
      const unread = entries.reduce((total, entry) => total + entry.unread, 0);
      const current = entries.some((entry) => entry.id === number?.conversationId) || (!number?.conversationId && project.id === number?.lastProjectId);
      return [{ text: label(project.name, unread, current), callback_data: `${TELEGRAM_PICKER_PREFIX}p:${pickerToken(project.id)}` }];
    });
    await input.provider.deliver(input.chatId, PICK_PROJECT_TEXT, { keyboard });
  }

  /** Handles a press on one of the picker's buttons; false when the button is not the picker's. */
  async handle(input: { ownerId: string; userId: string; chatId: string; callbackId: string; data: string; provider: TelegramBotProvider }): Promise<boolean> {
    if (!input.data.startsWith(TELEGRAM_PICKER_PREFIX)) return false;
    const [kind, projectToken, conversationToken] = input.data.slice(TELEGRAM_PICKER_PREFIX.length).split(":");
    const { provider, chatId } = input;
    if (kind === "back") {
      await provider.answerCallback(input.callbackId);
      await this.showProjects(input);
      return true;
    }
    const project = (await this.projects(input.ownerId)).find((candidate) => pickerToken(candidate.id) === projectToken);
    if (!project || (kind !== "p" && kind !== "c")) {
      await provider.answerCallback(input.callbackId, GONE_REPLY);
      await this.showProjects(input);
      return true;
    }
    const [summaries, number] = await Promise.all([this.deps.chat.conversations(input.ownerId), this.deps.store.getChannelNumber("telegram", input.userId)]);
    const entries = conversationsOfProject(project, summaries);
    const current = number?.conversationId ?? (number?.lastProjectId === project.id ? projectThreadId(project.slug) : undefined);

    if (kind === "p") {
      await provider.answerCallback(input.callbackId);
      const text = [`${project.name}: pick the conversation to continue.`, ...entries.map((entry) => conversationLine(entry, entry.id === current))].join("\n");
      const keyboard: TelegramKeyboard = [
        ...entries.map((entry) => [{ text: label(entry.name, entry.unread, entry.id === current), callback_data: `${TELEGRAM_PICKER_PREFIX}c:${projectToken}:${pickerToken(entry.id)}` }]),
        [{ text: "‹ Projects", callback_data: `${TELEGRAM_PICKER_PREFIX}back` }],
      ];
      await provider.deliver(chatId, text, { keyboard });
      return true;
    }

    const entry = entries.find((candidate) => pickerToken(candidate.id) === conversationToken);
    if (!entry || !number) {
      await provider.answerCallback(input.callbackId, GONE_REPLY);
      await this.showProjects(input);
      return true;
    }
    await this.deps.store.saveChannelNumber({ ...number, lastProjectId: project.id, conversationId: entry.id });
    await provider.answerCallback(input.callbackId, `Now in ${clipped(entry.name, LABEL_CHARS)}`);
    const history = await this.deps.chat.thread(input.ownerId, entry.id, SWITCH_HISTORY);
    const heading = entry.name === project.name ? `Now in the ${project.name} conversation.` : `Now in "${clipped(entry.name, LABEL_CHARS * 2)}" (${project.name}).`;
    const body = history.length ? `Last messages:\n\n${historyText(history)}` : "No messages yet.";
    await provider.deliver(chatId, `${heading}\n\n${body}\n\nWrite here to continue it; /conversations to switch.`);
    return true;
  }
}

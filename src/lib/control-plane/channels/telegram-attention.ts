import { createHash } from "node:crypto";
import type { AssistantProposal } from "../assistant";
import type { AttentionCard } from "../attention-card";
import type { DecisionKind } from "../domain/types";
import type { TelegramKeyboard } from "./telegram";

/**
 * Kairen's attention cards on Telegram (Mission #476): the decision options,
 * the release approval and the merge of the queue's head as inline keyboard
 * buttons under the card's message, as the web's AttentionActions offers
 * them (`AttentionButtons`: a decision's options, the merge queue head's
 * Merge or Update branch). A press comes back as a `callback_query` on the
 * bot's webhook and is run by `TelegramActionHandler` (telegram-actions.ts)
 * through Veqi's execute tools.
 *
 * A button's `callback_data` (64 bytes at most) is compact JSON:
 * `{"a":"d","p":<project>,"d":<decision>,"o":<option index>}` for a
 * decision's option, `{"a":"m","p":<project>,"n":<mission number>}` for a
 * merge and `{"a":"r","p":<project>}` for the open release's approval. The
 * project (its slug) and the decision (its id) are short hashes
 * (`telegramActionToken`), resolved again among the owner's own projects and
 * the project's decisions when pressed: the data names nothing the owner
 * could not act on from the web.
 */

/** The decisions whose options are buttons on Telegram: those Veqi's execute tools answer, as the mission page's buttons do, the documentation updates and the release approvals. */
export const TELEGRAM_DECISION_KINDS: readonly DecisionKind[] = ["correction_limit", "agent_failure", "pull_request_closed", "cost_limit", "clarification", "knowledge_update", "release_approval"];

/** What a button runs, as its `callback_data` carries it. */
export type TelegramAction = { a: "d"; p: string; d: string; o: number } | { a: "m"; p: string; n: number } | { a: "r"; p: string };

/** The most `callback_data` Telegram keeps, in bytes. */
export const TELEGRAM_CALLBACK_DATA_BYTES = 64;

/** The Retry button offered under a failed action's message: it runs the same action again. */
export const RETRY_LABEL = "Retry";

/** A short, stable stand-in for a slug or an id in a button's data. */
export function telegramActionToken(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64url").slice(0, 12);
}

export function encodeTelegramAction(action: TelegramAction): string {
  return JSON.stringify(action);
}

/** The action a button's data carries; undefined for any other button's (the conversation picker's) or malformed data. */
export function decodeTelegramAction(data: string): TelegramAction | undefined {
  if (!data.startsWith("{")) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { a, p, d, o, n } = value as Record<string, unknown>;
  if (typeof p !== "string" || !p) return undefined;
  if (a === "d" && typeof d === "string" && d && typeof o === "number" && Number.isSafeInteger(o) && o >= 0) return { a, p, d, o };
  if (a === "m" && typeof n === "number" && Number.isSafeInteger(n) && n > 0) return { a, p, n };
  if (a === "r") return { a, p };
  return undefined;
}

/** The project's slug, from the card's desktop page (`/projects/<slug>/…`, as attentionItems builds it). */
export function attentionCardProjectSlug(card: Pick<AttentionCard, "href">): string | undefined {
  const match = /^\/projects\/([^/?#]+)/.exec(card.href);
  return match ? decodeURIComponent(match[1]) : undefined;
}

/**
 * The buttons of an attention card on Telegram, one per row: each option of a
 * decision Telegram answers, or Merge (Update branch) for the merge queue's
 * head. Empty when the card has none (an architecture choice, a decision
 * answered in writing only): its message then sends the owner to Kairen.
 */
export function telegramAttentionKeyboard(projectSlug: string, card: Pick<AttentionCard, "decision" | "merge" | "missionNumber">): TelegramKeyboard {
  const p = telegramActionToken(projectSlug);
  if (card.merge && card.missionNumber !== null) {
    return [[{ text: card.merge.kind === "merge" ? "Merge" : "Update branch", callback_data: encodeTelegramAction({ a: "m", p, n: card.missionNumber }) }]];
  }
  const decision = card.decision;
  if (!decision?.kind || !TELEGRAM_DECISION_KINDS.includes(decision.kind)) return [];
  const d = telegramActionToken(decision.id);
  return decision.options.map((option, o) => [{ text: option.label, callback_data: encodeTelegramAction({ a: "d", p, d, o }) }]);
}

/** The approval of the project's open release (propose_approve_release's card), as one button. */
export function telegramReleaseKeyboard(projectSlug: string, label: string): TelegramKeyboard {
  return [[{ text: label, callback_data: encodeTelegramAction({ a: "r", p: telegramActionToken(projectSlug) }) }]];
}

/** What a card's message says: its title and explanation, and where to act when no button can. */
export function telegramAttentionText(card: Pick<AttentionCard, "title" | "explanation">, keyboard: TelegramKeyboard): string {
  return [`Waiting for you: ${card.title}`, card.explanation, keyboard.length ? "" : "Open Kairen to act on it."].filter(Boolean).join("\n\n");
}

/** A card as a Telegram message: its text and the buttons under it. */
export interface TelegramAttentionMessage {
  text: string;
  keyboard: TelegramKeyboard;
}

export function telegramAttentionMessage(projectSlug: string, card: AttentionCard): TelegramAttentionMessage {
  const keyboard = telegramAttentionKeyboard(projectSlug, card);
  return { text: telegramAttentionText(card, keyboard), keyboard };
}

/** Whether Telegram shows a card of Veqi's as a message with buttons: an attention item, or the open release's approval. */
export function hasTelegramButtons(proposal: AssistantProposal): boolean {
  return proposal.kind === "attention" || (proposal.kind === "write" && proposal.card.action === "approve_release");
}

/** A card of Veqi's (`hasTelegramButtons`) as its Telegram message; `projectSlug` is the conversation's, used when the card does not name its own. */
export function telegramProposalMessage(proposal: AssistantProposal, projectSlug?: string): TelegramAttentionMessage | undefined {
  if (proposal.kind === "write" && proposal.card.action === "approve_release") {
    return { text: [proposal.card.title, proposal.card.summary].filter(Boolean).join("\n\n"), keyboard: telegramReleaseKeyboard(proposal.card.projectSlug, proposal.card.confirmLabel) };
  }
  if (proposal.kind !== "attention") return undefined;
  const slug = attentionCardProjectSlug(proposal.card) ?? projectSlug;
  if (!slug) return { text: telegramAttentionText(proposal.card, []), keyboard: [] };
  return telegramAttentionMessage(slug, proposal.card);
}

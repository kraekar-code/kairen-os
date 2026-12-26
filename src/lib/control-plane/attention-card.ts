import { autoApplyDocUpdatesEnabled } from "@/lib/feature-flags";
import { attentionItems, itemMobileActions, type AttentionCategory, type AttentionItem } from "./attention";
import type { DecisionKind, DecisionOption, ISODateTime } from "./domain/types";
import type { WorkspaceView } from "./views";
import { telegramAttentionMessage, type TelegramAttentionMessage } from "./channels/telegram-attention";

/**
 * What Veqi reads and shows of a project's attention items (Mission #232). The
 * items are always recomputed from the project's current state with
 * attentionItems(), never taken from the model: a key that is not one of this
 * project's items now (answered, unknown, or another project's) is not found.
 */

/** The parts of a workspace view attentionItems() needs. */
export type AttentionSource = Pick<WorkspaceView, "project" | "missions" | "openDecisions" | "mergePlan">;

/**
 * The project's attention items, as the Overview and /m compute them. Only the
 * missions and decisions the project owns count: one whose projectId is
 * another project's never gives an item, even when handed in with the view.
 */
export function projectAttentionItems(view: AttentionSource, now: ISODateTime): AttentionItem[] {
  const { project } = view;
  const missions = view.missions.filter((mission) => mission.projectId === project.id);
  const openDecisions = view.openDecisions.filter((decision) => decision.projectId === project.id);
  return attentionItems({ slug: project.slug, missions, openDecisions, mergePlan: view.mergePlan, mergePolicy: project.settings.mergePolicy, autopilot: project.autopilot, now, autoApplyDocUpdates: autoApplyDocUpdatesEnabled() });
}

export interface AttentionCard {
  key: string;
  category: AttentionCategory;
  missionNumber: number | null;
  title: string;
  explanation: string;
  /**
   * The decision to answer, from the stored decision, when the item is one.
   * `allowFreeText` adds a written answer next to the options, as the mission
   * page's form does (set by propose_answer_decision).
   */
  decision: { id: string; kind?: DecisionKind; options: DecisionOption[]; allowFreeText?: boolean } | null;
  /** The pull request to merge, when the item is the merge queue's head. */
  merge: AttentionItem["merge"] | null;
  /** "mobile" when the item can be acted on where it is shown; "desktop_only" when only its desktop page can (itemMobileActions). */
  kind: "mobile" | "desktop_only";
  /** The item's desktop page. */
  href: string;
}

export type AttentionCardResult = { found: true; card: AttentionCard } | { found: false };

/** What an item answered or handled since its list was loaded says, wherever it is opened (/m/[item]). */
export const ITEM_NO_LONGER_WAITING = "This item is no longer waiting for you.";

/** The card of an attention item, as show_attention_item and Veqi's opening message show it. */
export function attentionCardOf(item: AttentionItem): AttentionCard {
  return {
    key: item.key,
    category: item.category,
    missionNumber: item.mission?.number ?? null,
    title: item.title,
    explanation: item.explanation,
    decision: item.decision ? { id: item.decision.id, ...(item.decision.kind ? { kind: item.decision.kind } : {}), options: item.decision.options } : null,
    merge: item.merge ?? null,
    kind: itemMobileActions(item).desktopOnly ? "desktop_only" : "mobile",
    href: item.href,
  };
}

/** Where a card is shown: the web's buttons (AttentionActions), or a Telegram message with its inline keyboard. */
export type AttentionSurface = "web" | "telegram";

/**
 * The card of the project's item `key`, recomputed now; not found when the
 * project has no such item. On the `telegram` surface it comes with its
 * Telegram message (`telegramAttentionMessage`): the same actions as buttons.
 */
export function buildAttentionCard(view: AttentionSource, key: string, now: ISODateTime): AttentionCardResult;
export function buildAttentionCard(view: AttentionSource, key: string, now: ISODateTime, surface: "telegram"): { found: true; card: AttentionCard; telegram: TelegramAttentionMessage } | { found: false };
export function buildAttentionCard(view: AttentionSource, key: string, now: ISODateTime, surface: AttentionSurface = "web"): AttentionCardResult | { found: true; card: AttentionCard; telegram: TelegramAttentionMessage } {
  const item = projectAttentionItems(view, now).find((candidate) => candidate.key === key);
  if (!item) return { found: false };
  const card = attentionCardOf(item);
  if (surface === "telegram") return { found: true, card, telegram: telegramAttentionMessage(view.project.slug, card) };
  return { found: true, card };
}

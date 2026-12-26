import type { MergePlan } from "./domain/merge-planner";
import { mergesAutomatically, selfHealingState, type SelfHealingState } from "./autopilot";
import type { AutopilotState, Decision, DecisionKind, DecisionOption, DocumentationUpdateProposal, ISODateTime, MergePolicy, Mission } from "./domain/types";

/**
 * What waits for the human on a project (the Overview's Needs your attention,
 * Mission #16): the open decisions, the blocked missions no decision covers,
 * and the pull request next in the merge queue. Each item carries a short
 * explanation and where to read the full context; the analysis itself stays
 * on the mission.
 */

export const ATTENTION_CATEGORIES = ["product_decision", "clarification", "approval", "blocked_mission", "merge_approval", "release_decision"] as const;

export type AttentionCategory = (typeof ATTENTION_CATEGORIES)[number];

export const ATTENTION_LABEL: Record<AttentionCategory, string> = {
  product_decision: "Product decision",
  clarification: "Clarification",
  approval: "Approval",
  blocked_mission: "Blocked mission",
  merge_approval: "Merge approval",
  release_decision: "Release decision",
};

/** The category labels of the Pocket screens (/m), in English; the desktop keeps ATTENTION_LABEL. */
export const POCKET_ATTENTION_LABEL: Record<AttentionCategory, string> = {
  product_decision: "Product decision",
  clarification: "Clarification",
  approval: "Approval",
  blocked_mission: "Blocked mission",
  merge_approval: "Merge approval",
  release_decision: "Release decision",
};

const DECISION_CATEGORY:Record<DecisionKind, AttentionCategory> = {
  split: "product_decision",
  duplicate: "product_decision",
  clarification: "clarification",
  architecture: "approval",
  correction_limit: "approval",
  agent_failure: "blocked_mission",
  stalled_development: "blocked_mission",
  pull_request_closed: "blocked_mission",
  release_approval: "release_decision",
  knowledge_update: "product_decision",
  autopilot_suspended: "approval",
  base_repair: "product_decision",
  revert_refused: "approval",
  cost_limit: "approval",
  autopilot_question: "clarification",
};

export interface AttentionItem {
  key: string;
  category: AttentionCategory;
  title: string;
  /** A sentence or two; the details stay behind `href`. */
  explanation: string;
  at: ISODateTime;
  mission?: { id: string; number: number; title: string };
  /** On a decision about a mission: the QA/review correction rounds the mission went through, telling a pull request closed after many rounds from one sent back once. */
  rounds?: number;
  /** Where the full context is: the mission, the releases or the merge queue. */
  href: string;
  /** The decision to answer, when the item is one. */
  decision?: { id: string; kind?: DecisionKind; options: DecisionOption[] };
  /** On a knowledge_update decision: the proposed brief and knowledge, to show as a diff before deciding. */
  documentationUpdate?: DocumentationUpdateProposal;
  /** On the suspension of automatic merges: what self-healing does about it (repair mission, revert PR, or waiting for the human) and its per-incident counts. */
  selfHealing?: SelfHealingState;
  /** The pull request to merge, when the item is the merge queue's head. */
  merge?: { missionId: string; prNumber: number; kind: "merge" | "update_then_merge"; simulated: boolean };
}

/** What a decision item says when its decision carries no context of its own. */
export const DEFAULT_EXPLANATION: Record<AttentionCategory, string> = {
  product_decision: "Kairen needs your call on the product before this mission can go on.",
  clarification: "Kairen needs more information from you to go on with this mission.",
  approval: "Kairen needs your approval before going on.",
  blocked_mission: "This mission is blocked until you decide how to go on.",
  merge_approval: "This pull request waits for your approval to merge.",
  release_decision: "This release waits for your decision before it ships.",
};

const EXPLANATION_LENGTH = 200;

/** The first paragraph of `text`, cut to whole sentences (or words) within `max` characters. */
export function briefly(text: string | undefined, max = EXPLANATION_LENGTH): string | undefined {
  const paragraph = text?.trim().split(/\n\s*\n/)[0]?.replace(/\s+/g, " ").trim();
  if (!paragraph) return undefined;
  if (paragraph.length <= max) return paragraph;
  const head = paragraph.slice(0, max);
  const sentence = head.match(/^.*[.!?](?=\s)/)?.[0];
  if (sentence && sentence.length >= max / 3) return sentence;
  const word = head.lastIndexOf(" ");
  return `${(word > max / 2 ? head.slice(0, word) : head).replace(/[\s,;:—-]+$/, "")}…`;
}

export interface AttentionInput {
  slug: string;
  missions: readonly Mission[];
  openDecisions: readonly Decision[];
  mergePlan?: Pick<MergePlan, "steps">;
  /** On "auto", Kairen merges the queue's head itself: nothing to approve. */
  mergePolicy?: MergePolicy;
  /** The circuit breaker (`autopilot.ts`): while it holds, the head waits for the human whatever its track. */
  autopilot?: AutopilotState;
  /** When given, missions queued behind another one for `QUEUE_STALE_AFTER_HOURS` or more are reported, grouped by the mission holding them. */
  now?: ISODateTime;
  /**
   * The "auto-apply-doc-updates" flag (Mission #436), as `autoApplyDocUpdatesEnabled()`
   * reads it on the server: documentation updates are written without asking,
   * so a knowledge_update decision is never listed, nor its accept/reject
   * buttons shown. One left open from before the flag was switched on stays
   * stored, and is listed again if the flag is switched back off.
   */
  autoApplyDocUpdates?: boolean;
}

/** How long a mission may wait behind another one (a dependency or a file conflict) before the human hears of it. */
export const QUEUE_STALE_AFTER_HOURS = 24;

const QUEUED_REASONS: readonly NonNullable<Mission["waiting"]>["reason"][] = ["dependency", "conflict"];

/**
 * One item per mission holding others back for `QUEUE_STALE_AFTER_HOURS` or
 * more: what unblocks them is moving the holding mission on, so the item
 * points at it. A waiting mission's last update stands for when it started
 * waiting, the waiting itself not being dated.
 */
export function staleQueueItems(missions: readonly Mission[], now: ISODateTime, base: string): AttentionItem[] {
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  const cutoff = Date.parse(now) - QUEUE_STALE_AFTER_HOURS * 3_600_000;
  const held = new Map<string, { waiting: Mission[]; since: ISODateTime }>();
  for (const mission of missions) {
    if (!mission.waiting || !QUEUED_REASONS.includes(mission.waiting.reason) || Date.parse(mission.updatedAt) > cutoff) continue;
    for (const id of mission.waiting.relatedMissionIds) {
      if (!byId.has(id)) continue;
      const entry = held.get(id) ?? { waiting: [], since: mission.updatedAt };
      entry.waiting.push(mission);
      if (mission.updatedAt < entry.since) entry.since = mission.updatedAt;
      held.set(id, entry);
    }
  }
  return [...held.entries()]
    .sort(([, a], [, b]) => a.since.localeCompare(b.since))
    .map(([id, { waiting, since }]): AttentionItem => {
      const holder = byId.get(id)!;
      const numbers = waiting.sort((a, b) => a.number - b.number).map((mission) => `#${mission.number}`);
      const hours = Math.floor((Date.parse(now) - Date.parse(since)) / 3_600_000);
      return {
        key: `queue:${holder.id}`,
        category: "blocked_mission",
        title: `Mission #${holder.number} holds back ${numbers.join(", ")}`,
        explanation: `${numbers.length === 1 ? `${numbers[0]} has` : `${numbers.join(", ")} have`} waited ${hours} hours for it (a dependency or files it changes). Moving #${holder.number} on — merging, accepting or cancelling it — unblocks ${numbers.length === 1 ? "it" : "them"}.`,
        at: since,
        mission: { id: holder.id, number: holder.number, title: holder.title },
        href: `${base}/missions/${holder.number}`,
      };
    });
}

/** Everything on the project that waits for a human decision, oldest decision first, then blocked missions, then missions holding others back too long, then the merge. */
export function attentionItems({ slug, missions, openDecisions, mergePlan, mergePolicy = "manual", autopilot, now, autoApplyDocUpdates = false }: AttentionInput): AttentionItem[] {
  const base = `/projects/${slug}`;
  const byId = new Map(missions.map((mission) => [mission.id, mission]));
  const reference = (mission: Mission | undefined) => (mission ? { id: mission.id, number: mission.number, title: mission.title } : undefined);

  const decisions = openDecisions
    .filter((decision) => decision.status === "open" && !(autoApplyDocUpdates && decision.kind === "knowledge_update"))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map((decision): AttentionItem => {
      const suspended = decision.kind === "autopilot_suspended" && autopilot?.suspended?.decisionId === decision.id ? autopilot.suspended : undefined;
      const blocking = !decision.missionId && suspended?.missionId && suspended.missionNumber ? { id: suspended.missionId, number: suspended.missionNumber, title: byId.get(suspended.missionId)?.title ?? `Mission #${suspended.missionNumber}` } : undefined;
      const mission = decision.missionId ? byId.get(decision.missionId) : undefined;
      const category = DECISION_CATEGORY[decision.kind] ?? "approval";
      return {
        key: `decision:${decision.id}`,
        category,
        title: decision.question,
        explanation: briefly(decision.context) ?? DEFAULT_EXPLANATION[category],
        at: decision.createdAt,
        mission: reference(mission) ?? blocking,
        ...(mission ? { rounds: mission.corrections } : {}),
        href: mission || blocking ? `${base}/missions/${(mission ?? blocking)!.number}` : decision.releaseId || decision.kind === "release_approval" ? `${base}/releases` : base,
        decision: { id: decision.id, kind: decision.kind, options: decision.options },
        ...(suspended ? { selfHealing: selfHealingState(suspended) } : {}),
        ...(decision.kind === "knowledge_update" && decision.documentationUpdate ? { documentationUpdate: decision.documentationUpdate } : {}),
      };
    });

  const decided = new Set(decisions.map((item) => item.mission?.id).filter(Boolean));
  const blocked = missions
    .filter((mission) => mission.status === "blocked" && !decided.has(mission.id))
    .sort((a, b) => (a.blocker?.since ?? a.updatedAt).localeCompare(b.blocker?.since ?? b.updatedAt))
    .map(
      (mission): AttentionItem => ({
        key: `blocked:${mission.id}`,
        category: "blocked_mission",
        title: mission.title,
        explanation: briefly(mission.blocker?.message) ?? "This mission is blocked.",
        at: mission.blocker?.since ?? mission.updatedAt,
        mission: reference(mission),
        href: `${base}/missions/${mission.number}`,
      }),
    );

  const first = mergePlan?.steps.find((step) => step.position === 1);
  // Only a head Kairen will not merge on its own waits for the human: not an Autopilot mission, nor any under the "auto" policy.
  const head = first && !mergesAutomatically({ settings: { mergePolicy }, autopilot }, byId.get(first.missionId) ?? {}) ? first : undefined;
  const headMission = head ? byId.get(head.missionId) : undefined;
  const queued = (mergePlan?.steps.length ?? 0) - 1;
  const merge: AttentionItem[] = head
    ? [
        {
          key: `merge:${head.missionId}`,
          category: "merge_approval",
          title: `Merge PR #${head.prNumber}: ${head.title}`,
          explanation: [
            head.kind === "merge" ? "Validated and next in the merge queue." : "Next in the merge queue; its branch needs updating first.",
            queued > 0 ? `${queued} more pull request${queued === 1 ? "" : "s"} wait${queued === 1 ? "s" : ""} behind it.` : undefined,
          ]
            .filter(Boolean)
            .join(" "),
          at: headMission?.updatedAt ?? new Date(0).toISOString(),
          mission: reference(headMission) ?? { id: head.missionId, number: head.missionNumber, title: head.title },
          href: `${base}/merge-queue`,
          merge: { missionId: head.missionId, prNumber: head.prNumber, kind: head.kind === "merge" ? "merge" : "update_then_merge", simulated: head.simulated },
        },
      ]
    : [];

  const held = now ? staleQueueItems(missions, now, base) : [];

  return [...decisions, ...blocked, ...held, ...merge];
}

/**
 * The /m path of an item on the mobile shell. The key carries the decision or
 * mission id, so it is unique per item and the same after a reload.
 */
export function mobileItemPath(item: Pick<AttentionItem, "key">): string {
  return `/m/${encodeURIComponent(item.key)}`;
}

/** What the mobile item screen offers for an item, one thumb at a time. */
export interface MobileActions {
  /** Decision options, as large buttons answering the decision. */
  options: DecisionOption[];
  /** A dictated free-text answer (clarification). */
  freeText: boolean;
  /** The ways to unblock a stalled developer. */
  unblock: Array<"hand_over" | "open_pull_request">;
  /** Merge (or update) the merge queue's head. */
  merge: boolean;
  /** Nothing to press here: only a "View on desktop" link to `item.href`. */
  desktopOnly: boolean;
}

/** Decisions answered in writing right from the item, next to their options: the pre-launch question takes an answer or a cancel. */
export const INLINE_ANSWER_KINDS: readonly DecisionKind[] = ["autopilot_question"];

/** Whether the item's decision takes a written answer next to its options wherever it is listed. */
export function answersInWriting(decision: AttentionItem["decision"]): boolean {
  return Boolean(decision?.kind && INLINE_ANSWER_KINDS.includes(decision.kind));
}

/** Decisions whose answer needs the full context (a diff, an architecture choice): desktop only. */
const DESKTOP_ONLY_KINDS: readonly DecisionKind[] = ["knowledge_update", "architecture"];

/** The actions the /m item screen resolves for `item`; pure, so each kind is testable. */
export function itemMobileActions(item: Pick<AttentionItem, "decision" | "merge">): MobileActions {
  const none: MobileActions = { options: [], freeText: false, unblock: [], merge: false, desktopOnly: true };
  if (item.merge) return { ...none, merge: true, desktopOnly: false };
  const decision = item.decision;
  if (!decision || (decision.kind && DESKTOP_ONLY_KINDS.includes(decision.kind))) return none;
  const freeText = decision.kind === "clarification" || answersInWriting(decision);
  const unblock: MobileActions["unblock"] = decision.kind === "stalled_development" ? ["hand_over", "open_pull_request"] : [];
  if (decision.options.length === 0 && !freeText && unblock.length === 0) return none;
  return { options: decision.options, freeText, unblock, merge: false, desktopOnly: false };
}

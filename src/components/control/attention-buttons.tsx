import Link from "next/link";
import { answersInWriting, type AttentionItem } from "@/lib/control-plane/attention";
import type { ActionState } from "./action-state";
import { ActionButton, DecisionForm } from "./forms";
import { buttonClass } from "./ui";

/** The Server Actions an attention item's buttons call; given as props, so a client tree (Veqi's thread) can hold them. */
export interface AttentionActionHandlers {
  answerDecision: (decisionId: string, state: ActionState, form: FormData) => Promise<ActionState>;
  executeMerge: (slug: string, missionId: string) => Promise<ActionState>;
  /** What the '+ New mission' composer calls (submitRequestAction): a write card's create_mission confirm. */
  submitRequest?: (slug: string, state: ActionState, form: FormData) => Promise<ActionState>;
  /** What the Exploration button calls (startExplorationAction): a write card's create_exploration confirm. */
  startExploration?: (slug: string, state: ActionState, form: FormData) => Promise<ActionState>;
  /** What the Releases page's Publish button calls (approveReleaseAction): a write card's approve_release confirm. */
  approveRelease?: (slug: string, releaseId: string) => Promise<ActionState>;
  /** What confirming Veqi's delete_mission card calls (confirmDeleteMissionAction): deletes the mission for good. */
  deleteMission?: (slug: string, number: number) => Promise<ActionState>;
  /** What confirming Veqi's delete_exploration card calls (confirmDeleteExplorationAction): deletes the exploration for good. */
  deleteExploration?: (slug: string, number: number) => Promise<ActionState>;
  /** What accepting Veqi's instructions card calls (acceptVeqiInstructionsAction): saves them on Veqi's profile, unless it changed since `basedOn`. */
  acceptVeqiInstructions?: (instructions: string, basedOn: string) => Promise<ActionState>;
}

/** What the buttons read of an item: an attention card carries these too. */
export type AttentionButtonsItem = Pick<AttentionItem, "decision" | "merge" | "href"> & { mission?: unknown };

/**
 * The direct actions of a Needs your attention item: a decision's options, the
 * merge of the queue's head, or opening the mission where the answer needs
 * more than a button. `AttentionActions` binds them to the app's Server Actions.
 */
export function AttentionButtons({
  item,
  slug,
  actions,
  allowFreeText = false,
  large = false,
  returnTo,
}: {
  item: AttentionButtonsItem;
  slug: string;
  actions: AttentionActionHandlers;
  /** Add a written (or dictated) answer next to the options. */
  allowFreeText?: boolean;
  /** Thumb-sized buttons (the mobile shell). */
  large?: boolean;
  /** After a success, go to this path with the confirmation. */
  returnTo?: string;
}) {
  if (item.decision && (item.decision.options.length > 0 || allowFreeText)) {
    const writes = allowFreeText || answersInWriting(item.decision);
    return <DecisionForm action={actions.answerDecision.bind(null, item.decision.id)} options={item.decision.options} allowFreeText={writes} large={large} returnTo={returnTo} />;
  }
  if (item.merge) {
    const merges = item.merge.kind === "merge";
    return (
      <div className={large ? "flex flex-col gap-2" : "flex flex-wrap gap-2"}>
        <ActionButton
          action={actions.executeMerge.bind(null, slug, item.merge.missionId)}
          label={merges ? "Merge" : "Update branch"}
          pendingLabel={merges ? "Merging…" : "Updating…"}
          variant="primary"
          size={large ? "lg" : "sm"}
          returnTo={returnTo}
          confirm={merges && !item.merge.simulated ? `Merge PR #${item.merge.prNumber} into the main branch?` : undefined}
        />
        {large ? null : (
          <Link href={item.href} className={buttonClass("secondary", "sm")}>
            Open merge queue
          </Link>
        )}
      </div>
    );
  }
  return (
    <Link href={item.href} className={buttonClass("primary", large ? "lg" : "sm")}>
      {item.decision ? "Answer" : item.mission ? "Open mission" : "Open"}
    </Link>
  );
}

import Link from "next/link";
import { acceptVeqiInstructionsAction, answerDecisionAction, approveReleaseAction, confirmDeleteExplorationAction, confirmDeleteMissionAction, executeMergeAction, startExplorationAction, submitRequestAction, unblockDevelopmentAction } from "@/app/(app)/actions";
import { itemMobileActions, type AttentionItem } from "@/lib/control-plane/attention";
import { AttentionButtons, type AttentionActionHandlers } from "./attention-buttons";
import { ActionButton } from "./forms";
import { buttonClass } from "./ui";

/**
 * The Server Actions the mission and merge queue screens already use, and
 * those Veqi's write cards confirm with: the '+ New mission' composer's and the
 * Exploration button's, so a card's click validates and creates as they do.
 * A propose_answer_decision card answers through answerDecisionAction, as the
 * mission page's decision buttons do, open-decision recheck included.
 */
export const ATTENTION_SERVER_ACTIONS: AttentionActionHandlers = {
  answerDecision: answerDecisionAction,
  executeMerge: executeMergeAction,
  submitRequest: submitRequestAction,
  startExploration: startExplorationAction,
  approveRelease: approveReleaseAction,
  deleteMission: confirmDeleteMissionAction,
  deleteExploration: confirmDeleteExplorationAction,
  acceptVeqiInstructions: acceptVeqiInstructionsAction,
};

/**
 * The direct actions of a Needs your attention item, wired to the actions the
 * mission and merge queue screens already use: a decision's options, the
 * merge of the queue's head, or opening the mission where the answer needs
 * more than a button.
 */
export function AttentionActions(props: { item: AttentionItem; slug: string; allowFreeText?: boolean; large?: boolean; returnTo?: string }) {
  return <AttentionButtons {...props} actions={ATTENTION_SERVER_ACTIONS} />;
}

/**
 * The actions of the /m item screen, as `itemMobileActions` resolves them:
 * large buttons for the decision options, a dictated answer for a
 * clarification, the unblock choices of a stalled developer, the merge of the
 * queue's head, and only a "View on desktop" link when the item needs the
 * desktop. `seen` is the hand-over the screen shows (see `unblockDevelopmentAction`).
 */
export function MobileItemActions({ item, slug, returnTo, seen }: { item: AttentionItem; slug: string; returnTo: string; seen?: string }) {
  const actions = itemMobileActions(item);
  if (actions.desktopOnly) {
    return (
      <Link href={item.href} className={buttonClass("secondary", "lg")}>
        View on desktop
      </Link>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {actions.options.length > 0 || actions.freeText ? <AttentionActions item={item} slug={slug} allowFreeText={actions.freeText} large returnTo={returnTo} /> : null}
      {item.merge ? <AttentionActions item={item} slug={slug} large returnTo={returnTo} /> : null}
      {item.mission
        ? actions.unblock.map((choice) => (
            <ActionButton
              key={choice}
              action={unblockDevelopmentAction.bind(null, slug, item.mission!.number, choice, choice === "hand_over" ? seen : undefined)}
              label={choice === "hand_over" ? "Hand over" : "Open pull request"}
              pendingLabel="Sending…"
              size="lg"
              returnTo={returnTo}
            />
          ))
        : null}
    </div>
  );
}

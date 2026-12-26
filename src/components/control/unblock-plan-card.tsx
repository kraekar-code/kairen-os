import Link from "next/link";
import type { ActionState } from "./action-state";
import { ActionButton } from "./forms";
import { cx } from "./ui";
import { hasApplyButton, type UnblockAction, type UnblockConfidence, type UnblockPlanView } from "@/lib/control-plane/unblock-plan";

const ACTION_LABEL: Record<UnblockAction, string> = {
  another_round: "Give the developer one more round",
  refresh_base: "Update the base branch and restart",
  retry_agent: "Restart the agent",
  follow_up_mission: "Open a follow-up mission",
  merge_as_is: "Merge as is (by you, on GitHub)",
  cancel: "Cancel the mission",
  needs_human: "For you to decide",
};

const CONFIDENCE: Record<UnblockConfidence, { label: string; className: string }> = {
  high: { label: "High confidence", className: "bg-success-soft text-success-strong" },
  medium: { label: "Medium confidence", className: "bg-warning-soft text-warning-strong" },
  low: { label: "Low confidence", className: "bg-danger-soft text-danger-strong" },
};

/** Asked before follow_up_mission drafts the mission: nothing is created until the owner reviews the draft and creates it. */
export const FOLLOW_UP_CONFIRM = "Draft the follow-up mission? You will review it in the diagnosis, and nothing is created until you click \"Create the mission\".";

/**
 * The "Unblock plan" card of a diagnosis: the cause, the evidence, the
 * confidence and the proposed action, with "Apply" while the plan still
 * applies. A stale plan shows why in place of the button; merge_as_is and
 * needs_human never have one. follow_up_mission has no "Apply": its
 * button (`draft`, confirmed) drafts the mission in the diagnosis, and the
 * owner creates it from that draft (`view.drafted` once it waits there). `summary`
 * is the mission page's short form, under the DecisionCard, with a link to
 * the diagnosis.
 */
export function UnblockPlanCard({
  view,
  apply,
  draft,
  summary = false,
  explorationHref,
}: {
  view: UnblockPlanView;
  apply?: () => Promise<ActionState | void>;
  draft?: () => Promise<ActionState | void>;
  summary?: boolean;
  explorationHref?: string;
}) {
  const { plan, stale, drafted = false } = view;
  const confidence = CONFIDENCE[plan.confidence];
  const followUp = plan.action === "follow_up_mission";
  const button = !stale && hasApplyButton(plan) && (followUp ? (draft && !drafted ? draft : undefined) : apply);
  return (
    <section aria-label="Unblock plan" className="mt-3 rounded-[var(--radius)] border border-surface-border bg-surface-alt/60 px-4 py-3 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-foreground">Unblock plan</h3>
        <span className={cx("rounded-full px-1.5 py-px text-[11px] font-medium", confidence.className)}>{confidence.label}</span>
      </div>
      <p className="mt-2 text-[13px] leading-6 text-foreground">
        <span className="font-medium">Cause: </span>
        {plan.rootCause}
      </p>
      {summary ? null : (
        <div className="mt-2">
          <p className="font-medium text-foreground">Evidence</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {plan.evidence.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-2 text-foreground">
        <span className="font-medium">Action: </span>
        {ACTION_LABEL[plan.action]}
      </p>
      {plan.action === "needs_human" ? (
        <div className="mt-1">
          <p className="font-medium text-foreground">Questions to settle</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {(plan.questions ?? []).map((question, index) => (
              <li key={index}>{question}</li>
            ))}
          </ul>
        </div>
      ) : (
        <>
          {summary ? null : <p className="mt-1">{plan.rationale}</p>}
          {plan.instructions && !summary ? (
            <div className="mt-2">
              <p className="font-medium text-foreground">{plan.action === "another_round" ? "Instructions sent to the developer" : "What the follow-up mission must do"}</p>
              <p className="mt-1 whitespace-pre-wrap rounded bg-surface px-3 py-2 text-foreground">{plan.instructions}</p>
            </div>
          ) : null}
          {plan.action === "merge_as_is" ? (
            <p className="mt-2">
              Kairen never merges: the decision is yours.{view.mergeNote ? ` ${view.mergeNote}` : ""}
            </p>
          ) : null}
          {followUp && !stale ? (
            <p className="mt-2">
              {drafted
                ? "The follow-up mission's draft is waiting in the diagnosis: review it, then create the mission with \"Create the mission\"."
                : summary
                  ? "The follow-up mission is being prepared in the diagnosis: you will review its draft before creating it."
                  : "Kairen drafts the mission first; you review it and create it yourself."}
            </p>
          ) : null}
        </>
      )}
      {stale ? (
        <p role="status" className="mt-2 text-warning-strong">
          {stale}
        </p>
      ) : null}
      {button || (summary && explorationHref) ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {button ? (
            <ActionButton
              action={button}
              label={followUp ? "Prepare the follow-up mission" : "Apply"}
              pendingLabel={followUp ? "Drafting…" : "Applying…"}
              variant="primary"
              size="sm"
              className="pointer-coarse:[&>button]:min-h-11"
              confirm={plan.action === "cancel" ? "Cancel the mission?" : followUp ? FOLLOW_UP_CONFIRM : undefined}
            />
          ) : null}
          {summary && explorationHref ? (
            <Link href={explorationHref} className="font-medium text-accent-strong hover:underline">
              View the diagnosis →
            </Link>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

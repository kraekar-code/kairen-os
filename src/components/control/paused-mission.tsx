import type { Mission } from "@/lib/control-plane/domain/types";
import type { ActionState } from "./action-state";
import { ActionButton, DescriptionEditForm } from "./forms";
import { cx, relativeTime } from "./ui";

/**
 * A paused mission's description, editable, with Resume: the Product Owner
 * reviews the text before any agent works again. Its last rejection or
 * question shows beside the description. The acceptance criteria and the
 * out-of-scope list are not part of it: they stay read-only.
 */
export function PausedMissionPanel({
  mission,
  saveAction,
  resumeAction,
  maxLength,
  running,
  now,
}: {
  mission: Mission & { pause: NonNullable<Mission["pause"]> };
  saveAction: (state: ActionState, form: FormData) => Promise<ActionState>;
  resumeAction: () => Promise<ActionState>;
  maxLength: number;
  /** An agent's run is still going: Resume waits for it to end. */
  running: boolean;
  now: number;
}) {
  const { pause } = mission;
  const review = pause.review;
  return (
    <section aria-label="Paused mission" className="rounded-xl border border-warning/30 bg-warning-soft/60 p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-medium text-warning-strong">
        <span className="uppercase tracking-wide">Paused</span>
        <span className="text-warning-strong/70">{relativeTime(pause.since, now)}</span>
      </div>
      <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
        {running ? "The run in progress ends on its own; no new agent work starts. " : "No agent works on this mission. "}
        Edit its description, then resume: the Product Owner reviews it before any work continues.
      </p>
      <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]">
        <DescriptionEditForm action={saveAction} description={pause.description} maxLength={maxLength} />
        {review ? (
          <div role="note" className={cx("rounded-lg border p-3 text-[13px] leading-5", review.outcome === "rejected" ? "border-danger-border bg-danger-soft text-danger-strong" : "border-surface-border bg-surface text-foreground")}>
            <p className="text-[11px] font-semibold uppercase tracking-wide">{review.outcome === "rejected" ? "Rejected by the Product Owner" : "The Product Owner asks"}</p>
            <p className="mt-1 whitespace-pre-line">{review.reason}</p>
            {review.outcome === "clarification" && pause.decisionId ? <p className="mt-1 text-muted-foreground">Answer it in Needs your attention: the description is then reviewed again.</p> : null}
          </div>
        ) : null}
      </div>
      <div className="mt-3">
        <ActionButton action={resumeAction} label="Resume" pendingLabel="The Product Owner is reviewing…" variant="primary" size="sm" disabled={running || Boolean(pause.decisionId)} />
      </div>
    </section>
  );
}

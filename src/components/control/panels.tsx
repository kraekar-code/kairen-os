import Link from "next/link";
import { answerDecisionAction, executeMergeAction } from "@/app/(app)/actions";
import type { SplitRelation } from "@/lib/control-plane/control-center";
import type { MergePlan } from "@/lib/control-plane/domain/merge-planner";
import type { TimelineStep } from "@/lib/control-plane/domain/mission-machine";
import { runSummaryText } from "@/lib/control-plane/domain/run-diagnostics";
import type { Activity, AgentRun, Decision, DecisionKind, Mission, TokenUsage } from "@/lib/control-plane/domain/types";
import type { StepDetail } from "@/lib/control-plane/views";
import { SplitBadge, SplitParentLink } from "./control-center";
import { ActionButton, DecisionForm } from "./forms";
import { TimelineTrack } from "./mission-timeline";
import { usageLine } from "./usage";
import { ACTOR_LABEL, cx, duration, EmptyState, ExternalLink, PriorityTag, relativeTime, StatusBadge, ToneDot, TypeTag, WorkingDot } from "./ui";

/** What kind of attention a decision asks for, as the human reads it. */
const DECISION_KIND: Record<DecisionKind, { label: string; icon: string }> = {
  clarification: { label: "Product decision", icon: "?" },
  duplicate: { label: "Product decision", icon: "?" },
  split: { label: "Product decision", icon: "?" },
  architecture: { label: "Major concern", icon: "!" },
  correction_limit: { label: "Correction limit", icon: "!" },
  agent_failure: { label: "Blocked agent", icon: "!" },
  stalled_development: { label: "Blocked agent", icon: "!" },
  pull_request_closed: { label: "Pull request closed", icon: "!" },
  release_approval: { label: "Release approval", icon: "↑" },
  knowledge_update: { label: "Documentation update", icon: "?" },
  autopilot_suspended: { label: "Autopilot paused", icon: "!" },
  base_repair: { label: "Base branch repair", icon: "?" },
  revert_refused: { label: "Revert needed", icon: "!" },
  cost_limit: { label: "Cost ceiling", icon: "$" },
  autopilot_question: { label: "Before Autopilot starts", icon: "?" },
};

export function DecisionCard({ decision, context, now }: { decision: Decision; context?: { label: string; href: string }; now: number }) {
  const kind = DECISION_KIND[decision.kind] ?? { label: "Needs your decision", icon: "!" };
  return (
    <div className="rounded-xl border border-warning/30 bg-warning-soft/60 p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-medium text-warning-strong">
        <span className="inline-flex items-center gap-1.5 uppercase tracking-wide">
          <span className="flex h-4 w-4 items-center justify-center rounded-full bg-warning text-[10px] font-bold text-navy" aria-hidden="true">
            {kind.icon}
          </span>
          {kind.label}
        </span>
        {context ? (
          <Link href={context.href} className="hover:underline">
            {context.label}
          </Link>
        ) : null}
        <span className="text-warning-strong/70">{relativeTime(decision.createdAt, now)}</span>
      </div>
      <p className="mt-1.5 whitespace-pre-line text-sm font-semibold text-foreground">{decision.question}</p>
      {decision.context ? <p className="mt-1 whitespace-pre-line text-[13px] leading-5 text-muted-foreground">{decision.context}</p> : null}
      <DecisionForm action={answerDecisionAction.bind(null, decision.id)} options={decision.options} allowFreeText={decision.allowFreeText} />
    </div>
  );
}

export function MissionRow({ mission, slug, now, showStatus = true, usage, split }: { mission: Mission; slug: string; now: number; showStatus?: boolean; usage?: TokenUsage; split?: SplitRelation }) {
  const note = mission.blocker?.message ?? mission.waiting?.message;
  const working = Boolean(mission.activeRun);
  const parent = split?.parent;
  return (
    // The parent link is laid over the row's bottom padding, beside the row's link rather than inside it, so it opens the parent only.
    <li className={parent ? "relative" : undefined}>
      <Link href={`/projects/${slug}/missions/${mission.number}`} className={cx("flex items-start gap-3 px-5 py-3 transition-colors hover:bg-surface-alt/60", parent && "pb-8")}>
        <span className="w-10 shrink-0 pt-px font-mono text-xs text-muted-foreground">#{mission.number}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {working ? <WorkingDot /> : null}
            <p className={cx("min-w-0 truncate text-sm font-medium text-foreground", mission.status === "cancelled" && "text-muted line-through")}>{mission.title}</p>
            <PriorityTag priority={mission.priority} />
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground">
            <TypeTag type={mission.type} />
            {mission.pullRequest ? <span>PR #{mission.pullRequest.number}{mission.pullRequest.simulated ? " (simulated)" : ""}</span> : null}
            {note ? <span className={mission.status === "blocked" ? "text-danger-strong" : "text-warning-strong"}>{note}</span> : null}
            <span>{relativeTime(mission.updatedAt, now)}</span>
            {usage ? <span className="tabular-nums" title="What its agents spent">{usageLine(usage)}</span> : null}
            {split?.children.length ? <SplitBadge count={split.children.length} /> : null}
          </div>
        </div>
        {showStatus ? <StatusBadge status={mission.status} /> : null}
      </Link>
      {parent ? (
        <p className="absolute bottom-3 left-[4.5rem] right-5 flex">
          <SplitParentLink parent={parent} slug={slug} />
        </p>
      ) : null}
    </li>
  );
}

/** What a timeline step produced — the request, the specification, a verdict — shown first when the step is opened. */
export interface StepOutcome {
  label: string;
  /** A few words for the closed step, e.g. "8 acceptance criteria". */
  hint?: string;
  content: React.ReactNode;
}

function StepRuns({ runs, agentLabel, now }: { runs: AgentRun[]; agentLabel: (agentId: string) => string; now: number }) {
  return (
    <ul className="space-y-1.5">
      {runs.map((run) => (
        <li key={run.id} className="rounded-lg border border-surface-border px-3 py-2 text-xs">
          <p className="flex flex-wrap items-center justify-between gap-x-2">
            <span className="font-semibold text-foreground">
              {ACTOR_LABEL[run.role]} · {agentLabel(run.agentId)}
              {run.model ? <span className="font-normal text-muted-foreground"> ({run.model})</span> : null}
            </span>
            <span className={cx(run.status === "failed" ? "text-danger-strong" : run.status === "running" || run.status === "dispatched" ? "text-accent-strong" : "text-muted-foreground")}>
              {run.status === "dispatched" ? "handed over to GitHub" : run.status} · {duration(run.startedAt, run.finishedAt, now)}
            </span>
          </p>
          <p className="mt-0.5 text-muted-foreground">
            {run.activity}
            {run.usage ? <span className="tabular-nums"> · {usageLine(run.usage)}</span> : null}
          </p>
          {runSummaryText(run.summary) || run.error ? <p className={cx("mt-0.5 whitespace-pre-line leading-5", run.error ? "text-danger-strong" : "text-foreground")}>{run.error ?? runSummaryText(run.summary)}</p> : null}
          {run.externalUrl ? (
            <p className="mt-0.5">
              <ExternalLink href={run.externalUrl}>See the hand-over on GitHub ↗</ExternalLink>
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function StepActivity({ activity, now }: { activity: Activity[]; now: number }) {
  return (
    <ol className="space-y-1">
      {activity.map((entry) => (
        <li key={entry.id} className="flex gap-2 text-xs leading-5">
          <ToneDot tone={entry.tone} />
          <p className="min-w-0 flex-1 text-foreground">
            <span className="font-semibold">{ACTOR_LABEL[entry.actor]}</span>
            <span className="text-muted-foreground"> · </span>
            {entry.message}
          </p>
          <time dateTime={entry.at} title={new Date(entry.at).toLocaleString("en")} className="shrink-0 text-[11px] text-muted-foreground">
            {relativeTime(entry.at, now)}
          </time>
        </li>
      ))}
    </ol>
  );
}

function StepHistory({ runs, activity, agentLabel, now }: { runs: AgentRun[]; activity: Activity[]; agentLabel: (agentId: string) => string; now: number }) {
  return (
    <>
      {runs.length ? <StepRuns runs={runs} agentLabel={agentLabel} now={now} /> : null}
      {activity.length ? <StepActivity activity={activity} now={now} /> : null}
    </>
  );
}

/**
 * The mission's path from request to release, as six stages each carried by
 * a role (`TimelineTrack`). Opening a stage shows, for each of its steps:
 * for the step in progress, what is happening right now (`extras`, by step
 * id); what the step produced (`outcomes`: the request, the specification,
 * a verdict…); then what the agents did there, a click away. The stage in
 * progress starts open; the others open on a click.
 */
export function Timeline({
  steps,
  now,
  currentDetail,
  details = {},
  extras = {},
  outcomes = {},
  agentLabel = (agentId) => agentId,
}: {
  steps: TimelineStep[];
  now: number;
  currentDetail?: string;
  details?: Record<string, StepDetail>;
  extras?: Record<string, React.ReactNode>;
  outcomes?: Record<string, StepOutcome>;
  agentLabel?: (agentId: string) => string;
}) {
  const panels: Record<string, React.ReactNode> = {};
  const notes: Record<string, string> = {};
  for (const step of steps) {
    const detail = details[step.id];
    const extra = extras[step.id];
    const outcome = outcomes[step.id];
    const count = (detail?.activity.length ?? 0) + (detail?.runs.length ?? 0);
    const note = [outcome?.hint, count ? `${count} event${count === 1 ? "" : "s"}` : undefined].filter(Boolean).join(" · ");
    if (note) notes[step.id] = note;
    if (!extra && !outcome && count === 0) continue;
    const live = step.state === "current" || step.state === "blocked";
    // An agent running there right now is news, not history.
    const running = detail?.runs.filter((run) => run.status === "running") ?? [];
    const past = count - running.length;
    panels[step.id] = (
      <>
        {extra}
        {outcome ? (
          <section className="rounded-lg border border-surface-border bg-surface px-3 py-2.5">
            <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{outcome.label}</h4>
            <div className="mt-1.5">{outcome.content}</div>
          </section>
        ) : null}
        {live && running.length ? <StepRuns runs={running} agentLabel={agentLabel} now={now} /> : null}
        {live ? (
          past > 0 ? (
            // The step in progress leads with what is happening now: its history is there on demand.
            <details>
              <summary className="cursor-pointer text-xs font-medium text-accent-strong">
                History of this step · {past} event{past === 1 ? "" : "s"}
              </summary>
              <div className="mt-2 space-y-3">
                <StepHistory runs={detail!.runs.filter((run) => run.status !== "running")} activity={detail!.activity} agentLabel={agentLabel} now={now} />
              </div>
            </details>
          ) : null
        ) : detail && count > 0 ? (
          <details>
            <summary className="cursor-pointer text-xs font-medium text-accent-strong">
              What happened here · {count} event{count === 1 ? "" : "s"}
            </summary>
            <div className="mt-2 space-y-3">
              <StepHistory runs={detail.runs} activity={detail.activity} agentLabel={agentLabel} now={now} />
            </div>
          </details>
        ) : null}
      </>
    );
  }
  return <TimelineTrack steps={steps} now={now} currentDetail={currentDetail} panels={panels} notes={notes} />;
}

const HOLD_LABEL: Record<MergePlan["held"][number]["reason"], string> = {
  draft: "Draft",
  checks_failing: "CI failing",
  conflict: "Conflict",
  checks_pending: "CI running",
  dependency: "Waiting on dependency",
  cycle: "Dependency cycle",
  marathon: "Waiting on marathon",
};

export function MergePlanList({ plan, slug, interactive, limit, baseBranch = "main" }: { plan: MergePlan; slug: string; interactive: boolean; limit?: number; baseBranch?: string }) {
  const steps = limit ? plan.steps.slice(0, limit) : plan.steps;
  if (plan.steps.length === 0 && plan.held.length === 0) return <EmptyState title="Nothing is waiting to merge">Validated pull requests line up here in a safe order.</EmptyState>;
  return (
    <div>
      {steps.length > 0 ? (
        <ol className="divide-y divide-surface-border">
          {steps.map((step) => (
            <li key={step.missionId} className="flex items-start gap-3 px-5 py-3.5">
              <span className={cx("flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold", step.position === 1 ? "bg-violet-600 text-white" : "bg-info-soft text-info-strong")}>{step.position}</span>
              <div className="min-w-0 flex-1">
                <p className="text-sm text-foreground">
                  {step.simulated || !step.prUrl ? <span className="font-semibold">PR #{step.prNumber}</span> : <ExternalLink href={step.prUrl}>PR #{step.prNumber}</ExternalLink>}
                  <span className="text-muted-foreground"> — </span>
                  <Link href={`/projects/${slug}/missions/${step.missionNumber}`} className="hover:underline">
                    {step.title}
                  </Link>
                  <span className="ml-2 text-[11px] text-muted-foreground">Mission #{step.missionNumber}</span>
                </p>
                <p className="mt-0.5 text-[11px] font-semibold uppercase tracking-wide text-info-strong">{step.kind === "merge" ? "Merge" : `Update from ${baseBranch}, revalidate, then merge`}</p>
                {step.rationale ? <p className="mt-1 text-xs leading-5 text-foreground">Coordinator: {step.rationale}</p> : null}
                <ul className="mt-1 space-y-0.5">
                  {step.reasons.map((reason) => (
                    <li key={reason} className="text-xs leading-5 text-muted-foreground">
                      {reason}
                    </li>
                  ))}
                </ul>
              </div>
              {interactive && step.position === 1 ? (
                <ActionButton
                  action={executeMergeAction.bind(null, slug, step.missionId)}
                  label={step.kind === "merge" ? "Merge" : "Update branch"}
                  pendingLabel={step.kind === "merge" ? "Merging…" : "Updating…"}
                  variant="primary"
                  size="sm"
                  confirm={step.kind === "merge" && !step.simulated ? `Merge PR #${step.prNumber} into the main branch?` : undefined}
                />
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
      {limit && plan.steps.length > limit ? <p className="px-5 pb-3 text-xs text-muted-foreground">+ {plan.steps.length - limit} more in the queue</p> : null}
      {plan.held.length > 0 ? (
        <div className="border-t border-surface-border px-5 py-3">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Held back</p>
          <ul className="mt-1.5 space-y-1.5">
            {plan.held.map((entry) => (
              <li key={entry.missionId} className="flex flex-wrap items-baseline gap-2 text-xs">
                <span className="rounded-md bg-warning-soft px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-warning-strong">{HOLD_LABEL[entry.reason]}</span>
                <Link href={`/projects/${slug}/missions/${entry.missionNumber}`} className="font-medium text-foreground hover:underline">
                  PR #{entry.prNumber} — {entry.title}
                </Link>
                <span className="text-muted-foreground">{entry.message}</span>
                {entry.blockedBy ? (
                  <Link href={`/projects/${slug}/missions/${entry.blockedBy.missionNumber}`} className="font-medium text-accent-strong hover:underline">
                    Open Mission #{entry.blockedBy.missionNumber} →
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

"use client";

import { useState, type ReactNode } from "react";
import { ROLE_INFO, roleNoun } from "@/lib/control-plane/agents/catalog";
import type { TimelineStep, TimelineStepState } from "@/lib/control-plane/domain/mission-machine";
import type { AgentRole } from "@/lib/control-plane/domain/types";
import { RoleAvatar } from "./role-avatar";
import { cx, relativeTime, STEP_RING, WorkingDot } from "./ui";

/**
 * The six stages a mission goes through, each carried by one role: the
 * finer steps of `missionTimeline` (by id) are grouped under the stage
 * they belong to.
 */
export const TIMELINE_STAGES: ReadonlyArray<{ id: string; label: string; role: AgentRole; steps: readonly string[] }> = [
  { id: "spec", label: "Spec", role: "product_owner", steps: ["received", "refinement", "specified"] },
  { id: "dev", label: "Dev", role: "developer", steps: ["assigned", "developed", "pull_request"] },
  { id: "qa", label: "QA", role: "qa", steps: ["qa"] },
  { id: "review", label: "Review", role: "code_review", steps: ["review"] },
  { id: "merge", label: "Merge", role: "merge", steps: ["ready_to_merge", "merged"] },
  { id: "release", label: "Release", role: "release_manager", steps: ["release"] },
];

const STATE_LABEL: Record<TimelineStepState, string> = { done: "done", current: "in progress", blocked: "blocked", pending: "to come", skipped: "skipped" };

/** A stage's state, from its steps': blocked or in progress if any step is, done once they all are. */
export function stageState(states: TimelineStepState[]): TimelineStepState {
  if (states.includes("blocked")) return "blocked";
  if (states.includes("current")) return "current";
  if (states.length > 0 && states.every((state) => state === "done")) return "done";
  if (states.includes("skipped")) return "skipped";
  return "pending";
}

export interface TimelineStage {
  id: string;
  label: string;
  role: AgentRole;
  state: TimelineStepState;
  /** When the stage finished, once it has. */
  at?: string;
  steps: TimelineStep[];
}

export function timelineStages(steps: TimelineStep[]): TimelineStage[] {
  return TIMELINE_STAGES.map(({ id, label, role, steps: ids }) => {
    const own = ids.flatMap((stepId) => steps.filter((step) => step.id === stepId));
    const state = stageState(own.map((step) => step.state));
    return { id, label, role, state, at: state === "done" ? own.at(-1)?.at : undefined, steps: own };
  });
}

const STEP_DOT: Record<TimelineStepState, string> = { done: "bg-success", current: "bg-accent", blocked: "bg-danger", pending: "bg-surface-border", skipped: "bg-surface-border" };

/** The width, in px, of each stage's portrait on the rail. */
export const RAIL_AVATAR_SIZE = 52;

/** A step's day as "Oct 26" (UTC, so server and browser agree); undefined for a step with no date. */
export function dayLabel(iso: string | undefined): string | undefined {
  const time = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(time) ? undefined : new Date(time).toLocaleDateString("en", { month: "short", day: "numeric", timeZone: "UTC" });
}


/**
 * The mission's six stages as an underline tablist (the Settings one) over
 * one pane: each tab holds the
 * agent's portrait, ringed in the stage's state color, with its stage, first
 * name, role and status beside it. Below, what the selected stage produced
 * and what happened there, as a vertical thread of steps. The stage in progress starts selected, and its tab comes to the
 * front again whenever the flow moves to another stage; its portrait carries
 * a working dot, a glowing halo and a thicker border turning round it
 * (`.stage-avatar-running` in globals.css; every animation is motion-safe).
 * `panels` holds, by step id, what each step produced; `notes`, a few words
 * for its line.
 */
export function TimelineTrack({
  steps,
  now,
  currentDetail,
  panels = {},
  notes = {},
  initialOpen,
}: {
  steps: TimelineStep[];
  now: number;
  currentDetail?: string;
  panels?: Record<string, ReactNode>;
  notes?: Record<string, string>;
  initialOpen?: string;
}) {
  const stages = timelineStages(steps);
  const live = stages.find((stage) => stage.state === "current" || stage.state === "blocked");
  const [open, setOpen] = useState<string | undefined>(initialOpen ?? live?.id);
  // When the flow moves on to another stage, its tab comes to the front.
  const [followed, setFollowed] = useState(live?.id);
  if (live?.id !== followed) {
    setFollowed(live?.id);
    if (live) setOpen(live.id);
  }
  const opened = stages.find((stage) => stage.id === open);
  return (
    <div>
      <ol role="tablist" aria-label="Stages" className="scrollbar-none relative flex gap-2 overflow-x-auto border-b border-surface-border px-4">
        {stages.map((stage) => {
          const current = stage.state === "current";
          const selected = stage.id === open;
          const dimmed = stage.state === "pending" || stage.state === "skipped";
          const status = current && currentDetail ? currentDetail : [STATE_LABEL[stage.state], stage.at ? relativeTime(stage.at, now) : undefined].filter(Boolean).join(" · ");
          return (
            <li key={stage.id} role="presentation" className="-mb-px flex min-w-[11rem] flex-1" data-stage={stage.id} data-state={stage.state}>
              <button
                type="button"
                onClick={() => setOpen(stage.id)}
                role="tab"
                aria-selected={selected}
                aria-controls={`timeline-stage-${stage.id}`}
                className={cx(
                  "flex w-full min-w-0 items-center gap-3 border-b-2 px-1 py-3 text-left motion-safe:transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent",
                  selected ? "border-accent" : "border-transparent hover:border-surface-border",
                  current && cx("stage-card-running", selected && "stage-card-selected"),
                  stage.state === "done" && "stage-card-done",
                )}
              >
                <span className="relative inline-flex shrink-0" data-working={current ? "true" : undefined}>
                  {current ? <span className="absolute -inset-1.5 rounded-[12px] bg-accent/25 blur-[6px] motion-safe:animate-timeline-halo" data-halo="true" aria-hidden="true" /> : null}
                  {/* The portrait's frame follows its 5 px corners; the live
                      agent's frame is a thicker turning border instead of a ring. */}
                  <span
                    className={cx(
                      "relative block overflow-hidden rounded-[5px]",
                      current ? "stage-avatar-running" : cx("ring-2", STEP_RING[stage.state]),
                      stage.state === "pending" && "opacity-60 grayscale",
                      stage.state === "skipped" && "opacity-50 grayscale",
                    )}
                  >
                    <RoleAvatar role={stage.role} size={RAIL_AVATAR_SIZE} />
                  </span>
                  {current ? (
                    <span className="absolute -right-1.5 -top-1.5 inline-flex rounded-full bg-surface p-1">
                      <WorkingDot />
                    </span>
                  ) : null}
                </span>
                <span className="grid min-w-0 gap-0.5">
                  <span className={cx("flex items-center gap-1.5 text-sm font-semibold", dimmed ? "text-muted-foreground" : "text-foreground")}>
                    <span className="truncate">{roleNoun(stage.role)}</span>
                    {stage.state === "done" ? (
                      <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-success text-[10px] leading-none text-surface" aria-hidden="true">
                        ✓
                      </span>
                    ) : null}
                  </span>
                  <span
                    className={cx(
                      "line-clamp-2 text-xs break-words",
                      stage.state === "done" && "text-success-strong",
                      current && "text-accent-strong",
                      stage.state === "blocked" && "text-danger-strong",
                      dimmed && "text-muted-foreground",
                    )}
                  >
                    <span className="font-medium">{stage.label}</span> · <span data-status="true">{status}</span>
                  </span>
                  <span className="sr-only">{ROLE_INFO[stage.role].label}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      {/* Every stage's detail stays rendered, but only the selected one takes
          part in layout. The pane grows to fit its content; long sections
          fold into closed disclosures instead of scrolling. */}
      <div className="min-w-0 px-5 py-5" data-detail-region="true" aria-label="Stage detail">
        {opened ? null : <p className="rounded-lg bg-surface-alt/50 p-3 text-xs text-muted-foreground">Select a stage to see what it produced.</p>}
        {stages.map((stage) => {
          const selected = stage.id === opened?.id;
          return (
            <div
              key={stage.id}
              id={`timeline-stage-${stage.id}`}
              role="tabpanel"
              className={cx("space-y-3", !selected && "hidden")}
              aria-hidden={selected ? undefined : true}
              inert={!selected}
              data-stage-detail={stage.id}
              data-open-stage={selected ? stage.id : undefined}
            >
              <div className="relative ml-1.5 space-y-4 border-l border-surface-border pl-5">
              {stage.steps.map((step, index) => {
                const live = step.state === "current" || step.state === "blocked";
                const day = dayLabel(step.at);
                const showDay = day !== undefined && day !== dayLabel(stage.steps[index - 1]?.at);
                return (
                  <div key={step.id} className="relative space-y-2">
                    <span
                      className={cx("absolute -left-[1.6875rem] top-1.5 size-2.5 rounded-full ring-4 ring-surface", STEP_DOT[step.state])}
                      aria-hidden="true"
                    />
                    {showDay ? (
                      <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground" aria-label={`Date: ${day}`} data-day={day}>
                        <span>{day}</span>
                        <span className="h-px flex-1 bg-surface-border" aria-hidden="true" />
                      </p>
                    ) : null}
                    <p className={cx("text-sm", step.state === "pending" || step.state === "skipped" ? "text-muted-foreground" : "font-medium text-foreground")}>
                      {step.label}
                      <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">{[STATE_LABEL[step.state], step.at ? relativeTime(step.at, now) : undefined, notes[step.id]].filter(Boolean).join(" · ")}</span>
                    </p>
                    {live && currentDetail ? <p className={cx("w-fit rounded-lg px-3 py-2 text-xs", step.state === "blocked" ? "bg-danger-soft text-danger-strong" : "bg-warning-soft text-warning-strong")} role="status">{currentDetail}</p> : null}
                    {panels[step.id]}
                  </div>
                );
              })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

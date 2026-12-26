"use client";

import Link from "next/link";
import { useActionState, useContext, useEffect, useId, useState } from "react";
import type { ActionState } from "./action-state";
import { VoiceTextarea } from "@/components/speech/VoiceTextarea";
import { MAX_PLAN_ITEMS, PLAN_REQUEST_CHARS, PLAN_TITLE_CHARS } from "@/lib/control-plane/domain/mvp-plan";
import type { ExplorationPlan, MissionMode } from "@/lib/control-plane/domain/types";
import { DecisionLock, MockupPicker, type MockupChoice } from "./explore";
import { ActionResult, MissionModeSelect } from "./forms";
import { buttonClass, Card, cx, WorkingDot } from "./ui";

const FIELD = "w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-base text-foreground focus:border-accent focus:outline-none sm:text-sm";

/**
 * The MVP plan of an exploration (`id="plan"`): the Explorer cuts what the
 * conversation agreed into ordered missions, the human reviews them (edits,
 * leaves some out, picks the mode) and creates them all at once. Each one
 * then goes to the Product Owner like any request, waiting on the ones it
 * builds on. Shares the decision lock with the Next step panel.
 */
export function MvpPlanPanel({
  status,
  plan,
  defaultMode,
  mockups = [],
  awaiting = false,
  missionsHref,
  draftAction,
  convertAction,
}: {
  status: "open" | "converted" | "archived";
  plan?: ExplorationPlan;
  defaultMode: MissionMode;
  mockups?: readonly MockupChoice[];
  /** The Explorer has not answered the last question yet: the plan waits. */
  awaiting?: boolean;
  /** `/projects/<slug>/missions`: each mission is under it. */
  missionsHref: string;
  draftAction: (direction: string) => Promise<ActionState>;
  convertAction: (state: ActionState, form: FormData) => Promise<ActionState>;
}) {
  if (status === "archived") return null;
  const missionHref = (number: number) => `${missionsHref}/${number}`;
  const created = plan?.items.filter((item) => item.mission).length ?? 0;
  if (status === "converted") {
    if (!plan || created === 0) return null;
    return (
      <Card id="plan">
        <div className="border-b border-surface-border px-5 py-3.5">
          <h2 className="text-sm font-semibold text-foreground">MVP plan · {created} missions created</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">The Product Owner refines each one; a mission starts once the ones it builds on are merged.</p>
        </div>
        <PlanList plan={plan} missionHref={missionHref} />
        <div className="border-t border-surface-border px-5 py-3">
          <Link href={missionsHref} className="text-xs font-semibold text-accent-strong hover:underline pointer-coarse:flex pointer-coarse:min-h-11 pointer-coarse:items-center">
            Open the missions →
          </Link>
        </div>
      </Card>
    );
  }
  return (
    <Card id="plan">
      <div className="border-b border-surface-border px-5 py-3.5">
        <h2 className="text-sm font-semibold text-foreground">MVP plan</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          For a new product or a large feature: the Explorer cuts what you agreed into up to {MAX_PLAN_ITEMS} missions, in order. You review them, then create them all at once.
        </p>
      </div>
      <div className="space-y-4 p-5">
        {plan && created > 0 ? (
          <ResumePlan key={plan.at} plan={plan} missionHref={missionHref} action={convertAction} />
        ) : plan ? (
          <>
            <PlanForm key={plan.at} plan={plan} defaultMode={defaultMode} mockups={mockups} action={convertAction} />
            <details className="rounded-xl border border-surface-border px-3.5 py-2.5 text-xs">
              <summary className="cursor-pointer select-none pointer-coarse:min-h-11 pointer-coarse:leading-[2.75rem]">
                <span className="font-semibold text-foreground">▸ Redraft the plan</span> <span className="text-muted-foreground">— with a direction for the Explorer (optional)</span>
              </summary>
              <div className="mt-3">
                <DraftPlan action={draftAction} label="Redraft the plan" disabled={awaiting} />
              </div>
            </details>
          </>
        ) : (
          <DraftPlan action={draftAction} label="Draft an MVP plan" disabled={awaiting} primary />
        )}
      </div>
    </Card>
  );
}

/** The direction and the button that asks the Explorer for a plan, under the shared lock. */
function DraftPlan({ action, label, disabled, primary }: { action: (direction: string) => Promise<ActionState>; label: string; disabled?: boolean; primary?: boolean }) {
  const id = useId();
  const [direction, setDirection] = useState("");
  const { busy, setBusy } = useContext(DecisionLock);
  const [state, formAction, pending] = useActionState(() => action(direction), {} as ActionState);
  useEffect(() => setBusy(pending), [pending, setBusy]);
  return (
    <form action={formAction} className="space-y-3">
      <div className="space-y-1">
        <label htmlFor={id} className="block text-xs font-semibold text-foreground">
          Direction for the plan <span className="font-normal text-muted-foreground">(optional — e.g. “5 missions at most, no payments yet”)</span>
        </label>
        <VoiceTextarea id={id} value={direction} onValueChange={setDirection} rows={2} dictationLabel="Dictate a direction" className={cx(FIELD, "resize-y pr-12")} />
      </div>
      {pending ? (
        <p role="status" className="flex items-center gap-2 text-sm text-accent-strong">
          <WorkingDot /> The Explorer is planning the missions…
        </p>
      ) : null}
      <button type="submit" disabled={pending || (busy && !pending) || disabled} className={cx(buttonClass(primary ? "primary" : "secondary", primary ? "md" : "sm"), "w-full sm:w-auto pointer-coarse:min-h-11")}>
        {pending ? "Planning…" : label}
      </button>
      {disabled ? <p className="text-xs text-muted-foreground">Available once the Explorer has answered.</p> : null}
      <ActionResult state={state} errorsOnly />
    </form>
  );
}

/** "after 1, 2" — the earlier missions an item builds on, by position. */
function afterLabel(dependsOn: readonly number[]): string {
  return dependsOn.length ? `after ${dependsOn.join(", ")}` : "can start first";
}

/** The plan, each item editable and ticked to keep; the mode and mockups apply to every mission. */
function PlanForm({ plan, defaultMode, mockups, action }: { plan: ExplorationPlan; defaultMode: MissionMode; mockups: readonly MockupChoice[]; action: (state: ActionState, form: FormData) => Promise<ActionState> }) {
  const id = useId();
  const [kept, setKept] = useState<boolean[]>(() => plan.items.map(() => true));
  const [mode, setMode] = useState<MissionMode>(defaultMode);
  const [state, formAction, pending] = useActionState(action, {} as ActionState);
  const { busy, setBusy } = useContext(DecisionLock);
  useEffect(() => setBusy(pending), [pending, setBusy]);
  const count = kept.filter(Boolean).length;
  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="planItems" value={plan.items.length} />
      <div className="space-y-1">
        <label htmlFor={`${id}-summary`} className="block text-xs font-semibold text-foreground">
          The MVP <span className="font-normal text-muted-foreground">— every mission of the plan carries it</span>
        </label>
        <textarea id={`${id}-summary`} name="summary" defaultValue={plan.summary} rows={3} className={FIELD} />
      </div>
      <ol className="space-y-3">
        {plan.items.map((item, index) => {
          const field = (name: string) => `${id}-${index}-${name}`;
          return (
            <li key={index} className={cx("rounded-xl border border-surface-border", !kept[index] && "opacity-60")}>
              <details>
                <summary className="flex cursor-pointer select-none flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5 pointer-coarse:min-h-11">
                  <span className="text-xs font-semibold text-muted-foreground">{index + 1}.</span>
                  <span className="min-w-0 flex-1 text-sm font-semibold text-foreground">{item.title}</span>
                  <span className="text-xs text-muted-foreground">{afterLabel(item.dependsOn)}</span>
                </summary>
                <div className="space-y-3 border-t border-surface-border px-3.5 py-3">
                  <div className="space-y-1">
                    <label htmlFor={field("title")} className="block text-xs font-semibold text-foreground">
                      Title
                    </label>
                    <input id={field("title")} name={`item-${index}-title`} defaultValue={item.title} maxLength={PLAN_TITLE_CHARS} className={FIELD} />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor={field("request")} className="block text-xs font-semibold text-foreground">
                      What to build <span className="font-normal text-muted-foreground">— the Product Owner reads only this and the plan</span>
                    </label>
                    <textarea id={field("request")} name={`item-${index}-request`} defaultValue={item.request} maxLength={PLAN_REQUEST_CHARS} rows={6} className={FIELD} />
                  </div>
                  <div className="grid gap-3 md:grid-cols-[1fr_12rem]">
                    <div className="space-y-1">
                      <label htmlFor={field("criteria")} className="block text-xs font-semibold text-foreground">
                        Acceptance criteria <span className="font-normal text-muted-foreground">— one per line</span>
                      </label>
                      <textarea id={field("criteria")} name={`item-${index}-criteria`} defaultValue={item.acceptanceCriteria.join("\n")} rows={4} className={FIELD} />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor={field("after")} className="block text-xs font-semibold text-foreground">
                        After <span className="font-normal text-muted-foreground">— earlier numbers</span>
                      </label>
                      <input id={field("after")} name={`item-${index}-after`} defaultValue={item.dependsOn.join(", ")} inputMode="numeric" className={FIELD} />
                    </div>
                  </div>
                </div>
              </details>
              <label className="flex items-center gap-2 border-t border-surface-border px-3.5 py-2 text-xs text-foreground pointer-coarse:min-h-11">
                <input
                  type="checkbox"
                  name={`item-${index}-keep`}
                  checked={kept[index]}
                  onChange={(event) => setKept((previous) => previous.map((value, at) => (at === index ? event.target.checked : value)))}
                  className="h-3.5 w-3.5"
                />
                Keep in the plan
              </label>
            </li>
          );
        })}
      </ol>
      <p className="text-xs text-muted-foreground">A mission left out is not created; the ones after it then wait on what it waited on.</p>
      {mockups.length ? <MockupPicker mockups={mockups} /> : null}
      <div className="flex flex-wrap items-center gap-3 rounded-xl bg-surface-alt px-3.5 py-3">
        <MissionModeSelect name="mode" value={mode} onChange={setMode} />
        <p className="text-xs text-muted-foreground">For every mission of the plan.</p>
      </div>
      <div className="flex flex-col gap-2.5 border-t border-surface-border pt-4 sm:flex-row sm:items-center">
        <button type="submit" disabled={pending || busy || count < 2} className={cx(buttonClass("primary", "md"), "w-full font-semibold sm:w-auto pointer-coarse:min-h-11")}>
          {pending ? "Creating the missions…" : `Create ${count} missions`}
        </button>
        {count < 2 ? <p className="text-xs text-muted-foreground">Keep at least 2 missions, or draft a single mission instead.</p> : null}
      </div>
      <ActionResult state={state} />
    </form>
  );
}

/** A plan partly created (a mission was refused on the way): the rest is created as planned, without edits. */
function ResumePlan({ plan, missionHref, action }: { plan: ExplorationPlan; missionHref: (number: number) => string; action: (state: ActionState, form: FormData) => Promise<ActionState> }) {
  const [state, formAction, pending] = useActionState(action, {} as ActionState);
  const { busy, setBusy } = useContext(DecisionLock);
  useEffect(() => setBusy(pending), [pending, setBusy]);
  const left = plan.items.filter((item) => !item.mission).length;
  return (
    <form action={formAction} className="space-y-4">
      <p role="status" className="text-sm text-foreground">
        Part of this plan is created. The {left} missions left are created as planned.
      </p>
      <PlanList plan={plan} missionHref={missionHref} />
      <button type="submit" disabled={pending || busy} className={cx(buttonClass("primary", "md"), "w-full font-semibold sm:w-auto pointer-coarse:min-h-11")}>
        {pending ? "Creating the missions…" : `Create the ${left} missions left`}
      </button>
      <ActionResult state={state} />
    </form>
  );
}

function PlanList({ plan, missionHref }: { plan: ExplorationPlan; missionHref: (number: number) => string }) {
  return (
    <ol className="divide-y divide-surface-border">
      {plan.items.map((item, index) => (
        <li key={index} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 text-sm">
          <span className="text-xs font-semibold text-muted-foreground">{index + 1}.</span>
          <span className="min-w-0 flex-1 text-foreground">{item.title}</span>
          <span className="text-xs text-muted-foreground">{afterLabel(item.dependsOn)}</span>
          {item.mission ? (
            <Link href={missionHref(item.mission.number)} className="text-xs font-semibold text-accent-strong hover:underline">
              Mission #{item.mission.number}
            </Link>
          ) : (
            <span className="text-xs text-muted-foreground">not created</span>
          )}
        </li>
      ))}
    </ol>
  );
}

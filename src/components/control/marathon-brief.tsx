"use client";

import Link from "next/link";
import { useActionState, useContext, useEffect, useId, useState } from "react";
import type { ActionState } from "./action-state";
import { VoiceTextarea } from "@/components/speech/VoiceTextarea";
import { MARATHON_DEFAULT_CONTINUATIONS, MARATHON_DEFAULT_HOURS, MARATHON_DEFAULT_TURNS, MARATHON_MAX_CONTINUATIONS, MARATHON_MAX_HOURS, MARATHON_MAX_MINUTES, MARATHON_MAX_TURNS, MARATHON_MIN_MINUTES, MARATHON_MIN_TURNS, MARATHON_SECTION_CHARS, MARATHON_SECTIONS, lineDiff, type MarathonBrief, type MarathonSection } from "@/lib/control-plane/domain/marathon";
import { DecisionLock } from "./explore";
import { ActionResult } from "./forms";
import { BetaBadge, buttonClass, Card, cx, WorkingDot } from "./ui";

const FIELD = "w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-base text-foreground focus:border-accent focus:outline-none sm:text-sm";

/** Holds the exploration's shared lock while `pending`, so the other ways out wait. */
function useLock(pending: boolean): boolean {
  const { busy, setBusy } = useContext(DecisionLock);
  useEffect(() => setBusy(pending), [pending, setBusy]);
  return busy && !pending;
}

/**
 * The marathon brief of an exploration (`id="marathon"`): for a large, new
 * piece of work one strong model builds alone over long runs. The Explorer
 * writes the brief section by section; the owner edits any section, has one
 * revised by instruction, asks a critic to challenge it, then launches the
 * marathon with its model, turn ceiling and continuations.
 */
export function MarathonPanel({
  status,
  beta = false,
  brief,
  awaiting = false,
  models,
  missionsHref,
  draftAction,
  saveAction,
  reviseAction,
  challengeAction,
  launchAction,
  acceptRevisionAction,
  discardRevisionAction,
}: {
  status: "open" | "converted" | "archived";
  /** Marks the marathon as a feature in beta. */
  beta?: boolean;
  brief?: MarathonBrief;
  awaiting?: boolean;
  /** The models a run may use, the default first. */
  models: ReadonlyArray<{ id: string; label: string }>;
  /** `/projects/<slug>/missions`: the marathon's mission is under it. */
  missionsHref: string;
  draftAction: (direction: string) => Promise<ActionState>;
  saveAction: (key: string, state: ActionState, form: FormData) => Promise<ActionState>;
  reviseAction: (key: string, state: ActionState, form: FormData) => Promise<ActionState>;
  challengeAction: () => Promise<ActionState>;
  launchAction: (state: ActionState, form: FormData) => Promise<ActionState>;
  acceptRevisionAction: (key: string) => Promise<ActionState>;
  discardRevisionAction: () => Promise<ActionState>;
}) {
  if (status === "archived") return null;
  const launched = brief?.mission && brief.mission.number > 0 ? brief.mission : undefined;
  if (status === "converted") {
    if (!launched) return null;
    return (
      <Card id="marathon">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-foreground">Marathon #{launched.number} launched<BetaBadge show={beta} className="ml-2" /></h2>
            <p className="mt-0.5 text-xs text-muted-foreground">Its brief is committed on its branch; Kairen starts a continuation while its PROGRESS.md is not done.</p>
          </div>
          <Link href={`${missionsHref}/${launched.number}`} className="text-xs font-semibold text-accent-strong hover:underline pointer-coarse:flex pointer-coarse:min-h-11 pointer-coarse:items-center">
            Open the marathon →
          </Link>
        </div>
      </Card>
    );
  }
  return (
    <Card id="marathon">
      <div className="border-b border-surface-border px-5 py-3.5">
        <h2 className="text-sm font-semibold text-foreground">Marathon brief<BetaBadge show={beta} className="ml-2" /></h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          For a large, new piece of work: one strong model builds it alone over long runs on its own branch, from this brief. No Product Owner, QA or review rounds: the milestones carry their own checks, and CI validates the whole.
        </p>
      </div>
      <div className="space-y-4 p-5">
        {brief ? (
          <>
            <ol className="space-y-2">
              {brief.sections.map((section) => (
                <SectionEditor
                  key={`${brief.at}-${section.key}-${section.body.length}`}
                  section={section}
                  revision={brief.revision?.key === section.key ? brief.revision : undefined}
                  saveAction={saveAction}
                  reviseAction={reviseAction}
                  acceptAction={acceptRevisionAction}
                  discardAction={discardRevisionAction}
                />
              ))}
            </ol>
            <Challenge brief={brief} action={challengeAction} />
            <Launch models={models} action={launchAction} />
            <details className="rounded-xl border border-surface-border px-3.5 py-2.5 text-xs">
              <summary className="cursor-pointer select-none pointer-coarse:min-h-11 pointer-coarse:leading-[2.75rem]">
                <span className="font-semibold text-foreground">▸ Write the brief again</span> <span className="text-muted-foreground">— the sections you edited stay as they are</span>
              </summary>
              <div className="mt-3">
                <DraftBrief action={draftAction} label="Write the brief again" disabled={awaiting} />
              </div>
            </details>
          </>
        ) : (
          <DraftBrief action={draftAction} label="Write the marathon brief" disabled={awaiting} primary />
        )}
      </div>
    </Card>
  );
}

function DraftBrief({ action, label, disabled, primary }: { action: (direction: string) => Promise<ActionState>; label: string; disabled?: boolean; primary?: boolean }) {
  const id = useId();
  const [direction, setDirection] = useState("");
  const [state, formAction, pending] = useActionState(() => action(direction), {} as ActionState);
  const locked = useLock(pending);
  return (
    <form action={formAction} className="space-y-3">
      <div className="space-y-1">
        <label htmlFor={id} className="block text-xs font-semibold text-foreground">
          Direction for the brief <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <VoiceTextarea id={id} value={direction} onValueChange={setDirection} rows={2} dictationLabel="Dictate a direction" className={cx(FIELD, "resize-y pr-12")} />
      </div>
      {pending ? (
        <p role="status" className="flex items-center gap-2 text-sm text-accent-strong">
          <WorkingDot /> The Explorer is writing the brief…
        </p>
      ) : null}
      <button type="submit" disabled={pending || locked || disabled} className={cx(buttonClass(primary ? "primary" : "secondary", primary ? "md" : "sm"), "w-full sm:w-auto pointer-coarse:min-h-11")}>
        {pending ? "Writing…" : label}
      </button>
      {disabled ? <p className="text-xs text-muted-foreground">Available once the Explorer has answered.</p> : null}
      <ActionResult state={state} errorsOnly />
    </form>
  );
}

/** One section: its text, editable in place, and a revision by instruction. */
function SectionEditor({
  section,
  revision,
  saveAction,
  reviseAction,
  acceptAction,
  discardAction,
}: {
  section: MarathonSection;
  /** The Explorer's proposed revision of this section, shown as a diff until accepted or discarded. */
  revision?: NonNullable<MarathonBrief["revision"]>;
  saveAction: (key: string, state: ActionState, form: FormData) => Promise<ActionState>;
  reviseAction: (key: string, state: ActionState, form: FormData) => Promise<ActionState>;
  acceptAction: (key: string) => Promise<ActionState>;
  discardAction: () => Promise<ActionState>;
}) {
  const id = useId();
  const hint = MARATHON_SECTIONS.find((entry) => entry.key === section.key)?.hint;
  const [saved, save, saving] = useActionState((state: ActionState, form: FormData) => saveAction(section.key, state, form), {} as ActionState);
  const [revised, revise, revising] = useActionState((state: ActionState, form: FormData) => reviseAction(section.key, state, form), {} as ActionState);
  const locked = useLock(saving || revising);
  return (
    <li className={cx("rounded-xl border", revision ? "border-accent" : "border-surface-border")}>
      <details open={revision ? true : undefined}>
        <summary className="flex cursor-pointer select-none flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5 pointer-coarse:min-h-11">
          <span className="min-w-0 flex-1 text-sm font-semibold text-foreground">{section.title}</span>
          {revision ? <span className="rounded-full bg-accent-soft px-2 py-px text-[11px] font-semibold text-accent-strong">Revision to review</span> : null}
          {section.edited ? <span className="rounded-full bg-info-soft px-2 py-px text-[11px] font-semibold text-info-strong">Yours</span> : null}
          {section.body.trim() ? null : <span className="text-xs text-warning-strong">Empty</span>}
        </summary>
        <div className="space-y-3 border-t border-surface-border px-3.5 py-3">
          {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
          {revision ? <RevisionDiff before={section.body} revision={revision} accept={() => acceptAction(section.key)} discard={discardAction} /> : null}
          <form action={save} className="space-y-2">
            <label htmlFor={`${id}-body`} className="sr-only">
              {section.title}
            </label>
            <textarea id={`${id}-body`} name="body" defaultValue={section.body} maxLength={MARATHON_SECTION_CHARS} rows={8} className={cx(FIELD, "font-mono")} />
            <button type="submit" disabled={saving || locked} className={cx(buttonClass("secondary", "sm"), "pointer-coarse:min-h-11")}>
              {saving ? "Saving…" : "Save"}
            </button>
            <ActionResult state={saved} />
          </form>
          <form action={revise} className="flex flex-col gap-2 sm:flex-row sm:items-start">
            <label htmlFor={`${id}-instruction`} className="sr-only">
              How to revise {section.title}
            </label>
            <input id={`${id}-instruction`} name="instruction" placeholder="Revise this section: e.g. “split milestone 3 in two”" className={FIELD} />
            <button type="submit" disabled={revising || locked} className={cx(buttonClass("secondary", "sm"), "shrink-0 pointer-coarse:min-h-11")}>
              {revising ? "Revising…" : "Revise"}
            </button>
          </form>
          <ActionResult state={revised} />
        </div>
      </details>
    </li>
  );
}

function Challenge({ brief, action }: { brief: MarathonBrief; action: () => Promise<ActionState> }) {
  const [state, formAction, pending] = useActionState(() => action(), {} as ActionState);
  const locked = useLock(pending);
  const findings = brief.challenge?.findings;
  return (
    <div className="space-y-2 rounded-xl bg-surface-alt px-3.5 py-3">
      <form action={formAction} className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending || locked} className={cx(buttonClass("secondary", "sm"), "pointer-coarse:min-h-11")}>
          {pending ? "Challenging…" : "Challenge the brief"}
        </button>
        <p className="text-xs text-muted-foreground">A critic lists gaps, contradictions and milestones too big for one run.</p>
      </form>
      {findings ? (
        findings.length ? (
          <ul className="list-disc space-y-1 pl-5 text-xs text-foreground">
            {findings.map((finding, index) => (
              <li key={index}>{finding}</li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-foreground">The critic found nothing to change.</p>
        )
      ) : null}
      <ActionResult state={state} errorsOnly />
    </div>
  );
}

function Launch({ models, action }: { models: ReadonlyArray<{ id: string; label: string }>; action: (state: ActionState, form: FormData) => Promise<ActionState> }) {
  const id = useId();
  const [state, formAction, pending] = useActionState(action, {} as ActionState);
  const locked = useLock(pending);
  return (
    <form action={formAction} className="space-y-3 border-t border-surface-border pt-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1">
          <label htmlFor={`${id}-model`} className="block text-xs font-semibold text-foreground">
            Model
          </label>
          <select id={`${id}-model`} name="model" defaultValue={models[0]?.id} className={FIELD}>
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.label}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-turns`} className="block text-xs font-semibold text-foreground">
            Turns per run <span className="font-normal text-muted-foreground">({MARATHON_MIN_TURNS}–{MARATHON_MAX_TURNS})</span>
          </label>
          <input id={`${id}-turns`} name="maxTurns" type="number" min={MARATHON_MIN_TURNS} max={MARATHON_MAX_TURNS} defaultValue={MARATHON_DEFAULT_TURNS} className={FIELD} />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-continuations`} className="block text-xs font-semibold text-foreground">
            Continuations <span className="font-normal text-muted-foreground">(0–{MARATHON_MAX_CONTINUATIONS})</span>
          </label>
          <input id={`${id}-continuations`} name="continuations" type="number" min={0} max={MARATHON_MAX_CONTINUATIONS} defaultValue={MARATHON_DEFAULT_CONTINUATIONS} className={FIELD} />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-minutes`} className="block text-xs font-semibold text-foreground">
            Minutes per run <span className="font-normal text-muted-foreground">({MARATHON_MIN_MINUTES}–{MARATHON_MAX_MINUTES})</span>
          </label>
          <input id={`${id}-minutes`} name="maxMinutes" type="number" min={MARATHON_MIN_MINUTES} max={MARATHON_MAX_MINUTES} defaultValue={MARATHON_MAX_MINUTES} className={FIELD} />
        </div>
        <div className="space-y-1">
          <label htmlFor={`${id}-hours`} className="block text-xs font-semibold text-foreground">
            Hours in all <span className="font-normal text-muted-foreground">(1–{MARATHON_MAX_HOURS})</span>
          </label>
          <input id={`${id}-hours`} name="maxHours" type="number" min={1} max={MARATHON_MAX_HOURS} defaultValue={MARATHON_DEFAULT_HOURS} className={FIELD} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">At a run&apos;s time or turn limit, what it committed is delivered and the next continuation goes on from it. Past the hours in all, no continuation starts: the marathon goes to its final reconciliation as it stands.</p>
      <p className="text-xs text-muted-foreground">The project&apos;s cost ceiling per mission applies to the whole marathon. It merges like a guided mission: by you, or by the project&apos;s merge policy.</p>
      <button type="submit" disabled={pending || locked} className={cx(buttonClass("primary", "md"), "w-full font-semibold sm:w-auto pointer-coarse:min-h-11")}>
        {pending ? "Launching…" : "Launch the marathon"}
      </button>
      <ActionResult state={state} />
    </form>
  );
}

/** The proposed revision against the section as it stands, line by line, with Accept and Discard. */
function RevisionDiff({ before, revision, accept, discard }: { before: string; revision: NonNullable<MarathonBrief["revision"]>; accept: () => Promise<ActionState>; discard: () => Promise<ActionState> }) {
  const lines = lineDiff(before, revision.body);
  const [accepted, acceptAction, accepting] = useActionState(() => accept(), {} as ActionState);
  const [discarded, discardAction, discarding] = useActionState(() => discard(), {} as ActionState);
  const locked = useLock(accepting || discarding);
  const changed = lines.filter((line) => line.kind !== "same").length;
  return (
    <div className="space-y-2 rounded-lg border border-accent/40 p-3">
      <p className="text-xs text-foreground">
        <span className="font-semibold">Proposed revision</span> <span className="text-muted-foreground">— “{revision.instruction}” · {changed} line{changed === 1 ? "" : "s"} changed</span>
      </p>
      <pre aria-label="Revision diff" className="max-h-96 overflow-auto rounded-md bg-surface-alt py-2 font-mono text-[12px] leading-5">
        {lines.map((line, index) => (
          <div
            key={index}
            data-diff={line.kind}
            className={cx("whitespace-pre-wrap break-words px-3", line.kind === "added" && "bg-success-soft text-success-strong", line.kind === "removed" && "bg-danger-soft text-danger-strong line-through decoration-danger/40")}
          >
            <span aria-hidden="true" className="mr-2 select-none opacity-70">
              {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}
            </span>
            {line.text || " "}
          </div>
        ))}
      </pre>
      <div className="flex flex-wrap items-center gap-2">
        <form action={acceptAction}>
          <button type="submit" disabled={accepting || discarding || locked} className={cx(buttonClass("primary", "sm"), "pointer-coarse:min-h-11")}>
            {accepting ? "Applying…" : "Accept"}
          </button>
        </form>
        <form action={discardAction}>
          <button type="submit" disabled={accepting || discarding || locked} className={cx(buttonClass("ghost", "sm"), "pointer-coarse:min-h-11")}>
            {discarding ? "Discarding…" : "Discard"}
          </button>
        </form>
      </div>
      <ActionResult state={accepted.error ? accepted : discarded} errorsOnly />
    </div>
  );
}

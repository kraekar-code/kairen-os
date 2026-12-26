"use client";

import { type ReactNode, useActionState, useContext, useEffect, useId, useState } from "react";
import { DictationButton } from "@/components/speech/DictationButton";
import { useVoiceInput, type VoiceInput, VoiceTextarea } from "@/components/speech/VoiceTextarea";
import { MAX_MISSION_MOCKUPS } from "@/lib/control-plane/domain/mockups";
import type { ExplorationDraft, MissionMode } from "@/lib/control-plane/domain/types";
import type { ActionState } from "../action-state";
import { ActionResult, MISSION_MODE_LABEL, MissionModeSelect } from "../forms";
import { buttonClass, cx } from "../ui";
import { DecisionLock, PANEL_BUTTON, PANEL_FORM, Spinner, useLockedAction } from "./shared";

/** Drafting the mission. */

/** An optional direction for the Explorer, typed or dictated before "Draft the mission" or "Save as idea". */
export function DirectionField() {
  const id = useId();
  const { direction, setDirection } = useContext(DecisionLock);
  return (
    <div className="w-full space-y-1">
      <label htmlFor={id} className="block text-xs font-semibold text-foreground">
        Direction for the Explorer <span className="font-normal text-muted-foreground">(optional)</span>
      </label>
      <VoiceTextarea
        id={id}
        value={direction}
        onValueChange={setDirection}
        rows={2}
        dictationLabel="Dictate a direction"
        className={cx(FIELD, "resize-y pr-12")}
      />
    </div>
  );
}

/** "Draft the mission" / "Redraft", waiting while an idea is being saved. `onPending` follows the Explorer writing the draft. */
export function DraftMissionButton({
  action,
  label,
  disabled,
  primary,
  onPending,
}: {
  action: (direction: string) => Promise<ActionState>;
  label: string;
  disabled?: boolean;
  primary?: boolean;
  onPending?: (pending: boolean) => void;
}) {
  const { state, formAction, pending, locked } = useLockedAction(action);
  useEffect(() => onPending?.(pending), [pending, onPending]);
  return (
    <form action={formAction} className={PANEL_FORM}>
      <button type="submit" disabled={pending || locked || disabled} className={cx(buttonClass(primary ? "primary" : "secondary", primary ? "md" : "sm"), PANEL_BUTTON)}>
        {pending ? "Drafting…" : label}
      </button>
      <ActionResult state={state} errorsOnly />
    </form>
  );
}

const FIELD ="w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-base text-foreground focus:border-accent focus:outline-none sm:text-sm";

/** A mockup the mission form offers: where it is shown and what it is. */
export interface MockupChoice {
  id: string;
  title: string;
  width: number;
  height: number;
  href: string;
}

/**
 * The mockups to carry into the mission, ticked by the human: the most
 * recent one to start with, at most MAX_MISSION_MOCKUPS. `mockupsOffered`
 * tells the server a choice was made, so none ticked means none.
 */
export function MockupPicker({ mockups }: { mockups: readonly MockupChoice[] }) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(mockups.slice(0, 1).map((mockup) => mockup.id)));
  const full = chosen.size >= MAX_MISSION_MOCKUPS;
  function toggle(id: string, on: boolean) {
    setChosen((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  return (
    <fieldset className="space-y-2">
      <input type="hidden" name="mockupsOffered" value="1" />
      <legend className="text-xs font-semibold text-foreground">
        Mockups
        <span className="ml-1 font-normal text-muted-foreground">
          — tick the ones the developer should build (at most {MAX_MISSION_MOCKUPS}); they are attached to the mission as HTML
        </span>
      </legend>
      <ul className="space-y-1.5 text-xs">
        {mockups.map((mockup, index) => {
          const checked = chosen.has(mockup.id);
          return (
            <li key={mockup.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                name="mockups"
                value={mockup.id}
                id={`mockup-${mockup.id}`}
                checked={checked}
                disabled={!checked && full}
                onChange={(event) => toggle(mockup.id, event.target.checked)}
                className="h-3.5 w-3.5"
              />
              <label htmlFor={`mockup-${mockup.id}`} className="text-foreground">
                {mockup.title}
                <span className="ml-1 text-muted">
                  {mockup.width}×{mockup.height}
                  {index === 0 ? " · most recent" : ""}
                </span>
              </label>
              <a href={mockup.href} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-foreground hover:underline">
                Open
              </a>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}

/**
 * The mode the mission is created in: preselected with the Explorer's
 * advice, shown with its rationale as recommended; without advice (an older
 * draft), the composer's default and no recommendation.
 */
export function DraftModeChoice({ draft, defaultMode }: { draft: Pick<ExplorationDraft, "recommendedMode" | "modeRationale">; defaultMode: MissionMode }) {
  const recommended = draft.recommendedMode;
  const [mode, setMode] = useState<MissionMode>(recommended ?? defaultMode);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <MissionModeSelect name="mode" value={mode} onChange={setMode} />
      {recommended ? (
        <>
          <input type="hidden" name="recommendedMode" value={recommended} />
          {draft.modeRationale ? <input type="hidden" name="modeRationale" value={draft.modeRationale} /> : null}
          <p className="min-w-0 text-xs text-muted-foreground">
            <span className="mr-1 rounded-md bg-info-soft px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-info-strong">Recommended: {MISSION_MODE_LABEL[recommended]}</span>
            {draft.modeRationale}
          </p>
        </>
      ) : null}
    </div>
  );
}

/** The draft's editable fields (no mode, no button): shared by the full form and the Next step panel's "Edit draft". */
function DraftFields({
  draft,
  images,
  mockups,
  voice,
}: {
  draft: Omit<ExplorationDraft, "at">;
  images?: ReactNode;
  mockups?: readonly MockupChoice[];
  /** The request's dictation, when the form renders its microphone beside the submit button; absent: beside the field. */
  voice?: VoiceInput;
}) {
  const id = useId();
  // Controlled, so the mission description can be dictated into like any composer.
  const [request, setRequest] = useState(draft.request);
  const field = (name: string, label: string, hint?: string) => (
    <label htmlFor={`${id}-${name}`} className="block text-xs font-semibold text-foreground">
      {label}
      {hint ? <span className="ml-1 font-normal text-muted-foreground">{hint}</span> : null}
    </label>
  );
  return (
    <>
      <div className="space-y-1">
        {field("title", "Title")}
        <input id={`${id}-title`} name="title" defaultValue={draft.title} maxLength={120} className={FIELD} />
      </div>
      <div className="space-y-1">
        {field("request", "What to build", "— the Product Owner reads only this, not the conversation")}
        <VoiceTextarea
          id={`${id}-request`}
          name="request"
          value={request}
          onValueChange={setRequest}
          rows={6}
          required
          voice={voice}
          dictationLabel="Dictate what to build"
          className={FIELD}
        />
      </div>
      {images ? (
        <div className="space-y-2">
          <p className="text-xs font-semibold text-foreground">
            Images<span className="ml-1 font-normal text-muted-foreground">— from the conversation, attached to the mission for the Product Owner and the developer</span>
          </p>
          {images}
        </div>
      ) : null}
      {mockups?.length ? <MockupPicker mockups={mockups} /> : null}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-1">
          {field("acceptanceCriteria", "Acceptance criteria", "— one per line")}
          <textarea id={`${id}-acceptanceCriteria`} name="acceptanceCriteria" defaultValue={draft.acceptanceCriteria.join("\n")} rows={5} className={FIELD} />
        </div>
        <div className="space-y-1">
          {field("outOfScope", "Out of scope", "— one per line")}
          <textarea id={`${id}-outOfScope`} name="outOfScope" defaultValue={draft.outOfScope.join("\n")} rows={5} className={FIELD} />
        </div>
      </div>
      <div className="space-y-1">
        {field("impactedAreas", "Expected areas", "— repository paths, one per line")}
        <textarea id={`${id}-impactedAreas`} name="impactedAreas" defaultValue={draft.impactedAreas.join("\n")} rows={2} className={cx(FIELD, "font-mono")} />
      </div>
    </>
  );
}

/** The mission the Explorer drafted, editable before it goes to the Product Owner. One item per line in the lists. */
export function DraftForm({
  draft,
  action,
  submitLabel = "Create the mission",
  pendingLabel = "Creating the mission…",
  onCancel,
  onDone,
  images,
  mockups,
  defaultMode,
}: {
  draft: Omit<ExplorationDraft, "at">;
  /** Offers the mission's mode, preselecting the Explorer's advice, else this (the composer's default); absent: no choice shown. */
  defaultMode?: MissionMode;
  /** The exploration's images the mission will carry, already rendered (e.g. an AttachmentGallery). */
  images?: ReactNode;
  /** The exploration's mockups, the most recent first: the human ticks the ones the mission carries. */
  mockups?: readonly MockupChoice[];
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  submitLabel?: string;
  pendingLabel?: string;
  /** Shows a Cancel button that leaves everything as it was. */
  onCancel?: () => void;
  /** Called with the action's result, before the form shows it. */
  onDone?: (result: ActionState) => void;
}) {
  const [state, formAction, pending] = useActionState(async (previous: ActionState, form: FormData) => {
    const result = await action(previous, form);
    onDone?.(result);
    return result;
  }, {} as ActionState);
  const { busy, setBusy } = useContext(DecisionLock);
  useEffect(() => setBusy(pending), [pending, setBusy]);
  // The request's microphone sits left of the submit button, outside the field (#337).
  const voice = useVoiceInput({ label: "Dictate what to build" });
  return (
    <form action={formAction} className="space-y-4">
      <DraftFields draft={draft} images={images} mockups={mockups} voice={voice} />
      {defaultMode ? <DraftModeChoice draft={draft} defaultMode={defaultMode} /> : null}
      <div className="flex flex-wrap items-center gap-3">
        <DictationButton dictation={voice} />
        <button type="submit" disabled={pending || busy} className={buttonClass("primary")}>
          {pending ? (
            <>
              <Spinner /> {pendingLabel}
            </>
          ) : (
            submitLabel
          )}
        </button>
        {onCancel ? (
          <button type="button" onClick={onCancel} disabled={pending} className={buttonClass("ghost")}>
            Cancel
          </button>
        ) : null}
        <span className="text-xs text-muted-foreground">Creates a mission; the Product Owner refines it, then the usual flow runs.</span>
      </div>
      <ActionResult state={state} />
    </form>
  );
}

/** The request the Product Owner will read, clamped to about 6 lines with a fade until "Show all". */
function RequestExcerpt({ request }: { request: string }) {
  const [all, setAll] = useState(false);
  return (
    <div>
      <div className={cx("relative whitespace-pre-wrap rounded-xl border border-surface-border bg-surface px-3.5 py-2.5 text-[13px] leading-[22px] text-foreground", !all && "max-h-[8.5rem] overflow-hidden")}>
        {request}
        {all ? null : <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-linear-to-b from-transparent to-surface" />}
      </div>
      <button type="button" aria-expanded={all} onClick={() => setAll((value) => !value)} className="mt-1.5 text-xs font-medium text-accent-strong hover:underline pointer-coarse:min-h-11">
        {all ? "Show less" : "Show all"}
      </button>
    </div>
  );
}

/** A labelled list of the draft, in small type. */
function DraftList({ label, items }: { label: string; items: readonly string[] }) {
  if (!items.length) return null;
  return (
    <div>
      <p className="mb-1.5 text-xs font-semibold text-foreground">{label}</p>
      <ul className="list-disc space-y-0.5 pl-5 text-[12.5px] leading-[21px] text-foreground">
        {items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The draft, laid out to decide on: what the mission carries, the mode, and
 * the actions. "Edit draft" shows the full fields in place; the mission is
 * created by the `form`-attached button, so "Keep as idea" and "Set aside"
 * (forms themselves) sit in the same row without nesting.
 */
export function DraftReady({
  draft,
  action,
  images,
  mockups,
  defaultMode,
  keepAsIdea,
  setAside,
}: {
  draft: Omit<ExplorationDraft, "at">;
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  images?: ReactNode;
  mockups: readonly MockupChoice[];
  defaultMode: MissionMode;
  keepAsIdea?: ReactNode;
  setAside: ReactNode;
}) {
  const formId = useId();
  const [editing, setEditing] = useState(false);
  const [state, formAction, pending] = useActionState(action, {} as ActionState);
  const { busy, setBusy } = useContext(DecisionLock);
  useEffect(() => setBusy(pending), [pending, setBusy]);
  return (
    <div className="space-y-4">
      <form id={formId} action={formAction} className="space-y-4">
        <div className={cx("space-y-4", editing && "hidden")}>
          <div>
            <p className="mb-1 text-xs font-semibold text-foreground">Mission</p>
            <p className="text-base font-semibold text-foreground">{draft.title || "Untitled mission"}</p>
          </div>
          <div>
            <p className="mb-1.5 text-xs font-semibold text-foreground">
              What to build <span className="font-normal text-muted-foreground">— the Product Owner reads only this, not the conversation</span>
            </p>
            <RequestExcerpt request={draft.request} />
          </div>
          <div className="grid gap-4 sm:grid-cols-[1.4fr_1fr]">
            <DraftList label="Acceptance criteria" items={draft.acceptanceCriteria} />
            <div className="space-y-3.5">
              {draft.impactedAreas.length ? (
                <div>
                  <p className="mb-1.5 text-xs font-semibold text-foreground">Expected areas</p>
                  <p className="flex flex-wrap gap-1.5">
                    {draft.impactedAreas.map((area) => (
                      <code key={area} className="break-all rounded bg-surface-alt px-1.5 py-px font-mono text-[11.5px] text-foreground">
                        {area}
                      </code>
                    ))}
                  </p>
                </div>
              ) : null}
              <DraftList label="Out of scope" items={draft.outOfScope} />
            </div>
          </div>
          {mockups.length ? (
            <p className="flex items-center gap-2 text-xs text-foreground">
              <span aria-hidden="true">✓</span>
              <span>
                Mockup carried: {mockups[0].title}{" "}
                <span className="text-muted">
                  {mockups[0].width}×{mockups[0].height}
                  {mockups.length > 1 ? ` · +${mockups.length - 1}` : ""}
                </span>
              </span>
            </p>
          ) : null}
        </div>
        <div className={cx("space-y-4", !editing && "hidden")}>
          <DraftFields draft={draft} images={images} mockups={mockups} />
        </div>
        <div className="rounded-xl bg-surface-alt px-3.5 py-3">
          <DraftModeChoice draft={draft} defaultMode={defaultMode} />
        </div>
      </form>
      <div className="flex flex-col gap-2.5 border-t border-surface-border pt-4 sm:flex-row sm:flex-wrap sm:items-center">
        <button type="submit" form={formId} disabled={pending || busy} className={cx(buttonClass("primary", "md"), "w-full font-semibold sm:w-auto pointer-coarse:min-h-11")}>
          {pending ? (
            <>
              <Spinner /> Creating the mission…
            </>
          ) : (
            "Create the mission"
          )}
        </button>
        <button type="button" aria-expanded={editing} onClick={() => setEditing((value) => !value)} className={cx(buttonClass("secondary", "sm"), "w-full sm:w-auto pointer-coarse:min-h-11")}>
          {editing ? "Close editor" : "Edit draft"}
        </button>
        <div className="flex flex-col gap-2 sm:ml-auto sm:flex-row sm:items-center">
          {keepAsIdea}
          {setAside}
        </div>
      </div>
      <ActionResult state={state} />
    </div>
  );
}

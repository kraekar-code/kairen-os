"use client";

import { useEffect, useId, useState, useTransition } from "react";
import {
  BRIEF_EMPTY_LABEL,
  BRIEF_SECTIONS,
  briefReadyMissing,
  briefSection,
  briefSectionText,
  isBriefReady,
  isBriefSectionFilled,
  STACK_CATEGORY_LABELS,
  type BriefProposal,
  type BriefSectionKey,
  type ProjectBrief,
} from "@/lib/control-plane/project-brief";
import type { ActionState } from "./action-state";
import { ActionResult, useFormActionState } from "./forms";
import { buttonClass, cx } from "./ui";

/**
 * The live Brief beside the "New idea with Veqi" conversation: its fixed
 * sections, each 'To discuss' until Veqi or the owner fills it, an inline
 * editor per section, and the 'Brief ready' indicator. Veqi's proposals on a
 * section the owner edited by hand show in the thread (`BriefProposalCard`).
 */

const FIELD = "w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-base text-foreground focus:border-accent focus:outline-none sm:text-sm";

/** 'Brief ready': green when Vision, Target, MVP scope and a selected screen are filled and the stack is validated; otherwise muted, naming what is missing. */
export function BriefReadyIndicator({ brief }: { brief?: ProjectBrief }) {
  const ready = isBriefReady(brief);
  const missing = briefReadyMissing(brief);
  return (
    <span
      data-brief-ready={ready ? "true" : "false"}
      title={ready ? undefined : `Missing: ${missing.join(", ")}`}
      className={cx(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold",
        ready ? "bg-success-soft text-success-strong" : "border border-surface-border bg-surface-alt text-muted-foreground",
      )}
    >
      <span aria-hidden className={cx("h-2 w-2 rounded-full", ready ? "bg-success" : "bg-muted")} />
      Brief ready
      <span className="sr-only">{ready ? ": yes" : `: no, missing ${missing.join(", ")}`}</span>
    </span>
  );
}

/** A section's content: its paragraph, its entries (numbered for the long-term plan), or exactly 'To discuss'. */
function SectionValue({ brief, sectionKey }: { brief?: ProjectBrief; sectionKey: BriefSectionKey }) {
  if (!isBriefSectionFilled(brief, sectionKey)) return <p className="text-sm italic text-muted-foreground">{BRIEF_EMPTY_LABEL}</p>;
  const state = brief?.sections[sectionKey];
  if (state?.text !== undefined) return <p className="whitespace-pre-wrap text-sm text-foreground [overflow-wrap:anywhere]">{state.text}</p>;
  const items = state?.items ?? [];
  const List = sectionKey === "longTermPlan" ? "ol" : "ul";
  return (
    <List className={cx("space-y-0.5 pl-5 text-sm text-foreground [overflow-wrap:anywhere]", List === "ol" ? "list-decimal" : "list-disc")}>
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </List>
  );
}

function SectionEditor({ brief, sectionKey, edit, onDone }: { brief?: ProjectBrief; sectionKey: BriefSectionKey; edit: (state: ActionState, form: FormData) => Promise<ActionState>; onDone: () => void }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(edit);
  const { label, kind, hint } = briefSection(sectionKey);
  const id = useId();
  const filled = isBriefSectionFilled(brief, sectionKey);
  useEffect(() => {
    if (state.ok) onDone();
  }, [state, onDone]);
  return (
    <form action={formAction} onSubmit={onSubmit} className="mt-2 flex flex-col gap-2">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {hint}
      </label>
      <textarea id={id} name="content" aria-label={label} defaultValue={filled ? briefSectionText(brief, sectionKey) : ""} rows={kind === "text" ? 3 : 4} required className={FIELD} />
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={pending} className={cx(buttonClass("primary", "sm"), "pointer-coarse:min-h-11")}>
          {pending ? "Saving…" : "Save"}
        </button>
        <button type="button" onClick={onDone} className={cx(buttonClass("ghost", "sm"), "pointer-coarse:min-h-11")}>
          Cancel
        </button>
        <ActionResult state={state} />
      </div>
    </form>
  );
}

function BriefSection({ brief, sectionKey, edit }: { brief?: ProjectBrief; sectionKey: BriefSectionKey; edit?: (section: BriefSectionKey, state: ActionState, form: FormData) => Promise<ActionState> }) {
  const [editing, setEditing] = useState(false);
  const { label } = briefSection(sectionKey);
  const handEdited = brief?.sections[sectionKey]?.handEdited === true;
  return (
    <li data-brief-section={sectionKey} className="border-b border-surface-border px-4 py-3 last:border-b-0">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-2 text-xs font-semibold uppercase tracking-widest text-muted-foreground">
          {label}
          {handEdited ? <span className="rounded-full bg-surface-alt px-1.5 py-px text-[10px] font-semibold normal-case tracking-normal text-muted-foreground">Edited by you</span> : null}
        </h3>
        {edit && !editing ? (
          <button type="button" onClick={() => setEditing(true)} aria-label={`Edit ${label}`} className={cx(buttonClass("ghost", "sm"), "pointer-coarse:min-h-11")}>
            Edit
          </button>
        ) : null}
      </div>
      <div className="mt-1">
        {edit && editing ? <SectionEditor brief={brief} sectionKey={sectionKey} edit={edit.bind(null, sectionKey)} onDone={() => setEditing(false)} /> : <SectionValue brief={brief} sectionKey={sectionKey} />}
      </div>
    </li>
  );
}

/** The Stack section: Veqi's proposed choices, each with its justification, and 'Validate stack' until the owner validates it. */
function StackSection({ brief, validate }: { brief?: ProjectBrief; validate?: () => Promise<ActionState> }) {
  const [state, setState] = useState<ActionState>({});
  const [pending, startTransition] = useTransition();
  const stack = brief?.stack;
  return (
    <li data-brief-section="stack" className="border-b border-surface-border px-4 py-3 last:border-b-0">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-2 text-xs font-semibold uppercase tracking-widest text-muted-foreground">
          Stack
          {stack?.validated ? <span className="rounded-full bg-success-soft px-1.5 py-px text-[10px] font-semibold normal-case tracking-normal text-success-strong">Validated</span> : null}
        </h3>
      </div>
      {stack && stack.choices.length > 0 ? (
        <>
          <ul className="mt-1 flex flex-col gap-1.5 text-sm [overflow-wrap:anywhere]">
            {stack.choices.map((choice) => (
              <li key={choice.category} data-stack-choice={choice.category}>
                <span className="text-muted-foreground">{STACK_CATEGORY_LABELS[choice.category]}:</span> <span className="font-medium text-foreground">{choice.name}</span>
                <p className="text-xs text-muted-foreground">{choice.justification}</p>
              </li>
            ))}
          </ul>
          {!stack.validated && validate ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={pending || state.ok === true}
                onClick={() => startTransition(async () => setState(await validate()))}
                className={cx(buttonClass("primary", "sm"), "pointer-coarse:min-h-11")}
              >
                {pending ? "Validating…" : "Validate stack"}
              </button>
              <ActionResult state={state} />
            </div>
          ) : null}
          {!stack.validated ? <p className="mt-1 text-xs text-muted-foreground">To change a choice, ask Veqi in the conversation.</p> : null}
        </>
      ) : (
        <p className="mt-1 text-sm italic text-muted-foreground">{BRIEF_EMPTY_LABEL}</p>
      )}
    </li>
  );
}

export function ProjectBriefPanel({
  brief,
  edit,
  validateStack,
}: {
  brief?: ProjectBrief;
  /** The hand edit of a section, bound to the session; none (a conversation not started yet) leaves the sections read-only. */
  edit?: (section: BriefSectionKey, state: ActionState, form: FormData) => Promise<ActionState>;
  /** 'Validate stack', bound to the session. */
  validateStack?: () => Promise<ActionState>;
}) {
  return (
    <section aria-label="Brief" className="flex min-h-0 flex-col">
      <header className="flex shrink-0 items-center justify-between gap-3 px-4 pt-4 pb-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Brief</h2>
        <BriefReadyIndicator brief={brief} />
      </header>
      {edit ? null : <p className="px-4 pb-2 text-xs text-muted-foreground">Veqi fills the brief as you talk. Send a first message to start it.</p>}
      <ul className="flex flex-col">
        {BRIEF_SECTIONS.map(({ key }) => (
          <BriefSection key={key} brief={brief} sectionKey={key} edit={edit} />
        ))}
        {/* Keyed by the proposal, so a new one offers 'Validate stack' again. */}
        <StackSection key={brief?.stack?.updatedAt ?? "none"} brief={brief} validate={validateStack} />
      </ul>
    </section>
  );
}

/** Veqi's proposed change on a section the owner edited by hand, in the thread: the new value and an Apply button. */
export function BriefProposalCard({ proposal, apply }: { proposal: BriefProposal; apply: (proposalId: string) => Promise<ActionState> }) {
  const [state, setState] = useState<ActionState>({});
  const [pending, startTransition] = useTransition();
  const { label } = briefSection(proposal.section);
  const brief: ProjectBrief = { sections: { [proposal.section]: { text: proposal.text, items: proposal.items, updatedAt: proposal.createdAt } }, proposals: [] };
  return (
    <div data-brief-proposal={proposal.id} className="flex flex-col gap-2 rounded-xl border border-l-2 border-surface-border border-l-accent bg-surface p-4">
      <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Veqi proposes a change to {label}</p>
      <p className="text-xs text-muted-foreground">You edited this section by hand, so Veqi left it as it is.</p>
      <SectionValue brief={brief} sectionKey={proposal.section} />
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={pending || state.ok === true}
          onClick={() => startTransition(async () => setState(await apply(proposal.id)))}
          className={cx(buttonClass("primary", "sm"), "w-full sm:w-auto pointer-coarse:min-h-11")}
        >
          {pending ? "Applying…" : state.ok ? "Applied" : "Apply"}
        </button>
        <ActionResult state={state} />
      </div>
    </div>
  );
}

"use client";

import { useActionState, useId, useState, type ReactNode } from "react";
import type { ActionState } from "./action-state";
import { ActionResult } from "./forms";
import { buttonClass, cx } from "./ui";

/**
 * The launch of a deep analysis from an exploration: what the Explorer
 * proposed, or what the human asks for, editable, with the model and the
 * ceiling in dollars. Nothing runs before "Launch the analysis": this form
 * is the human's approval of a long, costlier run (analyses.ts).
 */

export interface AnalysisDefaults {
  question: string;
  angles: string[];
  /** The model Claude Code runs on unless another is typed. */
  model: string;
  /** Offered in the field's list; any Claude model id is accepted. */
  models: ReadonlyArray<{ id: string; label: string }>;
  budgetUsd: number;
  maxBudgetUsd: number;
  maxTurns: number;
  /** What it may cost, already worded. */
  estimate: string;
  /** How the cost is billed, when it is worth saying. */
  billing?: string;
}

const FIELD = "w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 text-base text-foreground focus:border-accent focus:outline-none sm:text-sm";

function money(value: number): string {
  return Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`;
}

const MIN_BUDGET_USD = 1;

/** The ceiling one click of − or + leads to, a whole dollar away, or null past the bounds. */
export function stepBudget(budget: string, direction: 1 | -1, max: number): string | null {
  const current = Number.parseFloat(budget);
  const next = Number.isFinite(current) ? current + direction : MIN_BUDGET_USD;
  return next < MIN_BUDGET_USD || next > max ? null : String(Math.round(next * 100) / 100);
}

/**
 * The launch form: what to find out (or `subject`, the fields of an analysis
 * of an extension), the model and the ceiling. `submitLabel`, `pendingLabel` and
 * `landing` (where the report lands) word an analysis that is not the
 * conversation's own.
 */
export function AnalysisFields({
  defaults,
  launch,
  decline,
  onCancel,
  subject,
  submitLabel = "Launch the analysis",
  pendingLabel = "Starting the analysis…",
  landing = "its report lands in this conversation",
}: {
  defaults: AnalysisDefaults;
  launch: (state: ActionState, form: FormData) => Promise<ActionState>;
  decline?: () => Promise<ActionState>;
  onCancel?: () => void;
  subject?: ReactNode;
  submitLabel?: string;
  pendingLabel?: string;
  landing?: string;
}) {
  const id = useId();
  const [budget, setBudget] = useState(String(defaults.budgetUsd));
  const [state, formAction, pending] = useActionState(launch, {} as ActionState);
  const [declineState, declineAction, declining] = useActionState(async () => (decline ? decline() : {}), {} as ActionState);
  const ceiling = Number.parseFloat(budget);
  const less = stepBudget(budget, -1, defaults.maxBudgetUsd);
  const more = stepBudget(budget, 1, defaults.maxBudgetUsd);
  const label = (name: string, text: string, hint?: string) => (
    <label htmlFor={`${id}-${name}`} className="block text-xs font-semibold text-foreground">
      {text}
      {hint ? <span className="ml-1 font-normal text-muted-foreground">{hint}</span> : null}
    </label>
  );
  return (
    <div className="space-y-3">
      <form action={formAction} className="space-y-3">
        {subject ?? (
          <>
            <div className="space-y-1">
              {label("question", "What to find out")}
              <textarea id={`${id}-question`} name="question" defaultValue={defaults.question} rows={3} maxLength={4000} required className={FIELD} />
            </div>
            <div className="space-y-1">
              {label("angles", "What to cover", "— an area of the code to map, or an option to compare, per line")}
              <textarea id={`${id}-angles`} name="angles" defaultValue={defaults.angles.join("\n")} rows={3} className={FIELD} />
            </div>
          </>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            {label("model", "Model", "— any Claude model id")}
            <input id={`${id}-model`} name="model" defaultValue={defaults.model} list={`${id}-models`} maxLength={80} autoComplete="off" spellCheck={false} className={cx(FIELD, "font-mono")} />
            <datalist id={`${id}-models`}>
              {defaults.models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </datalist>
          </div>
          <div className="space-y-1">
            {label("budget", "Ceiling", "— in dollars")}
            <div className="flex items-center gap-2">
              <button type="button" aria-label="One dollar less" onClick={() => setBudget(less ?? budget)} disabled={less === null} className={cx(buttonClass("secondary", "sm"), "pointer-coarse:min-h-11")}>
                −
              </button>
              <div className="relative min-w-0 flex-1">
                <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-base text-muted-foreground sm:text-sm">
                  $
                </span>
                <input
                  id={`${id}-budget`}
                  name="budget"
                  type="number"
                  inputMode="decimal"
                  min={MIN_BUDGET_USD}
                  max={defaults.maxBudgetUsd}
                  step={1}
                  value={budget}
                  onChange={(event) => setBudget(event.target.value)}
                  required
                  className={cx(FIELD, "pl-7")}
                />
              </div>
              <button type="button" aria-label="One dollar more" onClick={() => setBudget(more ?? budget)} disabled={more === null} className={cx(buttonClass("secondary", "sm"), "pointer-coarse:min-h-11")}>
                +
              </button>
            </div>
          </div>
        </div>
        <div className="space-y-1 rounded-lg bg-surface-alt/70 px-3 py-2 text-xs leading-5 text-muted-foreground">
          <p>
            Claude Code reads the project&apos;s code on Kairen&apos;s runner, read-only, splitting the work between sub-agents: usually 10 to 30 minutes, at most 160. It stops at{" "}
            <span className="font-semibold text-foreground">{Number.isFinite(ceiling) && ceiling > 0 ? money(ceiling) : "the ceiling"}</span> or {defaults.maxTurns} turns, whichever comes first, and {landing}.
          </p>
          <p>{defaults.estimate}</p>
          {defaults.billing ? <p>{defaults.billing}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" disabled={pending || declining} className={buttonClass("primary", "sm")}>
            {pending ? pendingLabel : submitLabel}
          </button>
          {decline ? (
            <button type="submit" formAction={declineAction} formNoValidate disabled={pending || declining} className={buttonClass("ghost", "sm")}>
              {declining ? "Declining…" : "Not now"}
            </button>
          ) : null}
          {onCancel ? (
            <button type="button" onClick={onCancel} disabled={pending} className={buttonClass("ghost", "sm")}>
              Cancel
            </button>
          ) : null}
          <ActionResult state={state} errorsOnly />
          <ActionResult state={declineState} errorsOnly />
        </div>
      </form>
    </div>
  );
}

/** The Explorer's proposal under its answer: launch it as it stands, reworded, or decline it. */
export function AnalysisProposalCard({ defaults, launch, decline }: { defaults: AnalysisDefaults; launch: (state: ActionState, form: FormData) => Promise<ActionState>; decline: () => Promise<ActionState> }) {
  return (
    <section aria-label="Deep analysis proposed" className="mt-3 space-y-2 rounded-xl border border-accent/40 bg-accent-soft/30 p-4">
      <h3 className="text-sm font-semibold text-foreground">Deep analysis proposed</h3>
      <p className="text-xs text-muted-foreground">The Explorer suggests going further than this answer. Nothing runs until you launch it.</p>
      <AnalysisFields defaults={defaults} launch={launch} decline={decline} />
    </section>
  );
}

/** The human's own request for a deep analysis, folded until asked for. */
export function AnalysisLauncher({ defaults, launch }: { defaults: AnalysisDefaults; launch: (state: ActionState, form: FormData) => Promise<ActionState> }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[13px] font-semibold text-muted-foreground">Deep analysis</p>
          <p className="text-xs text-muted-foreground">Ask Claude Code to map the code in depth when a question needs more than one answer.</p>
        </div>
        <button type="button" onClick={() => setOpen(true)} className={cx(buttonClass("ghost", "sm"), "pointer-coarse:min-h-11")}>
          Open ▸
        </button>
      </div>
    );
  }
  return <AnalysisFields defaults={defaults} launch={launch} onCancel={() => setOpen(false)} />;
}

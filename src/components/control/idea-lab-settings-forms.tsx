"use client";

import { useId } from "react";
import { MAX_STATEMENT_LENGTH, PREFERENCE_KIND_LABEL } from "@/lib/idea-lab/preferences";
import { PREFERENCE_KINDS, type IdeaLabPreference } from "@/lib/idea-lab/strategist";
import type { ActionState } from "./action-state";
import { ActionButton, ActionResult, useFormActionState } from "./forms";
import { buttonClass, cx } from "./ui";

export type SettingsFormAction = (state: ActionState, form: FormData) => Promise<ActionState>;

const CONTROL = "h-8 min-w-0 rounded-lg border border-surface-border-strong bg-surface px-2.5 text-base text-foreground focus:border-accent focus:outline-none pointer-coarse:min-h-11 sm:text-xs";

/** One preference's kind and statement, editable, with Save and Delete. */
export function PreferenceForm({ preference, update, remove }: { preference: IdeaLabPreference; update: SettingsFormAction; remove: () => Promise<ActionState> }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(update);
  const id = useId();
  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <form action={formAction} onSubmit={onSubmit} className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center">
          <label htmlFor={`${id}-kind`} className="sr-only">
            Kind
          </label>
          <select id={`${id}-kind`} name="kind" defaultValue={preference.kind} className={cx(CONTROL, "w-full sm:w-32")}>
            {PREFERENCE_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {PREFERENCE_KIND_LABEL[kind]}
              </option>
            ))}
          </select>
          <label htmlFor={`${id}-statement`} className="sr-only">
            Preference
          </label>
          <input
            id={`${id}-statement`}
            name="statement"
            type="text"
            defaultValue={preference.statement}
            maxLength={MAX_STATEMENT_LENGTH}
            aria-invalid={state.error ? true : undefined}
            className={cx(CONTROL, "w-full flex-1")}
          />
          <button type="submit" disabled={pending} className={cx(buttonClass("secondary", "sm"), "self-start pointer-coarse:min-h-11 sm:self-auto")}>
            {pending ? "Saving…" : "Save"}
          </button>
        </form>
        <ActionButton action={remove} label="Delete" pendingLabel="Deleting…" variant="danger" size="sm" confirm={`Delete the preference “${preference.statement}”?`} />
      </div>
      <ActionResult state={state} errorsOnly />
    </div>
  );
}

/** The Instagram export's saved_collections.json, uploaded once: its "Ideas" posts become inspirations. */
export function HistoryImportForm({ action }: { action: SettingsFormAction }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-3 px-5 py-4">
      <label htmlFor="idea-lab-export" className="block text-xs font-medium text-muted-foreground">
        saved_collections.json (in your_instagram_activity/saved of the export)
      </label>
      <input
        id="idea-lab-export"
        name="export"
        type="file"
        accept=".json,application/json"
        required
        aria-invalid={state.field === "export" || undefined}
        className="block w-full min-w-0 text-base text-foreground file:mr-3 file:rounded-lg file:border file:border-surface-border-strong file:bg-surface-alt file:px-2.5 file:py-1.5 file:text-xs file:text-foreground pointer-coarse:min-h-11 sm:text-xs"
      />
      <div className="flex justify-end">
        <button type="submit" disabled={pending} className={cx(buttonClass("primary", "sm"), "pointer-coarse:min-h-11")}>
          {pending ? "Importing…" : "Import"}
        </button>
      </div>
      <ActionResult state={state} />
    </form>
  );
}

/** The Analyst's theme list, one per line. */
export function ThemeListForm({ themes, action }: { themes: readonly string[]; action: SettingsFormAction }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-3 px-5 py-4">
      <label htmlFor="idea-lab-themes" className="block text-xs font-medium text-muted-foreground">
        One theme per line
      </label>
      <textarea
        id="idea-lab-themes"
        name="themes"
        defaultValue={themes.join("\n")}
        rows={10}
        aria-invalid={state.field === "themes" || undefined}
        className="w-full rounded-lg border border-surface-border-strong bg-surface px-3 py-2 font-mono text-base text-foreground focus:border-accent focus:outline-none sm:text-sm"
      />
      <div className="flex justify-end">
        <button type="submit" disabled={pending} className={cx(buttonClass("primary", "sm"), "pointer-coarse:min-h-11")}>
          {pending ? "Saving…" : "Save themes"}
        </button>
      </div>
      <ActionResult state={state} />
    </form>
  );
}

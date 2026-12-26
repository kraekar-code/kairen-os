"use client";

import { useId, useState } from "react";
import type { ActionState } from "../action-state";
import { ActionButton, ActionResult, useFormActionState } from "../forms";
import { buttonClass, Card, cx } from "../ui";
import { FlagList, type FlagColumns, type FlagToggleTarget } from "./flag-row";
import type { FeatureFlagRow } from "@/lib/control-plane/feature-flags-admin";
import type { FlagGroup } from "@/lib/control-plane/domain/types";

/** The server actions of part 1 a group card runs: rename (form field "name") and ungroup, both at the page's revision (form field "revision"). */
export interface FlagGroupActions {
  rename: (slug: string, groupId: string, previous: ActionState, form: FormData) => Promise<ActionState>;
  ungroup: (slug: string, groupId: string, previous: ActionState, form: FormData) => Promise<ActionState>;
}

/**
 * One macro-feature group of the Flags page: a card whose header is a
 * disclosure (open by default; collapsing changes no data) with the group's
 * name, its flag count, a pill per release flag among its flags, and Rename
 * (an inline edit) and Ungroup (its flags move to Ungrouped) buttons.
 */
export function FlagGroupCard({ slug, group, rows, columns, target, revision, actions }: { slug: string; group: FlagGroup; rows: readonly FeatureFlagRow[]; columns: FlagColumns; target: FlagToggleTarget; revision: number; actions: FlagGroupActions }) {
  const listId = useId();
  const [open, setOpen] = useState(true);
  const [renaming, setRenaming] = useState(false);
  const rename = useFormActionState(async (previous, form) => {
    const result = await actions.rename(slug, group.id, previous, form);
    if (result.ok) setRenaming(false);
    return result;
  });
  const releaseFlags = rows.filter((row) => row.deliverable).map((row) => row.name);
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-surface-border bg-surface-alt px-5 py-3">
        <h2 className="min-w-0">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen((value) => !value)}
            className="flex min-w-0 items-center gap-2 rounded-lg text-left text-sm font-semibold text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-coarse:min-h-11"
          >
            <span aria-hidden="true" className={cx("inline-block w-3.5 text-center text-[11px] text-muted-foreground transition-transform", open ? "" : "-rotate-90")}>
              ▾
            </span>
            <span className="truncate">{group.name}</span>
          </button>
        </h2>
        <span className="whitespace-nowrap text-xs text-muted-foreground">
          {rows.length} {rows.length === 1 ? "flag" : "flags"}
        </span>
        {releaseFlags.map((flag) => (
          <span key={flag} data-release-flag={flag} className="whitespace-nowrap rounded-full bg-accent-soft px-2 py-px font-mono text-[11px] font-semibold text-accent-strong">
            {flag}
          </span>
        ))}
        <div className="ml-auto flex items-center gap-1">
          <button type="button" onClick={() => setRenaming((value) => !value)} aria-expanded={renaming} className={cx(buttonClass("ghost", "sm"), "pointer-coarse:min-h-11")}>
            Rename
          </button>
          <ActionButton
            action={() => {
              const form = new FormData();
              form.set("revision", String(revision));
              return actions.ungroup(slug, group.id, {}, form);
            }}
            label="Ungroup"
            pendingLabel="Ungrouping…"
            variant="ghost"
            size="sm"
            buttonClassName="text-danger-strong pointer-coarse:min-h-11"
            confirm={`Ungroup ${group.name}? Its ${rows.length === 1 ? "flag moves" : "flags move"} to Ungrouped; no flag is deleted.`}
          />
        </div>
      </div>
      {renaming ? (
        <form action={rename.formAction} onSubmit={rename.onSubmit} className="flex flex-wrap items-center gap-2 border-b border-surface-border px-5 py-3">
          <input type="hidden" name="revision" value={revision} />
          <label className="sr-only" htmlFor={`${listId}-name`}>
            Macro-feature name
          </label>
          <input
            id={`${listId}-name`}
            name="name"
            defaultValue={group.name}
            required
            maxLength={80}
            className="min-w-0 flex-1 rounded-lg border border-surface-border-strong bg-surface px-2.5 py-1.5 text-sm text-foreground pointer-coarse:min-h-11"
          />
          <button type="submit" disabled={rename.pending} className={cx(buttonClass("primary", "sm"), "pointer-coarse:min-h-11")}>
            {rename.pending ? "Saving…" : "Save"}
          </button>
          <button type="button" onClick={() => setRenaming(false)} className={cx(buttonClass("ghost", "sm"), "pointer-coarse:min-h-11")}>
            Cancel
          </button>
          <ActionResult state={rename.state} errorsOnly className="basis-full" />
        </form>
      ) : null}
      {rows.length === 0 ? (
        <p id={listId} hidden={!open} className="px-5 py-4 text-xs text-muted-foreground">
          No flag in this group yet.
        </p>
      ) : (
        <FlagList id={listId} hidden={!open} label={`${group.name} flags`} slug={slug} rows={rows} columns={columns} target={target} />
      )}
    </Card>
  );
}

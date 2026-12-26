"use client";

import Link from "next/link";
import type { ActionState } from "./action-state";
import { ActionResult, useFormActionState } from "./forms";
import { ReleaseFlagField } from "./release-flag-field";
import { Card, CardHeader, EmptyState, StatusBadge, buttonClass, cx } from "./ui";
import { isIntegrated } from "@/lib/control-plane/domain/mission-machine";
import type { Deliverable, Mission } from "@/lib/control-plane/domain/types";

/** Bug, improvement and chore missions that belong to no deliverable ride in the "Fixes & improvements" list. */
const FIX_TYPES: ReadonlySet<Mission["type"]> = new Set(["bug", "improvement", "chore"]);

export interface DeliverableGroup {
  deliverable: Deliverable;
  missions: Mission[];
  /** Missions of the deliverable that are merged (or further). */
  merged: number;
}

/** The deliverables with their missions and merged counts (one emptied by the owner is left out), and the unreleased fix-type missions that sit outside every deliverable. Pure. */
export function deliverableGroups(deliverables: readonly Deliverable[], missions: readonly Mission[]): { groups: DeliverableGroup[]; fixes: Mission[] } {
  const byNumber = new Map(missions.map((mission) => [mission.number, mission]));
  const grouped = new Set<number>();
  const groups = deliverables.filter((deliverable) => deliverable.missionNumbers.length > 0).map((deliverable) => {
    const members = deliverable.missionNumbers.map((number) => byNumber.get(number)).filter((mission): mission is Mission => mission !== undefined);
    for (const mission of members) grouped.add(mission.number);
    return { deliverable, missions: members, merged: members.filter((mission) => isIntegrated(mission.status)).length };
  });
  const fixes = missions.filter((mission) => FIX_TYPES.has(mission.type) && mission.status !== "released" && mission.status !== "cancelled" && !grouped.has(mission.number));
  return { groups, fixes };
}

type DeliverableAction = (previous: ActionState, form: FormData) => Promise<ActionState>;

/**
 * What ships next, grouped: each deliverable with its name, summary, "n/m
 * merged" count and missions, then the loose fixes. With the actions given,
 * the owner can rename a deliverable and move a mission into another
 * deliverable or out of every one; those edits are pinned (`deliverables.ts`).
 */
export function DeliverableList({
  slug,
  deliverables,
  missions,
  renameAction,
  moveAction,
  releaseFlagAction,
  modern = false,
}: {
  slug: string;
  deliverables: readonly Deliverable[];
  missions: readonly Mission[];
  /** Server Action bound to the project: `(deliverableId, previous, form)`. */
  renameAction?: (deliverableId: string, previous: ActionState, form: FormData) => Promise<ActionState>;
  /** Server Action bound to the project: `(missionNumber, previous, form)`. */
  moveAction?: (missionNumber: number, previous: ActionState, form: FormData) => Promise<ActionState>;
  /** Server Action bound to the project: `(deliverableId, previous, form)`. */
  releaseFlagAction?: (deliverableId: string, previous: ActionState, form: FormData) => Promise<ActionState>;
  /** The modern-light-tech flag is on: the restyled empty state, rows and inputs. */
  modern?: boolean;
}) {
  const { groups, fixes } = deliverableGroups(deliverables, missions);
  const targets = groups.map(({ deliverable }) => ({ id: deliverable.id, name: deliverable.name }));
  const move = (mission: Mission, current?: string) => (moveAction ? <MoveForm action={moveAction.bind(null, mission.number)} targets={targets.filter((target) => target.id !== current)} outOfAll={current !== undefined} label={`Move mission #${mission.number}`} modern={modern} /> : null);

  return (
    <Card>
      <CardHeader title="Deliverables" count={groups.length} description="What ships next, grouped by what the owner can release independently." />
      {groups.length === 0 ? modern ? <EmptyState title="No deliverable in progress." /> : <p className="px-5 py-4 text-sm text-muted-foreground">No deliverable in progress.</p> : null}
      <ul className="divide-y divide-surface-border">
        {groups.map(({ deliverable, missions: members, merged }) => (
          <li key={deliverable.id} className="px-5 py-4" data-deliverable={deliverable.id}>
            <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-foreground">{deliverable.name}</h3>
                {deliverable.summary ? <p className="mt-0.5 text-xs text-muted-foreground">{deliverable.summary}</p> : null}
              </div>
              <span className="shrink-0 rounded-full bg-surface-alt px-2 py-0.5 text-[11px] font-semibold tabular-nums text-muted-foreground">
                {merged}/{members.length} merged
              </span>
            </div>
            {renameAction ? <RenameForm action={renameAction.bind(null, deliverable.id)} name={deliverable.name} modern={modern} /> : null}
            {releaseFlagAction ? (
              <ReleaseFlagField action={releaseFlagAction.bind(null, deliverable.id)} deliverableName={deliverable.name} releaseFlag={deliverable.releaseFlag} proposedReleaseFlag={deliverable.proposedReleaseFlag} missionNumbers={deliverable.missionNumbers} updatedAt={deliverable.updatedAt} />
            ) : deliverable.releaseFlag ? (
              <p className="mt-2 text-xs text-muted-foreground">
                Release flag <code className={cx("rounded-full bg-surface-alt px-2 py-0.5 text-[11px] font-semibold text-foreground", modern && "font-mono")}>{deliverable.releaseFlag}</code>
              </p>
            ) : null}
            <ul className="mt-3 space-y-2">
              {members.map((mission) => (
                <MissionRow key={mission.id} slug={slug} mission={mission} modern={modern}>
                  {move(mission, deliverable.id)}
                </MissionRow>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {fixes.length > 0 ? (
        <div className="border-t border-surface-border px-5 py-4">
          <h3 className="text-sm font-semibold text-foreground">Fixes &amp; improvements</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">Bugs, improvements and chores that belong to no deliverable.</p>
          <ul className="mt-3 space-y-2">
            {fixes.map((mission) => (
              <MissionRow key={mission.id} slug={slug} mission={mission} modern={modern}>
                {move(mission)}
              </MissionRow>
            ))}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}

function MissionRow({ slug, mission, modern, children }: { slug: string; mission: Mission; modern: boolean; children?: React.ReactNode }) {
  return (
    <li className={cx("flex flex-col gap-2 text-sm sm:flex-row sm:items-center", modern && "-mx-2 rounded-lg px-2 py-1 transition-colors hover:bg-surface-alt")}>
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span className={isIntegrated(mission.status) ? "text-success-strong" : modern ? "text-muted-foreground" : "text-muted"} aria-hidden="true">
          {isIntegrated(mission.status) ? "✓" : "○"}
        </span>
        <Link href={`/projects/${slug}/missions/${mission.number}`} className={cx("min-w-0 flex-1 truncate hover:underline", modern && "text-foreground")}>
          Mission #{mission.number} — {mission.title}
        </Link>
        <StatusBadge status={mission.status} />
      </div>
      {children}
    </li>
  );
}

function RenameForm({ action, name, modern }: { action: DeliverableAction; name: string; modern: boolean }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  return (
    <form action={formAction} onSubmit={onSubmit} className="mt-2 flex flex-wrap items-center gap-2">
      <input
        name="name"
        defaultValue={name}
        required
        maxLength={120}
        aria-label={`Rename ${name}`}
        className={cx("min-w-0 flex-1 border border-surface-border-strong bg-surface px-2 py-1 text-xs text-foreground pointer-coarse:min-h-11", modern ? "rounded-lg" : "rounded-md")}
      />
      <button type="submit" disabled={pending} className={buttonClass("secondary", "sm") + " pointer-coarse:min-h-11"}>
        {pending ? "Saving…" : "Rename"}
      </button>
      <ActionResult state={state} className="basis-full" />
    </form>
  );
}

function MoveForm({ action, targets, outOfAll, label, modern }: { action: DeliverableAction; targets: { id: string; name: string }[]; outOfAll: boolean; label: string; modern: boolean }) {
  const { state, formAction, onSubmit, pending } = useFormActionState(action);
  if (targets.length === 0 && !outOfAll) return null;
  return (
    <form action={formAction} onSubmit={onSubmit} className="flex flex-wrap items-center gap-2">
      <select name="target" defaultValue="" aria-label={label} className={cx("min-w-0 max-w-full border border-surface-border-strong bg-surface px-1.5 py-1 text-xs text-foreground pointer-coarse:min-h-11", modern ? "rounded-lg" : "rounded-md")}>
        <option value="" disabled>
          Move to…
        </option>
        {targets.map((target) => (
          <option key={target.id} value={target.id}>
            {target.name}
          </option>
        ))}
        {outOfAll ? <option value="none">No deliverable</option> : null}
      </select>
      <button type="submit" disabled={pending} className={buttonClass("secondary", "sm") + " pointer-coarse:min-h-11"}>
        {pending ? "Moving…" : "Move"}
      </button>
      <ActionResult state={state} className="basis-full" />
    </form>
  );
}

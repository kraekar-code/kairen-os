import type { ActionState } from "./action-state";
import { ActionButton } from "./forms";

/**
 * What the owner can do with an active backlog item: open an exploration
 * seeded with it, or launch it as a mission. The Overview's Product Owner
 * recommends card renders this component, and the Backlog page's detail
 * panel the same two actions (`backlogPanelItemActions`), on the same
 * targets (`backlogItemTargets`); only the labels and placement differ.
 */

export interface BacklogItemTargets {
  explore: () => Promise<ActionState>;
  launch: () => Promise<ActionState>;
}

export interface BacklogItemActionLabels {
  explore: { label: string; pending: string };
  launch: { label: string; pending: string };
}

/** The Backlog page's detail panel: "Create mission" in its footer, "Open an exploration" in its Details tab. */
export const BACKLOG_PANEL_ACTION_LABELS: BacklogItemActionLabels = {
  explore: { label: "Open an exploration", pending: "Opening…" },
  launch: { label: "Create mission", pending: "Creating…" },
};

export const OVERVIEW_ACTION_LABELS: BacklogItemActionLabels = {
  explore: { label: "Explore", pending: "Opening…" },
  launch: { label: "Create mission", pending: "Creating…" },
};

export function BacklogItemActions({ targets, labels }: { targets: BacklogItemTargets; labels: BacklogItemActionLabels }) {
  return (
    <>
      <ActionButton action={targets.explore} label={labels.explore.label} pendingLabel={labels.explore.pending} size="sm" />
      <ActionButton action={targets.launch} label={labels.launch.label} pendingLabel={labels.launch.pending} variant="ghost" size="sm" />
    </>
  );
}

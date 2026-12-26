import { exploreBacklogItemAction, launchBacklogItemAction } from "@/app/(app)/actions";
import type { BacklogItemPanelActions } from "./backlog-board";
import { BACKLOG_PANEL_ACTION_LABELS, BacklogItemActions, OVERVIEW_ACTION_LABELS, type BacklogItemTargets } from "./backlog-item-actions";
import { ActionButton } from "./forms";

/** The two actions on an active backlog item, bound once for both screens. */
export function backlogItemTargets(slug: string, itemId: string): BacklogItemTargets {
  return { explore: exploreBacklogItemAction.bind(null, slug, itemId), launch: launchBacklogItemAction.bind(null, slug, itemId) };
}

/**
 * The Backlog page's detail-panel actions, on the same targets: "Create
 * mission" (primary, in the panel's footer) and "Open an exploration" (in its
 * Details tab).
 */
export function backlogPanelItemActions(slug: string, itemId: string): Pick<BacklogItemPanelActions, "launch" | "explore"> {
  const targets = backlogItemTargets(slug, itemId);
  const labels = BACKLOG_PANEL_ACTION_LABELS;
  return {
    launch: <ActionButton action={targets.launch} label={labels.launch.label} pendingLabel={labels.launch.pending} variant="primary" size="sm" />,
    explore: <ActionButton action={targets.explore} label={labels.explore.label} pendingLabel={labels.explore.pending} size="sm" />,
  };
}

/** The Overview's row actions: the same component and targets, labelled 'Explore', 'Create mission'. */
export function OverviewItemActions({ slug, itemId }: { slug: string; itemId: string }) {
  return <BacklogItemActions targets={backlogItemTargets(slug, itemId)} labels={OVERVIEW_ACTION_LABELS} />;
}

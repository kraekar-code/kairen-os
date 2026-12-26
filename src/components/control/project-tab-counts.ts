import { tabCounts, type TabCounts, type WorkspaceView } from "@/lib/control-plane/views";

/** The counters the project header shows beside its tabs, by tab segment. */
export function projectTabCounts(view: WorkspaceView): TabCounts {
  return tabCounts({
    activeMissions: view.summary.active,
    openExplorations: view.openExplorations.length,
    mergeQueue: view.mergePlan.steps.length,
    releaseReady: view.nextRelease?.status === "ready",
  });
}

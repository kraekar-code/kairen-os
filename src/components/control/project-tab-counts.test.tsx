import assert from "node:assert/strict";
import test from "node:test";
import { activeFromCounts, tabCounts, type WorkspaceView } from "@/lib/control-plane/views";
import { projectTabCounts } from "./project-tab-counts";

test("projectTabCounts gives the header's counters from the project's workspace", () => {
  const view = {
    summary: { active: 4 },
    openExplorations: [{}, {}],
    mergePlan: { steps: [{}, {}, {}] },
    nextRelease: { status: "ready" },
  } as unknown as WorkspaceView;
  assert.deepEqual(projectTabCounts(view), { missions: 4, explore: 2, "merge-queue": 3, releases: 1 });
  assert.equal(projectTabCounts({ ...view, nextRelease: null } as unknown as WorkspaceView).releases, undefined);
});

test("tabCounts builds the counters from minimal inputs, without a release counter unless one is ready", () => {
  assert.deepEqual(tabCounts({ activeMissions: 6, openExplorations: 3, mergeQueue: 1 }), { missions: 6, explore: 3, "merge-queue": 1, releases: undefined });
  assert.equal(tabCounts({ activeMissions: 0, openExplorations: 0, mergeQueue: 0, releaseReady: true }).releases, 1);
});

test("activeFromCounts counts the active missions as the project summary does", () => {
  const counts = [
    { status: "in_progress" as const, count: 2 },
    { status: "blocked" as const, count: 1 },
    { status: "ready_for_release" as const, count: 4 },
    { status: "released" as const, count: 5 },
    { status: "cancelled" as const, count: 1 },
  ];
  assert.equal(activeFromCounts(counts), 3);
  assert.equal(activeFromCounts([]), 0);
});

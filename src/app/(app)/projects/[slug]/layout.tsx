import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { branchMapAction } from "@/app/(app)/branch-map-actions";
import { BranchMap } from "@/components/control/branch-map";
import { AutoRefresh } from "@/components/control/navigation";
import { PlanWork } from "@/components/control/plan-work";
import { ProjectHeader } from "@/components/control/project-overview";
import { projectTabCounts } from "@/components/control/project-tab-counts";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { NotFoundError } from "@/lib/control-plane/service";
import type { WorkspaceView } from "@/lib/control-plane/views";
import { currentUser, loadWorkspace } from "../../data";
import { errorMessage } from "@/lib/error-message";

export async function generateMetadata({ params }: LayoutProps<"/projects/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  return { title: `${slug} — Kairen` };
}

/**
 * Faster polling while Kairen's own agents work; slow while waiting on GitHub,
 * CI or a merge. Each refresh re-reads the project, so neither is faster than
 * the agents' steps need; `AutoRefresh` slows down further while nothing moves.
 */
function refreshInterval(view: WorkspaceView): number | undefined {
  if (view.work.some((entry) => !entry.external)) return 10_000;
  if (view.missions.some((mission) => mission.status === "inbox" || mission.status === "refining" || (mission.status === "ready" && !mission.waiting))) return 10_000;
  if (view.missions.some((mission) => ["in_progress", "testing", "review"].includes(mission.status))) return view.github.connected ? 30_000 : 10_000;
  return undefined;
}

/** Changes whenever a mission, a decision or a run does: the refresh pace starts over. */
function refreshVersion(view: WorkspaceView): string {
  const latest = view.missions.reduce((max, mission) => (mission.updatedAt > max ? mission.updatedAt : max), "");
  return `${latest}|${view.openDecisions.length}|${view.runs[0]?.id ?? ""}`;
}

export default async function ProjectLayout({ children, params }: LayoutProps<"/projects/[slug]">) {
  const { slug } = await params;
  const user = await currentUser();
  let view: WorkspaceView;
  try {
    view = await loadWorkspace(user.id, slug);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const { project, summary } = view;
  // The branch map sits under the header, so it shows on every tab of the project.
  const [branchMap, planWork] = await Promise.all([getControlPlane().service.branchMap(user.id, slug), getControlPlane().service.planWork(project.id)]);

  // Opening a project is a heartbeat: sync GitHub and advance what can move (both throttled).
  if (project.status === "active") {
    after(async () => {
      try {
        await getControlPlane().service.heartbeat(project.id);
      } catch (error) {
        getControlPlane().logger.log("error", "control.advance_failed", { projectId: project.id, message: errorMessage(error) });
      }
    });
  }

  return (
    <div className="space-y-6 px-4 py-6 sm:px-6 lg:px-8">
      {/* The breadcrumb is in the app shell's header; this names the project there when the sidebar does not list it (archived). */}
      <ProjectHeader
        project={project}
        health={summary.health}
        usage={view.usage.total}
        github={view.github}
        tabCounts={projectTabCounts(view)}
      />
      <BranchMap initial={branchMap} refresh={branchMapAction.bind(null, slug)} slug={slug} />
      <PlanWork work={planWork} />
      <div>{children}</div>
      <AutoRefresh intervalMs={planWork.length > 0 ? 10_000 : refreshInterval(view)} version={`${refreshVersion(view)}|${planWork.length}`} />
    </div>
  );
}

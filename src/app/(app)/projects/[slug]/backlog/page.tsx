import { setBacklogItemPriorityAction, startBacklogAnalysisAction } from "@/app/(app)/actions";
import { BacklogPanel } from "@/components/control/backlog";
import { backlogPanelItemActions } from "@/components/control/backlog-actions";
import { BacklogPrioritySelect } from "@/components/control/backlog-priority";
import { ActionButton } from "@/components/control/forms";
import { backlogPriority } from "@/lib/control-plane/backlog";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { modernLightTechEnabled } from "@/lib/feature-flags";
import { currentUser, requestNow } from "../../../data";

/** The ROI-ranked backlog: the owner starts the analysis, then picks an idea and launches or keeps it. */
export default async function BacklogPage({ params }: PageProps<"/projects/[slug]/backlog">) {
  const { slug } = await params;
  const user = await currentUser();
  const { project, items, job } = await getControlPlane().service.backlog(user.id, slug);

  return (
    <BacklogPanel
      slug={project.slug}
      items={items}
      job={job}
      launch={
        <ActionButton
          action={startBacklogAnalysisAction.bind(null, project.slug)}
          label={job ? "Analyze again" : "Start the analysis"}
          pendingLabel="Starting…"
          variant="primary"
          size="sm"
          disabled={job?.status === "pending"}
        />
      }
      actions={(item) => ({
        ...backlogPanelItemActions(project.slug, item.id),
        priority: (
          <BacklogPrioritySelect
            key={backlogPriority(item) ?? "none"}
            value={backlogPriority(item)}
            clearable={!item.audit}
            action={setBacklogItemPriorityAction.bind(null, project.slug, item.id)}
          />
        ),
      })}
      now={requestNow()}
      modern={modernLightTechEnabled()}
    />
  );
}

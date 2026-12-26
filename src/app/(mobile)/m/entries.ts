import { currentUser, loadDashboard, loadWorkspace, requestNow } from "@/app/(app)/data";
import { attentionItems, type AttentionItem } from "@/lib/control-plane/attention";
import { autoApplyDocUpdatesEnabled } from "@/lib/feature-flags";

export interface MobileEntry {
  item: AttentionItem;
  slug: string;
  projectName: string;
  /** The developer hand-over the owner is looking at, for "hand over" on a stalled developer. */
  seen?: string;
}

/** The owner's open attention items across every active project, oldest first. */
export async function loadMobileEntries(): Promise<MobileEntry[]> {
  const user = await currentUser();
  const { projects } = await loadDashboard(user.id);
  const perProject = await Promise.all(
    projects.map(async ({ project }) => {
      const view = await loadWorkspace(user.id, project.slug);
      const items = attentionItems({ slug: project.slug, missions: view.missions, openDecisions: view.openDecisions, mergePlan: view.mergePlan, mergePolicy: project.settings.mergePolicy, autopilot: project.autopilot, now: new Date(requestNow()).toISOString(), autoApplyDocUpdates: autoApplyDocUpdatesEnabled() });
      return items.map((item): MobileEntry => ({ item, slug: project.slug, projectName: project.name, seen: view.missions.find((mission) => mission.id === item.mission?.id)?.dispatch?.at }));
    }),
  );
  return perProject.flat().sort((a, b) => a.item.at.localeCompare(b.item.at));
}

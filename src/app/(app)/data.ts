import { cache } from "react";
import { redirect } from "next/navigation";
import { type AuthenticatedIdentity, getAuthenticatedIdentity } from "@/lib/auth/server";
import type { AssistantSeat } from "@/components/control/assistant-chat";
import { agencySeats, type AgencySeat } from "@/components/control/settings-agency";
import { attentionCardOf, type AttentionCard } from "@/lib/control-plane/attention-card";
import { veqiAttentionCardsEnabled } from "@/lib/feature-flags";
import { seatModelLabel } from "@/lib/control-plane/agents/model-label";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { workflowsView } from "@/lib/control-plane/workflows";

/**
 * Per-request loaders shared by layouts and pages, deduplicated with React
 * `cache` so the sidebar and the page read the store once.
 */

/** Sends to the sign-in page whoever is not, or no longer, admitted: the proxy lets an old session through when accounts are separate. */
export const currentUser = cache(async (): Promise<AuthenticatedIdentity> => (await getAuthenticatedIdentity()) ?? redirect("/login"));

export const loadDashboard = cache(async (ownerId: string) => getControlPlane().service.dashboard(ownerId));

/**
 * The sidebar's projects: a few small queries, since every screen and every
 * auto-refresh renders it.
 */
export const loadSidebar = cache(async (ownerId: string) => getControlPlane().service.sidebar(ownerId));

/** The slug of the project open in the sidebar, as the owner left it. */
export const loadSidebarExpanded = cache(async (ownerId: string) => getControlPlane().service.sidebarExpandedSlug(ownerId));

/** The tab counters of every sidebar project, by slug, in one call: a few aggregated queries, never `loadWorkspace`. */
export const loadSidebarTabCounts = cache(async (ownerId: string) => getControlPlane().service.sidebarTabCounts(ownerId));

/** Built on demand: the Dashboard and Projects screens only need it when their filter is set to "Archived". */
export const loadArchivedProjects = cache(async (ownerId: string) => getControlPlane().service.archivedProjects(ownerId));

export const loadActivityFeed = cache(async (ownerId: string) => getControlPlane().service.activityFeed(ownerId, 100));

export const loadWorkspace = cache(async (ownerId: string, slug: string) => getControlPlane().service.workspace(ownerId, slug));

/** The project's stored deliverables, for the Releases page. */
export const loadDeliverables = cache(async (ownerId: string, slug: string) => getControlPlane().service.deliverables(ownerId, slug));

/** The Releases page: the default branch's commits production does not have yet. */
export const loadUnreleasedCommits = cache(async (ownerId: string, slug: string) => getControlPlane().service.unreleasedCommits(ownerId, slug));

/** The Flags page: the feature flags of the project's repository on its default and production branches. */
export const loadFeatureFlags = cache(async (ownerId: string, slug: string) => getControlPlane().service.featureFlags(ownerId, slug));

/** Every active mission and exploration of every project as workflow items, with the Workflows screen's figures; filter with `filterWorkflowItems`. */
export const loadWorkflows = cache(async (ownerId: string, now: number) => workflowsView({ ...(await getControlPlane().service.workflowInput(ownerId)), now }));

/** What changed since the owner's last visit; reading it records this visit, so it is read once per request. */
export const loadChangesSinceLastVisit = cache(async (ownerId: string, slug: string) => getControlPlane().service.changesSinceLastVisit(ownerId, slug));

/** The topbar bell: the latest notifications, newest first, and the unread count. */
export const loadNotifications = cache(async (ownerId: string) => getControlPlane().service.notifications(ownerId, { limit: 30 }));

/** The VAPID public key for browser push; null when push is not configured. */
export const loadPushPublicKey = cache((): string | null => getControlPlane().service.pushPublicKey() ?? null);

/** One clock reading per request, so every relative time on a screen agrees. */
export const requestNow = cache((): number => Date.now());

/**
 * Veqi's opening message in the dock: each active project's attention items
 * (by slug) as the cards show_attention_item builds, from attentionItems()
 * with no model call. Null while the ren-attention-cards flag is off, so the
 * dock shows no such message and nothing is read.
 */
export const loadDockAttention = cache(async (ownerId: string): Promise<Record<string, AttentionCard[]> | null> => {
  if (!veqiAttentionCardsEnabled()) return null;
  const byProject = await getControlPlane().service.attentionByProject(ownerId);
  return Object.fromEntries(Object.entries(byProject).map(([slug, items]) => [slug, items.map(attentionCardOf)]));
});

/** The owner team's seats for the Settings overlay's Agency tab; none when the team cannot be read, so the shell still renders. */
export const loadAgencySeats = cache(async (ownerId: string): Promise<AgencySeat[] | undefined> => {
  try {
    const { team, agents } = await getControlPlane().service.teamEditor(ownerId);
    return agencySeats(team, agents);
  } catch {
    return undefined;
  }
});

/** Who holds the Assistant seat on each active project (by slug), for the shell's dock; the seat is never substituted. */
export const loadAssistantSeats = cache(async (ownerId: string): Promise<Record<string, AssistantSeat>> => {
  const { service, agents } = getControlPlane();
  const projects = (await service.listProjects(ownerId)).filter((project) => project.status !== "archived");
  return Object.fromEntries(
    projects.map((project) => {
      const resolution = agents.resolve(project, "assistant");
      const seat: AssistantSeat = resolution.ok ? { available: true, agent: resolution.agent.label, modelLine: seatModelLabel({ ...resolution.assignment, effort: undefined }, [resolution.agent]) } : { available: false, reason: resolution.reason };
      return [project.slug, seat];
    }),
  );
});

import { AttentionActions } from "@/components/control/attention-actions";
import { createDesignSystemUpdateMissionAction, refreshBacklogAction } from "@/app/(app)/actions";
import { ExtensionSlot } from "@/extensions/slots";
import { OverviewItemActions } from "@/components/control/backlog-actions";
import { ActionButton } from "@/components/control/forms";
import { PoRecommends } from "@/components/control/po-recommends";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { AttentionStrip, NextOutcome, OverviewStatusLine, SinceLastVisit } from "@/components/control/project-overview";
import { usageRecords } from "@/lib/control-plane/ai-usage";
import { teamWithDefaults } from "@/lib/control-plane/agents/catalog";
import { InMotion } from "@/components/control/in-motion";
import { LegacyInMotion } from "@/components/control/in-motion-legacy";
import { autoApplyDocUpdatesEnabled, modernLightTechEnabled } from "@/lib/feature-flags";
import { aiTeamNow, briefing, MAX_RECOMMENDATIONS, nextOutcome, recommendations, statusLine } from "@/lib/control-plane/command-center";
import { attentionItems } from "@/lib/control-plane/attention";
import { designSystemNotice, inMotion, pendingFlagRows } from "@/lib/control-plane/overview";
import { currentUser, loadChangesSinceLastVisit, loadWorkspace, requestNow } from "../../data";

export const maxDuration = 300;

export default async function ProjectOverviewPage({ params }: PageProps<"/projects/[slug]">) {
  const { slug } = await params;
  const user = await currentUser();
  const view = await loadWorkspace(user.id, slug);
  const { project, missions } = view;
  const now = requestNow();
  const attention = attentionItems({ slug, missions, openDecisions: view.openDecisions, mergePlan: view.mergePlan, mergePolicy: project.settings.mergePolicy, autopilot: project.autopilot, now: new Date(now).toISOString(), autoApplyDocUpdates: autoApplyDocUpdatesEnabled() });

  const developer = teamWithDefaults(project.team, view.agents).find((seat) => seat.role === "developer")?.agentId ?? "claude-code";
  const records = usageRecords({ projectId: project.id, missions, runs: view.runUsage, developerAgentId: developer, models: view.agents.flatMap((agent) => agent.models) });
  const center = { missions, attention, releases: view.releases, usage: records, decisions: view.openDecisions, now };
  // Loading the changes also records this visit.
  const [changes, backlog] = await Promise.all([loadChangesSinceLastVisit(user.id, slug), getControlPlane().service.backlog(user.id, slug)]);
  const brief = briefing(center, project.name);
  const recommended = recommendations(center).slice(0, MAX_RECOMMENDATIONS);
  const notice = designSystemNotice(project);
  const motion = inMotion({ project, agents: view.agents, missions, attention, usageByMission: view.usage.byMission, explorations: view.openExplorations, progress: view.progress });
  const team = aiTeamNow({ missions, progress: view.progress, usage: records, now });
  const modern = modernLightTechEnabled();
  const Motion = modern ? InMotion : LegacyInMotion;

  return (
    <div className="space-y-5">
      <OverviewStatusLine segments={statusLine(brief, attention.length)} />
      <AttentionStrip
        items={attention}
        recommendations={recommended}
        designSystem={notice}
        slug={slug}
        now={now}
        attentionActions={(item) => <AttentionActions item={item} slug={slug} />}
        designSystemAction={createDesignSystemUpdateMissionAction.bind(null, slug)}
      />
      <NextOutcome outcome={nextOutcome(center, brief.allClear)} flags={pendingFlagRows(slug, missions, view.releases)} slug={slug} modern={modern} />
      <Motion motion={motion} slug={slug} now={now} nextAction={team.next?.text} />
      <PoRecommends
        slug={slug}
        items={backlog.items}
        analysis={backlog.analysis}
        now={now}
        refresh={<ActionButton action={refreshBacklogAction.bind(null, slug)} label="↻ Refresh" pendingLabel="Starting…" size="sm" disabled={backlog.analysis.kind === "running"} />}
        actions={(item) => <OverviewItemActions slug={slug} itemId={item.id} />}
      />
      <ExtensionSlot name="project-overview" userId={user.id} slug={slug} />
      <SinceLastVisit changes={changes} now={now} modern={modern} />
    </div>
  );
}

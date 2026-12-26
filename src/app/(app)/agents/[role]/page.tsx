import type { Metadata } from "next";
import { AgentDetail, agentRoleParam } from "@/components/control/agent-detail";
import { developerTaskPreview } from "@/lib/control-plane/agents/github-coding-agent";
import { rolePrompts } from "@/lib/control-plane/agents/language-model";
import { seatModelLabel } from "@/lib/control-plane/agents/model-label";
import { seatTakesInstructions } from "@/lib/control-plane/agents/seat-instructions";
import { parseUsagePeriod, roleKpis, roleKpiTrends, roleRecords, usageReport, type RoleKpis, type RoleKpiTrend, type RoleKpiTrendKey, type UsageReport } from "@/lib/control-plane/ai-usage";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { veqiMultiChannelEnabled } from "@/lib/feature-flags";
import { updateSeatAction, updateSeatInstructionsAction } from "../../actions";
import { currentUser, loadDashboard, requestNow } from "../../data";

export const metadata: Metadata = { title: "Agent — Kairen" };

/** One role across every project: its seat, its usage over the period and its quality KPIs. Not one of the team's roles: not found. */
export default async function AgentPage({ params, searchParams }: PageProps<"/agents/[role]">) {
  const role = agentRoleParam((await params).role);
  const user = await currentUser();
  const service = getControlPlane().service;
  // Unreadable recommendations: the page says so and still renders.
  const [{ projects, usage }, editor, recommendations] = await Promise.all([
    loadDashboard(user.id),
    service.teamEditor(user.id),
    service.recommendations(user.id, { role }).catch(() => undefined),
  ]);
  const period = parseUsagePeriod((await searchParams).period);
  const now = requestNow();
  const seat = editor.team.find((assignment) => assignment.role === role);
  const missions = projects.flatMap((project) => project.missions);
  // Unreadable records: the page says usage is unavailable and still shows the seat.
  let report: UsageReport | undefined;
  let kpis: RoleKpis | undefined;
  let trends: Record<RoleKpiTrendKey, RoleKpiTrend> | undefined;
  if (usage) {
    try {
      report = usageReport(roleRecords(usage, role), period, now);
      kpis = roleKpis(usage, missions, role, period, now);
      trends = roleKpiTrends(usage, missions, role, period, now);
    } catch {
      report = undefined;
      kpis = undefined;
      trends = undefined;
    }
  }

  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <AgentDetail
        role={role}
        modelLine={seat ? seatModelLabel(seat, editor.agents) : undefined}
        report={report}
        kpis={kpis}
        trends={trends}
        period={period}
        prompts={rolePrompts(role)}
        taskPreview={role === "developer" ? developerTaskPreview() : undefined}
        seatEditor={{ action: updateSeatAction.bind(null, role), agents: editor.agents, seat, revision: editor.revision }}
        seatInstructions={seat && seatTakesInstructions(seat) ? { action: updateSeatInstructionsAction.bind(null, role), instructions: seat.instructions, revision: editor.revision } : undefined}
        communicationHref={role === "assistant" && veqiMultiChannelEnabled() ? "/agents/assistant/communication" : undefined}
        veqiHref={role === "assistant" ? "/veqi/settings" : undefined}
        recommendations={recommendations}
      />
    </div>
  );
}

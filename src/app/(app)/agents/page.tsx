import type { Metadata } from "next";
import { AgentsTeam, PeriodSwitch, teamRoster } from "@/components/control/control-center";
import { AutoRefresh } from "@/components/control/navigation";
import { PageHeader } from "@/components/control/ui";
import { TEAM_ROLES } from "@/lib/control-plane/agents/catalog";
import { seatModelLabel } from "@/lib/control-plane/agents/model-label";
import { DEFAULT_USAGE_PERIOD, parseUsagePeriod, usageReportsByRole, type AIUsageRecord, type UsagePeriod, type UsageReport } from "@/lib/control-plane/ai-usage";
import type { AgentRole } from "@/lib/control-plane/domain/types";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { currentUser, loadDashboard, requestNow } from "../data";

export const metadata: Metadata = { title: "Agents — Kairen" };

/** Each role's usage report; none when the records cannot be read, so the cards say usage is unavailable and still render. */
function roleReports(usage: readonly AIUsageRecord[] | undefined, period: UsagePeriod, now: number): Map<AgentRole, UsageReport> | undefined {
  if (!usage) return undefined;
  try {
    return usageReportsByRole(usage, TEAM_ROLES, period, now);
  } catch {
    return undefined;
  }
}

/** The AI team across every project: who fills each role, what it works on and what it spent. Each card opens its role's page, where its seat is edited. */
export default async function AgentsOverviewPage({ searchParams }: PageProps<"/agents">) {
  const user = await currentUser();
  const [{ roster, usage, kpis }, editor] = await Promise.all([loadDashboard(user.id), getControlPlane().service.teamEditor(user.id)]);
  const period = parseUsagePeriod((await searchParams).period);
  const reports = roleReports(usage, period, requestNow());
  // One line per role, from the owner team's one seat for it: never several agents joined.
  const modelLines = new Map(editor.team.map((seat) => [seat.role, seatModelLabel(seat, editor.agents)]));

  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <AutoRefresh intervalMs={kpis.agentsWorking > 0 ? 15_000 : undefined} />
      <PageHeader
        eyebrow="Control center"
        title="Agents"
        description="Your AI team across every project: who fills each role, what it is working on right now and what it spent. Open a role to change its model."
        actions={<PeriodSwitch period={period} href={(option) => (option === DEFAULT_USAGE_PERIOD ? "/agents" : `/agents?period=${option}`)} />}
      />
      <AgentsTeam roster={teamRoster(roster, TEAM_ROLES)} modelLines={modelLines} reports={reports} period={period} />
    </div>
  );
}

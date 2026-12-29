import type { Metadata } from "next";
import Link from "next/link";
import { AgentFlow, type FlowSeat } from "@/components/control/agent-flow";
import { AgentsTeam, PeriodSwitch, teamRoster } from "@/components/control/control-center";
import { AutoRefresh } from "@/components/control/navigation";
import { cx, PageHeader } from "@/components/control/ui";
import { ROLE_INFO, TEAM_ROLES } from "@/lib/control-plane/agents/catalog";
import { agentNature } from "@/lib/control-plane/agents/flow";
import { seatModelLabel } from "@/lib/control-plane/agents/model-label";
import { DEFAULT_USAGE_PERIOD, parseUsagePeriod, usageReportsByRole, type AIUsageRecord, type UsagePeriod, type UsageReport } from "@/lib/control-plane/ai-usage";
import type { AgentRole, MissionStatus } from "@/lib/control-plane/domain/types";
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

const VIEWS = [
  { id: "flow", label: "Flow", href: "/agents" },
  { id: "list", label: "List", href: "/agents?view=list" },
] as const;

function ViewSwitch({ view }: { view: (typeof VIEWS)[number]["id"] }) {
  return (
    <nav aria-label="Agents view" className="inline-flex rounded-lg border border-surface-border bg-surface-alt/60 p-0.5">
      {VIEWS.map((option) => (
        <Link
          key={option.id}
          href={option.href}
          aria-current={option.id === view ? "page" : undefined}
          className={cx("inline-flex items-center rounded-md px-3 py-1 text-xs font-medium transition-colors pointer-coarse:min-h-11", option.id === view ? "bg-surface-elevated text-foreground shadow-sm dark:ring-1 dark:ring-surface-border-strong" : "text-muted-foreground hover:text-foreground")}
        >
          {option.label}
        </Link>
      ))}
    </nav>
  );
}

/** The AI team across every project: the flow a mission goes through, or each role's activity and spend. Each agent opens its own page, where it is set up. */
export default async function AgentsOverviewPage({ searchParams }: PageProps<"/agents">) {
  const user = await currentUser();
  const { service, agents: runtime } = getControlPlane();
  const [{ projects, roster, usage, kpis }, editor] = await Promise.all([loadDashboard(user.id), service.teamEditor(user.id)]);
  const query = await searchParams;
  const view = query.view === "list" ? "list" : "flow";
  const period = parseUsagePeriod(query.period);
  // The seats the work really takes: on the owner's Claude plan, not always the saved ones.
  const seats = new Map<AgentRole, FlowSeat>(runtime.runningSeats(user.id, editor.team).map(({ seat, agents }) => [seat.role, { nature: agentNature(seat, agents), modelLine: seatModelLabel(seat, agents) }]));
  const suggested = editor.learning?.suggestions.length ?? 0;
  const statusCounts: Partial<Record<MissionStatus, number>> = {};
  for (const mission of projects.flatMap((project) => project.missions)) statusCounts[mission.status] = (statusCounts[mission.status] ?? 0) + 1;

  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <AutoRefresh intervalMs={kpis.agentsWorking > 0 ? 15_000 : undefined} />
      <PageHeader
        eyebrow="Control center"
        title="Agents"
        description={view === "flow" ? "How a mission moves through your AI team, and what is really running behind each agent. Open one to set it up." : "What each agent is working on right now and what it spent, across every project."}
        actions={
          <>
            {view === "list" ? <PeriodSwitch period={period} href={(option) => (option === DEFAULT_USAGE_PERIOD ? "/agents?view=list" : `/agents?view=list&period=${option}`)} /> : null}
            <ViewSwitch view={view} />
          </>
        }
      />
      {suggested > 0 ? (
        <p role="status" className="flex flex-col gap-2 rounded-xl bg-warning-soft px-4 py-3 text-xs leading-5 text-warning-strong sm:flex-row sm:items-center sm:justify-between">
          <span>
            {suggested === 1 ? "A skill is" : `${suggested} skills are`} suggested for {ROLE_INFO.developer.firstName}, from defects sent back several times.
          </span>
          <Link href="/agents/developer#suggested-skills" className="font-semibold underline underline-offset-2">
            Read {suggested === 1 ? "it" : "them"}
          </Link>
        </p>
      ) : null}
      {view === "flow" ? (
        <AgentFlow roster={roster} seats={seats} statusCounts={statusCounts} />
      ) : (
        <AgentsTeam roster={teamRoster(roster, TEAM_ROLES)} modelLines={new Map([...seats].flatMap(([role, seat]) => (seat.modelLine ? [[role, seat.modelLine] as const] : [])))} reports={roleReports(usage, period, requestNow())} period={period} />
      )}
    </div>
  );
}

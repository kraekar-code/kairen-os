import type { Metadata } from "next";
import { AgentDetail, agentRoleParam, agentTabParam } from "@/components/control/agent-detail";
import { developerTaskPreview } from "@/lib/control-plane/agents/github-coding-agent";
import { rolePrompts } from "@/lib/control-plane/agents/language-model";
import { seatModelLabel } from "@/lib/control-plane/agents/model-label";
import { agentNature } from "@/lib/control-plane/agents/flow";
import { roleTakesArticles, teamWithLibrary } from "@/lib/control-plane/agents/library";
import { seatTakesInstructions, withSeatInstructions } from "@/lib/control-plane/agents/seat-instructions";
import { parseUsagePeriod, roleKpis, roleKpiTrends, roleRecords, usageReport, type RoleKpis, type RoleKpiTrend, type RoleKpiTrendKey, type UsageReport } from "@/lib/control-plane/ai-usage";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { veqiMultiChannelEnabled } from "@/lib/feature-flags";
import { addSuggestedSkillAction, deleteArticleAction, dismissSuggestedSkillAction, saveArticleAction, setArticleRoleAction, suggestSkillsAction, updateSeatAction, updateSeatInstructionsAction } from "../../actions";
import { currentUser, loadDashboard, requestNow } from "../../data";

export const metadata: Metadata = { title: "Agent — Kairen" };

/** One role across every project: how it is set up, its latest runs, its usage over the period and its quality KPIs. Not one of the team's roles: not found. */
export default async function AgentPage({ params, searchParams }: PageProps<"/agents/[role]">) {
  const role = agentRoleParam((await params).role);
  const user = await currentUser();
  const { service, agents: runtime } = getControlPlane();
  const query = await searchParams;
  const tab = agentTabParam(query.tab);
  // Unreadable recommendations or runs: the page says so and still renders.
  const [{ projects, usage }, editor, recommendations, runs] = await Promise.all([
    loadDashboard(user.id),
    service.teamEditor(user.id),
    service.recommendations(user.id, { role }).catch(() => undefined),
    tab === "runs" ? service.roleRuns(user.id, role).catch(() => undefined) : undefined,
  ]);
  const period = parseUsagePeriod(query.period);
  const now = requestNow();
  const seat = editor.team.find((assignment) => assignment.role === role);
  // The seat the work really takes: on the owner's Claude plan, not always the saved one.
  const running = runtime.runningSeats(user.id, teamWithLibrary({ team: editor.team, library: editor.library })).find((entry) => entry.seat.role === role);
  // Unreadable runs: the articles are listed without their effect.
  const effects =
    tab === "setup" && roleTakesArticles(role)
      ? await service.articleEffects(user.id, role, editor.library.filter((article) => article.roles.includes(role)).map((article) => article.id)).catch(() => undefined)
      : undefined;
  const savedLine = seat ? seatModelLabel(seat, editor.agents) : undefined;
  const modelLine = running ? seatModelLabel(running.seat, running.agents) : undefined;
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
        tab={tab}
        nature={agentNature(running?.seat, running?.agents ?? [])}
        modelLine={modelLine}
        runsAs={role !== "assistant" && modelLine !== savedLine ? modelLine : undefined}
        runs={runs}
        now={now}
        report={report}
        kpis={kpis}
        trends={trends}
        period={period}
        prompts={rolePrompts(role)}
        taskPreview={role === "developer" ? developerTaskPreview() : undefined}
        additions={withSeatInstructions("", running?.seat) || undefined}
        library={roleTakesArticles(role) ? { library: editor.library, revision: editor.revision, effects, save: saveArticleAction, setRole: setArticleRoleAction, remove: deleteArticleAction } : undefined}
        suggestions={
          role === "developer"
            ? { suggestions: editor.learning?.suggestions ?? [], revision: editor.revision, unavailable: await service.skillSuggestionsUnavailable(user.id), save: saveArticleAction, look: suggestSkillsAction, add: addSuggestedSkillAction, dismiss: dismissSuggestedSkillAction }
            : undefined
        }
        seatEditor={{ action: updateSeatAction.bind(null, role), agents: editor.agents, seat, revision: editor.revision }}
        seatInstructions={seat && seatTakesInstructions(seat) ? { action: updateSeatInstructionsAction.bind(null, role), instructions: seat.instructions, revision: editor.revision } : undefined}
        communicationHref={role === "assistant" && veqiMultiChannelEnabled() ? "/agents/assistant/communication" : undefined}
        veqiHref={role === "assistant" ? "/veqi/settings" : undefined}
        recommendations={recommendations}
      />
    </div>
  );
}

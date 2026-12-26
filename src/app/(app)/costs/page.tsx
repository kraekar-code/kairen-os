import { deploymentEnvironment } from "@/lib/accounts";
import { canViewSpend } from "@/lib/spend/sources";
import type { Metadata } from "next";
import Link from "next/link";
import { ChangeBadge, CostTrend, formatSpent, ModelUsage, PeriodSwitch, UsageTable } from "@/components/control/control-center";
import { CostRecommendations } from "@/components/control/cost-recommendations";
import { FilterSelect } from "@/components/control/filters";
import { Card, CardHeader, PageHeader, Stat } from "@/components/control/ui";
import { formatTokens, RoundUsageTable } from "@/components/control/usage";
import { AGENT_DEFINITIONS, roleDisplayName, TEAM_ROLES } from "@/lib/control-plane/agents/catalog";
import { DEFAULT_USAGE_PERIOD, groupUsage, parseUsagePeriod, PERIOD_INFO, usageReport, withinPeriod, type UsagePeriod } from "@/lib/control-plane/ai-usage";
import { VEQI_AGENT, type AgentRole } from "@/lib/control-plane/domain/types";
import { totalTokens, usageByRound } from "@/lib/control-plane/usage";
import { currentUser, loadDashboard, requestNow } from "../data";

export const metadata: Metadata = { title: "Costs — Kairen" };

type CostsQuery = {
  period?: UsagePeriod;
  project?: string;
  agent?: AgentRole;
  model?: string;
};

function single(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function costsHref(query: CostsQuery): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value && !(key === "period" && value === DEFAULT_USAGE_PERIOD)) params.set(key, value);
  const search = params.toString();
  return search ? `/costs?${search}` : "/costs";
}

/** Tokens and cost of every model call Kairen's agents made, filtered by project, agent, model and period. */
export default async function CostsPage({ searchParams }: PageProps<"/costs">) {
  const user = await currentUser();
  const { projects, usage } = await loadDashboard(user.id);
  const now = requestNow();
  const params = await searchParams;

  const period = parseUsagePeriod(params.period);
  const project = projects.find((card) => card.project.slug === single(params.project))?.project;
  const role = TEAM_ROLES.find((candidate) => candidate === single(params.agent));
  const model = single(params.model);
  const query: CostsQuery = { period: period === DEFAULT_USAGE_PERIOD ? undefined : period, project: project?.slug, agent: role, model };
  const filtered = usage.filter((record) => (!project || record.projectId === project.id) && (!role || record.role === role) && (!model || record.modelLabel === model));
  const filteredBy = [project?.name, role && roleDisplayName(role), model].filter(Boolean);

  const report = usageReport(filtered, period, now);
  const inPeriod = withinPeriod(filtered, period, now);
  const { total } = report;

  const projectsById = new Map(projects.map(({ project: entry }) => [entry.id, entry]));
  const missions = new Map(projects.flatMap(({ project: entry, missions: list }) => list.map((mission) => [mission.id, { mission, project: entry }] as const)));
  const models = [...new Set(usage.map((record) => record.modelLabel))].sort((a, b) => a.localeCompare(b));
  const agentLabel = (agentId: string) => AGENT_DEFINITIONS.find((agent) => agent.id === agentId)?.label ?? (agentId === VEQI_AGENT ? "Veqi" : agentId);

  return (
    <div className="space-y-5 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader
        eyebrow="Control center"
        title="Costs"
        description="Tokens and estimated cost of every model call Kairen's agents made, and the developer runs they reported from GitHub."
        actions={
          canViewSpend(user.email, deploymentEnvironment()) ? (
            <Link href="/costs/spend" className="text-xs font-medium text-accent-strong hover:underline">
              Every AI bill, all applications →
            </Link>
          ) : undefined
        }
      />

      <Card className="p-4">
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex flex-col gap-1 text-[11px] font-medium text-muted-foreground">
            Period
            <PeriodSwitch period={period} href={(option) => costsHref({ ...query, period: option })} />
          </div>
          <div className="grid min-w-0 flex-1 grid-cols-1 gap-3 sm:grid-cols-3">
            <FilterSelect name="project" label="Project" value={project?.slug ?? ""} options={projects.map(({ project: entry }) => ({ value: entry.slug, label: entry.name }))} basePath="/costs" query={query} />
            <FilterSelect name="agent" label="Agent" value={role ?? ""} options={TEAM_ROLES.map((entry) => ({ value: entry, label: roleDisplayName(entry) }))} basePath="/costs" query={query} />
            <FilterSelect name="model" label="Model" value={model ?? ""} options={models.map((entry) => ({ value: entry, label: entry }))} basePath="/costs" query={query} />
          </div>
          {filteredBy.length ? (
            <Link href={costsHref({ period: query.period })} className="pb-1.5 text-xs font-medium text-accent-strong hover:underline">
              Clear filters
            </Link>
          ) : null}
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Stat label={`Cost · ${PERIOD_INFO[period].short}`} value={formatSpent(total)} hint={report.change ? <ChangeBadge change={report.change} period={period} withContext /> : "No earlier period to compare"} tone="accent" />
        <Stat
          label={`Tokens · ${PERIOD_INFO[period].short}`}
          value={formatTokens(totalTokens(total))}
          hint={`${formatTokens(total.inputTokens)} in · ${formatTokens(total.outputTokens)} out · ${formatTokens(total.cacheReadTokens + total.cacheWriteTokens)} cache`}
        />
        <Stat label="Model calls" value={total.calls} hint={total.unpricedCalls ? `${total.unpricedCalls} without a known price, left out of the cost` : "All priced from list prices"} />
      </div>
      {filteredBy.length ? <p className="-mt-2 text-xs text-muted-foreground">Filtered by {filteredBy.join(" · ")}.</p> : null}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title="Cost trend" description={`Tokens and cost, ${PERIOD_INFO[period].label.toLowerCase()}`} />
          <CostTrend report={report} />
        </Card>
        <Card>
          <CardHeader title="Model usage" description={PERIOD_INFO[period].label} />
          <ModelUsage groups={groupUsage(inPeriod, (record) => record.modelLabel)} />
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="By project" />
          <UsageTable
            nameHeader="Project"
            rows={groupUsage(inPeriod, (record) => record.projectId).map((group) => ({ ...group, label: projectsById.get(group.key)?.name ?? "Archived project", href: projectsById.has(group.key) ? costsHref({ ...query, project: projectsById.get(group.key)!.slug }) : undefined }))}
          />
        </Card>
        <Card>
          <CardHeader title="By agent" description="The role on the team that made the calls" />
          <UsageTable nameHeader="Agent" rows={groupUsage(inPeriod, (record) => record.role).map((group) => ({ ...group, label: roleDisplayName(group.key), href: costsHref({ ...query, agent: group.key }) }))} />
        </Card>
        <Card>
          <CardHeader title="By model" />
          <UsageTable nameHeader="Model" rows={groupUsage(inPeriod, (record) => record.modelLabel).map((group) => ({ ...group, label: group.key, href: costsHref({ ...query, model: group.key }) }))} />
        </Card>
        <Card>
          <CardHeader title="By provider" description="What filled the role" />
          <UsageTable nameHeader="Provider" rows={groupUsage(inPeriod, (record) => record.agentId).map((group) => ({ ...group, label: agentLabel(group.key) }))} />
        </Card>
      </div>

      <Card>
        <CardHeader
          title="By round"
          description="What each agent spent on missions, from the first build to every time a pull request went back to development (QA failed, changes requested, a conflict). The Coordinator's passes, explorations and releases belong to no mission and are left out."
        />
        <RoundUsageTable
          breakdown={usageByRound(
            inPeriod.flatMap((record) => (record.round === undefined ? [] : [{ role: record.role, round: record.round, usage: record.usage }])),
            { foldFrom: 3 },
          )}
          empty="No mission spent anything in this period."
        />
      </Card>

      <Card>
        <CardHeader title="Costliest missions" description={PERIOD_INFO[period].label} />
        <UsageTable
          nameHeader="Mission"
          empty="No mission spent anything in this period."
          rows={groupUsage(
            inPeriod.filter((record) => record.missionId && missions.has(record.missionId)),
            (record) => record.missionId!,
          )
            .slice(0, 10)
            .map((group) => {
              const { mission, project: owner } = missions.get(group.key)!;
              return {
                ...group,
                label: (
                  <>
                    <span className="font-mono text-muted-foreground">#{mission.number}</span> {mission.title} <span className="font-normal text-muted-foreground">· {owner.name}</span>
                  </>
                ),
                href: `/projects/${owner.slug}/missions/${mission.number}`,
              };
            })}
        />
      </Card>

      <Card>
        <CardHeader title="Recommendations" description={`What would have made merged missions cheaper, from Kairen's analysis of their cost and timeline${project ? ` · ${project.name}` : ""}`} />
        <CostRecommendations project={project?.slug} />
      </Card>

      <p className="text-[11px] leading-5 text-muted-foreground">
        Costs are estimates from list prices, frozen when each call is recorded (built-in Claude prices, overridable with <code className="font-mono">KAIREN_MODEL_PRICING_JSON</code>). A call without a known price counts its tokens and is left out of the cost, which then reads as a minimum (≥). Shares are shares of the tokens.
      </p>
    </div>
  );
}

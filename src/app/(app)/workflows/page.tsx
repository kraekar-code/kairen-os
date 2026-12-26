import type { Metadata } from "next";
import { PageHeader } from "@/components/control/ui";
import { ActiveWorkTable, AttentionList, WorkflowFilterBar, WorkflowInsights, WorkflowMetricCards, WorkflowPipeline, WorkflowTypeTabs } from "@/components/control/workflows";
import { modernLightTechEnabled } from "@/lib/feature-flags";
import { filterWorkflowItems, WORKFLOW_STATUSES, WORKFLOW_TYPES, type WorkflowFilters } from "@/lib/control-plane/workflows";
import { currentUser, loadWorkflows, requestNow } from "../data";

export const metadata: Metadata = { title: "Workflows — Kairen" };

const PRIORITIES = ["urgent", "high", "normal", "low"] as const;

function single(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function oneOf<T extends string>(value: string | undefined, allowed: readonly T[]): T | undefined {
  return allowed.find((option) => option === value);
}

/** Every active mission and exploration across the projects; the filters are query parameters, so a view can be linked to. */
export default async function WorkflowsPage({ searchParams }: PageProps<"/workflows">) {
  const user = await currentUser();
  const now = requestNow();
  const view = await loadWorkflows(user.id, now);
  const params = await searchParams;
  const filters: WorkflowFilters = {
    type: oneOf(single(params.type), WORKFLOW_TYPES),
    project: single(params.project),
    status: oneOf(single(params.status), WORKFLOW_STATUSES),
    agent: single(params.agent),
    priority: oneOf(single(params.priority), PRIORITIES),
    search: single(params.q),
    onlyAttention: single(params.attention) === "1",
  };
  const items = filterWorkflowItems(view.items, filters);
  const projects = [...new Map(view.items.map((item) => [item.projectSlug, { slug: item.projectSlug, name: item.projectName }])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const agents = [...new Set(view.items.map((item) => item.agent))].sort();
  const modern = modernLightTechEnabled();
  return (
    <div className="space-y-4 px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
      <PageHeader eyebrow="Control center" title="Workflows" description="A cross-project command center for missions and explorations. Explorations feed missions and help prioritize what should move next." />
      <WorkflowMetricCards metrics={view.metrics} />
      <WorkflowTypeTabs filters={filters} modern={modern} />
      <WorkflowFilterBar filters={filters} projects={projects} agents={agents} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div className="min-w-0 space-y-4">
          <AttentionList items={items} modern={modern} />
          <WorkflowPipeline items={items} />
          <ActiveWorkTable items={items} now={now} modern={modern} />
        </div>
        <WorkflowInsights view={view} now={now} modern={modern} />
      </div>
    </div>
  );
}

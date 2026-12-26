import Link from "next/link";
import {
  type AgentWorkload,
  type ExplorationFunnel,
  type HealthBucket,
  type RecentActivity,
  WORKFLOW_STAGE_LABEL,
  WORKFLOW_STAGES,
  type WorkflowFilters,
  type WorkflowHealth,
  type WorkflowItem,
  type WorkflowMetrics,
  type WorkflowsView,
  type WorkflowStatus,
  type WorkflowType,
} from "@/lib/control-plane/workflows";
import { FilterSelect } from "./filters";
import { MeterBar } from "./charts";
import { buttonClass, Card, CardHeader, cx, EmptyState, relativeTime, shortRelativeTime, type StatusTone, StatusToneBadge, Table, tabClass } from "./ui";

/** The Workflows screen (/workflows): metrics, filters, what needs the owner, and the pipeline. Filters live in the address. */

export const WORKFLOWS_PATH = "/workflows";

export const WORKFLOW_STATUS_LABEL: Record<WorkflowStatus, string> = {
  exploring: "Exploring",
  waiting_input: "Waiting input",
  needs_decision: "Needs decision",
  ready_to_convert: "Ready to convert",
  queued: "Queued",
  in_progress: "In progress",
  in_review: "In review",
  ready_to_merge: "Ready to merge",
  blocked: "Blocked",
};

const TYPE_LABEL: Record<WorkflowType, string> = { mission: "Mission", exploration: "Exploration" };

const PRIORITIES = ["urgent", "high", "normal", "low"] as const;

/** The filters as the query parameters of the screen; empty ones are left out. */
export function workflowQuery(filters: WorkflowFilters): Record<string, string | undefined> {
  return {
    type: filters.type,
    project: filters.project,
    status: filters.status,
    agent: filters.agent,
    priority: filters.priority,
    q: filters.search?.trim() || undefined,
    attention: filters.onlyAttention ? "1" : undefined,
  };
}

function hrefWith(filters: WorkflowFilters, change: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...workflowQuery(filters), ...change })) if (value) params.set(key, value);
  const search = params.toString();
  return search ? `${WORKFLOWS_PATH}?${search}` : WORKFLOWS_PATH;
}

// ----- metrics ------------------------------------------------------------------------------------

type CardTone = "default" | "attention" | "convert";

const CARD_TONE: Record<CardTone, string> = {
  default: "border-surface-border bg-surface",
  attention: "border-accent bg-accent-soft",
  convert: "border-warning bg-warning-soft",
};

const CARD_VALUE: Record<CardTone, string> = {
  default: "text-foreground",
  attention: "text-accent-strong",
  convert: "text-warning-strong",
};

export function WorkflowMetricCards({ metrics }: { metrics: WorkflowMetrics }) {
  const share = (count: number) => (metrics.total ? `${Math.round((count / metrics.total) * 100)}% of total` : "Nothing active");
  const cards: Array<{ id: string; label: string; value: number; hint: string; tone: CardTone }> = [
    { id: "total", label: "Total active work", value: metrics.total, hint: `Across ${metrics.projects} ${metrics.projects === 1 ? "project" : "projects"}`, tone: "default" },
    { id: "attention", label: "Requiring my attention", value: metrics.attention, hint: "Needs human input", tone: "attention" },
    { id: "missions", label: "Active missions", value: metrics.missions, hint: share(metrics.missions), tone: "default" },
    { id: "explorations", label: "Active explorations", value: metrics.explorations, hint: share(metrics.explorations), tone: "default" },
    { id: "convert", label: "Ready to convert", value: metrics.readyToConvert, hint: "From exploration", tone: "convert" },
    { id: "blocked", label: "Blocked", value: metrics.blocked, hint: "Needs unblocking", tone: "default" },
  ];
  return (
    <ul aria-label="Workflow metrics" className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {cards.map((card) => (
        <li key={card.id} data-metric={card.id} data-emphasis={card.tone === "default" ? undefined : "true"} className={cx("min-w-0 rounded-xl border px-4 py-3", CARD_TONE[card.tone], card.tone !== "default" && "border-2")}>
          <p className={cx("text-2xl font-semibold tabular-nums", CARD_VALUE[card.tone])}>{card.value}</p>
          <p className="truncate text-xs font-medium text-foreground">{card.label}</p>
          <p className="truncate text-[11px] text-muted-foreground">{card.hint}</p>
        </li>
      ))}
    </ul>
  );
}

// ----- tabs and filters ---------------------------------------------------------------------------

export function WorkflowTypeTabs({ filters, modern = false }: { filters: WorkflowFilters; modern?: boolean }) {
  const tabs: Array<{ type: WorkflowType | undefined; label: string }> = [
    { type: undefined, label: "All work" },
    { type: "mission", label: "Missions" },
    { type: "exploration", label: "Explorations" },
  ];
  if (!modern) {
    return (
      <nav aria-label="Work type" className="flex flex-wrap gap-1.5">
        {tabs.map((tab) => {
          const current = filters.type === tab.type;
          return (
            <Link
              key={tab.label}
              href={hrefWith(filters, { type: tab.type })}
              aria-current={current ? "page" : undefined}
              className={cx(
                "rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                current ? "border-accent bg-accent-soft text-accent-strong" : "border-surface-border bg-surface text-muted-foreground hover:bg-surface-alt hover:text-foreground",
              )}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
    );
  }
  return (
    <div role="tablist" aria-label="Work type" className="flex flex-wrap items-center gap-1">
      {tabs.map((tab) => {
        const current = filters.type === tab.type;
        return (
          <Link key={tab.label} href={hrefWith(filters, { type: tab.type })} role="tab" aria-selected={current} aria-current={current ? "page" : undefined} className={tabClass(current)}>
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}

export function WorkflowFilterBar({ filters, projects, agents }: { filters: WorkflowFilters; projects: Array<{ slug: string; name: string }>; agents: string[] }) {
  const query = workflowQuery(filters);
  const common = { basePath: WORKFLOWS_PATH, query };
  const hidden = Object.entries(query).filter(([key, value]) => value && key !== "q");
  const active = Object.values(query).some(Boolean);
  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:flex lg:flex-wrap lg:items-end">
        <form action={WORKFLOWS_PATH} method="get" role="search" className="col-span-2 flex min-w-0 flex-col gap-1 text-[11px] font-medium text-muted-foreground sm:col-span-3 lg:col-span-1">
          {hidden.map(([key, value]) => (
            <input key={key} type="hidden" name={key} value={value} />
          ))}
          <label htmlFor="workflow-search">Search</label>
          <input
            id="workflow-search"
            type="search"
            name="q"
            defaultValue={filters.search ?? ""}
            className="h-8 min-w-0 rounded-lg border border-surface-border-strong bg-surface px-2 text-xs font-normal text-foreground focus:border-accent focus:outline-none lg:w-72"
          />
        </form>
        <FilterSelect name="project" label="Project" value={filters.project ?? ""} options={projects.map((project) => ({ value: project.slug, label: project.name }))} {...common} />
        <FilterSelect name="status" label="Status" value={filters.status ?? ""} options={Object.entries(WORKFLOW_STATUS_LABEL).map(([value, label]) => ({ value, label }))} {...common} />
        <FilterSelect name="agent" label="Agent / Owner" value={filters.agent ?? ""} options={agents.map((agent) => ({ value: agent, label: agent }))} {...common} />
        <FilterSelect name="priority" label="Priority" value={filters.priority ?? ""} options={PRIORITIES.map((value) => ({ value, label: value[0]!.toUpperCase() + value.slice(1) }))} {...common} />
      </div>
      <div className="flex items-center gap-2">
        <Link
          href={hrefWith(filters, { attention: filters.onlyAttention ? undefined : "1" })}
          aria-pressed={Boolean(filters.onlyAttention)}
          className={cx(buttonClass(filters.onlyAttention ? "primary" : "secondary", "sm"))}
        >
          Only my attention
        </Link>
        {active ? (
          <Link href={WORKFLOWS_PATH} className={buttonClass("ghost", "sm")}>
            Clear
          </Link>
        ) : null}
      </div>
    </div>
  );
}

// ----- needs my attention -------------------------------------------------------------------------

function TypeBadge({ type }: { type: WorkflowType }) {
  return <span className="rounded-md border border-surface-border bg-surface-alt px-1.5 py-0.5 text-[11px] font-medium text-foreground">{TYPE_LABEL[type]}</span>;
}

function ProjectBadge({ name }: { name: string }) {
  return <span className="max-w-32 truncate rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-medium text-accent-strong">{name}</span>;
}

/** Each workflow state's bucket in the shared status palette: a rendering lookup only. */
const STATUS_TONE: Record<WorkflowStatus, StatusTone> = {
  exploring: "exploration",
  waiting_input: "warning",
  needs_decision: "warning",
  ready_to_convert: "warning",
  queued: "pending",
  in_progress: "in_progress",
  in_review: "warning",
  ready_to_merge: "ready_to_merge",
  blocked: "failed",
};

/** The tones the screen used before the restyle: only the states that need the owner stand out. */
const LEGACY_STATUS_TONE: Partial<Record<WorkflowStatus, string>> = {
  blocked: "bg-danger-soft text-danger-strong",
  waiting_input: "bg-warning-soft text-warning-strong",
  needs_decision: "bg-warning-soft text-warning-strong",
  ready_to_convert: "bg-warning-soft text-warning-strong",
};

export function StatusPill({ status, modern = false }: { status: WorkflowStatus; modern?: boolean }) {
  if (!modern) return <span className={cx("whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium", LEGACY_STATUS_TONE[status] ?? "bg-surface-alt text-muted-foreground")}>{WORKFLOW_STATUS_LABEL[status]}</span>;
  return <StatusToneBadge tone={STATUS_TONE[status]}>{WORKFLOW_STATUS_LABEL[status]}</StatusToneBadge>;
}

export function AttentionList({ items, modern = false }: { items: readonly WorkflowItem[]; modern?: boolean }) {
  const rows = items.filter((item) => item.attention);
  return (
    <Card>
      <CardHeader title="Needs my attention" count={rows.length} description="Work items that need your input, are waiting, or have been inactive." />
      {rows.length === 0 ? (
        <EmptyState title="Nothing needs your attention." />
      ) : (
        <ul className="divide-y divide-surface-border">
          {rows.map((item) => (
            <li key={item.key} data-attention={item.attention!.reason} className={cx("flex flex-col gap-2 px-5 lg:flex-row lg:items-center lg:gap-3", modern ? "py-3 transition-colors hover:bg-surface-alt" : "py-2.5")}>
              <div className="min-w-0 lg:w-1/3">
                <Link href={item.href} className="block truncate text-sm font-medium text-foreground hover:underline">
                  {item.title}
                </Link>
                <p className="truncate text-[11px] text-muted-foreground">{item.nextStep}</p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 lg:w-1/3">
                <TypeBadge type={item.type} />
                <ProjectBadge name={item.projectName} />
                <StatusPill status={item.status} modern={modern} />
              </div>
              <p className="min-w-0 flex-1 text-xs text-muted-foreground">{item.attention!.message}</p>
              <Link href={item.attention!.cta.href} className={cx(buttonClass("primary", "sm"), "shrink-0 whitespace-nowrap")}>
                {item.attention!.cta.label}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ----- active work table --------------------------------------------------------------------------

const PRIORITY_TONE: Record<string, string> = {
  urgent: "bg-danger-soft text-danger-strong",
  high: "bg-warning-soft text-warning-strong",
};

/** Every active item as a compact row, in the order given (the default order, already filtered). */
export function ActiveWorkTable({ items, now, modern = false }: { items: readonly WorkflowItem[]; now: number; modern?: boolean }) {
  return (
    <Card>
      <CardHeader title="Active work" count={items.length} description="Sorted by what needs you first, then blocked items, then recent activity." />
      {items.length === 0 ? (
        <EmptyState title="No active work matches these filters." />
      ) : !modern ? (
        <div className="overflow-x-auto">
          <table aria-label="Active work" className="w-full min-w-[56rem] text-left text-xs">
            <thead className="text-[11px] font-medium text-muted-foreground">
              <tr className="border-b border-surface-border">
                {["Work item", "Type", "Project", "Status", "Agent/Owner", "Next step", "Updated", "Priority", "Actions"].map((column) => (
                  <th key={column} scope="col" className="whitespace-nowrap px-3 py-2 font-medium first:pl-5 last:pr-5">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-surface-border">
              {items.map((item) => (
                <tr key={item.key} data-row={item.key} data-priority={item.priority}>
                  <td className="max-w-64 px-3 py-2 pl-5">
                    <Link href={item.href} className="block truncate text-sm font-medium text-foreground hover:underline">
                      {item.title}
                    </Link>
                  </td>
                  <td className="px-3 py-2">
                    <TypeBadge type={item.type} />
                  </td>
                  <td className="px-3 py-2">
                    <ProjectBadge name={item.projectName} />
                  </td>
                  <td className="px-3 py-2">
                    <StatusPill status={item.status} />
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-foreground">{item.agent}</td>
                  <td className="max-w-56 truncate px-3 py-2 text-muted-foreground" title={item.nextStep}>
                    {item.nextStep}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{relativeTime(item.updatedAt, now)}</td>
                  <td className="px-3 py-2">
                    <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-medium capitalize", PRIORITY_TONE[item.priority] ?? "bg-surface-alt text-muted-foreground")}>{item.priority}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 pr-5">
                    <Link href={item.attention?.cta.href ?? item.href} className={buttonClass(item.attention ? "primary" : "secondary", "sm")}>
                      {item.attention?.cta.label ?? "Open"}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Table className="min-w-[56rem] text-xs [&_td:first-child]:pl-5 [&_td:last-child]:pr-5 [&_th:first-child]:pl-5 [&_th:last-child]:pr-5 [&_th]:whitespace-nowrap">
          <caption className="sr-only">Active work</caption>
          <thead>
            <tr>
              {["Work item", "Type", "Project", "Status", "Agent/Owner", "Next step", "Updated", "Priority", "Actions"].map((column) => (
                <th key={column} scope="col">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.key} data-row={item.key} data-priority={item.priority}>
                <td className="max-w-64">
                  <Link href={item.href} className="block truncate text-sm font-medium text-foreground hover:underline">
                    {item.title}
                  </Link>
                </td>
                <td>
                  <TypeBadge type={item.type} />
                </td>
                <td>
                  <ProjectBadge name={item.projectName} />
                </td>
                <td>
                  <StatusPill status={item.status} modern />
                </td>
                <td className="whitespace-nowrap text-foreground">{item.agent}</td>
                <td className="max-w-56 truncate text-muted-foreground" title={item.nextStep}>
                  {item.nextStep}
                </td>
                <td className="whitespace-nowrap text-muted-foreground">{relativeTime(item.updatedAt, now)}</td>
                <td>
                  <span className={cx("whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium capitalize", PRIORITY_TONE[item.priority] ?? "bg-surface-alt text-muted-foreground")}>{item.priority}</span>
                </td>
                <td className="whitespace-nowrap">
                  <Link href={item.attention?.cta.href ?? item.href} className={buttonClass(item.attention ? "primary" : "secondary", "sm")}>
                    {item.attention?.cta.label ?? "Open"}
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

// ----- side widgets -------------------------------------------------------------------------------

const BUCKET_LABEL: Record<HealthBucket, string> = {
  exploring: "Exploring",
  ready_for_mission: "Ready for mission",
  in_progress: "In progress",
  in_review: "In review",
  ready_to_merge: "Ready to merge",
  blocked: "Blocked",
};

const BUCKET_COLOR: Record<HealthBucket, string> = {
  exploring: "bg-info",
  ready_for_mission: "bg-warning",
  in_progress: "bg-accent",
  in_review: "bg-accent-emphasis",
  ready_to_merge: "bg-success",
  blocked: "bg-danger",
};

const HEALTH_LABEL: Record<WorkflowHealth["status"], { label: string; tone: StatusTone; legacyTone: string }> = {
  healthy: { label: "Healthy", tone: "success", legacyTone: "bg-success-soft text-success-strong" },
  at_risk: { label: "At risk", tone: "warning", legacyTone: "bg-warning-soft text-warning-strong" },
  critical: { label: "Critical", tone: "failed", legacyTone: "bg-danger-soft text-danger-strong" },
};

export function WorkflowHealthCard({ health, modern = false }: { health: WorkflowHealth; modern?: boolean }) {
  const status = HEALTH_LABEL[health.status];
  const present = health.distribution.filter((entry) => entry.count > 0);
  return (
    <Card>
      <CardHeader title="Workflow health" description="Overall progress across missions and explorations." action={modern ? <StatusToneBadge tone={status.tone}>{status.label}</StatusToneBadge> : <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-medium", status.legacyTone)}>{status.label}</span>} />
      <div className="space-y-3 p-4">
        <div role="img" aria-label="Distribution of active work by stage" className="flex h-2 w-full overflow-hidden rounded-full bg-surface-alt">
          {present.map((entry) => (
            <div key={entry.bucket} className={BUCKET_COLOR[entry.bucket]} style={{ width: `${entry.percent}%` }} title={`${BUCKET_LABEL[entry.bucket]}: ${entry.count}`} />
          ))}
        </div>
        <ul className="space-y-1.5">
          {health.distribution.map((entry) => (
            <li key={entry.bucket} data-bucket={entry.bucket} className="flex items-center gap-2 text-xs">
              <span className={cx("h-2 w-2 shrink-0 rounded-full", BUCKET_COLOR[entry.bucket])} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-foreground">{BUCKET_LABEL[entry.bucket]}</span>
              <span className="tabular-nums text-foreground">{entry.count}</span>
              <span className="w-9 text-right tabular-nums text-muted-foreground">{entry.percent}%</span>
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

export function ExplorationFunnelCard({ funnel }: { funnel: ExplorationFunnel }) {
  const steps = [
    { id: "exploring", label: "Exploring", value: funnel.exploring },
    { id: "decision", label: "Awaiting decision", value: funnel.readyForDecision },
    { id: "convert", label: "Ready to convert", value: funnel.readyToConvert },
    { id: "converted", label: `Converted, last ${funnel.windowDays} days`, value: funnel.convertedRecently },
  ];
  return (
    <Card>
      <CardHeader title="Exploration funnel" description={`Open explorations and conversions over the last ${funnel.windowDays} days.`} />
      <ol className="grid grid-cols-2 gap-2 p-4">
        {steps.map((step) => (
          <li key={step.id} data-funnel={step.id} className="min-w-0 rounded-lg bg-surface-alt px-3 py-2">
            <p className="text-xl font-semibold tabular-nums text-foreground">{step.value}</p>
            <p className="text-[11px] text-muted-foreground">{step.label}</p>
          </li>
        ))}
      </ol>
    </Card>
  );
}

/** An agent holding at least this share of the active items (and at least two of them) is flagged as overloaded. */
export const WORKLOAD_HEAVY_PERCENT = 50;

export function isHeavyWorkload(entry: AgentWorkload): boolean {
  return entry.items >= 2 && entry.percent >= WORKLOAD_HEAVY_PERCENT;
}

export function AgentWorkloadCard({ workload }: { workload: readonly AgentWorkload[] }) {
  const top = workload.reduce((max, entry) => Math.max(max, entry.items), 0);
  return (
    <Card>
      <CardHeader title="Agent workload" description="Share of active items on each agent." action={<span className="text-[11px] text-muted-foreground">{workload.length} active {workload.length === 1 ? "agent" : "agents"}</span>} />
      {workload.length === 0 ? (
        <EmptyState title="No agent has active work." />
      ) : (
        <ul className="space-y-3 p-4">
          {workload.map((entry) => {
            const heavy = isHeavyWorkload(entry);
            return (
              <li key={entry.agent} data-agent={entry.agent} data-heavy={heavy ? "true" : undefined} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate font-medium text-foreground">
                    {entry.agent}
                    {heavy ? <span className="ml-2 rounded-full bg-warning-soft px-1.5 py-px text-[11px] font-medium text-warning-strong">Heavy load</span> : null}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {entry.items} {entry.items === 1 ? "item" : "items"} · {entry.percent}%
                  </span>
                </div>
                <MeterBar fraction={top ? entry.items / top : 0} title={`${entry.agent}: ${entry.items} of the active items (${entry.percent}%)`} />
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

export function RecentActivityCard({ activity, now }: { activity: readonly RecentActivity[]; now: number }) {
  return (
    <Card>
      <CardHeader title="Recent activity" />
      {activity.length === 0 ? (
        <EmptyState title="No recent activity." />
      ) : (
        <ul className="divide-y divide-surface-border">
          {activity.map((entry) => (
            <li key={entry.key} className="flex items-start justify-between gap-3 px-5 py-2 text-xs">
              <Link href={entry.href} className="min-w-0 text-foreground hover:underline">
                {entry.text}
              </Link>
              <span className="shrink-0 whitespace-nowrap text-muted-foreground">{shortRelativeTime(entry.at, now)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** The four widgets, stacked; the screen puts them in a side column from lg up. */
export function WorkflowInsights({ view, now, modern = false }: { view: Pick<WorkflowsView, "health" | "funnel" | "workload" | "activity">; now: number; modern?: boolean }) {
  return (
    <aside aria-label="Workflow insights" className="space-y-4">
      <WorkflowHealthCard health={view.health} modern={modern} />
      <ExplorationFunnelCard funnel={view.funnel} />
      <AgentWorkloadCard workload={view.workload} />
      <RecentActivityCard activity={view.activity} now={now} />
    </aside>
  );
}

// ----- pipeline -----------------------------------------------------------------------------------

export const PIPELINE_ITEM_LIMIT = 3;

export function WorkflowPipeline({ items }: { items: readonly WorkflowItem[] }) {
  return (
    <Card>
      <CardHeader title="Pipeline from exploration to delivery" description="How explorations turn into missions, stage by stage." />
      <ol className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-2 lg:grid-cols-5">
        {WORKFLOW_STAGES.map((stage) => {
          const inStage = items.filter((item) => item.stage === stage);
          const more = inStage.length - PIPELINE_ITEM_LIMIT;
          return (
            <li key={stage} data-stage={stage} className="min-w-0 rounded-xl border border-surface-border bg-surface-alt p-2">
              <div className="mb-2 flex items-center justify-between gap-2 px-1">
                <h3 className="truncate text-xs font-semibold text-foreground">{WORKFLOW_STAGE_LABEL[stage]}</h3>
                <span className="rounded-full bg-surface px-1.5 py-px text-[11px] font-semibold tabular-nums text-muted-foreground">{inStage.length}</span>
              </div>
              <ul className="space-y-1.5">
                {inStage.slice(0, PIPELINE_ITEM_LIMIT).map((item) => (
                  <li key={item.key}>
                    <Link href={item.href} className="block rounded-lg border border-surface-border bg-surface px-2 py-1.5 hover:border-surface-border-strong">
                      <span className="line-clamp-2 text-xs font-medium text-foreground">{item.title}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">{item.projectName}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              {more > 0 ? <p className="mt-1.5 px-1 text-[11px] text-muted-foreground">+ {more} more</p> : null}
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { backlogPriority, isUrgentBacklogItem, rankBacklogItems } from "@/lib/control-plane/backlog";
import type { BacklogItem } from "@/lib/control-plane/domain/types";
import {
  BACKLOG_CATEGORIES,
  BACKLOG_SORTS,
  BACKLOG_STATUS_FILTERS,
  CATEGORY_LABEL,
  EFFORT_HIGH_ABOVE_USD,
  EFFORT_LOW_BELOW_USD,
  IMPACT_HIGH_ABOVE_USD,
  IMPACT_MEDIUM_ABOVE_USD,
  LEVEL_LABEL,
  LEVEL_SEGMENTS,
  SORT_LABEL,
  STATUS_FILTER_LABEL,
  backlogCategory,
  backlogEffort,
  backlogImpact,
  backlogProposer,
  categoryCounts,
  itemsWithStatus,
  priorityLevel,
  visibleBacklogItems,
  type BacklogLevel,
  type BacklogSort,
  type BacklogStatusFilter,
  type BacklogTab,
} from "./backlog-view";
import { RoleAvatar } from "./role-avatar";
import { Card, EmptyState, buttonClass, cx, relativeTime, tabClass } from "./ui";

/** What the owner can do with one active item, rendered by the page with its server actions. */
export interface BacklogItemPanelActions {
  /** "Create mission": the launch the rows used to carry. */
  launch?: ReactNode;
  /** "Open an exploration", in the Details tab. */
  explore?: ReactNode;
  /** The owner's priority select, in the Details tab. */
  priority?: ReactNode;
}

export type BacklogPanelTab = "overview" | "details" | "analysis";

const PANEL_TABS: Array<{ value: BacklogPanelTab; label: string }> = [
  { value: "overview", label: "Overview" },
  { value: "details", label: "Details" },
  { value: "analysis", label: "Analysis" },
];

const TABS: Array<{ value: BacklogTab; label: string }> = [{ value: "all", label: "All ideas" }, ...BACKLOG_CATEGORIES.map((category) => ({ value: category, label: CATEGORY_LABEL[category] }))];

const PILL = "inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-px text-[11px] font-semibold";

/** High priority danger, Medium warning, Low neutral. */
const PRIORITY_LEVEL_STYLE: Record<BacklogLevel, string> = {
  high: "bg-danger-soft text-danger-strong",
  medium: "bg-warning-soft text-warning-strong",
  low: "bg-surface-alt text-muted-foreground",
};

const STATUS_STYLE: Record<BacklogItem["status"], string> = {
  active: "bg-success-soft text-success-strong",
  explored: "bg-info-soft text-info-strong",
  launched: "bg-accent-soft text-accent-strong",
  obsolete: "bg-surface-alt text-muted-foreground",
};

function dollars(amount: number): string {
  return `$${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "P1 · High": the stored priority and its word; nothing without a priority. */
function RowPriorityPill({ item }: { item: BacklogItem }) {
  const priority = backlogPriority(item);
  const level = priorityLevel(item);
  if (!priority || !level) return null;
  return (
    <span data-priority={priority} className={cx(PILL, PRIORITY_LEVEL_STYLE[level])}>
      {priority} · {LEVEL_LABEL[level]}
    </span>
  );
}

/** Three segments, as many filled as the level: High 3, Medium 2, Low 1. */
export function LevelBar({ level, label }: { level: BacklogLevel; label: string }) {
  return (
    <span role="img" aria-label={`${label}: ${LEVEL_LABEL[level]}`} data-level={level} className="inline-flex shrink-0 items-center gap-0.5">
      {[1, 2, 3].map((segment) => (
        <span key={segment} data-filled={segment <= LEVEL_SEGMENTS[level] || undefined} className={cx("h-1.5 w-2.5 rounded-full", segment <= LEVEL_SEGMENTS[level] ? "bg-accent" : "bg-surface-border-strong")} />
      ))}
    </span>
  );
}

/** "High impact ▮▮▮", "Low effort ▮▯▯". */
function LevelMeter({ kind, level }: { kind: "Impact" | "Effort"; level: BacklogLevel }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground">
      <span className="font-medium text-foreground">
        {LEVEL_LABEL[level]} {kind.toLowerCase()}
      </span>
      <LevelBar level={level} label={kind} />
    </span>
  );
}

function Chevron() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4 text-muted-foreground" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 3.5 4.5 4.5L6 12.5" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="mt-0.5 h-4 w-4 shrink-0 text-success-strong" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m3.5 8.5 3 3 6-7" />
    </svg>
  );
}

/** The proposer chip and the category chip, plus the status for an item that left the queue. */
function ItemChips({ item }: { item: BacklogItem }) {
  const proposer = backlogProposer(item);
  return (
    <>
      <span className="inline-flex items-center rounded-full bg-surface-alt px-2 py-px text-[11px] font-semibold whitespace-nowrap text-foreground">{proposer.label}</span>
      <span className="inline-flex items-center rounded-full bg-accent-soft px-2 py-px text-[11px] font-medium whitespace-nowrap text-accent-strong">{CATEGORY_LABEL[backlogCategory(item)]}</span>
      {item.status !== "active" ? <span className={cx(PILL, STATUS_STYLE[item.status])}>{STATUS_FILTER_LABEL[item.status]}</span> : null}
    </>
  );
}

/**
 * One idea in the list, a button that selects it: the proposer's portrait,
 * the title and chips, then the priority, Impact, Effort and age, and a
 * chevron at the right. The summary is left to the detail panel. The
 * selected row is highlighted.
 */
function ItemRow({ item, selected, onSelect, now }: { item: BacklogItem; selected: boolean; onSelect: () => void; now?: number }) {
  const proposer = backlogProposer(item);
  return (
    <li data-testid="backlog-item" data-item-id={item.id} data-selected={selected || undefined}>
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={cx(
          "grid w-full grid-cols-[2.5rem_minmax(0,1fr)_1rem] items-center gap-x-3 rounded-xl border px-3 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent md:grid-cols-[3rem_minmax(0,1fr)_1rem] md:px-4",
          selected ? "border-accent bg-accent-soft" : "border-surface-border bg-surface hover:border-surface-border-strong",
        )}
      >
        {/* Two fixed sizes, one per layout, so neither grows with the screen: 40 px in the narrow column, 48 px from md:. */}
        <span className="block self-start">
          <RoleAvatar role={proposer.role} size={40} className="rounded-full md:hidden" />
          <RoleAvatar role={proposer.role} size={48} className="hidden rounded-full md:block" />
        </span>
        <span className="block min-w-0">
          <span className="block text-sm font-semibold text-foreground wrap-anywhere">{item.title}</span>
          <span className="mt-2 flex flex-wrap items-center gap-1.5">
            <ItemChips item={item} />
          </span>
          <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <RowPriorityPill item={item} />
            <LevelMeter kind="Impact" level={backlogImpact(item)} />
            <LevelMeter kind="Effort" level={backlogEffort(item)} />
            <span className="text-xs text-muted-foreground">{relativeTime(item.createdAt, now)}</span>
          </span>
        </span>
        <Chevron />
      </button>
    </li>
  );
}

function Tile({ label, value, level }: { label: string; value: string; level?: BacklogLevel }) {
  return (
    <div className="min-w-0 rounded-xl border border-surface-border bg-surface-alt px-3 py-2.5">
      <p className="text-[11px] font-medium text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-sm font-semibold text-foreground">{value}</p>
      {level ? <span className="mt-1.5 flex">{<LevelBar level={level} label={label} />}</span> : null}
    </div>
  );
}

function ClosedLink({ slug, item }: { slug: string; item: BacklogItem }) {
  if (item.status === "explored" && item.exploration)
    return (
      <Link href={`/projects/${slug}/explore/${item.exploration.number}`} className="text-xs font-medium text-accent-strong hover:underline">
        Exploration #{item.exploration.number}
      </Link>
    );
  if (item.status === "launched" && item.mission)
    return (
      <Link href={`/projects/${slug}/missions/${item.mission.number}`} className="text-xs font-medium text-accent-strong hover:underline">
        Mission #{item.mission.number}
      </Link>
    );
  return null;
}

function Facts({ rows }: { rows: Array<[string, ReactNode]> }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="font-medium text-foreground wrap-anywhere tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Why the item is worth doing: the Business Coach's rationale, or the auditor's finding. */
function whyItMatters(item: BacklogItem): string {
  if (item.valueRationale) return item.valueRationale;
  if (item.audit) return `The ${backlogProposer(item).label} rated this finding severity ${item.audit.severity}, confidence ${item.audit.confidence}${item.audit.area ? `, in ${item.audit.area}` : ""}: ${item.audit.recommendation}`;
  return "No value estimate: the Business Coach was unavailable, so this item has no ROI.";
}

function OverviewTab({ item }: { item: BacklogItem }) {
  const priority = backlogPriority(item);
  const level = priorityLevel(item);
  const criteria = item.audit?.acceptanceCriteria ?? [];
  return (
    <div className="space-y-4">
      <div className="rounded-xl bg-surface-alt px-3.5 py-3">
        <p className="text-xs font-semibold text-foreground">Why this matters</p>
        <p className="mt-1 text-xs leading-5 text-muted-foreground wrap-anywhere">{whyItMatters(item)}</p>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Tile label="Impact" value={LEVEL_LABEL[backlogImpact(item)]} level={backlogImpact(item)} />
        <Tile label="Effort" value={LEVEL_LABEL[backlogEffort(item)]} level={backlogEffort(item)} />
        <Tile label="Priority" value={priority && level ? `${priority} · ${LEVEL_LABEL[level]}` : "None"} level={level} />
      </div>
      <div>
        <p className="text-xs font-semibold text-foreground">Acceptance criteria</p>
        {criteria.length ? (
          <ul data-testid="acceptance-criteria" className="mt-1.5 space-y-1.5">
            {criteria.map((criterion) => (
              <li key={criterion} className="flex gap-2 text-xs leading-5 text-muted-foreground wrap-anywhere">
                <CheckIcon />
                {criterion}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-xs leading-5 text-muted-foreground">None yet: the mission&apos;s specification writes them when you create it.</p>
        )}
      </div>
    </div>
  );
}

function DetailsTab({ item, actions }: { item: BacklogItem; actions?: BacklogItemPanelActions }) {
  const rows: Array<[string, ReactNode]> = [
    ["Status", STATUS_FILTER_LABEL[item.status]],
    ["Size", item.size],
    ["Estimated cost", `${dollars(item.estimatedCostUsd)}${item.defaultEstimate ? " (default estimate)" : ""}`],
  ];
  if (item.audit) {
    rows.push(["Severity", `${item.audit.severity}, confidence ${item.audit.confidence}`]);
    if (item.audit.area) rows.push(["Area", item.audit.area]);
    if (item.audit.reference) rows.push(["Rule", item.audit.reference]);
    rows.push(["Fix", item.audit.recommendation]);
  }
  return (
    <div className="space-y-4">
      <Facts rows={rows} />
      <div>
        <p className="text-xs font-semibold text-foreground">Files</p>
        {item.files.length ? (
          <ul className="mt-1 space-y-0.5 font-mono text-[11px] text-muted-foreground">
            {item.files.map((file) => (
              <li key={file} className="wrap-anywhere">
                {file}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-xs text-muted-foreground">No files named.</p>
        )}
      </div>
      {actions?.priority || actions?.explore ? (
        <div className="flex flex-wrap items-start gap-2 border-t border-surface-border pt-3">
          {actions.priority}
          {actions.explore}
        </div>
      ) : null}
    </div>
  );
}

function AnalysisTab({ item, rank }: { item: BacklogItem; rank?: number }) {
  const impact = backlogImpact(item);
  const effort = backlogEffort(item);
  const value = item.monthlyValueUsd;
  const impactReason =
    value === undefined
      ? "No value estimate, so Impact follows the priority: P0 and P1 High, P2 Medium, otherwise Low."
      : `≈ ${dollars(value)}/month: High above ${dollars(IMPACT_HIGH_ABOVE_USD)}, Medium above ${dollars(IMPACT_MEDIUM_ABOVE_USD)}, Low otherwise.`;
  const effortReason = `${dollars(item.estimatedCostUsd)}: Low below ${dollars(EFFORT_LOW_BELOW_USD)}, High above ${dollars(EFFORT_HIGH_ABOVE_USD)}, Medium in between.`;
  return (
    <div className="space-y-4">
      <Facts
        rows={[
          ["ROI", item.roi !== undefined ? `${item.roi.toLocaleString("en-US", { maximumFractionDigits: 2 })}×` : "—"],
          ["Value", value !== undefined ? `≈ ${dollars(value)}/month` : "—"],
          ["Estimated cost", dollars(item.estimatedCostUsd)],
          ["ROI rank", rank !== undefined ? `#${rank}` : isUrgentBacklogItem(item) && item.status === "active" ? "Ahead of the ranking (P0 or P1)" : "—"],
        ]}
      />
      <div className="space-y-2 text-xs leading-5 text-muted-foreground">
        <p>
          <span className="font-semibold text-foreground">Impact {LEVEL_LABEL[impact]}.</span> {impactReason}
        </p>
        <p>
          <span className="font-semibold text-foreground">Effort {LEVEL_LABEL[effort]}.</span> {effortReason}
        </p>
      </div>
    </div>
  );
}

/**
 * The selected idea: proposer, category and age, the title and summary, the
 * Overview / Details / Analysis tabs, then "Create mission" and "Keep in
 * backlog" for an active item, or the exploration or mission that took it up.
 */
function DetailPanel({
  slug,
  item,
  actions,
  rank,
  now,
  tab,
  onTab,
  kept,
  onKeep,
}: {
  slug: string;
  item: BacklogItem;
  actions?: BacklogItemPanelActions;
  rank?: number;
  now?: number;
  tab: BacklogPanelTab;
  onTab: (tab: BacklogPanelTab) => void;
  kept: boolean;
  onKeep: () => void;
}) {
  const proposer = backlogProposer(item);
  return (
    <Card className="min-w-0">
      <div className="space-y-3 border-b border-surface-border px-4 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <RoleAvatar role={proposer.role} size={32} className="rounded-full" />
          <span className="text-xs font-semibold text-foreground">{proposer.label}</span>
          <span className="inline-flex items-center rounded-full bg-accent-soft px-2 py-px text-[11px] font-medium whitespace-nowrap text-accent-strong">{CATEGORY_LABEL[backlogCategory(item)]}</span>
          <span className="text-xs text-muted-foreground">{relativeTime(item.createdAt, now)}</span>
        </div>
        <h2 className="text-base font-semibold text-foreground wrap-anywhere">{item.title}</h2>
        <p className="text-[13px] leading-5 text-muted-foreground wrap-anywhere">{item.summary}</p>
      </div>
      <div role="tablist" aria-label="Idea" className="flex gap-1 border-b border-surface-border px-3">
        {PANEL_TABS.map((entry) => (
          <button
            key={entry.value}
            type="button"
            role="tab"
            aria-selected={tab === entry.value}
            onClick={() => onTab(entry.value)}
            className={cx(
              "-mb-px border-b-2 px-2.5 py-2 text-xs font-medium transition-colors pointer-coarse:min-h-11",
              tab === entry.value ? "border-accent text-accent-strong" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {entry.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" data-panel-tab={tab} className="px-4 py-4">
        {tab === "overview" ? <OverviewTab item={item} /> : tab === "details" ? <DetailsTab item={item} actions={actions} /> : <AnalysisTab item={item} rank={rank} />}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-surface-border px-4 py-3">
        {item.status === "active" ? (
          <>
            {actions?.launch}
            <button type="button" onClick={onKeep} className={buttonClass("secondary", "sm")}>
              Keep in backlog
            </button>
            {kept ? (
              <p role="status" className="w-full text-xs text-muted-foreground">
                Kept in the backlog: the idea stays active.
              </p>
            ) : null}
          </>
        ) : (
          <ClosedLink slug={slug} item={item} />
        )}
      </div>
    </Card>
  );
}

/**
 * The Backlog page's list and detail panel. Category tabs and the sort and
 * status dropdowns filter the list; clicking a row selects it and fills the
 * panel at the right (beneath the list below `md:`). The `initial…` props set
 * the first render's choices.
 */
export function BacklogBoard({
  slug,
  items,
  actions = {},
  analysed,
  now,
  initialTab = "all",
  initialSort = "priority",
  initialStatus = "active",
  initialSelectedId,
  initialPanelTab = "overview",
  modern = false,
}: {
  slug: string;
  items: BacklogItem[];
  /** Each active item's actions, by item id. */
  actions?: Record<string, BacklogItemPanelActions>;
  /** A backlog analysis has run at least once. */
  analysed: boolean;
  now?: number;
  initialTab?: BacklogTab;
  initialSort?: BacklogSort;
  initialStatus?: BacklogStatusFilter;
  initialSelectedId?: string;
  initialPanelTab?: BacklogPanelTab;
  /** The modern-light-tech flag is on: the category tabs take the shared tab style. */
  modern?: boolean;
}) {
  const [tab, setTab] = useState<BacklogTab>(initialTab);
  const [sort, setSort] = useState<BacklogSort>(initialSort);
  const [status, setStatus] = useState<BacklogStatusFilter>(initialStatus);
  const [selectedId, setSelectedId] = useState(initialSelectedId);
  const [panelTab, setPanelTab] = useState<BacklogPanelTab>(initialPanelTab);
  const [keptId, setKeptId] = useState<string>();

  const counts = categoryCounts(itemsWithStatus(items, status));
  const visible = visibleBacklogItems(items, { tab, sort, status });
  const selected = visible.find((item) => item.id === selectedId) ?? visible[0];
  // The ROI rank counts the active items outside P0 and P1, as the priority order ranks them.
  const ranks = new Map(rankBacklogItems(items).filter((item) => !isUrgentBacklogItem(item)).map((item, index) => [item.id, index + 1]));
  const select = (id: string) => {
    setSelectedId(id);
    setKeptId(undefined);
  };

  return (
    <div data-testid="backlog-board" className="grid grid-cols-1 items-start gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
      <Card className="min-w-0">
        <div className="flex flex-col gap-3 border-b border-surface-border px-3 py-3 sm:px-4">
          <div role="tablist" aria-label="Categories" className="flex flex-wrap gap-1.5">
            {TABS.map((entry) => (
              <button
                key={entry.value}
                type="button"
                role="tab"
                aria-selected={tab === entry.value}
                data-tab={entry.value}
                onClick={() => setTab(entry.value)}
                className={
                  modern
                    ? tabClass(tab === entry.value)
                    : cx(
                        "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition-colors pointer-coarse:min-h-11",
                        tab === entry.value ? "bg-accent-soft text-accent-strong" : "text-muted-foreground hover:bg-surface-alt hover:text-foreground",
                      )
                }
              >
                {entry.label}
                <span
                  data-count
                  className={cx(
                    "rounded-full px-1.5 py-px text-[11px] font-semibold tabular-nums",
                    !modern ? "bg-surface text-muted-foreground" : tab === entry.value ? "bg-surface text-accent-strong" : "bg-surface-alt text-muted-foreground",
                  )}
                >
                  {counts[entry.value]}
                </span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <select
              aria-label="Sort"
              value={sort}
              onChange={(event) => setSort(event.target.value as BacklogSort)}
              className="h-8 min-w-0 rounded-lg border border-surface-border-strong bg-surface px-2 text-xs text-foreground focus:border-accent focus:outline-none pointer-coarse:min-h-11"
            >
              {BACKLOG_SORTS.map((value) => (
                <option key={value} value={value}>
                  {SORT_LABEL[value]}
                </option>
              ))}
            </select>
            <select
              aria-label="Status"
              value={status}
              onChange={(event) => setStatus(event.target.value as BacklogStatusFilter)}
              className="h-8 min-w-0 rounded-lg border border-surface-border-strong bg-surface px-2 text-xs text-foreground focus:border-accent focus:outline-none pointer-coarse:min-h-11"
            >
              {BACKLOG_STATUS_FILTERS.map((value) => (
                <option key={value} value={value}>
                  {STATUS_FILTER_LABEL[value]}
                </option>
              ))}
            </select>
          </div>
        </div>
        {visible.length > 0 ? (
          <ol className="flex flex-col gap-2.5 p-3 sm:p-4">
            {visible.map((item) => (
              <ItemRow key={item.id} item={item} selected={item.id === selected?.id} onSelect={() => select(item.id)} now={now} />
            ))}
          </ol>
        ) : items.length === 0 || (status === "active" && tab === "all") ? (
          <EmptyState title={analysed ? "No active items" : "No analysis yet"}>
            {analysed ? "Every item has been explored, launched or is obsolete." : "Start the analysis to get candidate work ranked by ROI."}
          </EmptyState>
        ) : (
          <EmptyState title="No ideas match">Choose another category or status.</EmptyState>
        )}
      </Card>
      {selected ? (
        <aside data-testid="backlog-detail" aria-label="Selected idea" className="min-w-0 md:sticky md:top-4">
          <DetailPanel
            slug={slug}
            item={selected}
            actions={actions[selected.id]}
            rank={ranks.get(selected.id)}
            now={now}
            tab={panelTab}
            onTab={setPanelTab}
            kept={keptId === selected.id}
            onKeep={() => setKeptId(selected.id)}
          />
        </aside>
      ) : null}
    </div>
  );
}

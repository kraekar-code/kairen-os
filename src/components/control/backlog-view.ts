import { backlogPriority, isUrgentBacklogItem } from "@/lib/control-plane/backlog";
import type { AgentRole, BacklogItem, BacklogItemStatus } from "@/lib/control-plane/domain/types";

/**
 * What the Backlog page derives from the stored items, without any new field:
 * the category of each idea, its Impact and Effort levels, and the tab, sort
 * and status choices of the list. Kept pure so the tests can check each rule.
 */

export const BACKLOG_CATEGORIES = ["product", "security", "privacy", "infrastructure"] as const;
export type BacklogCategory = (typeof BACKLOG_CATEGORIES)[number];

export const CATEGORY_LABEL: Record<BacklogCategory, string> = {
  product: "Product",
  security: "Security",
  privacy: "Privacy",
  infrastructure: "Infrastructure",
};

/** Words in a Product Owner item's title or summary that make it an Infrastructure idea. */
const INFRASTRUCTURE_WORDS =
  /\b(infrastructure|infra|ci|ci\/cd|deploy|deploys|deployment|deployments|pipeline|pipelines|hosting|vercel|docker|database|postgres|neon|migration|migrations|monitoring|observability|logging|uptime|backup|backups|caching|cdn|latency)\b/i;
/** Files a Product Owner item touches that make it an Infrastructure idea. */
const INFRASTRUCTURE_FILES = /(^|\/)(\.github\/|infra\/|scripts\/|Dockerfile|vercel\.json|next\.config\.[a-z]+$)/;

/**
 * An item's category: the proposer's role for an audit finding (CISO →
 * Security, DPO → Privacy); for a Product Owner item, Infrastructure when its
 * title, summary or files are about deploys, CI, the database or hosting,
 * Product otherwise.
 */
export function backlogCategory(item: Pick<BacklogItem, "audit" | "title" | "summary" | "files">): BacklogCategory {
  if (item.audit?.role === "ciso") return "security";
  if (item.audit?.role === "dpo") return "privacy";
  if (INFRASTRUCTURE_WORDS.test(`${item.title} ${item.summary}`) || item.files.some((file) => INFRASTRUCTURE_FILES.test(file))) return "infrastructure";
  return "product";
}

/** Who proposed the item: the auditor for an audit finding, the Product Owner otherwise. */
export function backlogProposer(item: Pick<BacklogItem, "audit">): { role: AgentRole; label: string } {
  if (item.audit?.role === "ciso") return { role: "ciso", label: "CISO" };
  if (item.audit?.role === "dpo") return { role: "dpo", label: "DPO" };
  return { role: "product_owner", label: "PO" };
}

export type BacklogLevel = "high" | "medium" | "low";

export const LEVEL_LABEL: Record<BacklogLevel, string> = { high: "High", medium: "Medium", low: "Low" };

/** How many of the bar's three segments a level fills. */
export const LEVEL_SEGMENTS: Record<BacklogLevel, number> = { high: 3, medium: 2, low: 1 };

/**
 * Impact from the estimated monthly value (documented in design/README.md,
 * "Backlog"): High above $500/month, Medium above $100/month, Low otherwise.
 */
export const IMPACT_HIGH_ABOVE_USD = 500;
export const IMPACT_MEDIUM_ABOVE_USD = 100;
/**
 * Effort from the estimated cost: Low below $5, High above $12, Medium in
 * between (the default costs by size are $2, $6 and $15).
 */
export const EFFORT_LOW_BELOW_USD = 5;
export const EFFORT_HIGH_ABOVE_USD = 12;

/**
 * An item's Impact. Without a value estimate (an audit finding, or the
 * Business Coach unavailable) it follows the priority: P0 and P1 High, P2
 * Medium, otherwise Low.
 */
export function backlogImpact(item: Pick<BacklogItem, "monthlyValueUsd" | "priority" | "audit">): BacklogLevel {
  const value = item.monthlyValueUsd;
  if (value === undefined) {
    const priority = backlogPriority(item);
    return priority === "P0" || priority === "P1" ? "high" : priority === "P2" ? "medium" : "low";
  }
  return value > IMPACT_HIGH_ABOVE_USD ? "high" : value > IMPACT_MEDIUM_ABOVE_USD ? "medium" : "low";
}

/** An item's Effort, from its estimated cost. */
export function backlogEffort(item: Pick<BacklogItem, "estimatedCostUsd">): BacklogLevel {
  const cost = item.estimatedCostUsd;
  return cost < EFFORT_LOW_BELOW_USD ? "low" : cost > EFFORT_HIGH_ABOVE_USD ? "high" : "medium";
}

/** The priority pill's word: P0 and P1 High, P2 Medium, P3 Low; none without a priority. */
export function priorityLevel(item: Pick<BacklogItem, "priority" | "audit">): BacklogLevel | undefined {
  const priority = backlogPriority(item);
  if (!priority) return undefined;
  return priority === "P0" || priority === "P1" ? "high" : priority === "P2" ? "medium" : "low";
}

export const BACKLOG_SORTS = ["priority", "newest", "roi"] as const;
export type BacklogSort = (typeof BACKLOG_SORTS)[number];

export const SORT_LABEL: Record<BacklogSort, string> = { priority: "Sort by priority", newest: "Sort by newest", roi: "Sort by ROI" };

/**
 * The list's order: `priority` puts P0 then P1 first, then the rest by
 * descending ROI (as `rankBacklogItems`); `newest` by creation date,
 * descending; `roi` by descending ROI alone. No ROI goes last; ties keep the
 * stored order.
 */
export function sortBacklogItems(items: readonly BacklogItem[], sort: BacklogSort): BacklogItem[] {
  const urgency = (item: BacklogItem) => (sort === "priority" && isUrgentBacklogItem(item) ? (backlogPriority(item) === "P0" ? 0 : 1) : 2);
  const key = sort === "newest" ? (item: BacklogItem) => Date.parse(item.createdAt) : (item: BacklogItem) => item.roi ?? -Infinity;
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => urgency(a.item) - urgency(b.item) || key(b.item) - key(a.item) || a.index - b.index)
    .map(({ item }) => item);
}

/** The status filter: one status, or every item (`all`). */
export const BACKLOG_STATUS_FILTERS = ["all", "active", "explored", "launched", "obsolete"] as const satisfies readonly ("all" | BacklogItemStatus)[];
export type BacklogStatusFilter = (typeof BACKLOG_STATUS_FILTERS)[number];

export const STATUS_FILTER_LABEL: Record<BacklogStatusFilter, string> = { all: "All statuses", active: "Active", explored: "Explored", launched: "Launched", obsolete: "Obsolete" };

export type BacklogTab = "all" | BacklogCategory;

/** The items with the chosen status (all of them for `all`). */
export function itemsWithStatus(items: readonly BacklogItem[], status: BacklogStatusFilter): BacklogItem[] {
  return status === "all" ? [...items] : items.filter((item) => item.status === status);
}

/** Each tab's count over the given items: "all" is their total, and the categories add up to it. */
export function categoryCounts(items: readonly BacklogItem[]): Record<BacklogTab, number> {
  const counts: Record<BacklogTab, number> = { all: items.length, product: 0, security: 0, privacy: 0, infrastructure: 0 };
  for (const item of items) counts[backlogCategory(item)] += 1;
  return counts;
}

/** What the list shows: the items with the status, in the tab's category, in the chosen order. */
export function visibleBacklogItems(items: readonly BacklogItem[], { tab, sort, status }: { tab: BacklogTab; sort: BacklogSort; status: BacklogStatusFilter }): BacklogItem[] {
  const filtered = itemsWithStatus(items, status).filter((item) => tab === "all" || backlogCategory(item) === tab);
  return sortBacklogItems(filtered, sort);
}

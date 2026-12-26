import type { BacklogGroomOutput, BacklogItemSize, BacklogOperation } from "./agents/contracts";
import { BACKLOG_PRIORITIES, MISSION_SIZES, type BacklogItem, type BacklogJob, type BacklogPriority, type MissionSize } from "./domain/types";
import { backlogRoi, type SizeCostEstimate } from "./usage";

/** A groomed backlog the Product Owner returned that Kairen refuses whole. */
export class BacklogGroomError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BacklogGroomError";
  }
}

const GROOM_TITLE_CHARS = 200;
const GROOM_SUMMARY_CHARS = 1200;
const GROOM_FILES = 12;
const GROOM_OPERATIONS = 100;

/** Tries before a backlog job is given up. */
export const BACKLOG_JOB_MAX_ATTEMPTS = 3;
/** How long a started job has before the due-jobs processor may pick it up. */
export const BACKLOG_JOB_GRACE_MS = 5 * 60_000;

/** Wait before the next try of a job that has failed `attempts` times. */
export function backlogRetryDelayMs(attempts: number): number {
  return Math.min(60 * 60_000, 2 ** attempts * 60_000);
}

function titleKey(title: string): string {
  return title.trim().replace(/\s+/g, " ").toLowerCase();
}

function fail(message: string): never {
  throw new BacklogGroomError(message);
}

function field(source: Record<string, unknown>, key: string, max: number, where: string): string {
  const value = source[key];
  if (typeof value !== "string" || !value.trim()) return fail(`${where}: ${key} must be a non-empty string`);
  if (value.trim().length > max) return fail(`${where}: ${key} is longer than ${max} characters`);
  return value.trim();
}

function sizeField(source: Record<string, unknown>, where: string): BacklogItemSize {
  const value = source.size;
  if (typeof value !== "string" || !(MISSION_SIZES as readonly string[]).includes(value)) return fail(`${where}: size must be one of ${MISSION_SIZES.join(", ")}`);
  return value as BacklogItemSize;
}

/** An optional priority: absent or "" is none. */
function priorityField(source: Record<string, unknown>, where: string): BacklogPriority | undefined {
  const value = source.priority;
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || !(BACKLOG_PRIORITIES as readonly string[]).includes(value)) return fail(`${where}: priority must be one of ${BACKLOG_PRIORITIES.join(", ")}, or empty`);
  return value as BacklogPriority;
}

/**
 * An item's priority: its own, else the one an audit gave it before items had
 * their own (until data migration 0003 has copied it); undefined when it has none.
 */
export function backlogPriority(item: Pick<BacklogItem, "priority" | "audit">): BacklogPriority | undefined {
  return item.priority ?? item.audit?.priority;
}

function filesField(source: Record<string, unknown>, where: string): string[] {
  const value = source.files;
  if (!Array.isArray(value) || value.length > GROOM_FILES || value.some((file) => typeof file !== "string" || !file.trim())) {
    return fail(`${where}: files must be a list of at most ${GROOM_FILES} non-empty paths`);
  }
  return value.map((file: string) => file.trim());
}

/**
 * Checks the Product Owner's whole output against the backlog it was given and
 * returns it normalised, or throws a `BacklogGroomError` naming the first
 * problem: nothing is applied from an output that fails. Operations act on
 * active items only (an explored, launched or obsolete item is never touched),
 * each item at most once; an unmentioned active item is kept; a title never
 * repeats an active item's; and the backlog is never emptied by obsoleting
 * every active item.
 */
export function validateGroomOutput(value: unknown, items: readonly BacklogItem[]): BacklogGroomOutput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return fail("the output must be an object");
  const source = value as Record<string, unknown>;
  const summary = field(source, "summary", 2000, "output");
  if (!Array.isArray(source.operations)) return fail("operations must be an array");
  if (source.operations.length > GROOM_OPERATIONS) return fail(`more than ${GROOM_OPERATIONS} operations`);

  const byId = new Map(items.map((item) => [item.id, item]));
  const touched = new Set<string>();
  const obsoleted = new Set<string>();
  const operations: BacklogOperation[] = [];
  // Titles taken once the operations apply: the active items', renamed ones under their new title.
  const titles = new Map<string, string>();
  for (const item of items) if (item.status === "active") titles.set(item.id, titleKey(item.title));
  const claimTitle = (owner: string, title: string, where: string) => {
    const key = titleKey(title);
    for (const [other, taken] of titles) if (other !== owner && taken === key) return fail(`${where}: the title "${title}" matches an active item`);
    titles.set(owner, key);
  };

  source.operations.forEach((raw: unknown, index) => {
    const where = `operation ${index + 1}`;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fail(`${where}: must be an object`);
    const operation = raw as Record<string, unknown>;
    const kind = operation.op;
    if (kind === "create") {
      const title = field(operation, "title", GROOM_TITLE_CHARS, where);
      claimTitle(`create:${index}`, title, where);
      const priority = priorityField(operation, where);
      operations.push({ op: "create", title, summary: field(operation, "summary", GROOM_SUMMARY_CHARS, where), size: sizeField(operation, where), files: filesField(operation, where), ...(priority ? { priority } : {}) });
      return;
    }
    if (kind !== "keep" && kind !== "update" && kind !== "obsolete") return fail(`${where}: op must be keep, update, obsolete or create`);
    const id = operation.id;
    const target = typeof id === "string" ? byId.get(id) : undefined;
    if (typeof id !== "string" || !target) return fail(`${where}: ${kind} on unknown id ${JSON.stringify(id)}`);
    if (target.status !== "active") return fail(`${where}: ${kind} on ${target.status} item ${id}, which is not to be touched`);
    if (touched.has(id)) return fail(`${where}: item ${id} appears in more than one operation`);
    touched.add(id);
    if (kind === "keep") operations.push({ op: "keep", id });
    else if (kind === "obsolete") {
      obsoleted.add(id);
      operations.push({ op: "obsolete", id });
    } else {
      const change: Extract<BacklogOperation, { op: "update" }> = { op: "update", id };
      if (operation.title !== undefined) change.title = field(operation, "title", GROOM_TITLE_CHARS, where);
      if (operation.summary !== undefined) change.summary = field(operation, "summary", GROOM_SUMMARY_CHARS, where);
      if (operation.size !== undefined) change.size = sizeField(operation, where);
      if (operation.files !== undefined) change.files = filesField(operation, where);
      // The Product Owner prioritises an item that has no priority; it never changes one an audit or the owner set.
      const priority = priorityField(operation, where);
      if (priority && !backlogPriority(target)) change.priority = priority;
      if (Object.keys(change).length === 2) {
        if (priority) return void operations.push({ op: "keep", id });
        return fail(`${where}: update of ${id} changes nothing`);
      }
      if (change.title !== undefined) claimTitle(id, change.title, where);
      operations.push(change);
    }
  });

  const active = items.filter((item) => item.status === "active");
  if (active.length > 0 && active.every((item) => obsoleted.has(item.id))) return fail("the output obsoletes every active item");
  return { summary, operations };
}

/**
 * Applies a validated output to the backlog: the items to save, and only
 * those. Creates get an id from `newId` and the default estimate (cost is
 * computed elsewhere); an update changes the fields it gives; an obsoleted
 * item keeps all it had and turns obsolete. Explored and launched items are
 * never in the result.
 */
export function reconcileBacklog(items: readonly BacklogItem[], output: BacklogGroomOutput, projectId: string, newId: () => string, now: string): BacklogItem[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const saved: BacklogItem[] = [];
  for (const operation of output.operations) {
    if (operation.op === "create") {
      saved.push({
        id: newId(),
        projectId,
        title: operation.title,
        summary: operation.summary,
        size: operation.size,
        files: operation.files,
        ...(operation.priority ? { priority: operation.priority } : {}),
        estimatedCostUsd: 0,
        defaultEstimate: true,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      continue;
    }
    const current = byId.get(operation.id);
    if (!current || current.status !== "active") continue;
    if (operation.op === "obsolete") saved.push({ ...current, status: "obsolete", updatedAt: now });
    else if (operation.op === "update") {
      const { op: _op, id: _id, ...changes } = operation;
      saved.push({ ...current, ...changes, updatedAt: now });
    }
  }
  return saved;
}

/** The monthly value and rationale the Business Coach gave an item. */
export interface BacklogValue {
  monthlyValueUsd: number;
  rationale: string;
}

/**
 * The active items with their estimated cost from the project's history
 * (`estimateCostBySize`: a size without history, or an item whose size is not
 * a mission size, gets the medium default) and, when `values` is given, the
 * value and ROI the coach assessed. Values for ids that are not items are
 * ignored; an item without a value has no value and no ROI. Returns only the
 * items that change.
 */
export function applyBacklogEstimates(items: readonly BacklogItem[], costs: Record<MissionSize, SizeCostEstimate>, values: ReadonlyMap<string, BacklogValue> | undefined, now: string): BacklogItem[] {
  const changed: BacklogItem[] = [];
  for (const current of items) {
    if (current.status !== "active") continue;
    const estimate = costs[(MISSION_SIZES as readonly string[]).includes(current.size) ? (current.size as MissionSize) : "medium"];
    const { monthlyValueUsd: _value, valueRationale: _rationale, roi: _roi, ...rest } = current;
    const value = values?.get(current.id);
    const roi = value ? backlogRoi(value.monthlyValueUsd, estimate.costUsd) : undefined;
    const next: BacklogItem = {
      ...rest,
      estimatedCostUsd: estimate.costUsd,
      defaultEstimate: estimate.defaultEstimate,
      ...(value ? { monthlyValueUsd: value.monthlyValueUsd, valueRationale: value.rationale } : {}),
      ...(roi !== undefined ? { roi } : {}),
    };
    const same =
      next.estimatedCostUsd === current.estimatedCostUsd &&
      next.defaultEstimate === current.defaultEstimate &&
      next.monthlyValueUsd === current.monthlyValueUsd &&
      next.valueRationale === current.valueRationale &&
      next.roi === current.roi;
    if (!same) changed.push({ ...next, updatedAt: now });
  }
  return changed;
}

/** How a job is started: `immediate` makes it due at once instead of after the grace delay (the Overview's Refresh). */
export interface BacklogJobStart {
  immediate?: boolean;
}

/** A fresh pending job for the project, due after the grace delay, or now when `immediate`. */
export function newBacklogJob(projectId: string, id: string, now: Date, { immediate = false }: BacklogJobStart = {}): BacklogJob {
  const at = now.toISOString();
  const dueAt = immediate ? at : new Date(now.getTime() + BACKLOG_JOB_GRACE_MS).toISOString();
  return { id, projectId, status: "pending", attempts: 0, dueAt, createdAt: at, updatedAt: at };
}

/** An item to do within days: P0 or P1. It goes before the ROI ranking, whatever its value. */
export function isUrgentBacklogItem(item: Pick<BacklogItem, "priority" | "audit">): boolean {
  const priority = backlogPriority(item);
  return priority === "P0" || priority === "P1";
}

/**
 * Active items: P0 then P1 items first, then the rest by descending ROI
 * (P2 and P3 included); those without a value (no ROI) come last. Ties keep
 * the stored order.
 */
export function rankBacklogItems(items: readonly BacklogItem[]): BacklogItem[] {
  const urgency = (item: BacklogItem) => {
    const priority = backlogPriority(item);
    return priority === "P0" ? 0 : priority === "P1" ? 1 : 2;
  };
  return items
    .filter((item) => item.status === "active")
    .map((item, index) => ({ item, index }))
    .sort((a, b) => urgency(a.item) - urgency(b.item) || (b.item.roi ?? -Infinity) - (a.item.roi ?? -Infinity) || a.index - b.index)
    .map(({ item }) => item);
}

/** How many items the Overview's Product Owner recommends card lists. */
export const TOP_BACKLOG_ITEMS = 5;

/** The first `limit` active items by ROI: what the Overview recommends. */
export function topBacklogItems(items: readonly BacklogItem[], limit = TOP_BACKLOG_ITEMS): BacklogItem[] {
  return rankBacklogItems(items).slice(0, Math.max(0, limit));
}

/**
 * Where the backlog analysis stands, from the latest job alone: `running`
 * while it is pending, else `done` or `failed` at the time it ended. An older
 * finished job never stands in for a newer one, so the Overview's header and
 * its watcher read the same answer.
 */
export type BacklogAnalysisState =
  | { kind: "never" }
  | { kind: "running"; job: BacklogJob }
  | { kind: "done" | "failed"; job: BacklogJob; at: string };

/** The analysis state of oldest-first `jobs`. */
export function backlogAnalysisState(jobs: readonly BacklogJob[]): BacklogAnalysisState {
  const latest = jobs[jobs.length - 1];
  if (!latest) return { kind: "never" };
  if (latest.status === "pending") return { kind: "running", job: latest };
  return { kind: latest.status, job: latest, at: latest.updatedAt };
}

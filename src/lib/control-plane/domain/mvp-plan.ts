import type { Exploration, ExplorationPlan, ExplorationPlanItem } from "./types";

/**
 * MVP plans: an exploration cut into several missions, in order, each
 * depending only on earlier ones. A plan is a proposal: nothing is created
 * until the human reviews it and creates its missions, which then go through
 * the ordinary intake (the Product Owner refines each one, and may still
 * split it).
 */

/** Below two missions a plan is a mission: "Draft the mission" does that. */
export const MIN_PLAN_ITEMS = 2;
/** Enough for an MVP cut into vertical slices; a larger product is planned in several explorations. */
export const MAX_PLAN_ITEMS = 20;
export const PLAN_SUMMARY_CHARS = 1500;
export const PLAN_TITLE_CHARS = 120;
/** Each mission's brief, so the request it becomes stays within the 8,000-character intake with the plan's context. */
export const PLAN_REQUEST_CHARS = 4000;
export const PLAN_CRITERIA = 8;
const CRITERION_CHARS = 300;

export class PlanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlanError";
  }
}

/** An item as an agent or the review form gives it, before it is checked. */
export interface PlanItemDraft {
  title: string;
  request: string;
  acceptanceCriteria: readonly string[];
  dependsOn: readonly number[];
}

function clean(list: readonly string[], max: number, chars: number): string[] {
  return list
    .map((entry) => entry.trim())
    .filter(Boolean)
    .slice(0, max)
    .map((entry) => entry.slice(0, chars));
}

/**
 * The plan as Kairen keeps it: titles and briefs trimmed to their limits,
 * dependencies only on earlier items (a later or unknown position, or the
 * item itself, is dropped), each once. Throws when the plan has fewer than
 * two missions, more than the maximum, or a mission without a title or brief.
 */
export function normalizePlan(summary: string, items: readonly PlanItemDraft[]): { summary: string; items: ExplorationPlanItem[] } {
  if (items.length < MIN_PLAN_ITEMS) throw new PlanError(`A plan has at least ${MIN_PLAN_ITEMS} missions; draft a single mission instead`);
  if (items.length > MAX_PLAN_ITEMS) throw new PlanError(`A plan has at most ${MAX_PLAN_ITEMS} missions`);
  const normalized = items.map((item, index): ExplorationPlanItem => {
    const title = item.title.trim().slice(0, PLAN_TITLE_CHARS);
    const request = item.request.trim().slice(0, PLAN_REQUEST_CHARS);
    if (!title) throw new PlanError(`Mission ${index + 1} of the plan has no title`);
    if (!request) throw new PlanError(`Mission ${index + 1} of the plan has no brief`);
    const position = index + 1;
    const dependsOn = [...new Set(item.dependsOn.filter((other) => Number.isInteger(other) && other >= 1 && other < position))].sort((a, b) => a - b);
    return { title, request, acceptanceCriteria: clean(item.acceptanceCriteria, PLAN_CRITERIA, CRITERION_CHARS), dependsOn };
  });
  return { summary: summary.trim().slice(0, PLAN_SUMMARY_CHARS), items: normalized };
}

/**
 * The plan as the human reviewed it: the items left out are removed, and the
 * positions the kept ones depend on are renumbered. A dependency on a left-out
 * item is replaced by what that item depended on, so the order still holds.
 */
export function keepPlanItems<T extends PlanItemDraft>(items: readonly T[], kept: readonly boolean[]): T[] {
  const newPosition = new Map<number, number>();
  const resolved = new Map<number, number[]>();
  const result: T[] = [];
  items.forEach((item, index) => {
    const position = index + 1;
    const needs = [...new Set(item.dependsOn.flatMap((other) => (newPosition.has(other) ? [newPosition.get(other)!] : (resolved.get(other) ?? []))))].sort((a, b) => a - b);
    if (kept[index] === false) {
      resolved.set(position, needs);
      return;
    }
    result.push({ ...item, dependsOn: needs });
    newPosition.set(position, result.length);
  });
  return result;
}

/** The items still to create, the next first: those already missions are done. */
export function remainingPlanItems(plan: Pick<ExplorationPlan, "items">): number[] {
  return plan.items.flatMap((item, index) => (item.mission ? [] : [index]));
}

/**
 * The request one item of the plan becomes. It stands on its own (the
 * Product Owner never reads the conversation) and says it is one part of a
 * plan, which parts come before it and which follow, so the sibling missions
 * are not taken for duplicates of it.
 */
export function planItemRequest(exploration: Pick<Exploration, "number">, plan: Pick<ExplorationPlan, "summary" | "items">, index: number): string {
  const item = plan.items[index];
  const total = plan.items.length;
  const name = (position: number) => {
    const other = plan.items[position - 1];
    return other.mission ? `Mission #${other.mission.number} (${other.title})` : `part ${position} (${other.title})`;
  };
  const sections = [item.request];
  if (item.acceptanceCriteria.length) sections.push(`Acceptance criteria agreed in Exploration #${exploration.number}:\n${item.acceptanceCriteria.map((criterion) => `- ${criterion}`).join("\n")}`);
  const context = [`This mission is part ${index + 1} of ${total} of the MVP plan agreed in Exploration #${exploration.number}.`];
  if (plan.summary) context.push(`The MVP: ${plan.summary}`);
  if (item.dependsOn.length) context.push(`It builds on ${item.dependsOn.map(name).join(", ")}, which come first.`);
  const others = plan.items.flatMap((other, position) => (position === index ? [] : [`${position + 1}. ${other.title}`]));
  context.push(`The other parts are separate missions of the same plan, not duplicates of this one; keep to this part's scope:\n${others.join("\n")}`);
  sections.push(`Plan:\n${context.join("\n")}`);
  return sections.join("\n\n");
}

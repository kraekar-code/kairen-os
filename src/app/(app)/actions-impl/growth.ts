import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/control/action-state";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { failure, ownerId } from "../action-helpers";
import { answerLater } from "./shared";

/** Business coach, friction review and backlog. */

/** Runs the Business Coach now; its actions are on the Coach page once it answers, or the error says why none were stored. */
export async function runBusinessCoachAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { run } = await getControlPlane().service.runBusinessCoach(owner, slug);
    refresh();
    return { ok: true, message: `The Business Coach proposed ${run.actions.length} actions` };
  } catch (error) {
    return failure(error);
  }
}

/** Sets a backlog item's priority from the Backlog page; "" clears it. */
export async function setBacklogItemPriorityAction(slug: string, itemId: string, priority: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { item } = await getControlPlane().service.setBacklogItemPriority(owner, slug, itemId, priority);
    refresh();
    return { ok: true, message: item.priority ? `Priority set to ${item.priority}` : "Priority cleared" };
  } catch (error) {
    return failure(error);
  }
}

/** Runs the friction review now; its leads are on /friction once it answers, or the error says why none were stored. */
export async function runFrictionReviewAction(): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const review = await getControlPlane().service.runFrictionReview(owner);
    refresh();
    return { ok: true, message: `The Product Owner proposed ${review.leads.length} leads` };
  } catch (error) {
    return failure(error);
  }
}

/** Opens an exploration in the Kairen platform project seeded with a friction lead, then shows it while the Explorer answers. The lead stays listed. */
export async function exploreFrictionLeadAction(reviewId: string, index: number): Promise<ActionState> {
  const owner = await ownerId();
  let slug: string;
  let number: number;
  try {
    const { project, exploration } = await getControlPlane().service.exploreFrictionLead(owner, reviewId, index);
    slug = project.slug;
    number = exploration.number;
  } catch (error) {
    return failure(error);
  }
  answerLater(owner, slug, number);
  redirect(`/projects/${slug}/explore/${number}`);
}

/** Keeps a friction lead as an idea (its title and rationale); the lead stays listed. */
export async function keepFrictionLeadAction(reviewId: string, index: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { idea } = await getControlPlane().service.keepFrictionLeadAsIdea(owner, reviewId, index);
    refresh();
    return { ok: true, message: `Kept as an idea: ${idea.title}`, href: `/ideas/${idea.id}` };
  } catch (error) {
    return failure(error);
  }
}

/** Opens an exploration seeded with a coach action's recommendation, then shows it while the Explorer answers. The action stays as it is. */
export async function exploreCoachActionAction(slug: string, runId: string, rank: number): Promise<ActionState> {
  const owner = await ownerId();
  let number: number;
  try {
    ({
      exploration: { number },
    } = await getControlPlane().service.exploreCoachAction(owner, slug, runId, rank));
  } catch (error) {
    return failure(error);
  }
  answerLater(owner, slug, number);
  redirect(`/projects/${slug}/explore/${number}`);
}

/** Starts the backlog analysis; while one is pending, that one is kept and no second job is created. */
export async function startBacklogAnalysisAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { created } = await getControlPlane().service.startBacklogAnalysis(owner, slug);
    refresh();
    return { ok: true, message: created ? "Backlog analysis started" : "A backlog analysis is already in progress" };
  } catch (error) {
    return failure(error);
  }
}

/**
 * The Overview's Refresh: the same start as the Backlog page's analysis (it
 * runs at once in the background), with the job due now rather than after
 * the grace delay, so the due-jobs processor does not hold it back either.
 */
export async function refreshBacklogAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { created } = await getControlPlane().service.startBacklogAnalysis(owner, slug, { immediate: true });
    refresh();
    return { ok: true, message: created ? "Backlog analysis started" : "A backlog analysis is already in progress" };
  } catch (error) {
    return failure(error);
  }
}

/** Opens an exploration seeded with a backlog item, marks the item explored, then shows the exploration while the Explorer answers. */
export async function exploreBacklogItemAction(slug: string, itemId: string): Promise<ActionState> {
  const owner = await ownerId();
  let number: number;
  try {
    ({
      exploration: { number },
    } = await getControlPlane().service.exploreBacklogItem(owner, slug, itemId));
  } catch (error) {
    return failure(error);
  }
  answerLater(owner, slug, number);
  redirect(`/projects/${slug}/explore/${number}`);
}

/** Creates a mission from a backlog item and marks the item launched. */
export async function launchBacklogItemAction(slug: string, itemId: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { mission } = await getControlPlane().service.launchBacklogItem(owner, slug, itemId);
    refresh();
    return { ok: true, message: `Mission #${mission.number} created`, href: `/projects/${slug}/missions/${mission.number}` };
  } catch (error) {
    return failure(error);
  }
}

/** Keeps a coach action as an idea (its title and rationale); the action stays listed on the Coach page. */
export async function keepCoachActionAction(slug: string, runId: string, rank: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { idea } = await getControlPlane().service.keepCoachActionAsIdea(owner, slug, runId, rank);
    refresh();
    return { ok: true, message: `Kept as an idea: ${idea.title}`, href: `/ideas/${idea.id}` };
  } catch (error) {
    return failure(error);
  }
}

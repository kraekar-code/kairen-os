import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/control/action-state";
import { attachmentsFromForm } from "@/lib/attachments/blob";
import { parseMissionMode } from "@/lib/control-plane/autopilot";
import { EXPLORATION_ATTACHMENT_LIMITS } from "@/lib/control-plane/domain/attachments";
import { keepPlanItems, MAX_PLAN_ITEMS, type PlanItemDraft } from "@/lib/control-plane/domain/mvp-plan";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { failure, lines, ownerId, text } from "../action-helpers";
import { advanceLater, answerLater, chosenMockups } from "./shared";

/** Explorations, analyses and marathon briefs. */

export async function startExplorationAction(slug: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  let number: number;
  try {
    const attachments = await attachmentsFromForm(owner, text(form, "attachments"), EXPLORATION_ATTACHMENT_LIMITS);
    ({
      exploration: { number },
    } = await getControlPlane().service.startExploration(owner, slug, text(form, "question"), attachments));
  } catch (error) {
    return failure(error);
  }
  answerLater(owner, slug, number);
  // Pocket (/m) stays on its own screen: it asks for the confirmation instead of the desktop exploration page.
  const returnTo = text(form, "returnTo");
  if (returnTo === "/m" || returnTo.startsWith("/m/")) {
    refresh();
    return { ok: true, message: `Exploration #${number} started — the Explorer is answering.` };
  }
  redirect(`/projects/${slug}/explore/${number}`);
}

/** Opens an exploration with the blocker dossier of a mission blocked on an open decision; creates no mission and answers nothing. */
export async function diagnoseBlockerAction(slug: string, decisionId: string): Promise<ActionState> {
  const owner = await ownerId();
  let number: number;
  try {
    ({
      exploration: { number },
    } = await getControlPlane().service.diagnoseBlocker(owner, slug, decisionId));
  } catch (error) {
    return failure(error);
  }
  answerLater(owner, slug, number);
  redirect(`/projects/${slug}/explore/${number}`);
}

/** Applies a diagnosis's unblock plan on the owner's click: answers the decision with the plan's option and text once its decision and PR head are rechecked. */
export async function applyUnblockPlanAction(slug: string, number: number, messageId: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { project, result } = await getControlPlane().service.applyUnblockPlan(owner, slug, number, messageId);
    advanceLater(project.id);
    refresh();
    return result.ok ? { ok: true, message: result.message } : { error: result.message };
  } catch (error) {
    return failure(error);
  }
}

/** follow_up_mission: drafts the follow-up mission in the diagnosis and opens it there, for the owner to review and create (convert). */
export async function draftUnblockFollowUpAction(slug: string, number: number, messageId: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.draftUnblockFollowUp(owner, slug, number, messageId);
  } catch (error) {
    return failure(error);
  }
  redirect(`/projects/${slug}/explore/${number}`);
}

export async function askExplorationAction(slug: string, number: number, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const attachments = await attachmentsFromForm(owner, text(form, "attachments"), EXPLORATION_ATTACHMENT_LIMITS);
    await getControlPlane().service.askExploration(owner, slug, number, text(form, "question"), attachments);
    answerLater(owner, slug, number);
    refresh();
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

/** Asks again for the answer to the last question, after a failure. */
export async function retryExplorationAction(slug: string, number: number): Promise<ActionState> {
  const owner = await ownerId();
  answerLater(owner, slug, number);
  refresh();
  return { ok: true };
}

export async function draftExplorationAction(slug: string, number: number, direction?: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.draftExplorationMission(owner, slug, number, typeof direction === "string" ? direction : undefined);
    refresh();
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

export async function convertExplorationAction(slug: string, number: number, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  let missionNumber: number | undefined;
  try {
    const { project, mission, exploration } = await getControlPlane().service.convertExploration(owner, slug, number, {
      title: text(form, "title"),
      request: text(form, "request"),
      acceptanceCriteria: lines(text(form, "acceptanceCriteria")),
      impactedAreas: lines(text(form, "impactedAreas")),
      outOfScope: lines(text(form, "outOfScope")),
      mockups: chosenMockups(form),
      // The mode picked in the draft form; the Explorer's advice is kept with the draft.
      mode: parseMissionMode(text(form, "mode")),
      recommendedMode: parseMissionMode(text(form, "recommendedMode")),
      modeRationale: text(form, "modeRationale") || undefined,
    });
    advanceLater(project.id);
    // Converted earlier (a second click): the mission it became.
    missionNumber = mission?.number ?? exploration.mission?.number;
  } catch (error) {
    return failure(error);
  }
  // The draft form goes away with the conversion: the new mission is where to look next.
  if (missionNumber === undefined) return { error: `Exploration #${number} is being converted; open it again in a moment.` };
  redirect(`/projects/${slug}/missions/${missionNumber}`);
}

export async function draftExplorationPlanAction(slug: string, number: number, direction?: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.draftExplorationPlan(owner, slug, number, typeof direction === "string" ? direction : undefined);
    refresh();
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

/** The positions an "After" field names ("1, 2" or "1 2"): whole numbers only. */
function positions(value: string): number[] {
  return value
    .split(/[\s,;]+/)
    .map((entry) => entry.replace(/^#/, ""))
    .filter((entry) => /^\d+$/.test(entry))
    .map(Number);
}

/**
 * The plan as the owner reviewed it in the form: item `i` is `item-<i>-…`,
 * `planItems` says how many the form held, and an unticked `item-<i>-keep`
 * leaves the item out (the others' dependencies are renumbered).
 */
function planFromForm(form: FormData): { summary: string; items: PlanItemDraft[] } {
  const count = Math.min(MAX_PLAN_ITEMS, Math.max(0, Number.parseInt(text(form, "planItems"), 10) || 0));
  const items: PlanItemDraft[] = [];
  const kept: boolean[] = [];
  for (let index = 0; index < count; index += 1) {
    const field = (name: string) => text(form, `item-${index}-${name}`);
    items.push({ title: field("title"), request: field("request"), acceptanceCriteria: lines(field("criteria")), dependsOn: positions(field("after")) });
    kept.push(form.has(`item-${index}-keep`));
  }
  return { summary: text(form, "summary"), items: keepPlanItems(items, kept) };
}

export async function convertExplorationPlanAction(slug: string, number: number, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { project } = await getControlPlane().service.convertExplorationPlan(owner, slug, number, {
      ...planFromForm(form),
      mockups: chosenMockups(form),
      mode: parseMissionMode(text(form, "mode")),
    });
    advanceLater(project.id);
  } catch (error) {
    return failure(error);
  }
  redirect(`/projects/${slug}/missions`);
}

export async function draftMarathonBriefAction(slug: string, number: number, direction?: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.draftMarathonBrief(owner, slug, number, typeof direction === "string" ? direction : undefined);
    refresh();
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

export async function saveMarathonSectionAction(slug: string, number: number, key: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.saveMarathonSection(owner, slug, number, key, text(form, "body"));
    refresh();
    return { ok: true, message: "Saved." };
  } catch (error) {
    return failure(error);
  }
}

export async function reviseMarathonSectionAction(slug: string, number: number, key: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.reviseMarathonSection(owner, slug, number, key, text(form, "instruction"));
    refresh();
    return { ok: true, message: "Revision proposed: read it below and accept or discard it." };
  } catch (error) {
    return failure(error);
  }
}

export async function acceptMarathonRevisionAction(slug: string, number: number, key: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.acceptMarathonRevision(owner, slug, number, key);
    refresh();
    return { ok: true, message: "Revision applied." };
  } catch (error) {
    return failure(error);
  }
}

export async function discardMarathonRevisionAction(slug: string, number: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.discardMarathonRevision(owner, slug, number);
    refresh();
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

export async function challengeMarathonBriefAction(slug: string, number: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.challengeMarathonBrief(owner, slug, number);
    refresh();
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

export async function launchMarathonAction(slug: string, number: number, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  let missionNumber: number | undefined;
  try {
    const whole = (name: string) => {
      const value = Number.parseInt(text(form, name), 10);
      return Number.isFinite(value) ? value : undefined;
    };
    const { project, mission } = await getControlPlane().service.launchMarathon(owner, slug, number, { model: text(form, "model") || undefined, maxTurns: whole("maxTurns"), continuations: whole("continuations"), maxMinutes: whole("maxMinutes"), maxHours: whole("maxHours") });
    advanceLater(project.id);
    missionNumber = mission?.number;
  } catch (error) {
    return failure(error);
  }
  if (missionNumber === undefined) return { error: `Exploration #${number}'s marathon is being launched; open it again in a moment.` };
  redirect(`/projects/${slug}/missions/${missionNumber}`);
}

/**
 * Starts a deep analysis as the owner approved it in the form (`proposal`:
 * the Explorer's message it came from, or "" for the owner's own); its
 * report lands in the conversation when Kairen's runner posts it.
 */
export async function launchAnalysisAction(slug: string, number: number, proposal: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const budget = Number.parseFloat(text(form, "budget"));
    await getControlPlane().service.launchExplorationAnalysis(owner, slug, number, {
      question: text(form, "question"),
      angles: lines(text(form, "angles")),
      model: text(form, "model").trim() || undefined,
      maxBudgetUsd: Number.isFinite(budget) ? budget : undefined,
      proposal: proposal || undefined,
    });
    refresh();
    return { ok: true, message: "Deep analysis started." };
  } catch (error) {
    return failure(error);
  }
}

/** The owner does not want the deep analysis the Explorer proposed under `messageId`. */
export async function declineAnalysisAction(slug: string, number: number, messageId: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.declineExplorationAnalysis(owner, slug, number, messageId);
    refresh();
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
}

export async function archiveExplorationAction(slug: string, number: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.archiveExploration(owner, slug, number);
    refresh();
    return { ok: true, message: `Exploration #${number} set aside.` };
  } catch (error) {
    return failure(error);
  }
}

/** Deletes the exploration for good, then opens the project's explorations; the refusal (converted, kept as an idea) otherwise. */
export async function deleteExplorationAction(slug: string, number: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.deleteExploration(owner, slug, number);
  } catch (error) {
    return failure(error);
  }
  refresh();
  redirect(`/projects/${slug}/explore`);
}

/** Veqi's delete card (execute_delete_exploration): deleteExplorationAction's deletion, with its result on the card instead of a redirect. */
export async function confirmDeleteExplorationAction(slug: string, number: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.deleteExploration(owner, slug, number);
    refresh();
    return { ok: true, message: `Exploration #${number} deleted.` };
  } catch (error) {
    return failure(error);
  }
}

export async function reopenExplorationAction(slug: string, number: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.reopenExploration(owner, slug, number);
    refresh();
    return { ok: true, message: `Exploration #${number} reopened.` };
  } catch (error) {
    return failure(error);
  }
}

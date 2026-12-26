import { refresh } from "next/cache";
import type { ActionState } from "@/components/control/action-state";
import { attachmentsFromForm } from "@/lib/attachments/blob";
import { MISSION_TRACKS } from "@/lib/control-plane/domain/types";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { failure, ownerId, text } from "../action-helpers";
import { advanceLater } from "./shared";

/** Missions: requests, decisions, pauses and merges. */

export async function submitRequestAction(slug: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const attachments = await attachmentsFromForm(owner, text(form, "attachments"));
    // The composer's mode, when it shows one ("none": no track); without it, the project's default track.
    const chosen = text(form, "track");
    const track = form.get("trackChoice") ? (MISSION_TRACKS.find((candidate) => candidate === chosen) ?? null) : undefined;
    const { project, result } = await getControlPlane().service.submitRequest(owner, slug, text(form, "request"), attachments, track);
    advanceLater(project.id);
    refresh();
    if (result.kind === "release") return { ok: true, message: result.message, href: `/projects/${slug}/releases` };
    return {
      ok: true,
      message: `Mission #${result.mission.number} created — the Product Owner is refining it.`,
      href: `/projects/${slug}/missions/${result.mission.number}`,
    };
  } catch (error) {
    return failure(error);
  }
}

/** Veqi's delete card (execute_delete_mission): deletes the mission for good; the refusal (merged code, in a release) otherwise. */
export async function confirmDeleteMissionAction(slug: string, number: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.deleteMission(owner, slug, number);
    refresh();
    return { ok: true, message: `Mission #${number} deleted.` };
  } catch (error) {
    return failure(error);
  }
}

export async function answerDecisionAction(decisionId: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const optionId = text(form, "optionId") || undefined;
    const { project, result } = await getControlPlane().service.answerDecision(owner, decisionId, { optionId, text: text(form, "text") || undefined });
    advanceLater(project.id);
    refresh();
    return result.ok ? { ok: true, message: result.message } : { error: result.message };
  } catch (error) {
    return failure(error);
  }
}

export async function cancelMissionAction(slug: string, number: number): Promise<void> {
  const owner = await ownerId();
  const project = await getControlPlane().service.cancelMission(owner, slug, number);
  advanceLater(project.id);
  refresh();
}

/** The mode picked on the mission screen: Guided, Autopilot or Pair. */
export async function setMissionModeAction(slug: string, number: number, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { project, result } = await getControlPlane().service.setMissionMode(owner, slug, number, text(form, "mode"));
    // Autopilot answers the mission's open questions on the next pass.
    if (result.ok) advanceLater(project.id);
    refresh();
    return result.ok ? { ok: true, message: result.message } : { error: result.message, field: "mode" };
  } catch (error) {
    return failure(error);
  }
}

/** The owner's opt-in for the mission's workflow changes, from the mission screen. */
export async function setWorkflowChangesAction(slug: string, number: number, allowed: boolean): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { result } = await getControlPlane().service.setWorkflowChanges(owner, slug, number, allowed);
    refresh();
    return result.ok ? { ok: true, message: result.message } : { error: result.message };
  } catch (error) {
    return failure(error);
  }
}

export async function pauseMissionAction(slug: string, number: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { result } = await getControlPlane().service.pauseMission(owner, slug, number);
    refresh();
    return result.ok ? { ok: true, message: result.message } : { error: result.message };
  } catch (error) {
    return failure(error);
  }
}

export async function saveMissionDescriptionAction(slug: string, number: number, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { result } = await getControlPlane().service.saveMissionDescription(owner, slug, number, form.get("description"));
    refresh();
    return result.ok ? { ok: true, message: result.message } : { error: result.message };
  } catch (error) {
    return failure(error);
  }
}

/**
 * The Product Owner reviews the edited description now; on approval the
 * mission moves on in the background, as after every other command. The pause
 * lifted, the mission is in flight again: if this advance fails or is cut off,
 * the scheduled one (/api/cron/advance) dispatches its step on its next pass.
 */
export async function resumeMissionAction(slug: string, number: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { project, result } = await getControlPlane().service.resumeMission(owner, slug, number);
    if (result.ok) advanceLater(project.id);
    refresh();
    return result.ok ? { ok: true, message: result.message } : { error: result.message };
  } catch (error) {
    return failure(error);
  }
}

/** `seen`: the hand-over the screen showed, so that a click the Coordinator overtook makes no second one. */
export async function unblockDevelopmentAction(slug: string, number: number, action: "hand_over" | "open_pull_request", seen?: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { project, result } = await getControlPlane().service.unblockDevelopment(owner, slug, number, action, seen);
    // A new hand-over is written by the next pass; a PR opened for the agent is attached by the next sync.
    advanceLater(project.id, true);
    refresh();
    return result.ok ? { ok: true, message: result.message } : { error: result.message };
  } catch (error) {
    return failure(error);
  }
}

/** "Already merged in PR #n": the number as typed, `#` allowed. */
export async function recordMergedPullRequestAction(slug: string, number: number, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const typed = text(form, "pullRequest").trim().replace(/^#/, "");
    const { project, result } = await getControlPlane().service.recordMergedPullRequest(owner, slug, number, /^\d+$/.test(typed) ? Number(typed) : NaN);
    advanceLater(project.id);
    refresh();
    return result.ok ? { ok: true, message: result.message } : { error: result.message, field: "pullRequest" };
  } catch (error) {
    return failure(error);
  }
}

export async function executeMergeAction(slug: string, missionId: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { project, result } = await getControlPlane().service.executeMerge(owner, slug, missionId);
    advanceLater(project.id);
    refresh();
    return result.ok ? { ok: true, message: result.message } : { error: result.message };
  } catch (error) {
    return failure(error);
  }
}

export async function coordinateAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { project, result } = await getControlPlane().service.coordinate(owner, slug);
    advanceLater(project.id);
    refresh();
    return result.ok ? { ok: true, message: result.message } : { error: result.message };
  } catch (error) {
    return failure(error);
  }
}

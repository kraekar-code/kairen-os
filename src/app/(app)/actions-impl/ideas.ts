import { refresh } from "next/cache";
import { after } from "next/server";
import type { ActionState } from "@/components/control/action-state";
import { noteError } from "@/lib/control-plane/action-journal";
import { parseMissionMode } from "@/lib/control-plane/autopilot";
import { runIdeaSessionLaunch, startIdeaSessionLaunch } from "@/lib/control-plane/idea-session-launch";
import { applyIdeaSessionBriefProposal, createIdeaSession, editIdeaSessionBrief, ideaSessionHref, ideaSessionTitle, validateIdeaSessionStack } from "@/lib/control-plane/idea-sessions";
import { PlanPendingError } from "@/lib/control-plane/plan-tasks";
import { BriefValidationError } from "@/lib/control-plane/project-brief";
import { controlServiceLaunchPorts } from "@/lib/control-plane/project-launch";
import { aiEnvironment, getControlPlane } from "@/lib/control-plane/runtime";
import { IdeaConvertedError, NotFoundError, parseRepository, ValidationError } from "@/lib/control-plane/service";
import { recordServiceCall } from "@/lib/control-plane/service-calls";
import { errorMessage } from "@/lib/error-message";
import { ideaLabEnabled, ideaLabLaunchEnabled, marathonEnabled } from "@/lib/feature-flags";
import { CONCEPT_STATUS_LABEL, recordDecision } from "@/lib/idea-lab/concepts";
import { embedderFromEnv, semanticSearch, type SemanticSearchResult } from "@/lib/idea-lab/embeddings";
import { importSavedHistory, MAX_EXPORT_BYTES } from "@/lib/idea-lab/history-import";
import { launchConcept } from "@/lib/idea-lab/launcher";
import { editPreference } from "@/lib/idea-lab/preferences";
import { getIdeaLabStore, getIdeaLabSynthesisStore, getIdeaLabThemeStore, ideaLabLaunchDeps, ideaLabPreferenceDeps } from "@/lib/idea-lab/runtime";
import { saveThemeList } from "@/lib/idea-lab/themes";
import { failure, lines, ownerId, text } from "../action-helpers";
import { advanceLater, chosenMockups } from "./shared";

/** Ideas, idea sessions and the Idea Lab. */

/** Keeps the exploration for later: the Explorer summarizes it into an idea; no mission is created. The owner stays on the exploration, which links to the idea (`href`). */
export async function saveIdeaAction(slug: string, number: number, direction?: string): Promise<ActionState> {
  const owner = await ownerId();
  let idea;
  try {
    ({ idea } = await getControlPlane().service.saveIdea(owner, slug, number, typeof direction === "string" ? direction : undefined));
  } catch (error) {
    if (error instanceof PlanPendingError) return failure(error);
    noteError(error);
    getControlPlane().logger.log("warn", "control.idea_save_failed", { slug, number, message: errorMessage(error) });
    return { error: "Couldn’t save this idea. Try again." };
  }
  refresh();
  return { ok: true, message: "Idea saved", href: `/ideas/${idea.id}` };
}

/**
 * Launches a mission from the idea, with the form as the human edited it.
 * The idea is converted only once the mission exists; on failure it stays
 * in the Ideas list, unchanged. Already converted: points to its mission.
 */
export async function launchIdeaAction(id: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { project, mission } = await getControlPlane().service.launchIdea(owner, id, {
      title: text(form, "title"),
      request: text(form, "request"),
      acceptanceCriteria: lines(text(form, "acceptanceCriteria")),
      impactedAreas: lines(text(form, "impactedAreas")),
      outOfScope: lines(text(form, "outOfScope")),
      mockups: chosenMockups(form),
    });
    advanceLater(project.id);
    refresh();
    return { ok: true, message: `Mission #${mission.number} launched`, href: `/projects/${project.slug}/missions/${mission.number}` };
  } catch (error) {
    if (error instanceof IdeaConvertedError) {
      refresh();
      return { error: error.message };
    }
    if (error instanceof ValidationError || error instanceof NotFoundError) return failure(error);
    getControlPlane().logger.log("error", "control.idea_launch_failed", { id, message: errorMessage(error) });
    return { error: "Couldn’t launch the mission. Try again." };
  }
}

/**
 * Creates a mission straight from the idea with the request and mode as
 * submitted, like the composer does. The idea stays listed, linked to the
 * mission; an idea that already has one points to it instead of creating a second.
 */
export async function createMissionFromIdeaAction(id: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { project, mission, created } = await getControlPlane().service.createMissionFromIdea(owner, id, { request: text(form, "request"), mode: parseMissionMode(text(form, "mode")) });
    if (created) advanceLater(project.id);
    refresh();
    return {
      ok: true,
      message: created ? `Mission #${mission.number} created — the Product Owner is refining it.` : `Mission #${mission.number} already exists for this idea`,
      href: `/projects/${project.slug}/missions/${mission.number}`,
    };
  } catch (error) {
    return failure(error);
  }
}

/** Deletes the idea for good; a mission already launched from it stays. The screen then goes back to the Ideas list. */
export async function deleteIdeaAction(id: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.deleteIdea(owner, id);
  } catch (error) {
    if (error instanceof NotFoundError) return { error: "This idea no longer exists." };
    noteError(error);
    getControlPlane().logger.log("warn", "control.idea_delete_failed", { id, message: errorMessage(error) });
    return { error: "Couldn’t delete this idea. Try again." };
  }
  refresh();
  return { ok: true, message: "Idea deleted", href: "/ideas" };
}

/**
 * Opens a "New idea with Veqi" session, tied to no project, titled from the
 * owner's opening message; the browser then sends that message to
 * /api/assistant, which saves it. `href` is the page that resumes it.
 */
export async function createIdeaSessionAction(openingMessage: string): Promise<ActionState & { id?: string }> {
  const owner = await ownerId();
  try {
    const session = await createIdeaSession(getControlPlane().store, owner, { title: ideaSessionTitle(String(openingMessage ?? "")) });
    return { ok: true, id: session.id, href: ideaSessionHref(session.id) };
  } catch (error) {
    return failure(error);
  }
}

/** The owner's hand edit of one brief section of an idea session (`content`: a paragraph, or one entry per line); Veqi no longer overwrites it. */
export async function editIdeaBriefSectionAction(sessionId: string, section: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await editIdeaSessionBrief(getControlPlane().store, owner, sessionId, section, text(form, "content"));
  } catch (error) {
    if (error instanceof BriefValidationError) return { error: error.message, field: "content" };
    return failure(error);
  }
  refresh();
  return { ok: true };
}

/** Applies Veqi's pending proposal on a brief section the owner edited by hand. */
export async function applyIdeaBriefProposalAction(sessionId: string, proposalId: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await applyIdeaSessionBriefProposal(getControlPlane().store, owner, sessionId, proposalId);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true };
}

/** 'Validate stack': the owner validates the stack Veqi proposed in the brief. */
export async function validateIdeaStackAction(sessionId: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await validateIdeaSessionStack(getControlPlane().store, owner, sessionId);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true };
}

/**
 * "Launch the project", confirmed, or "Retry this step": claims the run
 * (`repository`, `owner/name`, only on the first one), then runs the launch
 * pipeline after the response; the conversation polls its saved progress.
 */
export async function launchIdeaProjectAction(sessionId: string, repository: string): Promise<ActionState> {
  const owner = await ownerId();
  const { store, service, logger } = getControlPlane();
  try {
    // Said on the form, before the launch starts; a retry has none to check, and the project checks it again.
    const target = parseRepository(String(repository ?? ""));
    if (target) await service.requireRepository(owner, target);
    await startIdeaSessionLaunch(store, owner, sessionId, String(repository ?? ""));
  } catch (error) {
    return failure(error);
  }
  after(async () => {
    try {
      await runIdeaSessionLaunch(store, controlServiceLaunchPorts(service, owner, marathonEnabled()), owner, sessionId);
    } catch (error) {
      logger.log("error", "control.project_launch_failed", { sessionId, message: errorMessage(error) });
    }
  });
  refresh();
  return { ok: true };
}

const IDEA_LAB_OFF = "The Idea Lab is not available here.";

/** Go, Later or Rejected on an Idea Lab concept (the button's `status`), with the one-line `reason` it requires. */
export async function decideConceptAction(conceptId: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  await ownerId();
  if (!ideaLabEnabled()) return { error: IDEA_LAB_OFF };
  try {
    // The decision, then the one preference it teaches (a short model call; its failure leaves the decision saved).
    const result = await recordDecision(getIdeaLabSynthesisStore(), await ideaLabPreferenceDeps(), conceptId, text(form, "status"), text(form, "reason"));
    if (!result.ok) return { error: result.error, field: "reason" };
    refresh();
    return { ok: true, message: `${CONCEPT_STATUS_LABEL[result.concept.status]}: ${result.concept.title}` };
  } catch (error) {
    return failure(error);
  }
}

/** "Launch as a project" on a Go concept (flag `idea-lab-launch`): the Launcher's brief, then one Kairen project, linked to the concept; a concept launched already gives its project back. */
export async function launchConceptAction(conceptId: string): Promise<ActionState> {
  const owner = await ownerId();
  if (!ideaLabLaunchEnabled()) return { error: "Launching a concept as a project is not available yet." };
  try {
    const deps = await ideaLabLaunchDeps(owner);
    if (!deps) return { error: "No model is configured for the Launcher." };
    const result = await launchConcept(deps, conceptId);
    if (!result.ok) return { error: result.error };
    const project = (await getControlPlane().service.listProjects(owner)).find((candidate) => candidate.id === result.projectId);
    refresh();
    return { ok: true, message: result.created ? `Project ${result.concept.title} created` : `${result.concept.title} is launched already`, href: project ? `/projects/${project.slug}` : undefined };
  } catch (error) {
    return failure(error);
  }
}

/** The owner's edit of an Idea Lab preference on /idea-lab/settings: its `kind` and one-line `statement`. */
export async function updatePreferenceAction(id: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  await ownerId();
  if (!ideaLabEnabled()) return { error: IDEA_LAB_OFF };
  try {
    const result = await editPreference(getIdeaLabSynthesisStore(), id, text(form, "kind"), text(form, "statement"));
    if (!result.ok) return { error: result.error, field: "statement" };
    refresh();
    return { ok: true, message: "Preference saved" };
  } catch (error) {
    return failure(error);
  }
}

export async function deletePreferenceAction(id: string): Promise<ActionState> {
  await ownerId();
  if (!ideaLabEnabled()) return { error: IDEA_LAB_OFF };
  try {
    if (!(await getIdeaLabSynthesisStore().deletePreference(id))) return { error: "This preference no longer exists." };
    refresh();
    return { ok: true, message: "Preference deleted" };
  } catch (error) {
    return failure(error);
  }
}

/** The Analyst's theme list, one theme per line in `themes`. */
export async function saveIdeaLabThemesAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  await ownerId();
  if (!ideaLabEnabled()) return { error: IDEA_LAB_OFF };
  try {
    const result = await saveThemeList(getIdeaLabThemeStore(), text(form, "themes"));
    if (!result.ok) return { error: result.error, field: "themes" };
    refresh();
    return { ok: true, message: `Themes saved (${result.themes.length})` };
  } catch (error) {
    return failure(error);
  }
}

/** The one-time import of the Instagram export's saved collections (`export`, flag `idea-lab-launch`): the "Ideas" posts become inspirations. */
export async function importIdeaLabHistoryAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  await ownerId();
  if (!ideaLabLaunchEnabled()) return { error: "Importing the Instagram history is not available yet." };
  try {
    const file = form.get("export");
    if (!(file instanceof File) || !file.size) return { error: "Choose the saved_collections.json file of your Instagram export.", field: "export" };
    if (file.size > MAX_EXPORT_BYTES) return { error: "This file is too large for a saved-collections export.", field: "export" };
    const result = await importSavedHistory(getIdeaLabStore(), await file.text());
    if (!result.ok) return { error: result.error, field: "export" };
    refresh();
    return { ok: true, message: `${result.created} inspiration${result.created === 1 ? "" : "s"} imported, ${result.duplicates} already received` };
  } catch (error) {
    return failure(error);
  }
}

/** The /idea-lab library's "Semantic search" toggle: the inspiration ids, most similar to the query first. */
export async function semanticIdeaLabSearchAction(query: string): Promise<SemanticSearchResult> {
  await ownerId();
  if (!ideaLabLaunchEnabled()) return { error: "Semantic search is not available yet." };
  const env = await aiEnvironment(undefined);
  return semanticSearch(getIdeaLabStore(), getControlPlane().plan.active ? undefined : embedderFromEnv(env, undefined, recordServiceCall), String(query ?? ""));
}

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/control/action-state";
import { attachmentsFromForm } from "@/lib/attachments/blob";
import { PROJECT_IMAGE_LIMITS } from "@/lib/control-plane/domain/attachments";
import type { AgentEffort, AgentRole, ProjectImageKind } from "@/lib/control-plane/domain/types";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { parseProjectRevision, parseTeamRevision, type ProjectInput, type ProjectSettingsInput } from "@/lib/control-plane/service";
import { failure, ownerId, text } from "../action-helpers";
import { advanceLater } from "./shared";

/** Projects, their design system, team, GitHub access and provisioning. */

function projectInput(form: FormData): ProjectInput {
  return {
    name: text(form, "name"),
    slug: text(form, "slug") || undefined,
    description: text(form, "description"),
    brief: text(form, "brief"),
    knowledge: text(form, "knowledge"),
    repository: text(form, "repository"),
    createRepository: form.get("createRepository") === "on",
    defaultBranch: text(form, "defaultBranch"),
    previewUrl: text(form, "previewUrl"),
    productionUrl: text(form, "productionUrl"),
    techStack: text(form, "techStack"),
    currentVersion: text(form, "currentVersion"),
  };
}

export async function createProjectAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  let next: string;
  try {
    const { service } = getControlPlane();
    const project = await service.createProject(owner, projectInput(form));
    // The Developer works in the repository itself: what its owner must add there comes first.
    next = `/projects/${project.slug}${service.hasDeveloperSetup(project) ? "/setup" : ""}`;
  } catch (error) {
    return failure(error);
  }
  redirect(next);
}

export async function updateProjectAction(slug: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  let saved: string;
  try {
    const input: ProjectSettingsInput = {
      ...projectInput(form),
      status: (text(form, "status") || undefined) as ProjectSettingsInput["status"],
      mergePolicy: (text(form, "mergePolicy") || undefined) as ProjectSettingsInput["mergePolicy"],
      maxParallelDevelopment: Number.parseInt(text(form, "maxParallelDevelopment"), 10),
      maxCorrectionRounds: Number.parseInt(text(form, "maxCorrectionRounds"), 10),
      developerBilling: (text(form, "developerBilling") || undefined) as ProjectSettingsInput["developerBilling"],
      releasePolicy: (text(form, "releasePolicy") || undefined) as ProjectSettingsInput["releasePolicy"],
      patchReleaseCadence: (text(form, "patchReleaseCadence") || undefined) as ProjectSettingsInput["patchReleaseCadence"],
      // A form that does not show the field keeps the setting.
      qaOpensApp: form.has("qaOpensApp") ? text(form, "qaOpensApp") === "on" : undefined,
      repairBaseAutomatically: form.has("repairBaseAutomatically") ? text(form, "repairBaseAutomatically") === "on" : undefined,
      revertDelayMinutes: text(form, "revertDelayMinutes") ? Number(text(form, "revertDelayMinutes")) : undefined,
      // The revision the page was loaded at: a save after someone else's is refused.
      expectedRevision: form.has("revision") ? parseProjectRevision(form.get("revision")) : undefined,
      expectedFingerprint: text(form, "settingsFingerprint") || undefined,
      defaultTrack: (text(form, "defaultTrack") || undefined) as ProjectSettingsInput["defaultTrack"],
      // An empty field clears the ceiling; a field the form does not show keeps it.
      missionCostLimitUsd: form.has("missionCostLimitUsd") ? (text(form, "missionCostLimitUsd") ? Number.parseFloat(text(form, "missionCostLimitUsd")) : null) : undefined,
      designSystemPath: form.has("designSystemPath") ? text(form, "designSystemPath") : undefined,
      // An empty field clears it; a field the form does not show keeps it.
      productionBranch: form.has("productionBranch") ? text(form, "productionBranch") : undefined,
      // Kept as it is when the form does not show the business fields.
      businessContext: form.has("businessStage")
        ? { stage: text(form, "businessStage"), targetCustomer: text(form, "businessTargetCustomer"), plannedPrice: text(form, "businessPlannedPrice"), currentRevenue: text(form, "businessCurrentRevenue") }
        : undefined,
    };
    const project = await getControlPlane().service.updateProject(owner, slug, input);
    saved = project.slug;
    advanceLater(project.id);
  } catch (error) {
    return failure(error);
  }
  if (saved !== slug) redirect(`/projects/${saved}/settings`);
  refresh();
  return { ok: true, message: "Saved" };
}

/**
 * Saves the project's logo or favicon from its own form: `image` is the
 * uploaded file's reference (checked against the Blob store), `remove` drops
 * the current one, and `revision` with `current` are what the form was loaded with.
 */
async function updateProjectImage(slug: string, kind: ProjectImageKind, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  const label = kind === "logo" ? "Logo" : "Favicon";
  const remove = form.has("remove");
  try {
    const revision = parseProjectRevision(form.get("revision"));
    let url: string | undefined;
    if (!remove) {
      const [image] = await attachmentsFromForm(owner, text(form, "image"), PROJECT_IMAGE_LIMITS);
      if (!image) return { error: `Choose an image for the ${label.toLowerCase()} first`, field: kind };
      url = image.url;
    }
    await getControlPlane().service.updateProjectImage(owner, slug, kind, url, revision, text(form, "current") || undefined);
  } catch (error) {
    const state = failure(error);
    return state.field === "attachments" ? { ...state, field: kind } : state;
  }
  refresh();
  return { ok: true, message: remove ? `${label} removed` : `${label} saved` };
}

export async function updateProjectLogoAction(slug: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  return updateProjectImage(slug, "logo", form);
}

export async function updateProjectFaviconAction(slug: string, _previous: ActionState, form: FormData): Promise<ActionState> {
  return updateProjectImage(slug, "favicon", form);
}

/** Reads the project's design system again from its repository. */
export async function refreshDesignSystemAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.refreshDesignSystem(owner, slug);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Design system read again" };
}

/** Creates the "Create the design system" Design mission, unless one is already open. */
export async function createDesignSystemMissionAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  let projectId: string;
  try {
    const { service } = getControlPlane();
    const { mission, created } = await service.createDesignSystemMission(owner, slug);
    projectId = mission.projectId;
    if (!created) return { ok: true, message: `Mission #${mission.number} is already open` };
  } catch (error) {
    return failure(error);
  }
  advanceLater(projectId);
  refresh();
  return { ok: true, message: "Design system mission created" };
}

/** Creates the "Update the design system" Design mission citing the stale PRs, and clears the Overview notice. */
export async function createDesignSystemUpdateMissionAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  let projectId: string;
  try {
    const created = await getControlPlane().service.createDesignSystemUpdateMission(owner, slug);
    if (!created) return { ok: true, message: "The design system is up to date" };
    projectId = created.mission.projectId;
  } catch (error) {
    return failure(error);
  }
  advanceLater(projectId);
  refresh();
  return { ok: true, message: "Design system update mission created" };
}

/** One seat's instructions, from its agent page: the other seats stay as they are. */
export async function updateSeatInstructionsAction(role: AgentRole, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const revision = parseTeamRevision(form.get("revision"));
    const { service } = getControlPlane();
    await service.updateSeatInstructions(owner, role, text(form, "instructions"), revision);
    for (const project of await service.listProjects(owner)) {
      if (project.status === "active") advanceLater(project.id);
    }
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Instructions saved" };
}

/** A skill or a knowledge article, added or replaced from an agent's page. It applies from each agent's next call: nothing is restarted. */
export async function saveArticleAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const input = { id: text(form, "id") || undefined, kind: text(form, "kind"), title: text(form, "title"), content: text(form, "content"), roles: form.getAll("roles").map(String) };
    await getControlPlane().service.saveArticle(owner, input, parseTeamRevision(form.get("revision")), text(form, "suggestion") || undefined);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Saved" };
}

/** Reads what QA and review sent back, and suggests skills for the Developer. */
export async function suggestSkillsAction(): Promise<ActionState> {
  const owner = await ownerId();
  let added: number;
  try {
    added = await getControlPlane().service.suggestSkills(owner);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: added ? `${added} ${added === 1 ? "skill" : "skills"} suggested` : "No repeated defect found" };
}

/** Adds a suggested skill to the Developer as it was written. */
export async function addSuggestedSkillAction(id: string, revision: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.addSuggestedSkill(owner, id, revision);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Added" };
}

/** Drops a suggested skill for good. */
export async function dismissSuggestedSkillAction(id: string, revision: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.dismissSuggestedSkill(owner, id, revision);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Dismissed" };
}

/** Gives an article of the library to an agent, or takes it away from it alone. */
export async function setArticleRoleAction(id: string, role: AgentRole, given: boolean, revision: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.setArticleRole(owner, id, role, given, revision);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: given ? "Turned on" : "Turned off" };
}

/** Deletes an article for every agent it was given to. */
export async function deleteArticleAction(id: string, revision: number): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.deleteArticle(owner, id, revision);
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Deleted" };
}

/** One seat's agent, model and effort, from its agent page: the other seats stay as they are. */
export async function updateSeatAction(role: AgentRole, _previous: ActionState, form: FormData): Promise<ActionState> {
  const owner = await ownerId();
  try {
    // The revision is required: a save that cannot be checked against the stored team is refused.
    const revision = parseTeamRevision(form.get("revision"));
    const { service } = getControlPlane();
    // The effort is checked against the chosen model when the team is validated.
    await service.updateSeat(owner, role, { agentId: text(form, `agent:${role}`), model: text(form, `model:${role}`) || undefined, effort: (text(form, `effort:${role}`) || undefined) as AgentEffort | undefined }, revision);
    for (const project of await service.listProjects(owner)) {
      if (project.status === "active") advanceLater(project.id);
    }
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: "Seat saved" };
}

export async function archiveProjectAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    await getControlPlane().service.archiveProject(owner, slug);
    refresh();
    return { ok: true, message: "Project archived. Mission scheduling and agent activity are paused." };
  } catch (error) {
    return failure(error);
  }
}

export async function unarchiveProjectAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const project = await getControlPlane().service.unarchiveProject(owner, slug);
    advanceLater(project.id);
    refresh();
    return { ok: true, message: "Project unarchived." };
  } catch (error) {
    return failure(error);
  }
}

/** Deletes the project for good; the confirmation dialog only enables this once the typed name matches, checked again here in case the request was replayed or forged. */
export async function deleteProjectAction(slug: string, confirmName: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const project = await getControlPlane().service.project(owner, slug);
    if (confirmName !== project.name) return { error: "Type the project name exactly to confirm", field: "confirmName" };
    await getControlPlane().service.deleteProject(owner, slug);
  } catch (error) {
    return failure(error);
  }
  redirect("/projects");
}

/** Kairen's own part of the Developer's setup on the repository: the workflow. */
export async function installDeveloperAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const result = await getControlPlane().service.installDeveloper(owner, slug);
    refresh();
    return result.ok ? { ok: true, message: result.message } : { error: result.message };
  } catch (error) {
    return failure(error);
  }
}

/** Tries the whole setup with one short run in the repository, paid by its owner's key. */
export async function checkDeveloperAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const result = await getControlPlane().service.checkDeveloper(owner, slug);
    refresh();
    return result.ok ? { ok: true, message: result.message } : { error: result.message };
  } catch (error) {
    return failure(error);
  }
}

export async function testGitHubAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const result = await getControlPlane().service.testGitHub(owner, slug);
    return result.ok ? { ok: true, message: result.message } : { error: result.message };
  } catch (error) {
    return failure(error);
  }
}

/**
 * Provisions the project's hosting, or retries it: only the steps not done run
 * (`provisioning.ts`). Without KAIREN_VERCEL_TOKEN nothing is called.
 */
export async function provisionProjectAction(slug: string): Promise<ActionState> {
  const owner = await ownerId();
  try {
    const { result } = await getControlPlane().service.provisionProject(owner, slug);
    if (result.status === "not_configured") return { error: "Vercel is not configured" };
    refresh();
    return result.status === "done" ? { ok: true, message: "Provisioning finished" } : { error: result.message };
  } catch (error) {
    return failure(error);
  }
}

export async function syncProjectAction(slug: string): Promise<void> {
  const owner = await ownerId();
  const { service } = getControlPlane();
  const project = await service.project(owner, slug);
  advanceLater(project.id, true);
  refresh();
}

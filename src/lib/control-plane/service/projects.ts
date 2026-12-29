import { createHash } from "node:crypto";
import { errorMessage } from "@/lib/error-message";
import { type AvailableAgent, defaultModelFor, defaultTeam, MODEL_ID_PATTERN, ROLE_INFO, roleDisplayName } from "../agents/catalog";
import { CommunicationPreferencesError, normalizePhoneNumber, savedCommunicationPreferences, validateCommunicationPreferences } from "../agents/communication-preferences";
import { type ArticleInput, LibraryError, teamWithLibrary, withArticle, withArticleRole } from "../agents/library";
import { seatTakesInstructions } from "../agents/seat-instructions";
import { designSystemPathOf, normalizeDesignSystemPath, readDesignSystem } from "../design-system";
import { isTerminal } from "../domain/mission-machine";
import { isValidVersion } from "../domain/release";
import { AGENT_EFFORTS, AGENT_ROLES, type AgentArticle, type AgentEffort, type AgentRole, BUSINESS_CONTEXT_FIELD_MAX_CHARS, BUSINESS_STAGES, type BusinessContext, type CommunicationPreferences, type CoreProjectSettings, DEVELOPER_BILLINGS, MISSION_TRACKS, type MissionTrack, type OwnerTeam, PATCH_RELEASE_CADENCES, patchReleaseCadenceOf, type Project, PROJECT_IMAGE_FIELD, type ProjectImageKind, type ProjectSettings, provisioningOf, SEAT_INSTRUCTIONS_MAX_CHARS, type TeamAssignment } from "../domain/types";
import { bootstrapRepository, INITIAL_README_PATH, type RepositoryBootstrap } from "../github/bootstrap";
import type { DeveloperSetup } from "../github/developer-setup";
import type { SetupInspection } from "../github/setup-check";
import type { RepositoryCreation } from "../github/repository-creation";
import type { CommandResult } from "../orchestrator";
import { type ProvisioningResult, provisionProject as runProvisioning, VERCEL_NOT_CONFIGURED } from "../provisioning";
import { DuplicateSlugError, RevisionConflictError } from "../store/store";
import { AgencyService } from "./agency";
import { withoutSuggestion } from "../skill-learning";
import { NotFoundError, stableJson, ValidationError } from "./shared";
import type { BusinessContextInput, ProjectInput, ProjectSettingsInput, ProvisioningStatusView } from "./views";

/** Every setting Kairen itself knows. The others belong to an extension, in this build or in the one that stored them. */
const CORE_SETTINGS: Record<keyof CoreProjectSettings, true> = {
  mergePolicy: true,
  releasePolicy: true,
  patchReleaseCadence: true,
  defaultTrack: true,
  repairBaseAutomatically: true,
  revertDelayMinutes: true,
  missionCostLimitUsd: true,
  maxParallelDevelopment: true,
  maxCorrectionRounds: true,
  developerBilling: true,
  designSystemPath: true,
  qaOpensApp: true,
  productionBranch: true,
  customersUrl: true,
  customersConnection: true,
};

/** The project's settings Kairen does not know, kept as they are by every save. */
function extensionSettings(settings: ProjectSettings): Partial<ProjectSettings> {
  return Object.fromEntries(Object.entries(settings).filter(([key]) => !(key in CORE_SETTINGS)));
}

/**
 * A digest of what the settings form edits: identity, knowledge, repository,
 * environments, version, status, settings and business context. Kairen's own
 * bookkeeping on the project (sync time, coordination, design system snapshot)
 * is left out, so it does not make a form loaded before it stale.
 */
export function projectSettingsFingerprint(project: Project): string {
  // Nor what the settings form does not edit: an extension's settings.
  const settings = Object.fromEntries(Object.entries(project.settings).filter(([key]) => key in CORE_SETTINGS));
  const edited = {
    name: project.name,
    slug: project.slug,
    description: project.description,
    brief: project.brief,
    knowledge: project.knowledge,
    repository: project.repository,
    environments: project.environments,
    techStack: project.techStack,
    currentVersion: project.currentVersion,
    status: project.status,
    settings,
    businessContext: project.businessContext,
  };
  return createHash("sha256").update(stableJson(edited)).digest("base64url");
}

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export function slugFromName(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "project"
  );
}

/** `owner/name`, `https://github.com/owner/name(.git)` → { owner, name }. */
export function parseRepository(value: string): { owner: string; name: string } | undefined {
  const trimmed = value.trim().replace(/\.git$/, "").replace(/\/+$/, "");
  const match = /^(?:https?:\/\/github\.com\/|git@github\.com:)?([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})$/.exec(trimmed);
  return match && !/^\.{1,2}$/.test(match[2]) ? { owner: match[1], name: match[2] } : undefined;
}

function cleanUrl(value: string | undefined, field: string): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  try {
    const url = new URL(trimmed.includes("://") ? trimmed : `https://${trimmed}`);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
    return url.toString().replace(/\/$/, "");
  } catch {
    throw new ValidationError("Enter a valid URL", field);
  }
}

function bounded(value: string | undefined, max: number, field: string, required = false): string {
  const trimmed = (value ?? "").trim();
  if (required && !trimmed) throw new ValidationError("Required", field);
  if (trimmed.length > max) throw new ValidationError(`Keep it under ${max.toLocaleString("en")} characters`, field);
  return trimmed;
}

/** The default track the settings ask for: "none" clears it, an unknown or absent value keeps the current one. */
function trackSetting(asked: ProjectSettingsInput["defaultTrack"], current: MissionTrack | undefined): { defaultTrack?: MissionTrack } {
  if (asked === "none") return {};
  const track = MISSION_TRACKS.find((candidate) => candidate === asked) ?? current;
  return track ? { defaultTrack: track } : {};
}

/** A mission's cost ceiling in dollars, from 1 to 10,000; null clears it, absent or not a number keeps the current one. */
function costLimitSetting(asked: number | null | undefined, current: number | undefined): { missionCostLimitUsd?: number } {
  if (asked === null) return {};
  const value = asked === undefined || !Number.isFinite(asked) ? current : Math.min(10_000, Math.max(1, Math.round(asked * 100) / 100));
  return value === undefined ? {} : { missionCostLimitUsd: value };
}

/**
 * The production branch the settings ask for: empty clears it, absent keeps
 * the current one. A git branch name other than the base branch, which
 * deploys the QA environment.
 */
function productionBranchSetting(asked: string | undefined, current: string | undefined, baseBranch: string | undefined): { productionBranch?: string } {
  const branch = asked === undefined ? current : asked.trim();
  if (!branch) return {};
  if (!isBranchName(branch)) throw new ValidationError("Use a branch name, like production", "productionBranch");
  if (branch === baseBranch) throw new ValidationError(`Use a branch other than ${branch}: it deploys the QA environment`, "productionBranch");
  return { productionBranch: branch };
}

function isBranchName(value: string): boolean {
  return value.length <= 100 && /^[A-Za-z0-9._/-]+$/.test(value) && !/(^[/.-])|([/.]$)|\.\.|\/\/|@\{|\.lock$|\/\./.test(value);
}

/** The business context the settings ask for, trimmed; undefined when every field is empty. */
function normalizeBusinessContext(input: BusinessContextInput): BusinessContext | undefined {
  const context: BusinessContext = {};
  const stage = input.stage?.trim() ?? "";
  if (stage && stage !== "none") {
    const known = BUSINESS_STAGES.find((candidate) => candidate === stage);
    if (!known) throw new ValidationError("Choose a stage from the list", "businessStage");
    context.stage = known;
  }
  const texts = [
    ["targetCustomer", "businessTargetCustomer", "Target customer"],
    ["plannedPrice", "businessPlannedPrice", "Planned price"],
    ["currentRevenue", "businessCurrentRevenue", "Current revenue"],
  ] as const;
  for (const [key, field, label] of texts) {
    const value = input[key]?.trim() ?? "";
    if (value.length > BUSINESS_CONTEXT_FIELD_MAX_CHARS) throw new ValidationError(`${label} must be at most ${BUSINESS_CONTEXT_FIELD_MAX_CHARS} characters`, field);
    if (value) context[key] = value;
  }
  return Object.keys(context).length > 0 ? context : undefined;
}

function clampInteger(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/** What the project's setup page shows: the repository's state, or why it cannot be read. */
export interface DeveloperSetupView {
  project: Project;
  inspection?: SetupInspection;
  problem?: string;
  /** Where to install Kairen's GitHub App, when the repository cannot be read. */
  installUrl?: string;
}

/** Projects, their repository, team and provisioning. */
export abstract class ProjectService extends AgencyService {
  // Defined further down the chain.
  abstract teamEditor(ownerId: string): Promise<{ agents: AvailableAgent[]; warnings: string[]; team: TeamAssignment[]; revision: number }>;

  private normalizeProjectInput(input: ProjectInput): Omit<Project, "id" | "ownerId" | "team" | "settings" | "status" | "createdAt" | "updatedAt" | "revision"> {
    const name = bounded(input.name, 80, "name", true);
    const slug = (input.slug?.trim() || slugFromName(name)).toLowerCase();
    if (!SLUG.test(slug)) throw new ValidationError("Use lowercase letters, digits and dashes", "slug");
    let repository: Project["repository"];
    if (input.repository?.trim()) {
      const parsed = parseRepository(input.repository);
      if (!parsed) throw new ValidationError("Use owner/name or a github.com URL", "repository");
      const branch = (input.defaultBranch?.trim() || "main").replace(/^refs\/heads\//, "");
      if (!/^[A-Za-z0-9._/-]{1,100}$/.test(branch)) throw new ValidationError("Not a valid branch name", "defaultBranch");
      repository = { ...parsed, defaultBranch: branch };
    }
    const currentVersion = input.currentVersion?.trim().replace(/^v/i, "") || "0.1.0";
    if (!isValidVersion(currentVersion)) throw new ValidationError("Use a version like 0.8.0", "currentVersion");
    return {
      slug,
      name,
      description: bounded(input.description, 280, "description"),
      brief: bounded(input.brief, 40_000, "brief"),
      knowledge: bounded(input.knowledge, 40_000, "knowledge"),
      repository,
      environments: { preview: cleanUrl(input.previewUrl, "previewUrl"), production: cleanUrl(input.productionUrl, "productionUrl") },
      techStack: (input.techStack ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 20),
      currentVersion,
    };
  }

  /** Refuses one more active project than the account may have, where accounts are separate. */
  private async requireRoomForProject(ownerId: string, field?: string): Promise<void> {
    if (!this.limits) return;
    const active = (await this.store.listProjects(ownerId)).filter((project) => project.status !== "archived").length;
    if (active >= this.limits.projects) {
      throw new ValidationError(`You have ${active} active project${active === 1 ? "" : "s"}, the most an account can have here. Archive one first`, field);
    }
  }

  /** The project joins its owner's team (`ownerTeam`): it stores none of its own. */
  async createProject(ownerId: string, input: ProjectInput): Promise<Project> {
    const fields = this.normalizeProjectInput(input);
    await this.requireRoomForProject(ownerId, "name");
    if (fields.repository) await this.requireRepository(ownerId, fields.repository);
    const creation = input.createRepository ? await this.createRepositoryOnGitHub(fields.repository, fields.description || fields.name) : undefined;
    const at = this.now();
    const project: Project = {
      id: this.newId(),
      ownerId,
      ...fields,
      status: "active",
      team: [],
      settings: { mergePolicy: "manual", maxParallelDevelopment: 2, maxCorrectionRounds: 2 },
      createdAt: at,
      updatedAt: at,
      revision: 1,
    };
    const team = teamWithLibrary(await this.ownerTeam(ownerId));

    // Read the default branch from GitHub when the repository is reachable.
    const github = this.orchestrator.github(project);
    if (github && !input.defaultBranch?.trim()) {
      try {
        const info = await github.getRepository();
        project.repository = { ...project.repository!, defaultBranch: info.defaultBranch };
      } catch {
        // Kept as entered; the settings screen shows the connection problem.
      }
    }
    try {
      await this.store.createProject(project);
    } catch (error) {
      if (error instanceof DuplicateSlugError) throw new ValidationError("You already have a project at this address", "slug");
      throw error;
    }
    await this.store.appendActivity({ id: this.newId(), projectId: project.id, actor: "human", message: `Project ${project.name} created`, tone: "info", at });
    if (creation) await this.recordRepositoryCreation(project, creation);
    // As the store reads it back: with the owner's team.
    project.team = team;
    // An empty repository first gets a commit: the Developer's setup and the runner need a branch to start from.
    await this.bootstrapRepository(project);
    // The repository gets what the Developer needs now, rather than at the first hand-over.
    const setup = await this.prepareDeveloper(project);
    if (setup && setup.status !== "ready") {
      await this.store.appendActivity({ id: this.newId(), projectId: project.id, actor: "developer", message: setup.message, tone: setup.status === "blocked" ? "warning" : "info", at: this.now() });
    }
    await this.orchestrator.ensureNextRelease(project);
    return project;
  }

  /** With separate accounts, refuses a repository this person cannot write to on GitHub, or that does not exist yet. */
  async requireRepository(ownerId: string, repository: { owner: string; name: string }): Promise<void> {
    if (!this.repositoryAccess) return;
    const refusal = await this.repositoryAccess.refusal(ownerId, repository, { fresh: true }).catch(errorMessage);
    if (refusal) throw new ValidationError(`${refusal}. A new repository is created on GitHub first, empty`, "repository");
  }

  /** Creates the project's repository on GitHub before anything reads it; GitHub's refusal is the form's error, and no project is saved. */
  private async createRepositoryOnGitHub(repository: Project["repository"], description: string): Promise<RepositoryCreation> {
    if (!repository) throw new ValidationError("Name the repository to create, as owner/name", "repository");
    // With separate accounts Kairen cannot tell who may create one: it was checked, so it exists already.
    if (this.repositoryAccess) return { status: "exists" };
    if (!this.repositoryCreator) throw new ValidationError("Kairen has no GitHub access to create a repository: connect the Kairen GitHub App or a token first", "repository");
    try {
      return await this.repositoryCreator.create({ owner: repository.owner, name: repository.name, description });
    } catch (error) {
      throw new ValidationError(errorMessage(error), "repository");
    }
  }

  /**
   * Creates the repository of a project that has none on GitHub, as "Create
   * this repository on GitHub" does (`createRepositoryOnGitHub`), then links
   * it and makes its first commit. A project already linked to that
   * repository is returned as it is, so running it again creates nothing.
   */
  async createProjectRepository(ownerId: string, slug: string, repository: string): Promise<Project> {
    const project = await this.project(ownerId, slug);
    const parsed = parseRepository(repository);
    if (!parsed) throw new ValidationError("Use owner/name or a github.com URL", "repository");
    const linked = project.repository;
    if (linked && linked.owner.toLowerCase() === parsed.owner.toLowerCase() && linked.name.toLowerCase() === parsed.name.toLowerCase()) return project;
    if (linked) throw new ValidationError(`${project.name} is already linked to ${linked.owner}/${linked.name}`, "repository");
    const ref = { ...parsed, defaultBranch: "main" };
    await this.requireRepository(ownerId, ref);
    const creation = await this.createRepositoryOnGitHub(ref, project.description || project.name);
    const saved = await this.store.updateProject({ ...project, repository: ref, updatedAt: this.now() });
    await this.recordRepositoryCreation(saved, creation);
    await this.bootstrapRepository(saved);
    const setup = await this.prepareDeveloper(saved);
    if (setup && setup.status !== "ready") {
      await this.store.appendActivity({ id: this.newId(), projectId: saved.id, actor: "developer", message: setup.message, tone: setup.status === "blocked" ? "warning" : "info", at: this.now() });
    }
    return (await this.store.getProject(saved.id)) ?? saved;
  }

  private async recordRepositoryCreation(project: Project, creation: RepositoryCreation): Promise<void> {
    const name = `${project.repository!.owner}/${project.repository!.name}`;
    const message = creation.status === "created" ? `Kairen created the repository ${name} on GitHub (private)` : `${name} already exists on GitHub: Kairen uses it as it is`;
    await this.store.appendActivity({ id: this.newId(), projectId: project.id, actor: "kairen", message, tone: "info", at: this.now() });
  }

  /**
   * The first commit of an empty repository (`github/bootstrap.ts`), said in
   * the project's activity; a repository with commits is left as it is.
   * Never throws: a failure is a warning, and the next connection test tries again.
   */
  private async bootstrapRepository(project: Project): Promise<RepositoryBootstrap | undefined> {
    const github = this.orchestrator.github(project);
    if (!github) return undefined;
    try {
      const result = await bootstrapRepository(github, project);
      if (result.status === "initialized") {
        const configured = project.repository!.defaultBranch;
        const elsewhere = result.branch !== configured ? `; the project uses ${configured}, which does not exist: set the default branch to ${result.branch} in the project's settings` : "";
        await this.store.appendActivity({ id: this.newId(), projectId: project.id, actor: "kairen", message: `The repository was empty: Kairen made its first commit (${INITIAL_README_PATH}) on ${result.branch}${elsewhere}`, tone: elsewhere ? "warning" : "info", at: this.now() });
      }
      return result;
    } catch (error) {
      const message = errorMessage(error);
      await this.store.appendActivity({ id: this.newId(), projectId: project.id, actor: "kairen", message: `Could not tell whether the repository is empty, or make its first commit: ${message}`, tone: "warning", at: this.now() });
      return undefined;
    }
  }

  /** The Developer's own repository setup (its workflow), when it has one; never throws. */
  private async prepareDeveloper(project: Project): Promise<DeveloperSetup | undefined> {
    const github = this.orchestrator.github(project);
    const developer = this.agents.resolve(project, "developer");
    if (!github || !developer.ok || !developer.provider.prepare) return undefined;
    try {
      return await developer.provider.prepare({ project, assignment: developer.assignment, model: developer.model, github });
    } catch (error) {
      return { status: "blocked", message: `${developer.agent.label}: ${errorMessage(error)}` };
    }
  }

  /**
   * Everyday settings. Archiving and unarchiving are a dedicated flow
   * (`archiveProject`, `unarchiveProject`): a project already archived stays
   * archived here whatever `input.status` says, and this never archives one.
   */
  async updateProject(ownerId: string, slug: string, input: ProjectSettingsInput): Promise<Project> {
    const project = await this.project(ownerId, slug);
    const fields = this.normalizeProjectInput({ ...input, slug: input.slug ?? project.slug });
    // Only a repository the project did not have yet is created: saving the settings again creates nothing.
    const newRepository = fields.repository && (fields.repository.owner !== project.repository?.owner || fields.repository.name !== project.repository?.name);
    if (fields.repository && newRepository) await this.requireRepository(ownerId, fields.repository);
    const creation = input.createRepository && newRepository ? await this.createRepositoryOnGitHub(fields.repository, fields.description || fields.name) : undefined;
    const designSystemPath = input.designSystemPath === undefined ? designSystemPathOf(project) : normalizeDesignSystemPath(input.designSystemPath);
    if (!designSystemPath) throw new ValidationError("Use a directory of the repository, like design/", "designSystemPath");
    const settings = {
      ...extensionSettings(project.settings),
      designSystemPath,
      mergePolicy: input.mergePolicy === "auto" ? "auto" : input.mergePolicy === "manual" ? "manual" : project.settings.mergePolicy,
      maxParallelDevelopment: clampInteger(input.maxParallelDevelopment, 1, 10, project.settings.maxParallelDevelopment),
      maxCorrectionRounds: clampInteger(input.maxCorrectionRounds, 0, 10, project.settings.maxCorrectionRounds),
      developerBilling: DEVELOPER_BILLINGS.find((billing) => billing === input.developerBilling) ?? project.settings.developerBilling ?? "auto",
      releasePolicy: input.releasePolicy === "auto" ? "auto" : input.releasePolicy === "manual" ? "manual" : (project.settings.releasePolicy ?? "manual"),
      patchReleaseCadence: PATCH_RELEASE_CADENCES.find((cadence) => cadence === input.patchReleaseCadence) ?? patchReleaseCadenceOf(project),
      ...(typeof input.repairBaseAutomatically === "boolean" ? { repairBaseAutomatically: input.repairBaseAutomatically } : project.settings.repairBaseAutomatically === undefined ? {} : { repairBaseAutomatically: project.settings.repairBaseAutomatically }),
      ...(typeof input.revertDelayMinutes === "number" && Number.isInteger(input.revertDelayMinutes) && input.revertDelayMinutes >= 0 && input.revertDelayMinutes <= 10_080
        ? { revertDelayMinutes: input.revertDelayMinutes }
        : project.settings.revertDelayMinutes === undefined
          ? {}
          : { revertDelayMinutes: project.settings.revertDelayMinutes }),
      ...((input.qaOpensApp ?? project.settings.qaOpensApp) ? { qaOpensApp: true } : {}),
      ...trackSetting(input.defaultTrack, project.settings.defaultTrack),
      ...costLimitSetting(input.missionCostLimitUsd, project.settings.missionCostLimitUsd),
      ...productionBranchSetting(input.productionBranch, project.settings.productionBranch, fields.repository?.defaultBranch),
    } satisfies Project["settings"];
    const requested = input.status === "active" || input.status === "paused" ? input.status : undefined;
    const status = project.status === "archived" ? "archived" : (requested ?? project.status);
    const updatedAt = this.now();
    const businessContext = input.businessContext ? normalizeBusinessContext(input.businessContext) : undefined;
    // Re-read with the settings being saved, so the snapshot is stored in the same revision-checked write.
    let designSystem: { value: Project["designSystem"] } | "keep";
    try {
      designSystem = { value: await readDesignSystem(this.orchestrator.github({ ...project, ...fields, settings, status }), designSystemPath, fields.repository?.defaultBranch ?? "main", this.now()) };
    } catch {
      // GitHub unreachable: the snapshot of the same directory stays; one of another directory would mislead.
      const sameRepository = project.repository?.owner === fields.repository?.owner && project.repository?.name === fields.repository?.name && project.repository?.defaultBranch === fields.repository?.defaultBranch;
      designSystem = project.designSystem?.path !== designSystemPath || !sameRepository ? { value: undefined } : "keep";
    }
    /** The form's edits over a stored project, keeping what Kairen itself keeps there (sync time, coordination…). */
    const edited = (base: Project, revision: number): Project => {
      const next: Project = { ...base, ...fields, settings, status, revision, updatedAt };
      if (input.businessContext) {
        if (businessContext) next.businessContext = businessContext;
        else delete next.businessContext;
      }
      if (designSystem !== "keep") {
        if (designSystem.value) next.designSystem = designSystem.value;
        else delete next.designSystem;
      }
      return next;
    };

    const fingerprint = input.expectedFingerprint;
    let base = project;
    for (let attempt = 0; ; attempt += 1) {
      // Written at the revision the form was loaded at, so the store refuses it whole when someone saved since —
      // unless the fields the form edits still read as they did then: only Kairen's bookkeeping moved the revision.
      const loadedAt = attempt === 0 ? (input.expectedRevision ?? base.revision) : base.revision;
      const revision = loadedAt !== base.revision && fingerprint !== undefined && projectSettingsFingerprint(base) === fingerprint ? base.revision : loadedAt;
      try {
        const saved = await this.store.updateProject(edited(base, revision));
        if (creation) {
          await this.recordRepositoryCreation(saved, creation);
          await this.bootstrapRepository(saved);
        }
        return saved;
      } catch (error) {
        if (error instanceof DuplicateSlugError) throw new ValidationError("You already have a project at this address", "slug");
        if (!(error instanceof RevisionConflictError) || fingerprint === undefined || attempt >= 3) throw error;
        // Written meanwhile: tried again on the latest revision while the edited fields are still the ones the form was loaded with.
        const latest = await this.store.getProject(project.id);
        if (!latest || projectSettingsFingerprint(latest) !== fingerprint) throw error;
        base = latest;
      }
    }
  }

  /**
   * Sets (`url`) or removes (undefined) the project's logo or favicon, each
   * saved on its own. Written at `expectedRevision`, the revision the form was
   * loaded at, and refused when someone saved since — unless this image still
   * reads `loadedUrl`, as the form showed it: only another field or Kairen's
   * bookkeeping moved the revision. The image it replaces is then deleted
   * from Vercel Blob; a failure there leaves the file behind, not the save undone.
   */
  async updateProjectImage(ownerId: string, slug: string, kind: ProjectImageKind, url: string | undefined, expectedRevision: number, loadedUrl?: string): Promise<Project> {
    const field = PROJECT_IMAGE_FIELD[kind];
    let base = await this.project(ownerId, slug);
    for (let attempt = 0; ; attempt += 1) {
      const unchanged = (base[field] ?? "") === (loadedUrl ?? "");
      const revision = attempt === 0 && !(base.revision !== expectedRevision && unchanged) ? expectedRevision : base.revision;
      const next: Project = { ...base, revision, updatedAt: this.now() };
      if (url) next[field] = url;
      else delete next[field];
      try {
        const saved = await this.store.updateProject(next);
        const replaced = base[field];
        if (replaced && replaced !== url) {
          try {
            await this.deleteAttachments([replaced]);
          } catch (error) {
            this.logger?.log("error", "control.project_image_cleanup_failed", { projectId: base.id, kind, message: errorMessage(error) });
          }
        }
        return saved;
      } catch (error) {
        if (!(error instanceof RevisionConflictError) || attempt >= 3) throw error;
        const latest = await this.store.getProject(base.id);
        if (!latest || (latest[field] ?? "") !== (loadedUrl ?? "")) throw error;
        base = latest;
      }
    }
  }

  /** Reads the design system again (the Refresh button); GitHub's failure is the human's to see. */
  async refreshDesignSystem(ownerId: string, slug: string): Promise<Project> {
    const project = await this.project(ownerId, slug);
    try {
      return await this.orchestrator.refreshDesignSystem(project.id);
    } catch (error) {
      if (error instanceof Error && error.name === "CommandError") throw new ValidationError(error.message, "designSystemPath");
      throw new ValidationError(`The design system could not be read: ${errorMessage(error)}`, "designSystemPath");
    }
  }

  /**
   * Hides the project from active views and pauses its mission scheduling
   * and agent activity (`Orchestrator.advanceProject` and `.coordinate` skip
   * any project whose status is not "active"). Reversible: `unarchiveProject`
   * undoes it. Idempotent, so a stale click makes no second activity entry.
   */
  async archiveProject(ownerId: string, slug: string): Promise<Project> {
    const project = await this.project(ownerId, slug);
    if (project.status === "archived") return project;
    const at = this.now();
    const saved = await this.store.updateProject({ ...project, status: "archived", archivedAt: at, updatedAt: at });
    await this.store.appendActivity({ id: this.newId(), projectId: project.id, actor: "human", message: `${project.name} archived — mission scheduling and agent activity paused`, tone: "info", at });
    return saved;
  }

  /** Returns the project to active views; scheduling and agent activity can resume on its next pass. */
  async unarchiveProject(ownerId: string, slug: string): Promise<Project> {
    const project = await this.project(ownerId, slug);
    if (project.status !== "archived") return project;
    await this.requireRoomForProject(ownerId);
    const at = this.now();
    const saved = await this.store.updateProject({ ...project, status: "active", archivedAt: undefined, updatedAt: at });
    await this.store.appendActivity({ id: this.newId(), projectId: project.id, actor: "human", message: `${project.name} unarchived`, tone: "info", at });
    return saved;
  }

  /**
   * Permanent, with no undo: stops every mission still active (closing its
   * GitHub issue, same as a manual cancel) so no agent keeps working on this
   * project once it is gone, then removes the project and everything under
   * it — missions, history, runs, activity, decisions, releases,
   * explorations, runner progress — and any attachment the missions and the
   * explorations' questions kept in Vercel Blob. Blob cleanup runs before the database record is dropped, and
   * a storage failure aborts the deletion so the project and its attachment
   * references survive for a retry — `del()` is a no-op for URLs already
   * removed, so re-running deletion after a partial failure is safe.
   */
  async deleteProject(ownerId: string, slug: string): Promise<void> {
    const project = await this.project(ownerId, slug);
    const missions = await this.store.listMissions(project.id);
    for (const mission of missions) {
      if (!isTerminal(mission.status)) await this.orchestrator.cancelMission(project, mission.id, "Project deleted");
    }
    const explorations = await this.store.listExplorations(project.id);
    // A mission converted from an exploration shares its images' URLs: each file is deleted once.
    const attachmentUrls = new Set([
      ...missions.flatMap((mission) => [...(mission.attachments ?? []), ...(mission.qaScreenshots ?? [])].map((file) => file.url)),
      ...explorations.flatMap((exploration) => exploration.messages.flatMap((message) => message.attachments?.map((attachment) => attachment.url) ?? [])),
      ...[project.logoUrl, project.faviconUrl].filter((url): url is string => Boolean(url)),
    ]);
    await this.deleteAttachments([...attachmentUrls]);
    await this.store.deleteProject(project.id);
  }

  /**
   * Checked against the deployment's agents, for no project in particular: a
   * coding agent is accepted wherever GitHub is configured, and a project
   * without a repository halts on its seat when a mission reaches it.
   */
  /** `saved`: the team it replaces. A seat it leaves unchanged may stay on an agent whose API key is gone: that must not refuse a change to another seat. */
  private validateTeam(ownerId: string, team: TeamAssignment[], saved: readonly TeamAssignment[] = []): TeamAssignment[] {
    const agents = this.agents.agents(ownerId);
    // Veqi answers on the owner's own keys, whoever pays for the missions.
    const live = this.agents.liveAgents(ownerId);
    const result: TeamAssignment[] = [];
    for (const role of AGENT_ROLES) {
      const seat = team.find((assignment) => assignment.role === role);
      if (!seat) continue;
      const agent = (role === "assistant" ? live : agents).find((candidate) => candidate.id === seat.agentId);
      const kept = saved.some((stored) => stored.role === role && stored.agentId === seat.agentId && stored.model === seat.model);
      if (!agent || !agent.roles.includes(role)) throw new ValidationError(`${agent?.label ?? seat.agentId} cannot act as ${roleDisplayName(role)}`, role);
      if (!agent.available && !kept) throw new ValidationError(`${roleDisplayName(role)}: ${agent.label} is unavailable — ${agent.reason ?? "not configured"}`, role);
      let model: string | undefined;
      let effort: AgentEffort | undefined;
      if (!agent.available) {
        model = seat.model;
        effort = seat.effort;
      } else if (agent.modelChoice === "registry") {
        const option = agent.models.find((candidate) => candidate.id === seat.model) ?? defaultModelFor(agent, role);
        model = option?.id;
        // An effort the chosen model cannot take is dropped rather than sent to fail.
        effort = option?.effort && seat.effort && (AGENT_EFFORTS as readonly string[]).includes(seat.effort) ? seat.effort : undefined;
      } else if (agent.modelChoice === "hint") {
        model = seat.model?.trim() || undefined;
        if (model && !MODEL_ID_PATTERN.test(model)) {
          throw new ValidationError(`${roleDisplayName(role)}: '${model.slice(0, 80)}' is not a model ID (letters, digits, '.', '_', ':' and '-' only, e.g. claude-opus-5-5)`, role);
        }
      }
      const instructions = typeof seat.instructions === "string" ? seat.instructions.trim() : undefined;
      if (instructions && instructions.length > SEAT_INSTRUCTIONS_MAX_CHARS) {
        throw new ValidationError(`${roleDisplayName(role)}: instructions must be at most ${SEAT_INSTRUCTIONS_MAX_CHARS} characters`, role);
      }
      // Only Veqi has communication settings; `updateCommunication` validated them already.
      const communication = role === "assistant" ? seat.communication : undefined;
      result.push({ role, agentId: agent.id, ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(instructions ? { instructions } : {}), ...(communication ? { communication } : {}) });
    }
    // The Explorer came after teams were first saved: a team without one gets the default seat rather than a refusal.
    if (!result.some((seat) => seat.role === "explorer")) {
      const explorer = defaultTeam(agents).find((seat) => seat.role === "explorer");
      if (explorer) result.push(explorer);
    }
    for (const role of AGENT_ROLES) {
      if (!ROLE_INFO[role].optional && !result.some((seat) => seat.role === role)) throw new ValidationError(`The team needs ${roleDisplayName(role)}`, role);
    }
    return result;
  }

  /**
   * The owner's team, shared by all their projects. Built on first use from
   * the teams their projects kept (the store does that), else the default
   * team of this deployment's agents, and saved either way.
   */
  async ownerTeam(ownerId: string): Promise<OwnerTeam> {
    const stored = await this.store.getOwnerTeam(ownerId);
    if (stored) return stored;
    try {
      return await this.store.saveOwnerTeam({ ownerId, team: defaultTeam(this.agents.agents(ownerId)), updatedAt: this.now(), revision: 0 });
    } catch (error) {
      if (!(error instanceof RevisionConflictError)) throw error;
      const saved = await this.store.getOwnerTeam(ownerId);
      if (!saved) throw error;
      return saved;
    }
  }

  /**
   * Every project of the owner runs with this team from its next step on. A
   * seat without an `instructions` field keeps the stored seat's (an empty
   * string clears them). `revision`, when given, is the one the team was read
   * at: a save over a newer one is refused with a `RevisionConflictError`.
   */
  async updateTeam(ownerId: string, team: TeamAssignment[], revision?: number): Promise<OwnerTeam> {
    const current = await this.ownerTeam(ownerId);
    if (revision !== undefined && revision !== current.revision) throw new RevisionConflictError("team", ownerId);
    const merged = team.map((seat) => {
      const stored = current.team.find((candidate) => candidate.role === seat.role);
      const instructions = seat.instructions ?? stored?.instructions;
      const communication = seat.communication ?? stored?.communication;
      return { ...seat, ...(instructions !== undefined ? { instructions } : {}), ...(communication ? { communication } : {}) };
    });
    const validated = this.validateTeam(ownerId, merged, current.team);
    return this.store.saveOwnerTeam({ ...current, team: validated, updatedAt: this.now() });
  }

  /** Veqi's conversation model, from Veqi's settings: its seat on the team, created when the team has none. */
  async updateVeqiModel(ownerId: string, agentId: string, model: string, revision: number): Promise<OwnerTeam> {
    const { team } = await this.teamEditor(ownerId);
    const agent = this.agents.liveAgents(ownerId).find((candidate) => candidate.id === agentId && candidate.roles.includes("assistant") && candidate.kind === "language_model");
    if (!agent) throw new ValidationError("Choose the model Veqi answers on", "model");
    if (!agent.available) throw new ValidationError(`${agent.label} is unavailable: ${agent.reason ?? "not configured"}`, "model");
    if (!agent.models.some((option) => option.id === model)) throw new ValidationError(`${agent.label} has no such model here`, "model");
    const seat = { ...team.find((assignment) => assignment.role === "assistant"), role: "assistant" as const, agentId, model };
    return this.updateTeam(ownerId, [...team.filter((assignment) => assignment.role !== "assistant"), seat], revision);
  }

  /**
   * After the owner connected a model (a key, or their Claude plan): the seats
   * a deployment without one had left to the simulation take the default agent
   * they would have started with. Every other seat stays as it is.
   */
  async seatConnectedAgents(ownerId: string): Promise<number> {
    const { team, revision } = await this.ownerTeam(ownerId);
    if (!team.some((seat) => seat.agentId === "simulation")) return 0;
    // Veqi's seat needs a key of its own: on the plan without one, it stays as it is.
    const defaults = [
      ...defaultTeam(this.agents.agents(ownerId)).filter((seat) => seat.role !== "assistant"),
      ...defaultTeam(this.agents.liveAgents(ownerId)).filter((seat) => seat.role === "assistant"),
    ].filter((seat) => seat.agentId !== "simulation");
    const taken = (role: AgentRole) => defaults.find((seat) => seat.role === role);
    const next = team.map((seat) => (seat.agentId === "simulation" ? (taken(seat.role) ?? seat) : seat));
    const added = defaults.filter((seat) => !team.some((stored) => stored.role === seat.role));
    const changed = next.filter((seat, index) => seat !== team[index]).length + added.length;
    if (changed > 0) await this.updateTeam(ownerId, [...next, ...added], revision);
    return changed;
  }

  /**
   * One seat's instructions, from its agent page: the team as the editor shows
   * it, with only that seat's instructions replaced ("" clears them), saved
   * through `updateTeam` at `revision`. Refused for a seat whose instructions
   * are never applied (Merge, the rules-mode Coordinator).
   */
  async updateSeatInstructions(ownerId: string, role: AgentRole, instructions: string, revision: number): Promise<OwnerTeam> {
    const { team } = await this.teamEditor(ownerId);
    const seat = team.find((assignment) => assignment.role === role);
    if (!seat) throw new ValidationError(`The team has no seat for ${roleDisplayName(role)}`, "instructions");
    if (!seatTakesInstructions(seat)) throw new ValidationError(`${roleDisplayName(role)}: this seat takes no instructions`, "instructions");
    return this.updateTeam(
      ownerId,
      team.map((assignment) => (assignment.role === role ? { ...assignment, instructions } : assignment)),
      revision,
    );
  }

  /** Adds a skill or a knowledge article to the owner's library, or replaces the one `input.id` names; `suggestionId`: the suggestion it was written from, which is then settled. */
  async saveArticle(ownerId: string, input: ArticleInput, revision: number, suggestionId?: string): Promise<OwnerTeam> {
    return this.updateLibrary(ownerId, revision, (library) => withArticle(library, input, { id: this.newId(), now: this.now() }), suggestionId);
  }

  /** Adds a suggested skill to the Developer as it was written. */
  async addSuggestedSkill(ownerId: string, suggestionId: string, revision: number): Promise<OwnerTeam> {
    const suggestion = (await this.ownerTeam(ownerId)).learning?.suggestions.find((candidate) => candidate.id === suggestionId);
    if (!suggestion) throw new NotFoundError("This suggestion was already added or dismissed");
    return this.saveArticle(ownerId, { kind: "skill", title: suggestion.title, content: suggestion.content, roles: ["developer"] }, revision, suggestionId);
  }

  /** Drops a suggested skill; the same one is not made again. */
  async dismissSuggestedSkill(ownerId: string, suggestionId: string, revision: number): Promise<OwnerTeam> {
    const current = await this.ownerTeam(ownerId);
    if (revision !== current.revision) throw new RevisionConflictError("team", ownerId);
    return this.store.saveOwnerTeam({ ...current, learning: withoutSuggestion(current.learning, suggestionId, true), updatedAt: this.now() });
  }

  /** Gives an article of the library to one more role, or takes it from that role. */
  async setArticleRole(ownerId: string, id: string, role: AgentRole, given: boolean, revision: number): Promise<OwnerTeam> {
    return this.updateLibrary(ownerId, revision, (library) => withArticleRole(library, id, role, given));
  }

  /** Deletes an article for every role; one already gone is fine. */
  async deleteArticle(ownerId: string, id: string, revision: number): Promise<OwnerTeam> {
    return this.updateLibrary(ownerId, revision, (library) => library.filter((article) => article.id !== id));
  }

  /** The library is part of the team's record: a save over a newer team is refused, as a seat's is. */
  private async updateLibrary(ownerId: string, revision: number, change: (library: readonly AgentArticle[]) => AgentArticle[], suggestionId?: string): Promise<OwnerTeam> {
    const current = await this.ownerTeam(ownerId);
    if (revision !== current.revision) throw new RevisionConflictError("team", ownerId);
    let library: AgentArticle[];
    try {
      library = change(current.library ?? []);
    } catch (error) {
      if (error instanceof LibraryError) throw new ValidationError(error.message, error.field);
      throw error;
    }
    const learning = suggestionId ? withoutSuggestion(current.learning, suggestionId, false) : current.learning;
    return this.store.saveOwnerTeam({ ...current, library, ...(learning ? { learning } : {}), updatedAt: this.now() });
  }

  /**
   * Veqi's Communication settings as the page shows them: the saved ones (the
   * defaults before the first save), whether the connected number is verified
   * (proven on WhatsApp as this owner's, see `ChannelNumber`) and the team's
   * revision they were read at.
   */
  async communicationSettings(ownerId: string): Promise<{ preferences: CommunicationPreferences; numberStatus: "not_connected" | "pending" | "verified"; revision: number }> {
    const { team, revision } = await this.teamEditor(ownerId);
    const preferences = savedCommunicationPreferences(team.find((assignment) => assignment.role === "assistant")?.communication);
    const numberStatus = !preferences.number ? "not_connected" : (await this.numberVerified(ownerId, preferences.number)) ? "verified" : "pending";
    return { preferences, numberStatus, revision };
  }

  private async numberVerified(ownerId: string, number: string): Promise<boolean> {
    return (await this.store.getChannelNumber("whatsapp", number))?.ownerId === ownerId;
  }

  /**
   * Veqi's Communication settings, from his Communication page: validated, then
   * saved on the `assistant` seat only, through `updateTeam` at `revision` (a
   * newer team refuses the save). With `connectOnly`, only the number is
   * saved. Until the number is verified no channel is enabled.
   */
  async updateCommunication(ownerId: string, input: unknown, revision: number, connectOnly = false): Promise<OwnerTeam> {
    const { team } = await this.teamEditor(ownerId);
    const seat = team.find((assignment) => assignment.role === "assistant");
    if (!seat) throw new ValidationError("The team has no Veqi seat", "communication");
    const number = typeof (input as { number?: unknown } | null)?.number === "string" ? normalizePhoneNumber((input as { number: string }).number) : null;
    const verified = number ? await this.numberVerified(ownerId, number) : false;
    let valid: CommunicationPreferences;
    try {
      valid = validateCommunicationPreferences(connectOnly ? { ...savedCommunicationPreferences(seat.communication), number: (input as { number?: unknown }).number } : input, verified);
    } catch (error) {
      if (error instanceof CommunicationPreferencesError) throw new ValidationError(error.message, error.field);
      throw error;
    }
    return this.updateTeam(
      ownerId,
      team.map((assignment) => (assignment.role === "assistant" ? { ...assignment, communication: valid } : assignment)),
      revision,
    );
  }

  /**
   * One seat's agent, model and effort, from its agent page: the team as the
   * editor shows it, with only that seat replaced (its instructions kept),
   * saved through `updateTeam` at `revision`. No agent removes the seat, which
   * only an optional role (the Business Coach) allows.
   */
  async updateSeat(ownerId: string, role: AgentRole, seat: { agentId: string; model?: string; effort?: AgentEffort }, revision: number): Promise<OwnerTeam> {
    const { team } = await this.teamEditor(ownerId);
    const current = team.find((assignment) => assignment.role === role);
    const others = team.filter((assignment) => assignment.role !== role);
    if (!seat.agentId) {
      if (!ROLE_INFO[role].optional) throw new ValidationError(`The team needs ${roleDisplayName(role)}`, role);
      return this.updateTeam(ownerId, others, revision);
    }
    const replaced: TeamAssignment = { role, agentId: seat.agentId, model: seat.model, effort: seat.effort, ...(current?.instructions !== undefined ? { instructions: current.instructions } : {}), ...(current?.communication ? { communication: current.communication } : {}) };
    return this.updateTeam(
      ownerId,
      team.some((assignment) => assignment.role === role) ? team.map((assignment) => (assignment.role === role ? replaced : assignment)) : [...others, replaced],
      revision,
    );
  }

  async testGitHub(ownerId: string, slug: string): Promise<CommandResult> {
    const project = await this.project(ownerId, slug);
    const status = this.githubStatus(project);
    if (!status.connected) return { ok: false, message: status.reason! };
    try {
      const info = await this.orchestrator.github(project)!.getRepository();
      const branchNote = info.defaultBranch !== project.repository!.defaultBranch ? ` (GitHub's default branch is ${info.defaultBranch}, the project uses ${project.repository!.defaultBranch})` : "";
      const via = this.agents.environment.githubAccess === "app" ? " through the Kairen GitHub App" : " with a personal access token";
      const connected = `Connected to ${project.repository!.owner}/${project.repository!.name}${info.private ? " (private)" : ""}${via}${branchNote}`;
      const bootstrap = await this.bootstrapRepository(project);
      const started = bootstrap?.status === "initialized" ? `. The repository was empty: Kairen made its first commit (${INITIAL_README_PATH})` : "";
      const setup = await this.prepareDeveloper(project);
      if (!setup) return { ok: true, message: `${connected}${started}` };
      return { ok: setup.status !== "blocked", message: `${connected}${started}. Developer: ${setup.message}` };
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    }
  }

  /** Whether the project's Developer works in its own repository, so that its owner has something to set up there. */
  hasDeveloperSetup(project: Project): boolean {
    if (!this.githubStatus(project).connected) return false;
    const developer = this.agents.resolve(project, "developer");
    return developer.ok && Boolean(developer.provider.setup);
  }

  /** Where the repository stands on what the Developer needs, read from GitHub now (`github/setup-check.ts`). */
  async developerSetup(ownerId: string, slug: string): Promise<DeveloperSetupView> {
    const project = await this.project(ownerId, slug);
    const status = this.githubStatus(project);
    const developer = this.agents.resolve(project, "developer");
    const github = this.orchestrator.github(project);
    const installUrl = this.agents.environment.githubInstallUrl;
    if (!status.connected || !github) return { project, problem: status.reason ?? "This project's repository is not reachable" };
    if (!developer.ok) return { project, problem: developer.reason };
    if (!developer.provider.setup) return { project, problem: `${developer.agent.label} needs no setup from here.` };
    try {
      return { project, inspection: await developer.provider.setup.inspect(github) };
    } catch (error) {
      return { project, problem: errorMessage(error), ...(installUrl ? { installUrl } : {}) };
    }
  }

  /** Writes what Kairen itself can on the repository. A missing secret is the owner's to add: not a failure here. */
  async installDeveloper(ownerId: string, slug: string): Promise<CommandResult> {
    const project = await this.project(ownerId, slug);
    await this.bootstrapRepository(project);
    const setup = await this.prepareDeveloper(project);
    const view = await this.developerSetup(ownerId, slug);
    const state = view.inspection?.workflow.status;
    return state === "installed" || state === "own" ? { ok: true, message: "The workflow is in place" } : { ok: false, message: setup?.message ?? view.problem ?? "Kairen could not add the workflow" };
  }

  /** Starts a real, short run of the Developer in the repository, on its owner's key. */
  async checkDeveloper(ownerId: string, slug: string): Promise<CommandResult> {
    const project = await this.project(ownerId, slug);
    const github = this.orchestrator.github(project);
    const developer = this.agents.resolve(project, "developer");
    if (!github || !developer.ok || !developer.provider.setup) return { ok: false, message: "This project's Developer has nothing to check" };
    return developer.provider.setup.check(github);
  }

  /** Whether Vercel is configured, and each provisioning step's state with the URLs recorded. */
  async provisioningStatus(ownerId: string, slug: string): Promise<ProvisioningStatusView> {
    const project = await this.project(ownerId, slug);
    return {
      configured: Boolean(this.provisioning),
      ...(this.provisioning ? {} : { message: VERCEL_NOT_CONFIGURED }),
      steps: provisioningOf(project),
      ...(project.previewUrl ? { previewUrl: project.previewUrl } : {}),
      ...(project.productionUrl ? { productionUrl: project.productionUrl } : {}),
    };
  }

  /** Runs the provisioning steps not done yet (`provisioning.ts`); also the "Retry". No call is made without KAIREN_VERCEL_TOKEN. */
  async provisionProject(ownerId: string, slug: string): Promise<{ project: Project; result: ProvisioningResult }> {
    const project = await this.project(ownerId, slug);
    if (!project.repository) throw new ValidationError("Connect a GitHub repository before provisioning Vercel", "repository");
    const result = await runProvisioning(project, { store: this.store, clients: this.provisioning, logger: this.logger, now: this.now });
    return { project: (await this.store.getProject(project.id)) ?? project, result };
  }
}

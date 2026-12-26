import { extensionProjectFields } from "@/extensions/registry";
import type { CouncilLogger } from "@/lib/council/logger";
import type { MissionsApiConfig } from "./missions-api";
import type { Project } from "./domain/types";
import { secretMatches } from "./recommendations-api";
import { NotFoundError, projectSettingsFingerprint, ValidationError, type ControlService, type ProjectInput, type ProjectSettingsInput } from "./service";
import { RevisionConflictError } from "./store/store";
import { errorMessage } from "@/lib/error-message";

/**
 * `POST /api/projects`: a new project created from outside the app (a script,
 * an agent session), exactly as the "New project" form creates it —
 * `ControlService.createProject`, which joins the owner's team, reads the
 * repository's default branch and prepares the Developer. Same bearer token
 * and owner as `/api/missions` (`KAIREN_API_TOKEN`, `KAIREN_API_OWNER_ID`):
 * shut (503) without both, 401 a wrong token.
 *
 * Body: `{ "name": "<name>", "slug"?, "description"?, "brief"?, "knowledge"?,
 * "repository"? ("owner/name" or a github.com URL), "defaultBranch"?,
 * "previewUrl"?, "productionUrl"?, "techStack"? (comma-separated or an array
 * of strings), "currentVersion"? }`. 201 with the project and its page, 400 a
 * malformed body or a field the form would refuse (with `field`), 500
 * anything unexpected.
 *
 * `GET /api/projects` lists the owner's projects (slug, name, status,
 * repository, and what the extensions add), what a caller needs to pick the
 * `project` of `/api/missions`.
 *
 * `GET /api/projects/<slug>` reads one project's editable fields, and
 * `PATCH /api/projects/<slug>` edits them as the settings form does
 * (`ControlService.updateProject`): only the fields in the body change, the
 * others keep their value. Same fields as `POST`, plus `status` ("active" or
 * "paused"), `mergePolicy` and `releasePolicy` ("manual" or "auto"),
 * `maxParallelDevelopment`, `maxCorrectionRounds` and `createRepository`; an
 * empty `repository` unlinks it. 200 with the project, 404 an unknown slug,
 * 409 when the project was edited meanwhile.
 */

export const PROJECT_CREATE_FAILED = "Couldn’t create the project.";
export const PROJECT_READ_FAILED = "Couldn’t read the projects.";
export const PROJECT_UPDATE_FAILED = "Couldn’t update the project.";

const TEXT_FIELDS = ["slug", "description", "brief", "knowledge", "repository", "defaultBranch", "previewUrl", "productionUrl", "currentVersion"] as const;

type ProjectCreator = Pick<ControlService, "createProject">;
type ProjectLister = Pick<ControlService, "listProjects">;
type ProjectEditor = Pick<ControlService, "project" | "updateProject">;

function repositoryOf(project: Project): string | null {
  return project.repository ? `${project.repository.owner}/${project.repository.name}` : null;
}

function hrefOf(project: Project): string {
  return `/projects/${encodeURIComponent(project.slug)}`;
}

/** The fields `GET` and `PATCH /api/projects/<slug>` show, as the settings form reads them. */
function projectDetails(project: Project) {
  return {
    id: project.id,
    slug: project.slug,
    name: project.name,
    status: project.status,
    description: project.description,
    brief: project.brief,
    knowledge: project.knowledge,
    repository: repositoryOf(project),
    defaultBranch: project.repository?.defaultBranch ?? null,
    previewUrl: project.environments.preview ?? null,
    productionUrl: project.environments.production ?? null,
    techStack: project.techStack,
    currentVersion: project.currentVersion,
    mergePolicy: project.settings.mergePolicy,
    releasePolicy: project.settings.releasePolicy ?? "manual",
    maxParallelDevelopment: project.settings.maxParallelDevelopment,
    maxCorrectionRounds: project.settings.maxCorrectionRounds,
    revision: project.revision,
    updatedAt: project.updatedAt,
  };
}

/** The owner the caller acts as, or the 503 / 401 that refuses the call. */
export function callerOwner(config: MissionsApiConfig | undefined, authorization: string | null): string | Response {
  if (!config) return Response.json({ error: "KAIREN_API_TOKEN and KAIREN_API_OWNER_ID are not configured" }, { status: 503 });
  if (!secretMatches(config.token, authorization)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  return config.ownerId;
}

/** The form's fields from a JSON body, or the 400 that names what is wrong. */
export function projectInputOf(body: unknown): ProjectInput | Response {
  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ error: "Expected a JSON object" }, { status: 400 });
  const fields = body as Record<string, unknown>;
  if (typeof fields.name !== "string" || !fields.name.trim()) return Response.json({ error: "Expected name, the project's name", field: "name" }, { status: 400 });
  const input: ProjectInput = { name: fields.name, description: "", brief: "" };
  for (const key of TEXT_FIELDS) {
    const value = fields[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") return Response.json({ error: `Expected ${key} to be a string`, field: key }, { status: 400 });
    input[key] = value;
  }
  if (typeof fields.createRepository === "boolean") input.createRepository = fields.createRepository;
  else if (fields.createRepository !== undefined && fields.createRepository !== null) return Response.json({ error: "Expected createRepository to be a boolean", field: "createRepository" }, { status: 400 });
  const { techStack } = fields;
  if (Array.isArray(techStack) && techStack.every((item) => typeof item === "string")) input.techStack = techStack.join(",");
  else if (typeof techStack === "string") input.techStack = techStack;
  else if (techStack !== undefined && techStack !== null) return Response.json({ error: "Expected techStack to be a string or an array of strings", field: "techStack" }, { status: 400 });
  return input;
}

export async function createProjectResponse(
  service: ProjectCreator,
  config: MissionsApiConfig | undefined,
  authorization: string | null,
  request: Request,
  options: { logger?: CouncilLogger } = {},
): Promise<Response> {
  const ownerId = callerOwner(config, authorization);
  if (ownerId instanceof Response) return ownerId;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const input = projectInputOf(body);
  if (input instanceof Response) return input;

  try {
    const project = await service.createProject(ownerId, input);
    return Response.json(
      {
        project: {
          id: project.id,
          slug: project.slug,
          name: project.name,
          status: project.status,
          repository: repositoryOf(project),
          defaultBranch: project.repository?.defaultBranch ?? null,
        },
        href: hrefOf(project),
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof ValidationError) return Response.json({ error: error.message, field: error.field }, { status: 400 });
    options.logger?.log("error", "control.api_project_create_failed", { name: input.name, message: errorMessage(error) });
    return Response.json({ error: PROJECT_CREATE_FAILED }, { status: 500 });
  }
}

export async function readProjectsResponse(service: ProjectLister, config: MissionsApiConfig | undefined, authorization: string | null, options: { logger?: CouncilLogger } = {}): Promise<Response> {
  const ownerId = callerOwner(config, authorization);
  if (ownerId instanceof Response) return ownerId;
  try {
    const projects = await service.listProjects(ownerId);
    return Response.json({
      projects: projects.map((p) => ({ slug: p.slug, name: p.name, status: p.status, repository: repositoryOf(p), ...extensionProjectFields(p.settings), href: hrefOf(p) })),
    });
  } catch (error) {
    options.logger?.log("error", "control.api_project_read_failed", { message: errorMessage(error) });
    return Response.json({ error: PROJECT_READ_FAILED }, { status: 500 });
  }
}

/** The project's current fields with the body's over them, or the 400 that names what is wrong. */
export function projectEditOf(project: Project, body: unknown): ProjectSettingsInput | Response {
  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ error: "Expected a JSON object" }, { status: 400 });
  // null keeps the current value, as an absent field does.
  const fields = Object.fromEntries(Object.entries(body).filter(([, value]) => value !== null));
  const current = projectDetails(project);
  const merged = projectInputOf({
    name: current.name,
    slug: current.slug,
    description: current.description,
    brief: current.brief,
    knowledge: current.knowledge,
    repository: current.repository ?? "",
    defaultBranch: current.defaultBranch ?? "",
    previewUrl: current.previewUrl ?? "",
    productionUrl: current.productionUrl ?? "",
    techStack: current.techStack,
    currentVersion: current.currentVersion,
    ...fields,
  });
  if (merged instanceof Response) return merged;
  const input: ProjectSettingsInput = { ...merged, expectedRevision: project.revision, expectedFingerprint: projectSettingsFingerprint(project) };

  const { status, mergePolicy, releasePolicy } = fields;
  if (status !== undefined && status !== null) {
    if (status !== "active" && status !== "paused") return Response.json({ error: "Expected status to be active or paused", field: "status" }, { status: 400 });
    input.status = status;
  }
  for (const [key, value] of [["mergePolicy", mergePolicy], ["releasePolicy", releasePolicy]] as const) {
    if (value === undefined || value === null) continue;
    if (value !== "manual" && value !== "auto") return Response.json({ error: `Expected ${key} to be manual or auto`, field: key }, { status: 400 });
    input[key] = value;
  }
  for (const key of ["maxParallelDevelopment", "maxCorrectionRounds"] as const) {
    const value = fields[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "number" || !Number.isInteger(value)) return Response.json({ error: `Expected ${key} to be an integer`, field: key }, { status: 400 });
    input[key] = value;
  }
  return input;
}

function notFoundOr(error: unknown): Response | undefined {
  return error instanceof NotFoundError ? Response.json({ error: error.message }, { status: 404 }) : undefined;
}

export async function readProjectResponse(service: Pick<ControlService, "project">, config: MissionsApiConfig | undefined, authorization: string | null, slug: string, options: { logger?: CouncilLogger } = {}): Promise<Response> {
  const ownerId = callerOwner(config, authorization);
  if (ownerId instanceof Response) return ownerId;
  try {
    const project = await service.project(ownerId, slug);
    return Response.json({ project: projectDetails(project), href: hrefOf(project) });
  } catch (error) {
    const notFound = notFoundOr(error);
    if (notFound) return notFound;
    options.logger?.log("error", "control.api_project_read_failed", { slug, message: errorMessage(error) });
    return Response.json({ error: PROJECT_READ_FAILED }, { status: 500 });
  }
}

export async function updateProjectResponse(
  service: ProjectEditor,
  config: MissionsApiConfig | undefined,
  authorization: string | null,
  slug: string,
  request: Request,
  options: { logger?: CouncilLogger } = {},
): Promise<Response> {
  const ownerId = callerOwner(config, authorization);
  if (ownerId instanceof Response) return ownerId;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Expected a JSON body" }, { status: 400 });
  }

  try {
    const project = await service.project(ownerId, slug);
    const input = projectEditOf(project, body);
    if (input instanceof Response) return input;
    const saved = await service.updateProject(ownerId, slug, input);
    return Response.json({ project: projectDetails(saved), href: hrefOf(saved) });
  } catch (error) {
    const notFound = notFoundOr(error);
    if (notFound) return notFound;
    if (error instanceof ValidationError) return Response.json({ error: error.message, field: error.field }, { status: 400 });
    if (error instanceof RevisionConflictError) return Response.json({ error: "The project was edited meanwhile: read it again and retry" }, { status: 409 });
    options.logger?.log("error", "control.api_project_update_failed", { slug, message: errorMessage(error) });
    return Response.json({ error: PROJECT_UPDATE_FAILED }, { status: 500 });
  }
}

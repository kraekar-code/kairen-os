import type { CouncilLogger } from "@/lib/council/logger";
import { PROVISIONING_STEPS, provisioningOf, type ISODateTime, type Project, type ProjectProvisioning, type ProvisioningStep } from "./domain/types";
import { postToVeqiThread } from "./veqi-thread";
import type { ControlStore } from "./store/store";
import { errorMessage } from "@/lib/error-message";

/**
 * Provisioning a project's hosting, outside its repository: the Vercel
 * project linked to the repository (framework detected from the stack, the
 * default branch as production), a Neon database when the stack has
 * Postgres, `DATABASE_URL` on production and preview, then the preview and
 * production URLs read back.
 *
 * Every step is recorded on the project (`ProjectProvisioning`) as it ends,
 * done or failed with the reason. A run skips the steps already done and
 * stops at the first that fails, so running it again retries only what is
 * not done. Each creation is preceded by a lookup, so a step cut off after
 * its creation reuses what it created instead of making a second one.
 *
 * No secret leaves this module: the token, the API key and the connection
 * string are never logged, and are scrubbed from the messages recorded.
 */

export type VercelEnvTarget = "production" | "preview" | "development";

export const DATABASE_URL_TARGETS: readonly VercelEnvTarget[] = ["production", "preview"];

export interface VercelProjectRef {
  id: string;
  name: string;
  /** The branch Vercel deploys to production, when it says. */
  productionBranch?: string;
}

export interface VercelEnvVarRef {
  key: string;
  target: VercelEnvTarget[];
}

export interface VercelClient {
  /** The team's project of that name; undefined when there is none. */
  findProject(name: string): Promise<VercelProjectRef | undefined>;
  createProject(input: { name: string; framework: string | null; repository: string; productionBranch: string }): Promise<VercelProjectRef>;
  /** The project's environment variables, without their values. */
  listEnvVars(projectId: string): Promise<VercelEnvVarRef[]>;
  createEnvVar(projectId: string, input: { key: string; value: string; target: VercelEnvTarget[] }): Promise<void>;
  projectUrls(projectId: string): Promise<{ previewUrl?: string; productionUrl?: string }>;
}

export interface DatabaseRef {
  id: string;
}

export interface DatabaseClient {
  /** The database (a Neon project) of that name; undefined when there is none. */
  findDatabase(name: string): Promise<DatabaseRef | undefined>;
  createDatabase(name: string): Promise<DatabaseRef & { connectionUri: string }>;
  connectionUri(databaseId: string): Promise<string>;
}

export interface ProvisioningClients {
  vercel: VercelClient;
  /** Absent without `NEON_API_KEY`: a Postgres stack's database step then fails, saying so. */
  database?: DatabaseClient;
  /** The secrets the clients hold, scrubbed from every message recorded or logged. */
  secrets: readonly string[];
}

/** An API's refusal, with the message it returned. */
export class ProvisioningApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProvisioningApiError";
  }
}

export const VERCEL_NOT_CONFIGURED = "Vercel is not configured: set KAIREN_VERCEL_TOKEN";
export const NEON_NOT_CONFIGURED = "Neon is not configured: set NEON_API_KEY";

export type ProvisioningResult = { status: "not_configured"; message: string } | { status: "done" } | { status: "failed"; step: ProvisioningStep; message: string };

/** The stack names Vercel's framework presets, first match wins; none: Vercel's "Other". */
const FRAMEWORKS: ReadonlyArray<[RegExp, string]> = [
  [/next(\.?js)?/i, "nextjs"],
  [/remix/i, "remix"],
  [/astro/i, "astro"],
  [/svelte\s*kit/i, "sveltekit-1"],
  [/nuxt/i, "nuxtjs"],
  [/gatsby/i, "gatsby"],
  [/angular/i, "angular"],
  [/create[\s-]react[\s-]app/i, "create-react-app"],
  [/vite/i, "vite"],
  [/vue/i, "vue"],
];

export function detectFramework(techStack: readonly string[]): string | null {
  for (const [pattern, framework] of FRAMEWORKS) if (techStack.some((entry) => pattern.test(entry))) return framework;
  return null;
}

export function stackHasPostgres(techStack: readonly string[]): boolean {
  return techStack.some((entry) => /postgres|neon/i.test(entry));
}

/** Vercel and Neon names: lowercase letters, digits and dashes, at most 100 characters. */
export function provisioningName(project: Pick<Project, "slug">): string {
  return (
    project.slug
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 100) || "kairen-project"
  );
}

const CONNECTION_STRING = /\b(postgres(ql)?|mysql|mongodb(\+srv)?|redis):\/\/\S+/gi;

/** The message without any secret: known secrets and anything shaped like a connection string become `[redacted]`. */
export function redactSecrets(message: string, secrets: readonly string[]): string {
  let text = message;
  for (const secret of secrets) if (secret) text = text.split(secret).join("[redacted]");
  return text.replace(CONNECTION_STRING, "[redacted]").slice(0, 500);
}

/** A deployed preview, in Veqi's thread of the session the project was launched from; a failure never fails provisioning. */
async function postPreview(store: ControlStore, project: Project, url: string, logger?: CouncilLogger): Promise<void> {
  try {
    await postToVeqiThread(store, project, { kind: "preview_deployed", url });
  } catch (error) {
    logger?.log("warn", "control.veqi_thread_failed", { projectId: project.id, event: "preview_deployed", message: errorMessage(error) });
  }
}

export async function provisionProject(
  project: Project,
  deps: { store: ControlStore; clients?: ProvisioningClients; logger?: CouncilLogger; now: () => ISODateTime },
): Promise<ProvisioningResult> {
  const { store, clients, logger, now } = deps;
  if (!clients) return { status: "not_configured", message: VERCEL_NOT_CONFIGURED };
  const repository = project.repository;
  if (!repository) throw new ProvisioningApiError("The project has no GitHub repository to link");

  const { vercel, database } = clients;
  const secrets = [...clients.secrets];
  const name = provisioningName(project);
  const postgres = stackHasPostgres(project.techStack);
  const steps = provisioningOf(project);

  let vercelProject: VercelProjectRef | undefined;
  const linkedProject = async () => (vercelProject ??= await vercel.findProject(name));
  let databaseRef: DatabaseRef | undefined;
  let connectionUri: string | undefined;

  const run: Record<ProvisioningStep, () => Promise<{ previewUrl?: string; productionUrl?: string } | void>> = {
    async vercel_project() {
      vercelProject =
        (await linkedProject()) ??
        (await vercel.createProject({ name, framework: detectFramework(project.techStack), repository: `${repository.owner}/${repository.name}`, productionBranch: repository.defaultBranch }));
      if (vercelProject.productionBranch && vercelProject.productionBranch !== repository.defaultBranch) {
        throw new ProvisioningApiError(`Vercel deploys ${vercelProject.productionBranch} to production, not ${repository.defaultBranch}: change the production branch in the Vercel project's Git settings, then retry`);
      }
    },
    async database() {
      if (!postgres) return;
      if (!database) throw new ProvisioningApiError(NEON_NOT_CONFIGURED);
      databaseRef = await database.findDatabase(name);
      if (databaseRef) return;
      const created = await database.createDatabase(name);
      databaseRef = { id: created.id };
      connectionUri = created.connectionUri;
      secrets.push(connectionUri);
    },
    async env_vars() {
      if (!postgres) return;
      const linked = await linkedProject();
      if (!linked) throw new ProvisioningApiError("The Vercel project is gone: retry to create it again");
      const existing = (await vercel.listEnvVars(linked.id)).filter((variable) => variable.key === "DATABASE_URL").flatMap((variable) => variable.target);
      const missing = DATABASE_URL_TARGETS.filter((target) => !existing.includes(target));
      if (missing.length === 0) return;
      if (!connectionUri) {
        if (!database) throw new ProvisioningApiError(NEON_NOT_CONFIGURED);
        databaseRef ??= await database.findDatabase(name);
        if (!databaseRef) throw new ProvisioningApiError("The Neon database is gone: retry to create it again");
        connectionUri = await database.connectionUri(databaseRef.id);
        secrets.push(connectionUri);
      }
      await vercel.createEnvVar(linked.id, { key: "DATABASE_URL", value: connectionUri, target: missing });
    },
    async urls() {
      const linked = await linkedProject();
      if (!linked) throw new ProvisioningApiError("The Vercel project is gone: retry to create it again");
      const urls = await vercel.projectUrls(linked.id);
      if (!urls.productionUrl) throw new ProvisioningApiError("Vercel has no production deployment yet: retry once the default branch has deployed");
      return urls;
    },
  };

  // Without Postgres, `database` and `env_vars` have nothing to do: they are recorded done without a call.
  for (const step of PROVISIONING_STEPS) {
    if (steps[step].status === "done") continue;
    try {
      const urls = (await run[step]()) ?? {};
      const at = now();
      const done: ProjectProvisioning = { [step]: { status: "done", updatedAt: at } };
      await store.updateProjectProvisioning(project.id, { steps: done, ...urls }, at);
      logger?.log("info", "control.provisioning_step_done", { projectId: project.id, step });
      if (urls.previewUrl && urls.previewUrl !== project.previewUrl) await postPreview(store, project, urls.previewUrl, logger);
    } catch (error) {
      const message = redactSecrets(errorMessage(error), secrets);
      const at = now();
      const failed: ProjectProvisioning = { [step]: { status: "failed", message, updatedAt: at } };
      await store.updateProjectProvisioning(project.id, { steps: failed }, at);
      logger?.log("error", "control.provisioning_step_failed", { projectId: project.id, step, message });
      return { status: "failed", step, message };
    }
  }
  return { status: "done" };
}

// ----- HTTP clients ------------------------------------------------------------

const VERCEL_API = "https://api.vercel.com";
const NEON_API = "https://console.neon.tech/api/v2";
const TIMEOUT_MS = 15_000;

interface HttpResponse<T> {
  status: number;
  body: T;
}

async function request<T>(fetchImpl: typeof fetch, service: string, token: string, method: string, url: string, body?: unknown): Promise<HttpResponse<T>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (error) {
    throw new ProvisioningApiError(`${service} is unreachable: ${errorMessage(error)}`);
  }
  return { status: response.status, body: (await response.json().catch(() => ({}))) as T };
}

function refusal(service: string, response: HttpResponse<unknown>): ProvisioningApiError {
  const body = response.body as { error?: { message?: string }; message?: string } | undefined;
  const message = body?.error?.message ?? body?.message;
  return new ProvisioningApiError(`${service} answered ${response.status}${message ? `: ${message}` : ""}`);
}

function ok<T>(service: string, response: HttpResponse<T>): T {
  if (response.status < 200 || response.status >= 300) throw refusal(service, response);
  return response.body;
}

function https(host: string | undefined): string | undefined {
  if (!host) return undefined;
  return host.startsWith("http") ? host : `https://${host}`;
}

interface VercelProjectBody {
  id: string;
  name: string;
  link?: { productionBranch?: string };
  targets?: { production?: { alias?: string[] } };
  alias?: Array<{ domain?: string; target?: string }>;
}

function vercelProjectRef(body: VercelProjectBody): VercelProjectRef {
  return { id: body.id, name: body.name, ...(body.link?.productionBranch ? { productionBranch: body.link.productionBranch } : {}) };
}

export function createVercelClient(options: { token: string; teamId?: string; fetchImpl?: typeof fetch }): VercelClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = (path: string, query: Record<string, string> = {}) => {
    const params = new URLSearchParams({ ...query, ...(options.teamId ? { teamId: options.teamId } : {}) });
    const search = params.toString();
    return `${VERCEL_API}${path}${search ? `?${search}` : ""}`;
  };
  const call = <T>(method: string, path: string, query?: Record<string, string>, body?: unknown) => request<T>(fetchImpl, "Vercel", options.token, method, url(path, query), body);
  return {
    async findProject(name) {
      const response = await call<VercelProjectBody>("GET", `/v9/projects/${encodeURIComponent(name)}`);
      if (response.status === 404) return undefined;
      return vercelProjectRef(ok("Vercel", response));
    },
    async createProject({ name, framework, repository }) {
      // Vercel makes the repository's default branch the production branch; `vercel_project` checks it did.
      return vercelProjectRef(ok("Vercel", await call<VercelProjectBody>("POST", "/v11/projects", undefined, { name, framework, gitRepository: { type: "github", repo: repository } })));
    },
    async listEnvVars(projectId) {
      const body = ok("Vercel", await call<{ envs?: Array<{ key: string; target?: VercelEnvTarget | VercelEnvTarget[] }> }>("GET", `/v10/projects/${encodeURIComponent(projectId)}/env`));
      return (body.envs ?? []).map((variable) => ({ key: variable.key, target: variable.target === undefined ? [] : Array.isArray(variable.target) ? variable.target : [variable.target] }));
    },
    async createEnvVar(projectId, { key, value, target }) {
      ok("Vercel", await call("POST", `/v10/projects/${encodeURIComponent(projectId)}/env`, undefined, { key, value, type: "encrypted", target }));
    },
    async projectUrls(projectId) {
      const project = ok("Vercel", await call<VercelProjectBody>("GET", `/v9/projects/${encodeURIComponent(projectId)}`));
      const productionHost = project.targets?.production?.alias?.[0] ?? project.alias?.find((alias) => alias.target === "PRODUCTION")?.domain;
      const deployments = ok("Vercel", await call<{ deployments?: Array<{ url?: string }> }>("GET", "/v6/deployments", { projectId, target: "preview", limit: "1" }));
      const previewUrl = https(deployments.deployments?.[0]?.url);
      const productionUrl = https(productionHost);
      return { ...(previewUrl ? { previewUrl } : {}), ...(productionUrl ? { productionUrl } : {}) };
    },
  };
}

/** Neon's defaults for a new project's database and its owner, which `connectionUri` asks for. */
const NEON_DATABASE = "neondb";
const NEON_ROLE = "neondb_owner";

export function createNeonClient(options: { apiKey: string; fetchImpl?: typeof fetch }): DatabaseClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const call = <T>(method: string, path: string, body?: unknown) => request<T>(fetchImpl, "Neon", options.apiKey, method, `${NEON_API}${path}`, body);
  return {
    async findDatabase(name) {
      const body = ok("Neon", await call<{ projects?: Array<{ id: string; name: string }> }>("GET", `/projects?search=${encodeURIComponent(name)}`));
      const found = body.projects?.find((project) => project.name === name);
      return found ? { id: found.id } : undefined;
    },
    async createDatabase(name) {
      const body = ok("Neon", await call<{ project: { id: string }; connection_uris?: Array<{ connection_uri: string }> }>("POST", "/projects", { project: { name } }));
      const connectionUri = body.connection_uris?.[0]?.connection_uri;
      if (!connectionUri) throw new ProvisioningApiError("Neon created the database without returning its connection string");
      return { id: body.project.id, connectionUri };
    },
    async connectionUri(databaseId) {
      const query = new URLSearchParams({ database_name: NEON_DATABASE, role_name: NEON_ROLE });
      const body = ok("Neon", await call<{ uri?: string }>("GET", `/projects/${encodeURIComponent(databaseId)}/connection_uri?${query}`));
      if (!body.uri) throw new ProvisioningApiError("Neon returned no connection string");
      return body.uri;
    },
  };
}

/** The clients the environment configures; undefined without `KAIREN_VERCEL_TOKEN`, and then no call is ever made. */
export function provisioningClientsFromEnv(env: Record<string, string | undefined>, fetchImpl?: typeof fetch): ProvisioningClients | undefined {
  const token = env.KAIREN_VERCEL_TOKEN?.trim();
  if (!token) return undefined;
  const teamId = env.KAIREN_VERCEL_TEAM_ID?.trim() || undefined;
  const apiKey = env.NEON_API_KEY?.trim() || undefined;
  return {
    vercel: createVercelClient({ token, teamId, fetchImpl }),
    ...(apiKey ? { database: createNeonClient({ apiKey, fetchImpl }) } : {}),
    secrets: apiKey ? [token, apiKey] : [token],
  };
}

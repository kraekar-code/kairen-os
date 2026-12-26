import { appKey, type SpendSource } from "./sources";
import { errorMessage } from "@/lib/error-message";

/** What one day of one application cost on one account, in USD, as the provider bills it. */
export interface SpendLine {
  /** `YYYY-MM-DD`, UTC. */
  day: string;
  /** The application: its workspace's or project's name (sources.ts `appKey`). */
  app: string;
  usd: number;
}

/** A plan billed by quantity rather than in USD per call (ElevenLabs). */
export interface PlanUsage {
  used: number;
  limit: number;
  unit: string;
  resetsAt?: string;
  tier?: string;
}

export type SourceReport =
  | { source: SpendSource; status: "not_connected" }
  | { source: SpendSource; status: "error"; error: string }
  | { source: SpendSource; status: "ok"; lines: SpendLine[]; plan?: PlanUsage };

type FetchLike = typeof fetch;
/** Next's data cache keeps a provider's answer this long: the reports change within minutes, and the page reloads often. */
const REVALIDATE_SECONDS = 600;
const TIMEOUT_MS = 15_000;
const MAX_PAGES = 5;

function init(headers: Record<string, string>): RequestInit {
  return { headers, signal: AbortSignal.timeout(TIMEOUT_MS), next: { revalidate: REVALIDATE_SECONDS } } as RequestInit;
}

async function getJson(fetchImpl: FetchLike, url: string, headers: Record<string, string>): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, init(headers));
  const text = await response.text();
  let body: unknown = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    // Reported below with the status.
  }
  if (!response.ok) {
    const record = body as { error?: { message?: unknown } | string };
    const message = typeof record.error === "string" ? record.error : typeof record.error?.message === "string" ? record.error.message : `HTTP ${response.status}`;
    throw new Error(`${response.status}: ${message.slice(0, 200)}`);
  }
  return (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
}

const day = (iso: string) => iso.slice(0, 10);

// ----- Anthropic --------------------------------------------------------------------------------

const ANTHROPIC_API = "https://api.anthropic.com/v1/organizations";

/** The organization's daily cost per workspace since `since`, from the Admin API's cost report (amounts in cents). */
export async function anthropicSpend(key: string, since: Date, now: Date, fetchImpl: FetchLike = fetch): Promise<SpendLine[]> {
  const headers = { "x-api-key": key, "anthropic-version": "2023-06-01" };
  const workspaces = await getJson(fetchImpl, `${ANTHROPIC_API}/workspaces?limit=100`, headers);
  const names = new Map<string, string>();
  for (const workspace of Array.isArray(workspaces.data) ? workspaces.data : []) {
    const { id, name } = (workspace ?? {}) as { id?: unknown; name?: unknown };
    if (typeof id === "string" && typeof name === "string") names.set(id, name);
  }
  const lines: SpendLine[] = [];
  let page: string | undefined;
  for (let count = 0; count < MAX_PAGES; count += 1) {
    const params = new URLSearchParams({ starting_at: since.toISOString(), ending_at: now.toISOString(), bucket_width: "1d", limit: "31" });
    params.append("group_by[]", "workspace_id");
    if (page) params.set("page", page);
    const report = await getJson(fetchImpl, `${ANTHROPIC_API}/cost_report?${params}`, headers);
    for (const bucket of Array.isArray(report.data) ? report.data : []) {
      const { starting_at: start, results } = (bucket ?? {}) as { starting_at?: unknown; results?: unknown };
      if (typeof start !== "string" || !Array.isArray(results)) continue;
      for (const result of results) {
        const { amount, workspace_id: workspace } = (result ?? {}) as { amount?: unknown; workspace_id?: unknown };
        const cents = typeof amount === "string" ? Number(amount) : typeof amount === "number" ? amount : Number.NaN;
        if (!Number.isFinite(cents) || cents === 0) continue;
        // The Default Workspace has no id; a workspace since deleted keeps its id.
        const name = typeof workspace === "string" ? (names.get(workspace) ?? workspace) : "default";
        lines.push({ day: day(start), app: appKey(name), usd: cents / 100 });
      }
    }
    if (report.has_more !== true || typeof report.next_page !== "string") break;
    page = report.next_page;
  }
  return lines;
}

// ----- OpenAI -----------------------------------------------------------------------------------

const OPENAI_API = "https://api.openai.com/v1/organization";

/** The organization's daily cost per project since `since`, from its Costs endpoint (amounts in USD). */
export async function openAISpend(key: string, since: Date, now: Date, fetchImpl: FetchLike = fetch): Promise<SpendLine[]> {
  const headers = { authorization: `Bearer ${key}` };
  const projects = await getJson(fetchImpl, `${OPENAI_API}/projects?limit=100&include_archived=true`, headers);
  const names = new Map<string, string>();
  for (const project of Array.isArray(projects.data) ? projects.data : []) {
    const { id, name } = (project ?? {}) as { id?: unknown; name?: unknown };
    if (typeof id === "string" && typeof name === "string") names.set(id, name);
  }
  const lines: SpendLine[] = [];
  let page: string | undefined;
  for (let count = 0; count < MAX_PAGES; count += 1) {
    const params = new URLSearchParams({ start_time: String(Math.floor(since.getTime() / 1000)), end_time: String(Math.ceil(now.getTime() / 1000)), bucket_width: "1d", limit: "31", group_by: "project_id" });
    if (page) params.set("page", page);
    const report = await getJson(fetchImpl, `${OPENAI_API}/costs?${params}`, headers);
    for (const bucket of Array.isArray(report.data) ? report.data : []) {
      const { start_time: start, results, result } = (bucket ?? {}) as { start_time?: unknown; results?: unknown; result?: unknown };
      const entries = Array.isArray(results) ? results : Array.isArray(result) ? result : [];
      if (typeof start !== "number") continue;
      for (const entry of entries) {
        const { amount, project_id: project } = (entry ?? {}) as { amount?: { value?: unknown }; project_id?: unknown };
        const usd = typeof amount?.value === "number" ? amount.value : Number(amount?.value);
        if (!Number.isFinite(usd) || usd === 0) continue;
        const name = typeof project === "string" ? (names.get(project) ?? project) : "default";
        lines.push({ day: day(new Date(start * 1000).toISOString()), app: appKey(name), usd });
      }
    }
    if (report.has_more !== true || typeof report.next_page !== "string") break;
    page = report.next_page;
  }
  return lines;
}

// ----- ElevenLabs -------------------------------------------------------------------------------

/** The subscription's characters this billing period: ElevenLabs bills a plan, not each call. */
export async function elevenLabsPlan(key: string, fetchImpl: FetchLike = fetch): Promise<PlanUsage> {
  const subscription = await getJson(fetchImpl, "https://api.elevenlabs.io/v1/user/subscription", { "xi-api-key": key });
  const used = Number(subscription.character_count);
  const limit = Number(subscription.character_limit);
  const reset = Number(subscription.next_character_count_reset_unix);
  return {
    used: Number.isFinite(used) ? used : 0,
    limit: Number.isFinite(limit) ? limit : 0,
    unit: "characters",
    ...(Number.isFinite(reset) && reset > 0 ? { resetsAt: new Date(reset * 1000).toISOString() } : {}),
    ...(typeof subscription.tier === "string" ? { tier: subscription.tier } : {}),
  };
}

/** Every configured account's report; a source without a key is not called, and one that fails is reported with its error. */
export async function readSources(sources: readonly SpendSource[], env: Readonly<Record<string, string | undefined>>, since: Date, now: Date, fetchImpl: FetchLike = fetch): Promise<SourceReport[]> {
  return Promise.all(
    sources.map(async (source): Promise<SourceReport> => {
      const key = env[source.keyEnv]?.trim();
      if (!key) return { source, status: "not_connected" };
      try {
        if (source.provider === "anthropic") return { source, status: "ok", lines: await anthropicSpend(key, since, now, fetchImpl) };
        if (source.provider === "openai") return { source, status: "ok", lines: await openAISpend(key, since, now, fetchImpl) };
        return { source, status: "ok", lines: [], plan: await elevenLabsPlan(key, fetchImpl) };
      } catch (error) {
        return { source, status: "error", error: errorMessage(error) };
      }
    }),
  );
}

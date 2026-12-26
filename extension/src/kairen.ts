// The extension's side of the Kairen API: the mission list, the screenshot
// upload, a new mission and an instruction, used by Comment mode and by Veqi's
// voice. Every call is authenticated by the Kairen session (the cookies the
// host_permissions let the request carry) or, when there is none, by
// `Authorization: Bearer <KAIREN_API_TOKEN>` from the options (`chooseAuth`).
// `fetch` is injected so the tests can see exactly what was sent. A missing
// URL, or no session and no token, stops before any request, and a 401 stops
// the sequence where it happened, so nothing else goes out.
import { checkSession, SESSION_CHECK_FAILED, SessionCheckError, type SessionStatus } from "./session.js";
import type { DomainMapping, Settings } from "./settings.js";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** How a call proves who it is: the Kairen session cookie, or the API token from the options. */
export type Auth = { kind: "session" } | { kind: "token"; token: string };

/** What the content script reports and the background completes with the tab screenshot. */
export type PickedElement = { tabId: number; url: string; selector: string; screenshot: string };

export type MissionSummary = {
  id: string;
  number: number;
  title: string;
  status: string;
  blocker?: { decisionId?: string; message?: string };
};

export type Target = { kind: "new" } | { kind: "instruction"; mission: MissionSummary };

export type SendResult =
  | { kind: "mission"; number: number; href: string }
  | { kind: "release"; message: string; href: string }
  | { kind: "instruction"; number: number; href: string };

export type KairenErrorKind = "missing-url" | "signed-out" | "unauthorized" | "invalid" | "refused" | "network";

export class KairenError extends Error {
  constructor(
    readonly kind: KairenErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "KairenError";
  }
}

export const MISSING_URL = "No Kairen URL configured: enter it in the extension options. Nothing was sent.";
export const SIGNED_OUT = "Vous n'êtes pas connecté à Kairen : connectez-vous (ou entrez KAIREN_API_TOKEN dans les options). Rien n'a été envoyé.";
export const UNAUTHORIZED = "Kairen rejected the API token (401 Unauthorized): check KAIREN_API_TOKEN in the extension options. Nothing else was sent.";

/** Throws when no Kairen URL is configured; called before any request. */
export function requireConfigured(settings: Settings): void {
  if (!settings.baseUrl.trim()) throw new KairenError("missing-url", MISSING_URL);
}

/**
 * The session first; KAIREN_API_TOKEN only when there is no session (signed
 * out, or the check could not tell). Neither throws before anything is sent:
 * "signed-out" when Kairen said so, "network" when the check failed.
 */
export function chooseAuth(settings: Pick<Settings, "token">, session: SessionStatus | "unknown"): Auth {
  if (session === "signed-in") return { kind: "session" };
  const token = settings.token.trim();
  if (token) return { kind: "token", token };
  if (session === "signed-out") throw new KairenError("signed-out", SIGNED_OUT);
  throw new KairenError("network", SESSION_CHECK_FAILED);
}

/** Checks the Kairen session, then chooses how the calls authenticate. */
export async function resolveAuth(settings: Settings, fetch: Fetch): Promise<Auth> {
  requireConfigured(settings);
  let session: SessionStatus | "unknown";
  try {
    session = await checkSession(settings.baseUrl, fetch);
  } catch (error) {
    if (!(error instanceof SessionCheckError)) throw error;
    session = "unknown";
  }
  return chooseAuth(settings, session);
}

/** The project mapped to `hostname`: its own domain or a parent one, the most specific mapping winning. */
export function projectForHost(hostname: string, mappings: readonly DomainMapping[]): string | undefined {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  let best: DomainMapping | undefined;
  for (const mapping of mappings) {
    if ((host === mapping.domain || host.endsWith(`.${mapping.domain}`)) && (!best || mapping.domain.length > best.domain.length)) best = mapping;
  }
  return best?.project;
}

/** The projects the options map to, once each, in their order. */
export function projectsOf(mappings: readonly DomainMapping[]): string[] {
  return [...new Set(mappings.map((m) => m.project))];
}

/** Only a mission blocked on a decision takes an instruction (Kairen answers 409 otherwise). */
export function acceptsInstruction(mission: MissionSummary): boolean {
  return mission.status === "blocked" && !!mission.blocker?.decisionId;
}

/** The text Kairen receives: the remark, then where it was made. */
export function commentText(remark: string, picked: Pick<PickedElement, "url" | "selector">): string {
  return `${remark.trim()}\n\nPage: ${picked.url}\nElement (CSS selector): \`${picked.selector}\`\n\nThe attached screenshot shows the visible tab when the remark was made.`;
}

/** The bytes and type of a `data:<type>;base64,…` URL (what captureVisibleTab returns). */
export function dataUrlBytes(dataUrl: string): { contentType: string; bytes: Uint8Array<ArrayBuffer> } {
  const match = /^data:([\w/+.-]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) throw new KairenError("invalid", "The screenshot could not be read; pick the element again.");
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { contentType: match[1], bytes };
}

/** The request options that authenticate a call: the cookies, or the bearer token and no cookies. */
export function authInit(auth: Auth): { credentials: RequestCredentials; headers: Record<string, string> } {
  return auth.kind === "session" ? { credentials: "include", headers: {} } : { credentials: "omit", headers: { authorization: `Bearer ${auth.token}` } };
}

async function call(settings: Settings, auth: Auth, fetch: Fetch, path: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<Record<string, unknown>> {
  requireConfigured(settings);
  const { credentials, headers } = authInit(auth);
  let response: Response;
  try {
    response = await fetch(`${settings.baseUrl.replace(/\/+$/, "")}${path}`, { ...init, credentials, headers: { ...init.headers, ...headers } });
  } catch {
    throw new KairenError("network", `Kairen could not be reached at ${settings.baseUrl}. Nothing was sent.`);
  }
  if (response.status === 401) throw auth.kind === "session" ? new KairenError("signed-out", SIGNED_OUT) : new KairenError("unauthorized", UNAUTHORIZED);
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await response.json();
    if (parsed && typeof parsed === "object") body = parsed as Record<string, unknown>;
  } catch {
    // A body that is not JSON leaves only the status to report.
  }
  if (!response.ok) {
    const reason = typeof body.error === "string" ? body.error : typeof body.message === "string" ? body.message : response.statusText;
    throw new KairenError("refused", `Kairen answered ${response.status}: ${reason}`);
  }
  return body;
}

function json(body: unknown): RequestInit & { headers: Record<string, string> } {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

export async function listMissions(settings: Settings, auth: Auth, project: string, fetch: Fetch): Promise<MissionSummary[]> {
  const body = await call(settings, auth, fetch, `/api/missions?project=${encodeURIComponent(project)}`);
  return Array.isArray(body.missions) ? (body.missions as MissionSummary[]) : [];
}

export type Attachment = { url: string; name: string };

export async function uploadScreenshot(settings: Settings, auth: Auth, screenshot: string, fetch: Fetch): Promise<Attachment> {
  const { contentType, bytes } = dataUrlBytes(screenshot);
  const extension = contentType === "image/png" ? "png" : "jpg";
  const name = `screenshot.${extension}`;
  const body = await call(settings, auth, fetch, `/api/attachments?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "content-type": contentType },
    body: bytes,
  });
  if (typeof body.url !== "string") throw new KairenError("refused", "Kairen did not return the uploaded screenshot.");
  return { url: body.url, name: typeof body.name === "string" ? body.name : name };
}

/** `POST /api/missions`: what `missionPayload` (tab-context.ts) or `sendComment` built. */
export async function createMission(settings: Settings, auth: Auth, payload: { project: string; request: string; attachments: Attachment[] }, fetch: Fetch): Promise<SendResult> {
  if (!payload.project) throw new KairenError("invalid", "Choose the Kairen project.");
  if (!payload.request.trim()) throw new KairenError("invalid", "The mission has no text.");
  const body = await call(settings, auth, fetch, "/api/missions", json(payload));
  const href = `${settings.baseUrl}${typeof body.href === "string" ? body.href : `/projects/${encodeURIComponent(payload.project)}/missions`}`;
  if (body.kind === "release") return { kind: "release", message: typeof body.message === "string" ? body.message : "Sent to the Release Manager.", href };
  const mission = body.mission as { number?: unknown } | undefined;
  return { kind: "mission", number: typeof mission?.number === "number" ? mission.number : 0, href };
}

/** The mission's block answered with `instruction`: it lands in the mission's activity, and no mission is created. */
export async function addInstruction(
  settings: Settings,
  auth: Auth,
  input: { project: string; mission: MissionSummary; instruction: string; attachment?: Attachment },
  fetch: Fetch,
): Promise<SendResult> {
  const { mission } = input;
  if (!input.instruction.trim()) throw new KairenError("invalid", "The instruction is empty.");
  if (!acceptsInstruction(mission)) throw new KairenError("invalid", `Mission #${mission.number} is not waiting for an instruction.`);
  await call(
    settings,
    auth,
    fetch,
    `/api/missions/${encodeURIComponent(mission.id)}/provide-instruction`,
    json({ decisionId: mission.blocker?.decisionId, instruction: input.instruction, ...(input.attachment ? { attachment: input.attachment } : {}) }),
  );
  return { kind: "instruction", number: mission.number, href: `${settings.baseUrl}/projects/${encodeURIComponent(input.project)}/missions/${mission.number}` };
}

/**
 * Sends the remark: the screenshot first, then the new mission or the
 * instruction that references it. Missing settings or an empty remark send
 * nothing; a refused upload sends nothing more.
 */
export async function sendComment(
  settings: Settings,
  auth: Auth,
  input: { project: string; target: Target; remark: string; picked: PickedElement },
  fetch: Fetch,
): Promise<SendResult> {
  requireConfigured(settings);
  if (!input.remark.trim()) throw new KairenError("invalid", "Write a remark before sending.");
  if (!input.project) throw new KairenError("invalid", "Choose the Kairen project.");
  if (input.target.kind === "instruction" && !acceptsInstruction(input.target.mission)) {
    throw new KairenError("invalid", `Mission #${input.target.mission.number} is not waiting for an instruction.`);
  }
  const text = commentText(input.remark, input.picked);
  const attachment = await uploadScreenshot(settings, auth, input.picked.screenshot, fetch);
  if (input.target.kind === "new") return createMission(settings, auth, { project: input.project, request: text, attachments: [attachment] }, fetch);
  return addInstruction(settings, auth, { project: input.project, mission: input.target.mission, instruction: text, attachment }, fetch);
}

/** The popup's wording for any failure. */
export function errorMessage(error: unknown): string {
  if (error instanceof KairenError) return error.message;
  return `Something went wrong: ${error instanceof Error ? error.message : String(error)}`;
}

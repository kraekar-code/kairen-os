import type { CouncilLogger } from "@/lib/council/logger";
import { AttachmentError, MISSION_ATTACHMENT_LIMITS, parseAttachmentReferences, type AttachmentReference } from "./domain/attachments";
import { MISSION_MODES, type MissionAttachment, type MissionMode, type MissionTrack } from "./domain/types";
import { secretMatches } from "./recommendations-api";
import { NotFoundError, ValidationError, type ControlService } from "./service";
import { errorMessage } from "@/lib/error-message";

/**
 * `POST /api/missions`: a new request submitted from outside the app (a
 * script, an agent session), handled exactly as the "What do you want to work
 * on?" composer handles it — `ControlService.submitRequest`, then the
 * project's advance, so the Product Owner picks it up as it would one typed in
 * Kairen. Not behind the sign-in: the caller sends
 * `Authorization: Bearer $KAIREN_API_TOKEN`, and the mission is created for
 * `KAIREN_API_OWNER_ID`, the owner the token acts as. Without both configured
 * the endpoint stays shut (503); a wrong token is 401. A request with no
 * `Authorization` header acts as the signed-in owner instead, when the route
 * passes `session` (the browser extension logged in to Kairen); signed out, 401.
 *
 * Body: `{ "project": "<slug>", "request": "<text>", "mode"?: "autopilot" | "pair" | "guided", "attachments"?: [{ "url", "name" }] }`.
 * `attachments` are files already in the Blob store (`/api/attachments`),
 * re-checked by `verifyAttachments` before the mission keeps them, as the
 * composer's are; a refused file is a 400.
 * `mode` is the composer's mode picker: `guided` is no track (Kairen asks as
 * it goes); without it, the project's default track applies. 201 with the
 * mission, 200 when the text was a release request (a short command such as
 * "ship it", see `isReleaseRequest`; routed to the Release Manager, as in the
 * composer), 400 a malformed body or a refused request,
 * 404 a project that is not the owner's, 500 anything unexpected.
 */

/**
 * `GET /api/missions?project=<slug>` lists the project's missions (id, number,
 * title, status, blocker, waiting, pull request, corrections);
 * `&number=<n>` returns one mission whole, with its decisions, agent runs
 * (errors included) and activity: what is needed to say why a mission is
 * stuck. Same bearer token and owner as the POST; 400 without `project` or
 * with a `number` that is not a positive integer, 404 an unknown project or
 * mission.
 */

export const MISSION_CREATE_FAILED = "Couldn’t create the mission.";

export interface MissionsApiConfig {
  token: string;
  ownerId: string;
}

/** The token and owner from the environment, or undefined when either is missing. */
export function missionsApiConfig(env: Readonly<Record<string, string | undefined>>): MissionsApiConfig | undefined {
  const token = env.KAIREN_API_TOKEN?.trim();
  const ownerId = env.KAIREN_API_OWNER_ID?.trim();
  return token && ownerId ? { token, ownerId } : undefined;
}

/** The composer's mode as `submitRequest` takes it: undefined the project's default, null no track. */
export function trackOfMode(mode: MissionMode | undefined): MissionTrack | null | undefined {
  if (mode === undefined) return undefined;
  return mode === "guided" ? null : mode;
}

/** Resolves the signed-in owner from the request's session cookie, or undefined when signed out. */
export type SessionOwner = () => Promise<string | undefined>;

/**
 * Who a missions API call acts for. A request with an `Authorization` header
 * must carry `Bearer $KAIREN_API_TOKEN` and acts as KAIREN_API_OWNER_ID. One
 * without the header falls back to the signed-in session when `session` is
 * given (the browser extension, logged in to Kairen); otherwise it is refused.
 */
async function apiOwner(config: MissionsApiConfig | undefined, authorization: string | null, session: SessionOwner | undefined): Promise<{ owner: string } | { response: Response }> {
  if (authorization === null && session) {
    const owner = await session();
    return owner ? { owner } : { response: Response.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  if (!config) return { response: Response.json({ error: "KAIREN_API_TOKEN and KAIREN_API_OWNER_ID are not configured" }, { status: 503 }) };
  if (!secretMatches(config.token, authorization)) return { response: Response.json({ error: "Unauthorized" }, { status: 401 }) };
  return { owner: config.ownerId };
}

type MissionCreator = Pick<ControlService, "submitRequest">;
type MissionReader = Pick<ControlService, "missionList" | "missionReport">;

export async function createMissionResponse(
  service: MissionCreator,
  config: MissionsApiConfig | undefined,
  authorization: string | null,
  request: Request,
  options: {
    advance?: (projectId: string) => void;
    logger?: CouncilLogger;
    /** Checks the referenced files against the store; absent, a body with attachments is refused. */
    verifyAttachments?: (references: AttachmentReference[]) => Promise<MissionAttachment[]>;
    /** The signed-in owner, consulted only when the request has no `Authorization` header. */
    session?: SessionOwner;
  } = {},
): Promise<Response> {
  const who = await apiOwner(config, authorization, options.session);
  if ("response" in who) return who.response;
  const { owner } = who;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ error: "Expected a JSON object" }, { status: 400 });
  const { project, request: text, mode, attachments: rawAttachments } = body as Record<string, unknown>;
  if (typeof project !== "string" || !project.trim()) return Response.json({ error: "Expected project, the project's slug" }, { status: 400 });
  if (typeof text !== "string" || !text.trim()) return Response.json({ error: "Expected request, what you want to work on" }, { status: 400 });
  if (mode !== undefined && !MISSION_MODES.includes(mode as MissionMode)) return Response.json({ error: `Expected mode to be one of ${MISSION_MODES.join(", ")}` }, { status: 400 });

  if (rawAttachments !== undefined && !Array.isArray(rawAttachments)) return Response.json({ error: "Expected attachments to be a list of { url, name }" }, { status: 400 });

  let attachments: MissionAttachment[] = [];
  try {
    const references = rawAttachments ? parseAttachmentReferences(JSON.stringify(rawAttachments), MISSION_ATTACHMENT_LIMITS) : [];
    if (references.length > 0) {
      if (!options.verifyAttachments) throw new AttachmentError("Attachments are not configured");
      attachments = await options.verifyAttachments(references);
    }
  } catch (error) {
    if (error instanceof AttachmentError) return Response.json({ error: error.message }, { status: 400 });
    throw error;
  }

  const slug = project.trim();
  try {
    const { project: created, result } = await service.submitRequest(owner, slug, text, attachments, trackOfMode(mode as MissionMode | undefined));
    options.advance?.(created.id);
    if (result.kind === "release") return Response.json({ kind: "release", message: result.message, href: `/projects/${encodeURIComponent(created.slug)}/releases` });
    const { mission } = result;
    return Response.json(
      {
        kind: "mission",
        mission: { id: mission.id, number: mission.number, title: mission.title, status: mission.status, mode: mission.track ?? "guided" },
        href: `/projects/${encodeURIComponent(created.slug)}/missions/${mission.number}`,
      },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof NotFoundError) return Response.json({ error: error.message }, { status: 404 });
    if (error instanceof ValidationError) return Response.json({ error: error.message }, { status: 400 });
    options.logger?.log("error", "control.api_mission_create_failed", { project: slug, message: errorMessage(error) });
    return Response.json({ error: MISSION_CREATE_FAILED }, { status: 500 });
  }
}

export const MISSION_READ_FAILED = "Couldn’t read the missions.";

export async function readMissionsResponse(service: MissionReader, config: MissionsApiConfig | undefined, authorization: string | null, url: URL, options: { logger?: CouncilLogger; session?: SessionOwner } = {}): Promise<Response> {
  const who = await apiOwner(config, authorization, options.session);
  if ("response" in who) return who.response;
  const { owner } = who;

  const slug = url.searchParams.get("project")?.trim();
  if (!slug) return Response.json({ error: "Expected project, the project's slug" }, { status: 400 });
  const rawNumber = url.searchParams.get("number")?.trim();
  if (rawNumber !== undefined && !/^[1-9]\d*$/.test(rawNumber)) return Response.json({ error: "Expected number to be a positive integer" }, { status: 400 });

  try {
    if (rawNumber === undefined) {
      const { missions } = await service.missionList(owner, slug);
      return Response.json({
        missions: missions.map((m) => ({ id: m.id, number: m.number, title: m.title, status: m.status, mode: m.track ?? "guided", blocker: m.blocker, waiting: m.waiting, pullRequest: m.pullRequest, corrections: m.corrections, updatedAt: m.updatedAt })),
      });
    }
    const { mission, decisions, runs, activity } = await service.missionReport(owner, slug, Number(rawNumber));
    return Response.json({ mission, decisions, runs, activity });
  } catch (error) {
    if (error instanceof NotFoundError) return Response.json({ error: error.message }, { status: 404 });
    options.logger?.log("error", "control.api_mission_read_failed", { project: slug, message: errorMessage(error) });
    return Response.json({ error: MISSION_READ_FAILED }, { status: 500 });
  }
}

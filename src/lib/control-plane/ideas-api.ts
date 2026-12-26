import type { CouncilLogger } from "@/lib/council/logger";
import type { MissionDraftInput } from "./explorations";
import { IdeaConvertedError, NotFoundError, ValidationError, type ControlService } from "./service";
import { errorMessage } from "@/lib/error-message";

/**
 * The HTTP side of ideas (`/api/ideas`, `/api/ideas/[id]`,
 * `/api/ideas/[id]/launch`), apart from authentication so the Node test
 * runner can reach it: GET lists the owner's active ideas newest first, POST
 * saves an exploration as an idea — the Explorer summarizes it, no mission
 * is created. One idea can be read, launched as a mission or deleted.
 *
 * Every error names its case by status: 400 a malformed body, 404 an idea
 * that does not exist or is not the owner's, 409 an idea already converted
 * (with the mission it became), 422 a refusal of the request, 500 anything
 * unexpected.
 */

export const IDEA_SAVE_FAILED = "Couldn’t save this idea. Try again.";
export const IDEA_LOAD_FAILED = "Couldn’t load this idea.";
export const IDEA_LAUNCH_FAILED = "Couldn’t launch the mission. Try again.";
export const IDEA_DELETE_FAILED = "Couldn’t delete this idea. Try again.";

type IdeaService = Pick<ControlService, "ideas" | "saveIdea">;
type IdeaDetailService = Pick<ControlService, "idea" | "launchIdea" | "deleteIdea">;

function message(error: unknown): string {
  return errorMessage(error);
}

/** The shared answer to a known failure, or undefined for one to log as a 500. */
function known(error: unknown): Response | undefined {
  if (error instanceof NotFoundError) return Response.json({ error: error.message }, { status: 404 });
  if (error instanceof IdeaConvertedError) return Response.json({ error: error.message, code: "already_converted", mission: error.idea.mission ?? null }, { status: 409 });
  if (error instanceof ValidationError) return Response.json({ error: error.message, field: error.field }, { status: 422 });
  return undefined;
}

export async function listIdeasResponse(service: IdeaService, ownerId: string): Promise<Response> {
  return Response.json({ ideas: await service.ideas(ownerId) });
}

/** Body: `{ project: "<slug>", exploration: <number> }`. */
export async function createIdeaResponse(service: IdeaService, ownerId: string, request: Request, logger?: CouncilLogger): Promise<Response> {
  let body: { project?: unknown; exploration?: unknown } | null;
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const slug = typeof body?.project === "string" ? body.project.trim() : "";
  const number = typeof body?.exploration === "number" ? body.exploration : Number.NaN;
  if (!slug || !Number.isInteger(number)) return Response.json({ error: "Expected { project: slug, exploration: number }" }, { status: 400 });

  try {
    const { idea } = await service.saveIdea(ownerId, slug, number);
    return Response.json({ idea }, { status: 201 });
  } catch (error) {
    if (error instanceof NotFoundError) return Response.json({ error: error.message }, { status: 404 });
    if (error instanceof ValidationError) return Response.json({ error: error.message }, { status: 422 });
    logger?.log("error", "control.idea_save_failed", { slug, number, message: message(error) });
    return Response.json({ error: IDEA_SAVE_FAILED }, { status: 500 });
  }
}

/** The idea, the exploration it came from and the prefilled mission draft. */
export async function getIdeaResponse(service: IdeaDetailService, ownerId: string, id: string, logger?: CouncilLogger): Promise<Response> {
  try {
    return Response.json(await service.idea(ownerId, id));
  } catch (error) {
    const answer = known(error);
    if (answer) return answer;
    logger?.log("error", "control.idea_load_failed", { id, message: message(error) });
    return Response.json({ error: IDEA_LOAD_FAILED }, { status: 500 });
  }
}

function lines(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  if (typeof value === "string") return value.split("\n");
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) return value as string[];
  return undefined;
}

/**
 * Body, optional: the mission as the human edited it, `{ title, request,
 * acceptanceCriteria?, impactedAreas?, outOfScope?, mockups? }` (lists as
 * arrays or one item per line; `mockups`: the ids of the exploration's
 * mockups to carry, the most recent one when absent). Without a body the
 * prefilled draft is launched.
 */
export async function launchIdeaResponse(service: IdeaDetailService, ownerId: string, id: string, request: Request, logger?: CouncilLogger): Promise<Response> {
  let draft: MissionDraftInput | undefined;
  const text = await request.text();
  if (text.trim()) {
    let body: Record<string, unknown> | null;
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      return Response.json({ error: "Expected a JSON body" }, { status: 400 });
    }
    const title = body?.title ?? "";
    const acceptanceCriteria = lines(body?.acceptanceCriteria);
    const impactedAreas = lines(body?.impactedAreas);
    const outOfScope = lines(body?.outOfScope);
    const mockups = body?.mockups;
    const validMockups = mockups === undefined || (Array.isArray(mockups) && mockups.every((item) => typeof item === "string"));
    if (typeof title !== "string" || typeof body?.request !== "string" || !acceptanceCriteria || !impactedAreas || !outOfScope || !validMockups) {
      return Response.json({ error: "Expected { title: string, request: string, acceptanceCriteria?, impactedAreas?, outOfScope?, mockups?: string[] }" }, { status: 400 });
    }
    draft = { title, request: body.request, acceptanceCriteria, impactedAreas, outOfScope, ...(mockups === undefined ? {} : { mockups: mockups as string[] }) };
  }

  try {
    const { idea, mission } = await service.launchIdea(ownerId, id, draft);
    return Response.json({ idea, mission: { id: mission.id, number: mission.number, title: mission.title } }, { status: 201 });
  } catch (error) {
    const answer = known(error);
    if (answer) return answer;
    logger?.log("error", "control.idea_launch_failed", { id, message: message(error) });
    return Response.json({ error: IDEA_LAUNCH_FAILED }, { status: 500 });
  }
}

export async function deleteIdeaResponse(service: IdeaDetailService, ownerId: string, id: string, logger?: CouncilLogger): Promise<Response> {
  try {
    await service.deleteIdea(ownerId, id);
    return new Response(null, { status: 204 });
  } catch (error) {
    const answer = known(error);
    if (answer) return answer;
    logger?.log("error", "control.idea_delete_failed", { id, message: message(error) });
    return Response.json({ error: IDEA_DELETE_FAILED }, { status: 500 });
  }
}

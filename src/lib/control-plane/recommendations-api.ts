import { timingSafeEqual } from "node:crypto";
import type { CouncilLogger } from "@/lib/council/logger";
import type { Orchestrator } from "./orchestrator";
import { NotFoundError, ValidationError, type ControlService } from "./service";
import { errorMessage } from "@/lib/error-message";

/**
 * The HTTP side of cost recommendations (`GET /api/recommendations`), apart
 * from authentication so the Node test runner can reach it. Query:
 * `project=<slug>` narrows to one project, `mission=<number>` (with
 * `project`) to one mission. 400 a malformed query, 404 a project or mission
 * that does not exist or is not the owner's, 500 anything unexpected.
 */

export const RECOMMENDATIONS_LOAD_FAILED = "Couldn’t load the recommendations.";

type RecommendationService = Pick<ControlService, "recommendations">;

export async function listRecommendationsResponse(service: RecommendationService, ownerId: string, url: string, logger?: CouncilLogger): Promise<Response> {
  const query = new URL(url).searchParams;
  const project = query.get("project")?.trim() || undefined;
  const rawMission = query.get("mission");
  const mission = rawMission === null ? undefined : Number(rawMission);
  if (mission !== undefined && (!Number.isInteger(mission) || mission < 1)) return Response.json({ error: "Expected mission to be a mission number" }, { status: 400 });
  if (mission !== undefined && !project) return Response.json({ error: "Expected project with mission" }, { status: 400 });

  try {
    return Response.json({ recommendations: await service.recommendations(ownerId, { project, mission }) });
  } catch (error) {
    if (error instanceof NotFoundError) return Response.json({ error: error.message }, { status: 404 });
    if (error instanceof ValidationError) return Response.json({ error: error.message }, { status: 400 });
    logger?.log("error", "control.recommendations_load_failed", { project, mission, message: errorMessage(error) });
    return Response.json({ error: RECOMMENDATIONS_LOAD_FAILED }, { status: 500 });
  }
}

export const RECOMMENDATION_EXPLORATION_FAILED = "Couldn’t open the exploration. Try again.";

type RecommendationExplorationService = Pick<ControlService, "exploreRecommendation">;

/**
 * `POST /api/recommendations/<id>/exploration`: opens the recommendation's
 * exploration (`ControlService.exploreRecommendation`); no mission is
 * created. 201 with the new exploration, 200 with the one already opened
 * from it, `href` its page either way; 404 a recommendation that is not the
 * owner's, 400 a refusal (an archived project…), 500 anything unexpected.
 */
export async function exploreRecommendationResponse(service: RecommendationExplorationService, ownerId: string, id: string, logger?: CouncilLogger): Promise<Response> {
  try {
    const { project, exploration, created } = await service.exploreRecommendation(ownerId, id);
    const body = {
      created,
      projectId: project.id,
      projectSlug: project.slug,
      exploration: { id: exploration.id, number: exploration.number },
      href: `/projects/${encodeURIComponent(project.slug)}/explore/${exploration.number}`,
    };
    return Response.json(body, { status: created ? 201 : 200 });
  } catch (error) {
    if (error instanceof NotFoundError) return Response.json({ error: error.message }, { status: 404 });
    if (error instanceof ValidationError) return Response.json({ error: error.message }, { status: 400 });
    logger?.log("error", "control.recommendation_exploration_failed", { id, message: errorMessage(error) });
    return Response.json({ error: RECOMMENDATION_EXPLORATION_FAILED }, { status: 500 });
  }
}

type RecommendationProcessor =Pick<Orchestrator, "processDueRecommendationJobs">;

/** Whether `authorization` is exactly `Bearer <expected>`, in constant time: how Vercel Cron and Kairen's scheduled callers prove themselves. */
export function secretMatches(expected: string, authorization: string | null): boolean {
  const given = Buffer.from(authorization ?? "");
  const wanted = Buffer.from(`Bearer ${expected}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/**
 * The scheduled processor (`GET /api/cron/recommendations`, called by Vercel
 * Cron as vercel.json sets): runs the analysis jobs due across every project,
 * so that a job whose background run was lost never waits on its project
 * advancing again. Vercel sends `Authorization: Bearer $CRON_SECRET`; without
 * a configured secret the endpoint stays shut (503), a wrong one is 401.
 */
export async function processRecommendationJobsResponse(processor: RecommendationProcessor, secret: string | undefined, authorization: string | null, logger?: CouncilLogger): Promise<Response> {
  if (!secret) return Response.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  if (!secretMatches(secret, authorization)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const processed = await processor.processDueRecommendationJobs();
    if (processed > 0) logger?.log("info", "control.recommendations_processed", { processed });
    return Response.json({ processed });
  } catch (error) {
    logger?.log("error", "control.recommendations_process_failed", { message: errorMessage(error) });
    return Response.json({ error: "Couldn’t process the recommendation jobs." }, { status: 500 });
  }
}

import type { CouncilLogger } from "@/lib/council/logger";
import { secretMatches } from "./recommendations-api";
import type { ControlService } from "./service";
import { errorMessage } from "@/lib/error-message";

/**
 * The HTTP side of the scheduled advance (`/api/cron/advance`), apart from
 * the route so the Node test runner can reach it. Kairen otherwise advances a
 * project only when someone opens it or gives a command, so without this call
 * nothing moves at night: no merge, no next mission. Its callers (Vercel Cron,
 * a scheduled GitHub workflow, any scheduler) send
 * `Authorization: Bearer $CRON_SECRET`; without a configured secret the
 * endpoint stays shut (503), a wrong one is 401.
 */

type ScheduledAdvancer = Pick<ControlService, "advanceProjectsInFlight">;
type MergeFollowUp = Pick<ControlService, "advanceProjectsAfterMerge">;

export async function advanceProjectsResponse(service: ScheduledAdvancer, secret: string | undefined, authorization: string | null, logger?: CouncilLogger): Promise<Response> {
  if (!secret) return Response.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  if (!secretMatches(secret, authorization)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const result = await service.advanceProjectsInFlight();
    if (result.advanced + result.failed + result.skipped > 0) logger?.log("info", "control.scheduled_advance", result);
    return Response.json(result);
  } catch (error) {
    logger?.log("error", "control.scheduled_advance_failed", { message: errorMessage(error) });
    return Response.json({ error: "Couldn’t advance the projects." }, { status: 500 });
  }
}

/**
 * The follow-up pass after an automatic merge (`/api/cron/merge-queue`): same
 * secret as the scheduled advance, but it only advances the projects waiting
 * on the base branch's CI after a merge (`advanceProjectsAfterMerge`).
 */
export async function mergeFollowUpResponse(service: MergeFollowUp, secret: string | undefined, authorization: string | null, logger?: CouncilLogger): Promise<Response> {
  if (!secret) return Response.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  if (!secretMatches(secret, authorization)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const result = await service.advanceProjectsAfterMerge();
    if (result.advanced + result.failed > 0) logger?.log("info", "control.merge_follow_up", result);
    return Response.json(result);
  } catch (error) {
    logger?.log("error", "control.merge_follow_up_failed", { message: errorMessage(error) });
    return Response.json({ error: "Couldn’t advance the merge queues." }, { status: 500 });
  }
}

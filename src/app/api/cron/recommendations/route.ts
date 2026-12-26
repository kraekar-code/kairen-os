import { processRecommendationJobsResponse } from "@/lib/control-plane/recommendations-api";
import { getControlPlane } from "@/lib/control-plane/runtime";

/**
 * The scheduled processor of cost analysis jobs (recommendations-api.ts),
 * called by Vercel Cron on the schedule vercel.json sets. Not behind the
 * sign-in: Vercel proves the call with CRON_SECRET in the Authorization header.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  const { orchestrator, logger } = getControlPlane();
  return processRecommendationJobsResponse(orchestrator, process.env.CRON_SECRET?.trim() || undefined, request.headers.get("authorization"), logger);
}

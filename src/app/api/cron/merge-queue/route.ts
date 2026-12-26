import { mergeFollowUpResponse } from "@/lib/control-plane/advance-api";
import { getControlPlane } from "@/lib/control-plane/runtime";

/**
 * The follow-up pass after an automatic merge (advance-api.ts): every two
 * minutes, advances the projects waiting on the base branch's CI after a
 * merge, so the next pull request merges without waiting for the ten-minute
 * advance. Callers prove themselves with CRON_SECRET, like /api/cron/advance.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function handle(request: Request) {
  const { service, logger } = getControlPlane();
  return mergeFollowUpResponse(service, process.env.CRON_SECRET?.trim() || undefined, request.headers.get("authorization"), logger);
}

export const GET = handle;
export const POST = handle;

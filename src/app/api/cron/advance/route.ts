import { advanceProjectsResponse } from "@/lib/control-plane/advance-api";
import { getControlPlane } from "@/lib/control-plane/runtime";

/**
 * The scheduled advance (advance-api.ts): syncs and advances every project
 * with work in flight, so missions move while nobody has Kairen open. Not
 * behind the sign-in: callers prove themselves with CRON_SECRET in the
 * Authorization header. GET for Vercel Cron, POST for other schedulers.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function handle(request: Request) {
  const { service, logger } = getControlPlane();
  return advanceProjectsResponse(service, process.env.CRON_SECRET?.trim() || undefined, request.headers.get("authorization"), logger);
}

export const GET = handle;
export const POST = handle;

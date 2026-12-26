import { getControlPlane } from "@/lib/control-plane/runtime";
import { ideaLabEnabled } from "@/lib/feature-flags";
import { processIdeaLabResponse } from "@/lib/idea-lab/processor";
import { ideaLabProcessorDeps } from "@/lib/idea-lab/runtime";

/**
 * Idea Lab's processing queue (lib/idea-lab/processor.ts), called by Vercel
 * Cron every 5 minutes as vercel.json sets. Not behind the sign-in: callers
 * prove themselves with CRON_SECRET in the Authorization header. GET for
 * Vercel Cron, POST for other schedulers. Does nothing while the `idea-lab`
 * flag is off.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function handle(request: Request) {
  return processIdeaLabResponse(() => ideaLabProcessorDeps(), process.env.CRON_SECRET?.trim() || undefined, request.headers.get("authorization"), getControlPlane().logger, ideaLabEnabled());
}

export const GET = handle;
export const POST = handle;

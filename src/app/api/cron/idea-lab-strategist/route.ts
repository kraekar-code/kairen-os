import { getControlPlane } from "@/lib/control-plane/runtime";
import { ideaLabEnabled } from "@/lib/feature-flags";
import { ideaLabSynthesisDeps } from "@/lib/idea-lab/runtime";
import { synthesizeIdeaLabResponse } from "@/lib/idea-lab/synthesis";

/**
 * Idea Lab's weekly synthesis (lib/idea-lab/synthesis.ts), called by Vercel
 * Cron on Sunday at 18:00 and 19:00 UTC as vercel.json sets: one of the two
 * is 20:00 Europe/Paris whatever the daylight saving time, and the other
 * finds its period synthesised already. Not behind the sign-in: callers
 * prove themselves with CRON_SECRET in the Authorization header. GET for
 * Vercel Cron, POST for other schedulers. Does nothing while the `idea-lab`
 * flag is off.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

async function handle(request: Request) {
  return synthesizeIdeaLabResponse(() => ideaLabSynthesisDeps(), process.env.CRON_SECRET?.trim() || undefined, request.headers.get("authorization"), getControlPlane().logger, ideaLabEnabled());
}

export const GET = handle;
export const POST = handle;

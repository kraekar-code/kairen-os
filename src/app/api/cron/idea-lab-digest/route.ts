import { getControlPlane } from "@/lib/control-plane/runtime";
import { ideaLabLaunchEnabled } from "@/lib/feature-flags";
import { ideaLabDigestResponse } from "@/lib/idea-lab/digest";
import { ideaLabDigestDeps } from "@/lib/idea-lab/runtime";

/**
 * Idea Lab's Monday digest on Telegram (lib/idea-lab/digest.ts), called by
 * Vercel Cron on Monday at 06:00 and 07:00 UTC as vercel.json sets: the one
 * that is 08:00 Europe/Paris sends, the other is either an hour early (it
 * waits) or finds the synthesis announced already. Not behind the sign-in:
 * callers prove themselves with CRON_SECRET in the Authorization header. GET
 * for Vercel Cron, POST for other schedulers. Sends nothing while the
 * "idea-lab-launch" feature flag is off.
 */

export const dynamic = "force-dynamic";

async function handle(request: Request) {
  return ideaLabDigestResponse(() => ideaLabDigestDeps(), process.env.CRON_SECRET?.trim() || undefined, request.headers.get("authorization"), getControlPlane().logger, ideaLabLaunchEnabled());
}

export const GET = handle;
export const POST = handle;

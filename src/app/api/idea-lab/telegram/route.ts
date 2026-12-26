import { deploymentEnvironment } from "@/lib/accounts";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { ideaLabEnabled } from "@/lib/feature-flags";
import { getIdeaLabStore } from "@/lib/idea-lab/runtime";
import { handleTelegramWebhook } from "@/lib/idea-lab/webhook";

/**
 * The Idea Lab bot's Telegram webhook (lib/idea-lab/webhook.ts). Not behind
 * the sign-in: Telegram proves the call with IDEA_LAB_TELEGRAM_WEBHOOK_SECRET
 * in its secret-token header, and only the owner's messages are read.
 * Not found while the `idea-lab` flag is off.
 */

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!ideaLabEnabled()) return Response.json({ error: "Not found" }, { status: 404 });
  return handleTelegramWebhook(request, { env: deploymentEnvironment(), store: getIdeaLabStore, logger: getControlPlane().logger });
}

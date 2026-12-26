import { handleGithubWebhook } from "@/lib/control-plane/github/webhook";
import { getControlPlane } from "@/lib/control-plane/runtime";

/**
 * GitHub's repository webhook for the branch map (lib/control-plane/github/webhook.ts).
 * Not behind the sign-in: GitHub signs each delivery with GITHUB_WEBHOOK_SECRET.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  return handleGithubWebhook(request, { secret: process.env.GITHUB_WEBHOOK_SECRET, store: getControlPlane().store });
}

import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedIdentity } from "@/lib/auth/server";
import { finishGitHubConnect } from "@/lib/control-plane/github/connect";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { callbackUri, CONNECT_COOKIE, kairenOrigin } from "../_connect";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Where GitHub sends the browser back: keeps who the person is on GitHub, then opens the settings with what happened. */
export async function GET(request: NextRequest) {
  const origin = kairenOrigin(request);
  const identity = await getAuthenticatedIdentity();
  if (!identity) return NextResponse.redirect(new URL("/login", origin), 303);
  const { githubConnect, store, logger } = getControlPlane();
  if (!githubConnect) return Response.json({ error: "Not found" }, { status: 404 });
  const outcome = await finishGitHubConnect(githubConnect, { ownerId: identity.id, params: request.nextUrl.searchParams, verifier: request.cookies.get(CONNECT_COOKIE)?.value, redirectUri: callbackUri(request) });
  if (outcome.ok) await store.saveGitHubIdentity(identity.id, outcome.identity);
  else if (outcome.notice === "failed") logger.log("warn", "control.github_connect_failed", { reason: outcome.reason });
  const response = NextResponse.redirect(new URL(`/settings/connection?github=${outcome.ok ? "connected" : outcome.notice}`, origin), 303);
  response.headers.set("Cache-Control", "no-store");
  response.cookies.set(CONNECT_COOKIE, "", { path: "/api/github", maxAge: 0 });
  return response;
}

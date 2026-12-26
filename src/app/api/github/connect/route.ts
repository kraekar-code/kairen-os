import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedIdentity } from "@/lib/auth/server";
import { startGitHubConnect } from "@/lib/control-plane/github/connect";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { callbackUri, CONNECT_COOKIE, kairenOrigin } from "../_connect";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** "Connect GitHub" (lib/control-plane/github/connect.ts): sends the signed-in person to GitHub. Only where accounts are separate. */
export async function GET(request: NextRequest) {
  const origin = kairenOrigin(request);
  const identity = await getAuthenticatedIdentity();
  if (!identity) return NextResponse.redirect(new URL("/login", origin), 303);
  const { githubConnect } = getControlPlane();
  if (!githubConnect) return Response.json({ error: "Not found" }, { status: 404 });
  const { url, verifier } = startGitHubConnect(githubConnect, identity.id, callbackUri(request));
  const response = NextResponse.redirect(url, 303);
  response.headers.set("Cache-Control", "no-store");
  response.cookies.set(CONNECT_COOKIE, verifier, { httpOnly: true, sameSite: "lax", secure: origin.startsWith("https:"), path: "/api/github", maxAge: 600 });
  return response;
}

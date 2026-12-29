import type { NextRequest } from "next/server";
import { connectionDeps, tokenResponse } from "@/lib/connector/http";
import { getControlPlane } from "@/lib/control-plane/runtime";

export const dynamic = "force-dynamic";

/** A code, or a refresh token, for new tokens. */
export async function POST(request: NextRequest) {
  const secret = process.env.AUTH_SECRET;
  if (!secret) return Response.json({ error: "temporarily_unavailable" }, { status: 503 });
  return tokenResponse(request, request.nextUrl.origin, connectionDeps(getControlPlane().store, secret));
}

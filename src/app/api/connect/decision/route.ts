import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { getAuthenticatedIdentity } from "@/lib/auth/server";
import { decisionResponse } from "@/lib/connector/http";

export const dynamic = "force-dynamic";

/** Allow or Cancel, on /connect/authorize. The session cookie is SameSite=Lax, and the Origin header is checked. */
export async function POST(request: NextRequest) {
  const form = await request.formData();
  const identity = await getAuthenticatedIdentity();
  return decisionResponse({
    from: request.headers.get("origin"),
    origin: request.nextUrl.origin,
    param: (name) => {
      const value = form.get(name);
      return typeof value === "string" ? value : undefined;
    },
    owner: identity && { id: identity.id, ...(identity.email ? { email: identity.email } : {}), ...(identity.login ? { login: identity.login } : {}) },
    secret: process.env.AUTH_SECRET,
    id: randomUUID(),
    now: Date.now(),
  });
}

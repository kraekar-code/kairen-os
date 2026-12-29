import { NextResponse, type NextRequest } from "next/server";
import { desktopCodeOutcome } from "@/lib/auth/desktop-handoff";
import { getAuthenticatedIdentity } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

/**
 * The confirmation on /desktop/connect: issues the one-time code and hands it
 * to the app through `kairen://auth` (`desktopCodeOutcome`). Only a
 * same-origin form post of a signed-in owner gets one: the Origin header is
 * checked, and the session cookie is SameSite=Lax.
 */
export async function POST(request: NextRequest) {
  const identity = await getAuthenticatedIdentity();
  const outcome = desktopCodeOutcome({
    origin: request.headers.get("origin"),
    appOrigin: request.nextUrl.origin,
    challenge: (await request.formData()).get("challenge"),
    // With separate accounts nobody has an address here, and there is no Mac app.
    identity: identity?.email ? { ...identity, email: identity.email } : null,
    secret: process.env.AUTH_SECRET,
    now: Date.now(),
  });
  if (outcome.status !== 303) return new NextResponse(outcome.status === 403 ? "Forbidden" : "This sign-in link is not valid. Start again from the Kairen app.", { status: outcome.status });
  return new NextResponse(null, { status: 303, headers: { Location: outcome.location, "Cache-Control": "no-store" } });
}

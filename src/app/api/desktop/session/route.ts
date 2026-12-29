import { encode } from "next-auth/jwt";
import { NextResponse, type NextRequest } from "next/server";
import { redeemDesktopCode } from "@/lib/auth/desktop-handoff";
import { memberStore } from "@/lib/auth/member-store";
import { isAdmitted } from "@/lib/auth/membership";

export const dynamic = "force-dynamic";

/** Auth.js's default session lifetime, which the cookie set here keeps. */
const SESSION_MAX_AGE_S = 30 * 24 * 60 * 60;

/**
 * Step 3 of the macOS app's sign-in (`lib/auth/desktop-handoff.ts`), opened
 * in the app's web view: a valid code and verifier become the same session
 * cookie a Google sign-in sets (the token `auth.ts`'s jwt callback builds), so
 * every page and the proxy treat the app like the browser.
 */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const secret = process.env.AUTH_SECRET;
  const failed = NextResponse.redirect(new URL("/login?error=Desktop", request.nextUrl.origin));
  if (!secret) return failed;
  const identity = redeemDesktopCode({ code: params.get("code") ?? "", verifier: params.get("verifier") ?? "", secret, now: Date.now() });
  if (!identity || !(await isAdmitted(identity, memberStore))) return failed;

  const secure = request.nextUrl.protocol === "https:";
  const cookieName = `${secure ? "__Secure-" : ""}authjs.session-token`;
  const token = await encode({
    salt: cookieName,
    secret,
    maxAge: SESSION_MAX_AGE_S,
    token: { sub: identity.id, name: identity.name, email: identity.email, picture: identity.image, kairenUserId: identity.id },
  });
  const response = NextResponse.redirect(new URL("/", request.nextUrl.origin));
  response.headers.set("Cache-Control", "no-store");
  response.cookies.set(cookieName, token, { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: SESSION_MAX_AGE_S });
  return response;
}

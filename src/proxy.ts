import { NextResponse } from "next/server";
import NextAuth from "next-auth";
import { authConfig } from "@/auth.config";
import { separateAccounts } from "@/lib/accounts";
import { isAllowedEmail, sanitizeCallbackPath } from "@/lib/auth/access";

const { auth } = NextAuth(authConfig);

export default auth((request) => {
  const user = request.auth?.user;
  // With separate accounts, whether someone is still invited is the store's to say: every page and action asks it (lib/auth/server.ts).
  const authorized = Boolean(user?.id && (separateAccounts() || isAllowedEmail(user.email, process.env.KAIREN_ALLOWED_EMAILS)));
  if (authorized) return NextResponse.next();

  const loginUrl = new URL("/login", request.nextUrl.origin);
  loginUrl.searchParams.set(
    "callbackUrl",
    sanitizeCallbackPath(`${request.nextUrl.pathname}${request.nextUrl.search}`),
  );
  return NextResponse.redirect(loginUrl);
});

export const config = {
  matcher: ["/", "/projects/:path*", "/missions", "/pull-requests", "/agents", "/activity", "/costs", "/idea-lab", "/idea-lab/:path*","/m", "/m/:path*", "/desktop/connect", "/connect/authorize", "/mac-app", "/settings/:path*", "/veqi", "/veqi/:path*"],
};

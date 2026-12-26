import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { isAllowedEmail, sanitizeCallbackPath } from "@/lib/auth/access";

export default auth((request) => {
  const user = request.auth?.user;
  const authorized = Boolean(user?.id && isAllowedEmail(user.email, process.env.KAIREN_ALLOWED_EMAILS));
  if (authorized) return NextResponse.next();

  const loginUrl = new URL("/login", request.nextUrl.origin);
  loginUrl.searchParams.set(
    "callbackUrl",
    sanitizeCallbackPath(`${request.nextUrl.pathname}${request.nextUrl.search}`),
  );
  return NextResponse.redirect(loginUrl);
});

export const config = {
  matcher: ["/", "/projects/:path*", "/missions", "/pull-requests", "/agents", "/activity", "/costs", "/idea-lab", "/idea-lab/:path*","/m", "/m/:path*", "/desktop/connect", "/mac-app", "/extension", "/settings/:path*", "/veqi", "/veqi/:path*"],
};

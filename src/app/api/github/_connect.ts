import type { NextRequest } from "next/server";

/** Holds the browser's half of the connection while the person is on GitHub. */
export const CONNECT_COOKIE = "kairen_github_connect";

/** Kairen's address as GitHub must send the browser back to it. */
export function kairenOrigin(request: NextRequest): string {
  try {
    return new URL(process.env.KAIREN_PUBLIC_URL?.trim() || request.url).origin;
  } catch {
    return new URL(request.url).origin;
  }
}

export const callbackUri = (request: NextRequest) => `${kairenOrigin(request)}/api/github/callback`;

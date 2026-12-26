import { secretMatches } from "@/lib/control-plane/recommendations-api";

/**
 * Who may ask for an attachment upload token. A request carrying an
 * `Authorization` header is an API caller (the browser extension): it must
 * present `Bearer $KAIREN_API_TOKEN`, and the session is never consulted.
 * A request without one falls back to the signed-in session.
 */
export type UploadAuth = "denied" | "bearer" | "session";

export function uploadAuth(authorization: string | null, env: Readonly<Record<string, string | undefined>>): UploadAuth {
  if (authorization === null) return "session";
  const token = env.KAIREN_API_TOKEN?.trim();
  return token && secretMatches(token, authorization) ? "bearer" : "denied";
}

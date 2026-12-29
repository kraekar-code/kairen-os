export class AuthenticationRequiredError extends Error {
  constructor(message = "Authentication required") {
    super(message);
    this.name = "AuthenticationRequiredError";
  }
}

export function normalizeEmail(value: string | null | undefined): string | null {
  if (!value) return null;
  const normalized = value.normalize("NFKC").trim().toLowerCase();
  return normalized || null;
}

export function parseAllowedEmails(raw: string | null | undefined): Set<string> {
  const allowed = new Set<string>();
  for (const candidate of (raw ?? "").split(",")) {
    const normalized = normalizeEmail(candidate);
    if (normalized) allowed.add(normalized);
  }
  return allowed;
}

/** Fail closed if the allowlist is empty or the email is missing. */
export function isAllowedEmail(email: string | null | undefined, rawAllowlist: string | null | undefined): boolean {
  const normalized = normalizeEmail(email);
  return normalized !== null && parseAllowedEmails(rawAllowlist).has(normalized);
}

/** Areas of the app a sign-in may return to: the control center, the mobile app, and the pages that let an app in. */
const CALLBACK_AREAS = ["/projects", "/m", "/desktop/connect", "/connect/authorize"];

/**
 * The page to return to after login. Only in-app paths are accepted — the
 * dashboard, a project page or a mobile page — which preserves protected
 * deep links while preventing callbackUrl from becoming an open redirect.
 */
export function sanitizeCallbackPath(value: string | null | undefined): string {
  const fallback = "/";
  if (!value || !value.startsWith("/") || value.startsWith("//")) return fallback;

  try {
    const url = new URL(value, "https://kairen.local");
    if (url.origin !== "https://kairen.local") return fallback;
    const allowed = url.pathname === "/" || CALLBACK_AREAS.some((area) => url.pathname === area || url.pathname.startsWith(`${area}/`));
    if (!allowed) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}

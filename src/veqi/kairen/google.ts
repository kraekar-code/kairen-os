import { isAllowedEmail } from "@/lib/auth/access";
import { runtimeFlagEnvironment } from "@/lib/control-plane/domain/flag-value";
import type { VerifiedIdentity } from "@/veqi/core/accounts";
import { allowedExtensionRedirect as extensionRedirectAllowed, extensionIds, GoogleSignIn, type GoogleProfile } from "@/veqi/core/google-signin";
import { KAIREN_IDENTITY_PROVIDER } from "./connector";

/**
 * Veqi's own Google sign-in, as Kairen's deployment hosts it. Veqi is its
 * own OAuth client (`VEQI_GOOGLE_CLIENT_ID`/`_SECRET`, else Kairen's Google
 * client), seals with `VEQI_SECRET` (else `AUTH_SECRET`), and hands codes
 * only to the browser extensions it allows.
 */

export const GOOGLE_IDENTITY_PROVIDER = "google";

/** Whether an extension may receive a sign-in (`VEQI_EXTENSION_IDS`; production requires the list). */
export function allowedExtensionRedirect(redirect: URL, env: Readonly<Record<string, string | undefined>>): boolean {
  return extensionRedirectAllowed(redirect, extensionIds(env.VEQI_EXTENSION_IDS), runtimeFlagEnvironment(env) === "production");
}

/** Veqi's Google sign-in, or undefined when no Google client or no secret is configured. */
export function googleSignInFromEnv(env: Readonly<Record<string, string | undefined>>, fetchImpl?: typeof fetch): GoogleSignIn | undefined {
  const clientId = env.VEQI_GOOGLE_CLIENT_ID?.trim() || env.AUTH_GOOGLE_ID?.trim();
  const clientSecret = env.VEQI_GOOGLE_CLIENT_SECRET?.trim() || env.AUTH_GOOGLE_SECRET?.trim();
  const secret = env.VEQI_SECRET?.trim() || env.AUTH_SECRET?.trim();
  if (!clientId || !clientSecret || !secret || secret.length < 32) return undefined;
  return new GoogleSignIn({ clientId, clientSecret, secret, allowRedirect: (redirect) => allowedExtensionRedirect(redirect, env), ...(fetchImpl ? { fetch: fetchImpl } : {}) });
}

/** Where Google sends the browser back: `VEQI_PUBLIC_URL`'s, else this request's origin. It must be registered on the Google client. */
export function googleCallbackUrl(request: Request, env: Readonly<Record<string, string | undefined>>): string {
  const base = env.VEQI_PUBLIC_URL?.trim() || new URL(request.url).origin;
  return `${base.replace(/\/+$/, "")}/api/veqi/v1/auth/google/callback`;
}

/**
 * The identity a Google sign-in proves. Kairen's owner id for a Google account
 * is `google_<sub>`, so the same person is that Kairen owner too, but only
 * while Kairen admits the email (`KAIREN_ALLOWED_EMAILS`): Veqi never opens
 * Kairen to someone Kairen would refuse.
 */
export function googleIdentity(profile: GoogleProfile, env: Readonly<Record<string, string | undefined>>): VerifiedIdentity {
  const kairen = isAllowedEmail(profile.email, env.KAIREN_ALLOWED_EMAILS) ? [{ provider: KAIREN_IDENTITY_PROVIDER, subject: `google_${profile.sub}` }] : [];
  return { provider: GOOGLE_IDENTITY_PROVIDER, subject: profile.sub, email: profile.email, ...(profile.name ? { displayName: profile.name } : {}), aliases: kairen };
}

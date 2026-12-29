import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
/** Who the app signs in as. It works with shared accounts only, where everyone has an address. */
export interface DesktopIdentity {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
}

/**
 * Signing in the macOS app (Tauri). Google refuses its sign-in inside an
 * embedded web view, so the app signs in through the browser, PKCE-style:
 *
 * 1. The app keeps a random `verifier` and opens `/desktop/connect?challenge=…`
 *    in the browser, where the owner is (or gets) signed in to Kairen.
 * 2. Kairen answers with `kairen://auth?code=…`: the owner's identity and the
 *    challenge, encrypted under AUTH_SECRET, valid for `CODE_TTL_MS`.
 * 3. The app's web view opens `/api/desktop/session?code=…&verifier=…`, which
 *    sets the session cookie only when the verifier hashes to the challenge.
 *
 * A code alone is worthless: another app that grabs `kairen://` never has the
 * verifier. Nothing is stored; a code expires instead of being consumed.
 */

export const CODE_TTL_MS = 60_000;
/** RFC 7636: 43 to 128 characters of base64url, the challenge exactly 43 (SHA-256). */
const VERIFIER_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const VERSION = 1;

interface CodePayload {
  v: number;
  id: string;
  email: string;
  name: string | null;
  image: string | null;
  ch: string;
  exp: number;
}

function key(secret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "kairen", "desktop-handoff-v1", 32));
}

export function isChallenge(value: string | null | undefined): value is string {
  return typeof value === "string" && CHALLENGE_PATTERN.test(value);
}

/** The S256 challenge of a verifier: base64url(SHA-256(verifier)). */
export function challengeOf(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** The one-time code the browser hands to the app through `kairen://auth`. */
export function issueDesktopCode(input: { identity: DesktopIdentity; challenge: string; secret: string; now: number }): string {
  const { identity, challenge, secret, now } = input;
  if (!isChallenge(challenge)) throw new Error("invalid challenge");
  const payload: CodePayload = { v: VERSION, id: identity.id, email: identity.email, name: identity.name, image: identity.image, ch: challenge, exp: now + CODE_TTL_MS };
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  const sealed = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url");
}

/**
 * The identity a code was issued for, or null when the code is malformed,
 * forged, expired, or the verifier does not match its challenge. Whether
 * it is still admitted is the caller's to check. Never throws.
 */
export function redeemDesktopCode(input: { code: string; verifier: string; secret: string; now: number }): DesktopIdentity | null {
  const { code, verifier, secret, now } = input;
  if (!VERIFIER_PATTERN.test(verifier)) return null;
  let payload: CodePayload;
  try {
    const raw = Buffer.from(code, "base64url");
    if (raw.length < 12 + 16 + 1) return null;
    const decipher = createDecipheriv("aes-256-gcm", key(secret), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    payload = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8")) as CodePayload;
  } catch {
    return null;
  }
  if (payload.v !== VERSION || typeof payload.exp !== "number" || now > payload.exp) return null;
  const expected = Buffer.from(payload.ch);
  const actual = Buffer.from(challengeOf(verifier));
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  if (!payload.id || !payload.email) return null;
  return { id: payload.id, email: payload.email, name: payload.name ?? null, image: payload.image ?? null };
}

/** Where the browser sends the code: the app's registered URL scheme. */
export function desktopCallbackUrl(code: string): string {
  return `kairen://auth?code=${encodeURIComponent(code)}`;
}

export type DesktopCodeOutcome = { status: 400 | 403 } | { status: 303; location: string };

/**
 * What the confirmation post on /desktop/connect answers: 403 unless it comes
 * from Kairen's own origin, 400 for a bad challenge, back to the confirmation
 * page without a session, else the app's URL with a fresh code.
 */
export function desktopCodeOutcome(input: { origin: string | null; appOrigin: string; challenge: unknown; identity: DesktopIdentity | null; secret: string | undefined; now: number }): DesktopCodeOutcome {
  const { origin, appOrigin, challenge, identity, secret, now } = input;
  if (origin !== appOrigin) return { status: 403 };
  if (!secret || typeof challenge !== "string" || !isChallenge(challenge)) return { status: 400 };
  if (!identity) return { status: 303, location: `${appOrigin}/desktop/connect?challenge=${challenge}` };
  return { status: 303, location: desktopCallbackUrl(issueDesktopCode({ identity, challenge, secret, now })) };
}

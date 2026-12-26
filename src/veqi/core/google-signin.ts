import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Signing in to Veqi with Google, without any application's session: Veqi
 * is its own OpenID Connect client. Built for a device (the browser
 * extension, through `chrome.identity.launchWebAuthFlow`), PKCE-style:
 *
 * 1. The device keeps a random `verifier` and opens `start` with its S256
 *    `challenge` and its `redirect_uri` (an allowed extension address).
 * 2. Veqi sends the browser to Google with a sealed `state` (the challenge,
 *    the redirect, a nonce, 10 minutes) and Google comes back to `callback`.
 * 3. Veqi exchanges Google's code for an ID token over TLS, checks it
 *    (issuer, audience, expiry, nonce, verified email), and sends the browser
 *    to the device's redirect with a one-time handoff `code` (sealed, 60 s).
 * 4. The device posts the code with its verifier; only a verifier that hashes
 *    to the challenge redeems it. A code alone is worthless.
 *
 * Nothing is stored: state and codes are sealed under a key derived from
 * Veqi's secret, and expire instead of being consumed.
 */

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
export const STATE_TTL_MS = 10 * 60_000;
export const HANDOFF_TTL_MS = 60_000;
const VERIFIER_PATTERN = /^[A-Za-z0-9_-]{43,128}$/;
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const VERSION = 1;

/** Who Google says signed in. */
export interface GoogleProfile {
  /** Google's stable account id (`sub`). */
  sub: string;
  email: string;
  name?: string;
}

export class GoogleSignInError extends Error {
  constructor(
    readonly code: "not_configured" | "invalid_request" | "redirect_not_allowed" | "invalid_state" | "denied" | "exchange_failed" | "invalid_token",
    message: string,
  ) {
    super(message);
    this.name = "GoogleSignInError";
  }
}

/** The extension's `chrome.identity` redirect: `https://<32 letters a–p>.chromiumapp.org/…`. */
const CHROMIUM_REDIRECT = /^([a-p]{32})\.chromiumapp\.org$/;

/**
 * Whether a browser extension may receive a sign-in: an extension address,
 * one of `allowedIds` when any are listed. With none listed, only outside
 * production: any extension could otherwise ask a user to sign in for it.
 */
export function allowedExtensionRedirect(redirect: URL, allowedIds: readonly string[], production: boolean): boolean {
  const match = CHROMIUM_REDIRECT.exec(redirect.hostname);
  if (redirect.protocol !== "https:" || !match || redirect.port) return false;
  if (allowedIds.length > 0) return allowedIds.includes(match[1]);
  return !production;
}

export function extensionIds(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

export function challengeOf(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function key(secret: string, purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "veqi", purpose, 32));
}

export function seal(secret: string, purpose: string, payload: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret, purpose), iv);
  const sealed = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url");
}

/** The payload, or undefined when the value is malformed, forged or sealed for another purpose. Never throws. */
export function unseal<T>(secret: string, purpose: string, value: string): T | undefined {
  try {
    const raw = Buffer.from(value, "base64url");
    if (raw.length < 12 + 16 + 1) return undefined;
    const decipher = createDecipheriv("aes-256-gcm", key(secret, purpose), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8")) as T;
  } catch {
    return undefined;
  }
}

interface StatePayload {
  v: number;
  /** The device's PKCE challenge. */
  ch: string;
  /** Where the handoff code goes. */
  ru: string;
  /** Veqi's callback, sent to Google twice (authorize and exchange), identically. */
  cb: string;
  nonce: string;
  exp: number;
}

interface HandoffPayload extends GoogleProfile {
  v: number;
  ch: string;
  exp: number;
}

/** The claims of a JWT, unverified: callers check what makes them trustworthy. */
export function jwtClaims(token: string): Record<string, unknown> | undefined {
  const part = token.split(".")[1];
  if (!part) return undefined;
  try {
    const claims: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return claims && typeof claims === "object" && !Array.isArray(claims) ? (claims as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The profile of an ID token Veqi received directly from Google's token
 * endpoint over TLS (OpenID Connect Core 3.1.3.7: TLS validates the issuer
 * then, in place of the signature), after checking what the client must:
 * issuer, audience, expiry, nonce, and a verified email.
 */
export function verifyIdTokenClaims(claims: Record<string, unknown> | undefined, expected: { clientId: string; nonce: string; now: number }): GoogleProfile {
  if (!claims) throw new GoogleSignInError("invalid_token", "Google's ID token could not be read");
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (typeof claims.iss !== "string" || !GOOGLE_ISSUERS.has(claims.iss)) throw new GoogleSignInError("invalid_token", "The ID token is not Google's");
  if (!audience.includes(expected.clientId)) throw new GoogleSignInError("invalid_token", "The ID token is for another application");
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= expected.now) throw new GoogleSignInError("invalid_token", "The ID token has expired");
  if (claims.nonce !== expected.nonce) throw new GoogleSignInError("invalid_token", "The ID token answers another sign-in");
  if (typeof claims.sub !== "string" || !claims.sub) throw new GoogleSignInError("invalid_token", "The ID token names no account");
  if (typeof claims.email !== "string" || claims.email_verified !== true) throw new GoogleSignInError("invalid_token", "Google has not verified this account's email address");
  return { sub: claims.sub, email: claims.email, ...(typeof claims.name === "string" && claims.name ? { name: claims.name } : {}) };
}

export interface GoogleSignInOptions {
  clientId: string;
  clientSecret: string;
  /** Veqi's secret, at least 32 characters: it seals the state and the handoff codes. */
  secret: string;
  /** Whether a device may receive a handoff code at this address. */
  allowRedirect(redirectUri: URL): boolean;
  fetch?: typeof fetch;
  now?: () => number;
}

export class GoogleSignIn {
  private readonly now: () => number;

  constructor(private readonly options: GoogleSignInOptions) {
    if (options.secret.length < 32) throw new GoogleSignInError("not_configured", "Veqi's secret is too short to seal sign-ins");
    this.now = options.now ?? Date.now;
  }

  /** Google's sign-in page for a device; `callbackUrl` is Veqi's callback, as registered with Google. */
  start(input: { challenge: string | null; redirectUri: string | null; callbackUrl: string }): string {
    if (!input.challenge || !CHALLENGE_PATTERN.test(input.challenge)) throw new GoogleSignInError("invalid_request", "Expected an S256 code challenge");
    let redirect: URL;
    try {
      redirect = new URL(input.redirectUri ?? "");
    } catch {
      throw new GoogleSignInError("invalid_request", "Expected a redirect_uri");
    }
    if (redirect.protocol !== "https:" || redirect.username || redirect.password || redirect.hash || !this.options.allowRedirect(redirect)) {
      throw new GoogleSignInError("redirect_not_allowed", "This redirect_uri may not receive a Veqi sign-in");
    }
    const nonce = randomBytes(16).toString("base64url");
    const state: StatePayload = { v: VERSION, ch: input.challenge, ru: redirect.toString(), cb: input.callbackUrl, nonce, exp: this.now() + STATE_TTL_MS };
    const url = new URL(GOOGLE_AUTHORIZE_URL);
    url.search = new URLSearchParams({
      client_id: this.options.clientId,
      redirect_uri: input.callbackUrl,
      response_type: "code",
      scope: "openid email profile",
      state: seal(this.options.secret, "google-state-v1", state),
      nonce,
      prompt: "select_account",
    }).toString();
    return url.toString();
  }

  /** Where Google's answer sends the browser: the device's redirect, with a handoff code or an error. */
  async callback(input: { code: string | null; state: string | null; error: string | null }): Promise<string> {
    const state = input.state ? unseal<StatePayload>(this.options.secret, "google-state-v1", input.state) : undefined;
    if (!state || state.v !== VERSION || typeof state.exp !== "number" || this.now() > state.exp) throw new GoogleSignInError("invalid_state", "This sign-in expired or was not started by Veqi: start it again");
    const back = new URL(state.ru);
    if (input.error || !input.code) {
      back.searchParams.set("error", input.error === "access_denied" ? "access_denied" : "sign_in_failed");
      return back.toString();
    }
    const profile = await this.exchange(input.code, state);
    const handoff: HandoffPayload = { v: VERSION, ...profile, ch: state.ch, exp: this.now() + HANDOFF_TTL_MS };
    back.searchParams.set("code", seal(this.options.secret, "google-handoff-v1", handoff));
    return back.toString();
  }

  private async exchange(code: string, state: StatePayload): Promise<GoogleProfile> {
    let response: Response;
    try {
      response = await (this.options.fetch ?? fetch)(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({ code, client_id: this.options.clientId, client_secret: this.options.clientSecret, redirect_uri: state.cb, grant_type: "authorization_code" }).toString(),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new GoogleSignInError("exchange_failed", "Google could not be reached");
    }
    const body = (await response.json().catch(() => null)) as { id_token?: unknown } | null;
    if (!response.ok || typeof body?.id_token !== "string") throw new GoogleSignInError("exchange_failed", `Google refused the sign-in (${response.status})`);
    return verifyIdTokenClaims(jwtClaims(body.id_token), { clientId: this.options.clientId, nonce: state.nonce, now: this.now() });
  }

  /** The Google account a handoff code was issued for, when `verifier` hashes to its challenge and it has not expired; undefined otherwise. Never throws. */
  redeem(input: { code: unknown; verifier: unknown }): GoogleProfile | undefined {
    if (typeof input.code !== "string" || typeof input.verifier !== "string" || !VERIFIER_PATTERN.test(input.verifier)) return undefined;
    const payload = unseal<HandoffPayload>(this.options.secret, "google-handoff-v1", input.code);
    if (!payload || payload.v !== VERSION || typeof payload.exp !== "number" || this.now() > payload.exp) return undefined;
    const expected = Buffer.from(payload.ch);
    const actual = Buffer.from(challengeOf(input.verifier));
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return undefined;
    return { sub: payload.sub, email: payload.email, ...(payload.name ? { name: payload.name } : {}) };
  }
}

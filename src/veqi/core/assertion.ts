import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * How Veqi's service tells a first-party application who it acts for:
 * a short-lived assertion signed with a secret the two share
 * (`VEQI_CONNECTOR_SECRET`). It names the audience (the application), the
 * subject (the user's id there) and the email the account was linked with,
 * so the application applies its own access rules (Kairen's allowlist) to
 * every call, never trusting the model or the request body for who.
 *
 *   veqi1.<base64url payload>.<base64url HMAC-SHA256>
 */

export const ASSERTION_TTL_MS = 5 * 60_000;
const PREFIX = "veqi1";

export interface VeqiAssertion {
  aud: string;
  sub: string;
  email?: string;
  /** Epoch milliseconds. */
  exp: number;
}

function sign(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(`${PREFIX}.${payload}`).digest("base64url");
}

export function signAssertion(secret: string, claims: Omit<VeqiAssertion, "exp">, now = Date.now()): string {
  if (secret.length < 32) throw new Error("VEQI_CONNECTOR_SECRET must be at least 32 characters");
  const payload = Buffer.from(JSON.stringify({ ...claims, exp: now + ASSERTION_TTL_MS })).toString("base64url");
  return `${PREFIX}.${payload}.${sign(secret, payload)}`;
}

/** The claims, when the signature, the audience and the expiry hold; undefined otherwise. Never throws. */
export function verifyAssertion(secret: string, token: string, expected: { aud: string; now?: number }): VeqiAssertion | undefined {
  const [prefix, payload, signature, extra] = token.split(".");
  if (prefix !== PREFIX || !payload || !signature || extra !== undefined || secret.length < 32) return undefined;
  const wanted = Buffer.from(sign(secret, payload));
  const given = Buffer.from(signature);
  if (wanted.length !== given.length || !timingSafeEqual(wanted, given)) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Partial<VeqiAssertion>;
    if (claims.aud !== expected.aud || typeof claims.sub !== "string" || !claims.sub || typeof claims.exp !== "number" || (expected.now ?? Date.now()) > claims.exp) return undefined;
    return { aud: claims.aud, sub: claims.sub, exp: claims.exp, ...(typeof claims.email === "string" ? { email: claims.email } : {}) };
  } catch {
    return undefined;
  }
}

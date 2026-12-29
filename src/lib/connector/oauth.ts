import { createHash } from "node:crypto";
import { deriveKey, openSecret, sealSecret } from "@/lib/secret-box";

/**
 * Signing an app such as Claude in to Kairen (docs/control-center/configuration.md,
 * "Kairen in Claude"): OAuth 2.1 for public clients, with PKCE.
 *
 * 1. The app registers (RFC 7591). Nothing is stored: its `client_id` is what
 *    it registered, sealed under AUTH_SECRET, so anyone may register without
 *    filling the database.
 * 2. The person confirms on `/connect/authorize`. The code sent back is sealed
 *    too, lives `CODE_TTL_MS`, and is worth nothing without the PKCE verifier.
 * 3. The app exchanges it for tokens (`connections.ts`), which are stored
 *    hashed: that record is what the person sees and disconnects in Settings.
 */

export const CODE_TTL_MS = 60_000;
export const MCP_PATH = "/api/mcp";
export const AUTHORIZE_PATH = "/connect/authorize";
export const RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource";

/** Where Claude's hosted apps (web, desktop, mobile) take the code. */
const HOSTED_CALLBACKS: Readonly<Record<string, string>> = { "https://claude.ai/api/mcp/auth_callback": "Claude" };
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_REDIRECT_URIS = 10;
const MAX_REDIRECT_LENGTH = 300;
const MAX_NAME_LENGTH = 60;

/** RFC 7636: the challenge is a SHA-256 in base64url, the verifier 43 to 128 unreserved characters. */
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

export const sha256 = (value: string): string => createHash("sha256").update(value).digest("base64url");

function loopback(uri: string): URL | undefined {
  try {
    const url = new URL(uri);
    return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname) && !url.username && !url.password && !url.hash ? url : undefined;
  } catch {
    return undefined;
  }
}

/** Only Claude's own address, or a program on the person's computer: a code never goes to any other site. */
export function allowedRedirect(uri: string): boolean {
  return uri.length <= MAX_REDIRECT_LENGTH && (Object.hasOwn(HOSTED_CALLBACKS, uri) || loopback(uri) !== undefined);
}

/** Exact, except the port of a loopback address, which the app picks at each sign-in (RFC 8252, 7.3). */
function sameRedirect(registered: string, asked: string): boolean {
  if (registered === asked) return true;
  const [a, b] = [loopback(registered), loopback(asked)];
  return Boolean(a && b && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search);
}

export interface ClientApp {
  /** As the app calls itself: shown as its own claim when it runs on the person's computer. */
  name: string;
  redirectUris: string[];
}

/** What the person reads: Claude, by its address; else a program on their computer, with the name it gives itself. */
export function appLabel(client: Pick<ClientApp, "name">, redirectUri: string): { name: string; local: boolean } {
  return Object.hasOwn(HOSTED_CALLBACKS, redirectUri) ? { name: HOSTED_CALLBACKS[redirectUri], local: false } : { name: client.name, local: true };
}

const clientKey = (secret: string) => deriveKey(secret, "connector-client-v1");
const codeKey = (secret: string) => deriveKey(secret, "connector-code-v1");

function opened(sealed: string, key: Buffer, context: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(openSecret(sealed, key, context));
    return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export type Registration = { ok: true; clientId: string; client: ClientApp } | { ok: false; error: "invalid_redirect_uri" | "invalid_client_metadata"; description: string };

export function registerClient(body: unknown, secret: string): Registration {
  const { redirect_uris: uris, client_name: rawName, token_endpoint_auth_method: method } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECT_URIS || !uris.every((uri): uri is string => typeof uri === "string" && allowedRedirect(uri))) {
    return { ok: false, error: "invalid_redirect_uri", description: "Kairen accepts Claude's address and addresses of this computer (http://localhost) only" };
  }
  if (method !== undefined && method !== "none") return { ok: false, error: "invalid_client_metadata", description: "Only public clients are supported: token_endpoint_auth_method must be none" };
  // Control and direction characters could make a name read as another one.
  const name = (typeof rawName === "string" ? rawName : "").replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, MAX_NAME_LENGTH) || "Unnamed app";
  const client = { name, redirectUris: uris };
  return { ok: true, clientId: sealSecret(JSON.stringify(client), clientKey(secret), "client"), client };
}

export function readClient(clientId: string, secret: string): ClientApp | undefined {
  const value = opened(clientId, clientKey(secret), "client");
  return value ? (value as unknown as ClientApp) : undefined;
}

/** What `/connect/authorize` is asked, once checked. */
export interface AuthorizationRequest {
  clientId: string;
  redirectUri: string;
  challenge: string;
  state?: string;
  app: { name: string; local: boolean };
}

export type Params = (name: string) => string | undefined;

/** Undefined when the request is not one Kairen can answer: nothing is then sent to its address. */
export function readAuthorizationRequest(param: Params, origin: string, secret: string): AuthorizationRequest | undefined {
  const clientId = param("client_id");
  const redirectUri = param("redirect_uri");
  const challenge = param("code_challenge");
  const client = clientId ? readClient(clientId, secret) : undefined;
  if (!clientId || !client || !redirectUri || !allowedRedirect(redirectUri) || !client.redirectUris.some((uri) => sameRedirect(uri, redirectUri))) return undefined;
  if (param("response_type") !== "code" || param("code_challenge_method") !== "S256" || !challenge || !CHALLENGE.test(challenge)) return undefined;
  if (!ownResource(param("resource"), origin)) return undefined;
  const state = param("state");
  return { clientId, redirectUri, challenge, ...(state ? { state } : {}), app: appLabel(client, redirectUri) };
}

/** RFC 8707: tokens are for this Kairen only; an app that names another service gets none. */
export function ownResource(resource: string | undefined, origin: string): boolean {
  return resource === undefined || resource === `${origin}${MCP_PATH}`;
}

/** Who confirmed, with what tells whether they are still admitted (lib/auth/membership.ts). */
export interface ConnectionOwner {
  id: string;
  email?: string;
  login?: string;
}

export interface AuthorizationCode {
  /** Becomes the connection's id, so that a code opens one connection only. */
  id: string;
  owner: ConnectionOwner;
  app: string;
  clientHash: string;
  redirectUri: string;
  challenge: string;
  expiresAt: number;
}

export function issueCode(input: { request: AuthorizationRequest; owner: ConnectionOwner; id: string; now: number; secret: string }): string {
  const { request, owner, id, now, secret } = input;
  const code: AuthorizationCode = { id, owner, app: request.app.name, clientHash: sha256(request.clientId), redirectUri: request.redirectUri, challenge: request.challenge, expiresAt: now + CODE_TTL_MS };
  return sealSecret(JSON.stringify(code), codeKey(secret), "code");
}

/** The code's content when the client, the address and the verifier are the ones it was issued for, in time. */
export function redeemCode(input: { code: string; clientId: string; redirectUri: string; verifier: string; now: number; secret: string }): AuthorizationCode | undefined {
  const code = opened(input.code, codeKey(input.secret), "code") as AuthorizationCode | undefined;
  if (!code || input.now > code.expiresAt) return undefined;
  if (code.clientHash !== sha256(input.clientId) || code.redirectUri !== input.redirectUri) return undefined;
  return VERIFIER.test(input.verifier) && sha256(input.verifier) === code.challenge ? code : undefined;
}

/** The app's address with the answer, and who gives it (`iss`, RFC 9207). */
export function answerUrl(request: Pick<AuthorizationRequest, "redirectUri" | "state">, origin: string, answer: { code: string } | { error: string }): string {
  const url = new URL(request.redirectUri);
  for (const [name, value] of Object.entries(answer)) url.searchParams.set(name, value);
  if (request.state) url.searchParams.set("state", request.state);
  url.searchParams.set("iss", origin);
  return url.toString();
}

/** RFC 9728: what the MCP address is, and who signs people in to it. */
export const resourceMetadata = (origin: string) => ({ resource: `${origin}${MCP_PATH}`, resource_name: "Kairen", authorization_servers: [origin], bearer_methods_supported: ["header"] });

/** RFC 8414. */
export const authorizationServerMetadata = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: `${origin}${AUTHORIZE_PATH}`,
  token_endpoint: `${origin}/api/connect/token`,
  registration_endpoint: `${origin}/api/connect/register`,
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"],
  authorization_response_iss_parameter_supported: true,
});

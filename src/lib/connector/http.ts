import { isAdmitted, type MemberStore } from "@/lib/auth/membership";
import { connect, refresh, type AppConnectionStore, type ConnectionDeps } from "./connections";
import { answerUrl, issueCode, readAuthorizationRequest, registerClient, RESOURCE_METADATA_PATH, ownResource, type ConnectionOwner, type Params } from "./oauth";

/** The HTTP side of the connector, apart from the routes so that the Node test runner reaches it. */

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_FORM_BYTES = 20_000;

const oauthError = (error: string, description: string, status = 400) => Response.json({ error, error_description: description }, { status, headers: NO_STORE });

export function connectionDeps(store: AppConnectionStore & Pick<MemberStore, "getMember">, secret: string, env: Readonly<Record<string, string | undefined>> = process.env, now = () => new Date()): ConnectionDeps {
  return { store, secret, now, isAdmitted: (owner) => isAdmitted(owner, () => store, env) };
}

/** The call must sign in first: this header is what starts it. */
export function signInFirst(origin: string): Response {
  return Response.json({ error: "Unauthorized" }, { status: 401, headers: { "WWW-Authenticate": `Bearer resource_metadata="${origin}${RESOURCE_METADATA_PATH}"`, ...NO_STORE } });
}

/** A page of another site has no business here (the specification's guard against DNS rebinding). */
export function foreignOrigin(request: Request, origin: string): boolean {
  const from = request.headers.get("origin");
  return from !== null && from !== origin && from !== "https://claude.ai" && !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(from);
}

export async function registerResponse(request: Request, secret: string | undefined): Promise<Response> {
  if (!secret) return oauthError("temporarily_unavailable", "AUTH_SECRET is not configured", 503);
  const raw = await request.text();
  let body: unknown;
  try {
    body = raw.length > MAX_FORM_BYTES ? undefined : JSON.parse(raw);
  } catch {
    body = undefined;
  }
  const registration = registerClient(body, secret);
  if (!registration.ok) return oauthError(registration.error, registration.description);
  const { clientId, client } = registration;
  return Response.json(
    { client_id: clientId, client_name: client.name, redirect_uris: client.redirectUris, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" },
    { status: 201, headers: NO_STORE },
  );
}

export async function tokenResponse(request: Request, origin: string, deps: ConnectionDeps): Promise<Response> {
  const raw = await request.text();
  if (raw.length > MAX_FORM_BYTES) return oauthError("invalid_request", "The request is too large", 413);
  const form = new URLSearchParams(raw);
  const param = (name: string) => form.get(name) ?? "";
  if (!ownResource(form.get("resource") ?? undefined, origin)) return oauthError("invalid_target", "This Kairen gives tokens for itself only");
  const grant = param("grant_type");
  if (grant !== "authorization_code" && grant !== "refresh_token") return oauthError("unsupported_grant_type", "Expected authorization_code or refresh_token");
  const answer =
    grant === "authorization_code"
      ? await connect({ code: param("code"), clientId: param("client_id"), redirectUri: param("redirect_uri"), verifier: param("code_verifier") }, deps)
      : await refresh({ token: param("refresh_token"), clientId: param("client_id") }, deps);
  if (!answer) return oauthError("invalid_grant", "This sign-in is over: connect again");
  return Response.json(answer, { headers: NO_STORE });
}

/**
 * The person's answer on `/connect/authorize`: only a form posted from
 * Kairen's own page counts, and everything it carries is checked again.
 */
export function decisionResponse(input: { from: string | null; origin: string; param: Params; owner: ConnectionOwner | null; secret: string | undefined; id: string; now: number }): Response {
  const { from, origin, param, owner, secret, id, now } = input;
  if (from !== origin) return new Response("Forbidden", { status: 403 });
  const request = secret ? readAuthorizationRequest(param, origin, secret) : undefined;
  if (!request || !secret) return new Response("This connection request is not valid. Start again from Claude.", { status: 400 });
  if (!owner) return new Response("You are signed out of Kairen. Sign in, then start again from Claude.", { status: 401 });
  const answer = param("decision") === "allow" ? { code: issueCode({ request, owner, id, now, secret }) } : { error: "access_denied" };
  return new Response(null, { status: 303, headers: { Location: answerUrl(request, origin, answer), ...NO_STORE } });
}

import type { VeqiCore } from "./index";
import { parseScope } from "./memory";
import type { VeqiPageContext, VeqiTurnContext } from "./connectors";
import { CONVERSATION_ID_CHARS, validConversationId } from "./conversations";
import type { VerifiedIdentity } from "./accounts";
import type { VeqiEvent } from "./engine";
import { GoogleSignInError, type GoogleProfile, type GoogleSignIn } from "./google-signin";
import { VeqiConflictError, VeqiNotFoundError, VeqiValidationError, type VeqiAccessToken, type VeqiAccount } from "./types";

/**
 * Veqi's API, version 1: what the browser extension, Kairen's settings page
 * and other applications call, the same whether Kairen hosts Veqi or Veqi
 * runs as its own service (src/veqi/service).
 *
 * Who calls: a Veqi device token (`Authorization: Bearer veqi_…`, issued by
 * the Google sign-in or `POST auth/token`), or the host's own session (a
 * signed-in Kairen session, inside Kairen). A state-changing call made with a
 * session cookie must come from the host's own origin or an extension: no
 * other site can drive it.
 *
 *   POST   auth/token                 { label }        → { token, id, expiresAt } (session only)
 *   GET    auth/google/start          ?challenge&redirect_uri → Google's sign-in page (no session needed)
 *   GET    auth/google/callback       ← Google, → the device's redirect with a one-time code
 *   POST   auth/google/token          { code, verifier, label } → { token, id, expiresAt }
 *   GET    me                                          → { account, profile, connections, connectors }
 *   PATCH  me/profile                 { personality?, instructions?, memoryEnabled? }
 *   POST   chat                       { message, conversation?, surface?, context? } → text/event-stream
 *   GET    conversations              ?limit=
 *   GET    conversations/:id          → { conversation, messages }
 *   GET    memory  ·  POST memory { content, scope? }  ·  DELETE memory/:id
 *   GET    connections  ·  PATCH connections/:connector { grants?, status? }
 *   GET    tokens  ·  DELETE tokens/:id
 */

export const VEQI_MESSAGE_MAX_CHARS = 8000;
const LIMITS = { workspace: 200, url: 2000, title: 300, selection: 8000, text: 20_000, label: 80 };
const SURFACES = new Set(["extension", "api", "kairen-web", "voice"]);

/** Veqi's own Google sign-in (google-signin.ts), when configured. */
export interface VeqiGoogleDeps {
  signIn: Pick<GoogleSignIn, "start" | "callback" | "redeem">;
  /** Who a Google account is in Veqi, with the identities it vouches for. */
  identity(profile: GoogleProfile): VerifiedIdentity;
  callbackUrl(request: Request): string;
}

export interface VeqiHttpDeps {
  veqi: Pick<VeqiCore, "accounts" | "memory" | "conversations" | "engine" | "connectors"> & { origins: Set<string> };
  /** The identity the host's own session proves (a signed-in Kairen user), or null; a host without sessions answers null. */
  session: () => Promise<VerifiedIdentity | null>;
  /** Absent: Google sign-in answers 404 (no Google client configured). */
  google?: VeqiGoogleDeps;
}

type Caller = { account: VeqiAccount; via: "token"; token: VeqiAccessToken } | { account: VeqiAccount; via: "session" };

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** A cookie-authenticated write must come from Kairen itself or a browser extension. */
function sameOriginOrExtension(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  if (origin.startsWith("chrome-extension://") || origin.startsWith("moz-extension://")) return true;
  return origin === new URL(request.url).origin;
}

async function authenticate(deps: VeqiHttpDeps, request: Request): Promise<Caller> {
  const header = request.headers.get("authorization");
  if (header) {
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
    const found = match ? await deps.veqi.accounts.authenticate(match[1]) : undefined;
    if (!found) throw new HttpError(401, "Invalid or expired Veqi token");
    return { account: found.account, via: "token", token: found.token };
  }
  const identity = await deps.session();
  if (!identity) throw new HttpError(401, "Sign in to use Veqi");
  if (request.method !== "GET" && !sameOriginOrExtension(request)) throw new HttpError(403, "Cross-site request refused");
  const account = await deps.veqi.accounts.resolve(identity);
  return { account, via: "session" };
}

async function body(request: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    throw new HttpError(400, "Expected a JSON body");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "Expected a JSON object");
  return parsed as Record<string, unknown>;
}

function text(value: unknown, max: number, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new HttpError(400, `${field} must be text`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new HttpError(400, `${field} is too long (${max} characters at most)`);
  return trimmed || undefined;
}

/** The turn's context as the client sent it; the page is included only when the client shares it. */
export function parseContext(value: unknown, surface: string): VeqiTurnContext {
  const context: VeqiTurnContext = { surface };
  if (value === undefined || value === null) return context;
  if (typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "context must be an object");
  const { app, page } = value as { app?: unknown; page?: unknown };
  if (app !== undefined && app !== null) {
    if (typeof app !== "object" || Array.isArray(app)) throw new HttpError(400, "context.app must be an object");
    const { connector, workspace, item } = app as { connector?: unknown; workspace?: unknown; item?: unknown };
    const id = text(connector, 40, "context.app.connector");
    if (!id) throw new HttpError(400, "context.app.connector is required");
    const space = text(workspace, LIMITS.workspace, "context.app.workspace");
    context.app = { connector: id, ...(space ? { workspace: space } : {}), ...(item !== undefined ? { item } : {}) };
  }
  if (page !== undefined && page !== null) {
    if (typeof page !== "object" || Array.isArray(page)) throw new HttpError(400, "context.page must be an object");
    const fields = page as Record<string, unknown>;
    const url = text(fields.url, LIMITS.url, "context.page.url");
    if (!url || !/^https?:\/\//i.test(url)) throw new HttpError(400, "context.page.url must be an http(s) URL");
    const shared: VeqiPageContext = { url };
    const title = text(fields.title, LIMITS.title, "context.page.title");
    const selection = text(fields.selection, LIMITS.selection, "context.page.selection");
    const pageText = text(fields.text, LIMITS.text, "context.page.text");
    if (title) shared.title = title;
    if (selection) shared.selection = selection;
    if (pageText) shared.text = pageText;
    context.page = shared;
  }
  return context;
}

export function toVeqiSse(event: VeqiEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

function publicToken(token: VeqiAccessToken) {
  const { hash: _hash, ...rest } = token;
  return rest;
}

function chat(deps: VeqiHttpDeps, caller: Caller, request: Request, input: Record<string, unknown>): Response {
  const message = text(input.message, VEQI_MESSAGE_MAX_CHARS, "message");
  if (!message) throw new HttpError(400, "Expected a message");
  let conversationId: string | undefined;
  if (input.conversation !== undefined && input.conversation !== null) {
    conversationId = validConversationId(input.conversation);
    if (!conversationId) throw new HttpError(400, `conversation must be an id of at most ${CONVERSATION_ID_CHARS} characters`);
  }
  const surface = typeof input.surface === "string" && SURFACES.has(input.surface) ? input.surface : caller.via === "token" ? "extension" : "api";
  const context = parseContext(input.context, surface);
  const events = deps.veqi.engine.ask({ account: caller.account, context, message, ...(conversationId ? { conversationId } : {}), signal: request.signal });
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of events) {
          if (request.signal.aborted) break;
          controller.enqueue(encoder.encode(toVeqiSse(event)));
        }
      } catch {
        if (!request.signal.aborted) {
          try {
            controller.enqueue(encoder.encode(toVeqiSse({ type: "failure", message: "The answer was interrupted." })));
          } catch {
            // The reader is gone.
          }
        }
      } finally {
        await events.return(undefined);
        try {
          controller.close();
        } catch {
          // Already cancelled.
        }
      }
    },
    cancel() {
      void events.return(undefined);
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store, no-transform", connection: "keep-alive", "x-accel-buffering": "no" } });
}

const GOOGLE_ERROR_STATUS: Record<GoogleSignInError["code"], number> = {
  not_configured: 404,
  invalid_request: 400,
  redirect_not_allowed: 400,
  invalid_state: 400,
  denied: 403,
  exchange_failed: 502,
  invalid_token: 401,
};

/**
 * Signing in with Google, before any account is known: the start and the
 * callback are browser redirects, the token exchange a JSON call from the
 * device that holds the PKCE verifier.
 */
async function googleRoute(deps: VeqiHttpDeps, request: Request, step: string | undefined): Promise<Response> {
  const google = deps.google;
  if (!google) throw new HttpError(404, "Google sign-in is not configured");
  const method = request.method.toUpperCase();
  const query = new URL(request.url).searchParams;
  try {
    if (step === "start" && method === "GET") {
      return Response.redirect(google.signIn.start({ challenge: query.get("challenge"), redirectUri: query.get("redirect_uri"), callbackUrl: google.callbackUrl(request) }), 302);
    }
    if (step === "callback" && method === "GET") {
      return Response.redirect(await google.signIn.callback({ code: query.get("code"), state: query.get("state"), error: query.get("error") }), 302);
    }
    if (step === "token" && method === "POST") {
      const input = await body(request);
      const profile = google.signIn.redeem({ code: input.code, verifier: input.verifier });
      if (!profile) throw new HttpError(400, "This sign-in code is invalid or expired: sign in again");
      const account = await deps.veqi.accounts.resolve(google.identity(profile));
      const { token, record } = await deps.veqi.accounts.issueToken(account.id, text(input.label, LIMITS.label, "label") ?? "Browser extension");
      return json({ token, id: record.id, label: record.label, expiresAt: record.expiresAt, account: { id: account.id } }, 201);
    }
  } catch (error) {
    if (error instanceof GoogleSignInError) return json({ error: error.message, code: error.code }, GOOGLE_ERROR_STATUS[error.code]);
    throw error;
  }
  throw new HttpError(404, "Not found");
}

async function route(deps: VeqiHttpDeps, request: Request, path: readonly string[]): Promise<Response> {
  const { accounts, memory, conversations, connectors } = deps.veqi;
  const method = request.method.toUpperCase();
  const [head, id, ...rest] = path;
  if (head === "auth" && id === "google" && rest.length === 1) return googleRoute(deps, request, rest[0]);
  if (rest.length > 0) throw new HttpError(404, "Not found");
  const caller = await authenticate(deps, request);
  const accountId = caller.account.id;

  if (head === "auth" && id === "token" && method === "POST") {
    // A device token is minted from a signed-in session only: a token never mints another.
    if (caller.via !== "session") throw new HttpError(403, "A token is issued to a signed-in session only");
    const input = await body(request);
    const { token, record } = await accounts.issueToken(accountId, text(input.label, LIMITS.label, "label") ?? "Browser extension");
    return json({ token, id: record.id, label: record.label, expiresAt: record.expiresAt, account: { id: accountId } }, 201);
  }
  if (head === "me" && !id && method === "GET") {
    const [profile, connections] = await Promise.all([accounts.profile(accountId), accounts.connections(accountId)]);
    return json({
      account: caller.account,
      profile,
      connections: connections.flatMap((connection) => {
        const connector = connectors.get(connection.connector);
        return connector ? [{ ...connection, name: connector.name }] : [];
      }),
      connectors: connectors.list().map((connector) => ({ id: connector.id, name: connector.name, description: connector.description })),
    });
  }
  if (head === "me" && id === "profile" && method === "PATCH") return json({ profile: await accounts.updateProfile(accountId, await body(request)) });
  if (head === "chat" && !id && method === "POST") return chat(deps, caller, request, await body(request));
  if (head === "conversations" && method === "GET") {
    if (!id) {
      const limit = Number.parseInt(new URL(request.url).searchParams.get("limit") ?? "", 10);
      return json({ conversations: await conversations.list(accountId, Number.isFinite(limit) ? limit : 50) });
    }
    const conversation = await conversations.get(accountId, decodeURIComponent(id));
    if (!conversation) throw new HttpError(404, "Conversation not found");
    return json({ conversation, messages: await conversations.messages(accountId, conversation.id, 200) });
  }
  if (head === "memory") {
    if (!id && method === "GET") return json({ memory: await memory.list(accountId) });
    if (!id && method === "POST") {
      const input = await body(request);
      return json({ memory: await memory.remember(accountId, { content: input.content, scope: parseScope(input.scope, {}), source: { kind: "user" } }) }, 201);
    }
    if (id && method === "DELETE") {
      await memory.forget(accountId, decodeURIComponent(id));
      return new Response(null, { status: 204 });
    }
  }
  if (head === "connections") {
    if (!id && method === "GET") return json({ connections: await accounts.connections(accountId) });
    if (id && method === "PATCH") return json({ connection: await accounts.updateConnection(accountId, decodeURIComponent(id), await body(request)) });
  }
  if (head === "tokens") {
    if (!id && method === "GET") return json({ tokens: (await accounts.tokens(accountId)).map(publicToken) });
    if (id && method === "DELETE") return json({ token: publicToken(await accounts.revokeToken(accountId, decodeURIComponent(id))) });
  }
  throw new HttpError(404, "Not found");
}

export async function handleVeqiRequest(deps: VeqiHttpDeps, request: Request, path: readonly string[]): Promise<Response> {
  // The origin this request reached Kairen on: its pages are Kairen's.
  deps.veqi.origins.add(new URL(request.url).origin);
  try {
    return await route(deps, request, path);
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    if (error instanceof VeqiValidationError) return json({ error: error.message, ...(error.field ? { field: error.field } : {}) }, 400);
    if (error instanceof VeqiNotFoundError) return json({ error: error.message }, 404);
    if (error instanceof VeqiConflictError) return json({ error: error.message }, 409);
    throw error;
  }
}

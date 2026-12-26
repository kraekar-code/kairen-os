import type { VeqiCore } from "./index";
import { parseScope } from "./memory";
import type { VeqiPageContext, VeqiTurnContext } from "./connectors";
import { CONVERSATION_ID_CHARS, validConversationId } from "./conversations";
import type { VerifiedIdentity } from "./accounts";
import type { VeqiEvent } from "./engine";
import { VeqiConflictError, VeqiNotFoundError, VeqiValidationError, type VeqiAccount } from "./types";

/**
 * Veqi's API, version 1: what Kairen's settings page calls, hosted by Kairen.
 *
 * Who calls: the host's own session (a signed-in Kairen session). A
 * state-changing call must come from the host's own origin: no other site can
 * drive it.
 *
 *   GET    me                                          → { account, profile, connections, connectors }
 *   PATCH  me/profile                 { personality?, instructions?, memoryEnabled? }
 *   POST   chat                       { message, conversation?, surface?, context? } → text/event-stream
 *   GET    conversations              ?limit=
 *   GET    conversations/:id          → { conversation, messages }
 *   GET    memory  ·  POST memory { content, scope? }  ·  DELETE memory/:id
 *   GET    connections  ·  PATCH connections/:connector { grants?, status? }
 */

export const VEQI_MESSAGE_MAX_CHARS = 8000;
const LIMITS = { workspace: 200, url: 2000, title: 300, selection: 8000, text: 20_000 };
const SURFACES = new Set(["api", "kairen-web", "voice"]);

export interface VeqiHttpDeps {
  veqi: Pick<VeqiCore, "accounts" | "memory" | "conversations" | "engine" | "connectors"> & { origins: Set<string> };
  /** The identity the host's own session proves (a signed-in Kairen user), or null. */
  session: () => Promise<VerifiedIdentity | null>;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** A write must come from Kairen itself: the session cookie alone does not prove it. */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}

async function authenticate(deps: VeqiHttpDeps, request: Request): Promise<VeqiAccount> {
  const identity = await deps.session();
  if (!identity) throw new HttpError(401, "Sign in to use Veqi");
  if (request.method !== "GET" && !sameOrigin(request)) throw new HttpError(403, "Cross-site request refused");
  return deps.veqi.accounts.resolve(identity);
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

function chat(deps: VeqiHttpDeps, account: VeqiAccount, request: Request, input: Record<string, unknown>): Response {
  const message = text(input.message, VEQI_MESSAGE_MAX_CHARS, "message");
  if (!message) throw new HttpError(400, "Expected a message");
  let conversationId: string | undefined;
  if (input.conversation !== undefined && input.conversation !== null) {
    conversationId = validConversationId(input.conversation);
    if (!conversationId) throw new HttpError(400, `conversation must be an id of at most ${CONVERSATION_ID_CHARS} characters`);
  }
  const surface = typeof input.surface === "string" && SURFACES.has(input.surface) ? input.surface : "api";
  const context = parseContext(input.context, surface);
  const events = deps.veqi.engine.ask({ account, context, message, ...(conversationId ? { conversationId } : {}), signal: request.signal });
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

async function route(deps: VeqiHttpDeps, request: Request, path: readonly string[]): Promise<Response> {
  const { accounts, memory, conversations, connectors } = deps.veqi;
  const method = request.method.toUpperCase();
  const [head, id, ...rest] = path;
  if (rest.length > 0) throw new HttpError(404, "Not found");
  const account = await authenticate(deps, request);
  const accountId = account.id;

  if (head === "me" && !id && method === "GET") {
    const [profile, connections] = await Promise.all([accounts.profile(accountId), accounts.connections(accountId)]);
    return json({
      account,
      profile,
      connections: connections.flatMap((connection) => {
        const connector = connectors.get(connection.connector);
        return connector ? [{ ...connection, name: connector.name }] : [];
      }),
      connectors: connectors.list().map((connector) => ({ id: connector.id, name: connector.name, description: connector.description })),
    });
  }
  if (head === "me" && id === "profile" && method === "PATCH") return json({ profile: await accounts.updateProfile(accountId, await body(request)) });
  if (head === "chat" && !id && method === "POST") return chat(deps, account, request, await body(request));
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

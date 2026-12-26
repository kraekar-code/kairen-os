import { isAllowedEmail } from "@/lib/auth/access";
import { verifyAssertion } from "@/veqi/core/assertion";
import type { ConnectorSession, VeqiAppEvent, VeqiConnector } from "@/veqi/core/connectors";
import { MCP_PROTOCOL_VERSION } from "@/veqi/core/mcp-connector";
import { ALL_GRANTS, type VeqiAccount, type VeqiConnection } from "@/veqi/core/types";
import { KAIREN_CONNECTOR_ID, KAIREN_IDENTITY_PROVIDER } from "./connector";

/**
 * Kairen's connector served over MCP (Streamable HTTP, stateless JSON
 * answers), for Veqi running as its own service: the same tools, rules,
 * cards and drawings as in process, through `createMcpConnector` on Veqi's
 * side.
 *
 * Who: Veqi's service signs an assertion (`VEQI_CONNECTOR_SECRET`) naming the
 * Kairen owner and the email the account was linked with. Kairen checks the
 * signature, then its own allowlist (`KAIREN_ALLOWED_EMAILS`) as its sign-in
 * does, and every tool still goes through `ControlService`'s ownership checks.
 * Where: the `x-veqi-workspace` (project slug) and `x-veqi-item` headers.
 */

export const KAIREN_ASSERTION_AUDIENCE = "kairen";

type JsonRpcId = string | number;
type JsonRpcMessage = { jsonrpc?: string; id?: JsonRpcId; method?: string; params?: Record<string, unknown> };

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const rpcError = (id: JsonRpcId | null, code: number, message: string) => json({ jsonrpc: "2.0", id, error: { code, message } });

export interface KairenMcpDeps {
  /** The Kairen connector, built not to record runs and to admit the asserted owner (checked here). */
  connector: VeqiConnector;
  secret: string;
  allowedEmails: string | undefined;
}

function itemOf(header: string | null): unknown {
  if (!header) return undefined;
  try {
    return JSON.parse(header) as unknown;
  } catch {
    return undefined;
  }
}

function eventsMeta(events: readonly VeqiAppEvent[]) {
  return events.length ? { "veqi/events": events.map((event) => ({ name: event.name, data: event.data })) } : {};
}

async function call(session: ConnectorSession, name: string, args: Record<string, unknown>) {
  const before = session.before?.(name, args);
  const outcome = await session.invoke(name, args);
  const events = [...(before ? [before] : []), ...(outcome.events ?? [])];
  if (outcome.kind === "error") return { content: [{ type: "text", text: outcome.message }], isError: true, _meta: eventsMeta(events) };
  if (outcome.kind === "card") return { content: [{ type: "text", text: "A card was shown to the user; nothing was created." }], _meta: { "veqi/card": outcome.card, ...eventsMeta(events) } };
  const text = typeof outcome.content === "string" ? outcome.content : (JSON.stringify(outcome.content) ?? "null");
  return { content: [{ type: "text", text }], _meta: eventsMeta(events) };
}

export async function handleKairenMcp(deps: KairenMcpDeps, request: Request): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
  const header = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization")?.trim() ?? "");
  const claims = header ? verifyAssertion(deps.secret, header[1], { aud: KAIREN_ASSERTION_AUDIENCE }) : undefined;
  if (!claims) return json({ error: "Invalid Veqi assertion" }, 401);
  // Kairen's own rule, as at its sign-in: an email no longer allowed reaches nothing.
  if (!isAllowedEmail(claims.email, deps.allowedEmails)) return json({ error: "Kairen does not admit this account" }, 403);

  let message: JsonRpcMessage;
  try {
    message = (await request.json()) as JsonRpcMessage;
  } catch {
    return rpcError(null, -32700, "Parse error");
  }
  if (!message || typeof message !== "object" || Array.isArray(message) || typeof message.method !== "string") return rpcError(null, -32600, "Invalid request");
  // A notification (no id) needs no answer.
  if (message.id === undefined) return new Response(null, { status: 202 });
  const id = message.id;

  const at = new Date().toISOString();
  const account: VeqiAccount = { id: "veqi-service", createdAt: at, identities: [{ provider: KAIREN_IDENTITY_PROVIDER, subject: claims.sub, ...(claims.email ? { email: claims.email } : {}), linkedAt: at }] };
  const connection: VeqiConnection = { accountId: account.id, connector: KAIREN_CONNECTOR_ID, subject: claims.sub, status: "active", grants: { ...ALL_GRANTS }, createdAt: at, updatedAt: at };
  const workspace = request.headers.get("x-veqi-workspace")?.trim() || undefined;
  const item = itemOf(request.headers.get("x-veqi-item"));
  const session = await deps.connector.open({
    account,
    connection,
    context: { surface: "veqi-service", ...(workspace ? { app: { connector: KAIREN_CONNECTOR_ID, workspace, ...(item !== undefined ? { item } : {}) } } : {}) },
    conversationId: request.headers.get("x-veqi-conversation")?.trim() || "veqi-service",
    messages: [],
    modelId: "veqi-service",
    signal: request.signal,
  });
  if (!session) return rpcError(id, -32603, "Kairen has nothing to offer here");

  if (message.method === "initialize") {
    return json({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "kairen", version: "1" },
        instructions: [session.instructions, session.contextNote].filter(Boolean).join("\n\n"),
      },
    });
  }
  if (message.method === "tools/list") {
    return json({
      jsonrpc: "2.0",
      id,
      result: {
        tools: session.tools.map((tool) => ({
          name: tool.definition.name,
          description: tool.definition.description,
          inputSchema: tool.definition.parameters,
          annotations: { readOnlyHint: tool.access === "read" || tool.access === "propose", destructiveHint: tool.access === "execute" },
          _meta: { "veqi/access": tool.access },
        })),
      },
    });
  }
  if (message.method === "tools/call") {
    const name = typeof message.params?.name === "string" ? message.params.name : "";
    const args = message.params?.arguments && typeof message.params.arguments === "object" && !Array.isArray(message.params.arguments) ? (message.params.arguments as Record<string, unknown>) : {};
    if (!session.tools.some((tool) => tool.definition.name === name)) return rpcError(id, -32602, `Unknown tool '${name}'`);
    return json({ jsonrpc: "2.0", id, result: await call(session, name, args) });
  }
  if (message.method === "ping") return json({ jsonrpc: "2.0", id, result: {} });
  return rpcError(id, -32601, `Method not found: ${message.method}`);
}

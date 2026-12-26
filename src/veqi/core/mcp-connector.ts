import type { ConnectorTool, VeqiConnector } from "./connectors";
import { VEQI_ACCESS_LEVELS, type VeqiAccessLevel, type VeqiAccount, type VeqiConnection } from "./types";

/**
 * A connector to an application that serves its tools over MCP (Streamable
 * HTTP transport, JSON-RPC 2.0). This is how external
 * services join Veqi without a line of Veqi Core changing: register one with
 * the application's endpoint and how a connection authenticates there.
 *
 * - Tools are namespaced (`acme_get_report`) so no application shadows
 *   another's.
 * - Their access level comes from MCP's annotations: `readOnlyHint` is read,
 *   `destructiveHint` is execute, anything else write. The user's grants
 *   filter them like any connector's.
 * - The application authenticates the call as the connection's subject with
 *   the credentials `authorize` returns: the user's own token there, or a
 *   signed assertion naming them (assertion.ts), so its permissions stay the
 *   application's.
 *
 * Beyond plain MCP, an application may use these to integrate as deeply as
 * an in-process connector (Kairen does):
 * - the request headers `x-veqi-workspace`, `x-veqi-item` (JSON) and
 *   `x-veqi-conversation` say where the user is;
 * - `instructions` in the initialize result are the application's rules;
 * - a tool's `_meta["veqi/access"]` gives its exact access level;
 * - a result's `_meta["veqi/card"]` (`{ type, payload }`) is a card for the
 *   user, and `_meta["veqi/events"]` (`[{ name, data }]`) are app events.
 */

export const MCP_PROTOCOL_VERSION = "2025-06-18";
const ACCEPT = "application/json, text/event-stream";

export interface McpConnectorOptions {
  id: string;
  name: string;
  description: string;
  /** The application's MCP endpoint. */
  url: string;
  /** Prefix of its tools' names; defaults to the id; "" keeps their own names (the registry still refuses a name another connector holds). */
  toolPrefix?: string;
  /** The application's origins, whose pages Veqi recognises as its own; the workspace and item are read by `workspaceOf` and `itemOf`. */
  origins?: readonly string[];
  workspaceOf?: (url: URL) => string | undefined;
  itemOf?: (url: URL) => unknown;
  /** Rules for the system prompt, beyond each tool's description. */
  instructions?: string;
  /** The headers that authenticate the connection's subject at the application; undefined when it has none (the connector stays closed). */
  authorize(connection: VeqiConnection, account: VeqiAccount): Promise<Record<string, string> | undefined>;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  _meta?: Record<string, unknown>;
}

export class McpError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpError";
  }
}

export function mcpAccess(tool: Pick<McpTool, "annotations" | "_meta">): VeqiAccessLevel {
  const exact = tool._meta?.["veqi/access"];
  if (typeof exact === "string" && (VEQI_ACCESS_LEVELS as readonly string[]).includes(exact)) return exact as VeqiAccessLevel;
  if (tool.annotations?.readOnlyHint) return "read";
  if (tool.annotations?.destructiveHint) return "execute";
  return "write";
}

/** The JSON-RPC message answering `id` in a response body: plain JSON, or a `text/event-stream` of them. */
function answerOf(body: string, contentType: string, id: number): { result?: unknown; error?: { message?: string } } {
  const candidates: unknown[] = [];
  if (contentType.includes("text/event-stream")) {
    for (const frame of body.split("\n\n")) {
      const data = frame
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data) candidates.push(JSON.parse(data));
    }
  } else if (body.trim()) {
    const parsed: unknown = JSON.parse(body);
    candidates.push(...(Array.isArray(parsed) ? parsed : [parsed]));
  }
  const answer = candidates.find((message) => (message as { id?: unknown })?.id === id) as { result?: unknown; error?: { message?: string } } | undefined;
  if (!answer) throw new McpError(`No answer to request ${id}`);
  return answer;
}

/** One MCP session with the application, for one turn. */
class McpSession {
  private nextId = 1;
  private sessionId?: string;

  constructor(
    private readonly options: McpConnectorOptions,
    private readonly headers: Record<string, string>,
    private readonly signal?: AbortSignal,
  ) {}

  private async post(payload: Record<string, unknown>): Promise<Response> {
    const fetchImpl = this.options.fetch ?? fetch;
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 20_000);
    const response = await fetchImpl(this.options.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: ACCEPT, "mcp-protocol-version": MCP_PROTOCOL_VERSION, ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}), ...this.headers },
      body: JSON.stringify({ jsonrpc: "2.0", ...payload }),
      signal: this.signal ? AbortSignal.any([this.signal, timeout]) : timeout,
    });
    if (!response.ok && response.status !== 202) throw new McpError(`${this.options.name} answered ${response.status}`);
    return response;
  }

  async request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++;
    const response = await this.post({ id, method, params });
    this.sessionId = response.headers.get("mcp-session-id") ?? this.sessionId;
    const answer = answerOf(await response.text(), response.headers.get("content-type") ?? "", id);
    if (answer.error) throw new McpError(answer.error.message ?? `${method} failed`);
    return answer.result;
  }

  async notify(method: string): Promise<void> {
    await this.post({ method });
  }

  async open(): Promise<{ tools: McpTool[]; instructions?: string }> {
    const initialized = (await this.request("initialize", { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "veqi", version: "1" } })) as { instructions?: unknown } | undefined;
    await this.notify("notifications/initialized");
    const listed = (await this.request("tools/list")) as { tools?: McpTool[] } | undefined;
    return { tools: (listed?.tools ?? []).filter((tool) => typeof tool?.name === "string"), ...(typeof initialized?.instructions === "string" ? { instructions: initialized.instructions } : {}) };
  }
}

export function createMcpConnector(options: McpConnectorOptions): VeqiConnector {
  // An empty prefix keeps the application's own names, for a first-party application whose instructions name its tools.
  const base = options.toolPrefix ?? options.id.replace(/-/g, "_");
  const prefix = base ? `${base}_` : "";
  return {
    id: options.id,
    name: options.name,
    description: options.description,
    recognize(url) {
      if (!options.origins?.includes(url.origin)) return undefined;
      const workspace = options.workspaceOf?.(url);
      const item = workspace ? options.itemOf?.(url) : undefined;
      return workspace ? { workspace, ...(item !== undefined ? { item } : {}) } : {};
    },
    async open(turn) {
      const credentials = await options.authorize(turn.connection, turn.account);
      if (!credentials) return undefined;
      const app = turn.context.app?.connector === options.id ? turn.context.app : undefined;
      const context: Record<string, string> = { "x-veqi-conversation": turn.conversationId };
      if (app?.workspace) context["x-veqi-workspace"] = app.workspace;
      if (app?.workspace && app.item !== undefined) context["x-veqi-item"] = JSON.stringify(app.item);
      const session = new McpSession(options, { ...context, ...credentials }, turn.signal);
      const { tools: remote, instructions: serverInstructions } = await session.open();
      const tools: ConnectorTool[] = remote.map((tool) => ({
        access: mcpAccess(tool),
        definition: { name: `${prefix}${tool.name}`, description: tool.description ?? tool.name, parameters: tool.inputSchema ?? { type: "object" } },
      }));
      const workspace = app?.workspace;
      return {
        instructions: serverInstructions ?? [`## ${options.name}\n${options.description}`, options.instructions, workspace ? `The user is in ${options.name}'s workspace '${workspace}'.` : undefined].filter(Boolean).join("\n\n"),
        tools,
        async invoke(name, args) {
          if (!name.startsWith(prefix)) return { kind: "error", message: `Unknown tool '${name}'` };
          const result = (await session.request("tools/call", { name: name.slice(prefix.length), arguments: args })) as
            | { content?: Array<{ type: string; text?: string }>; structuredContent?: unknown; isError?: boolean; _meta?: Record<string, unknown> }
            | undefined;
          const text = (result?.content ?? []).filter((part) => part.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n");
          const rawEvents = result?._meta?.["veqi/events"];
          const events = Array.isArray(rawEvents)
            ? rawEvents.filter((event): event is { name: string; data?: unknown } => typeof (event as { name?: unknown })?.name === "string").map((event) => ({ connector: options.id, name: event.name, data: event.data ?? null }))
            : [];
          const card = result?._meta?.["veqi/card"] as { type?: unknown; payload?: unknown } | undefined;
          if (result?.isError) return { kind: "error", message: text || `${name} failed`, events };
          if (card && typeof card.type === "string") return { kind: "card", card: { type: card.type, payload: card.payload ?? null }, events };
          return { kind: "result", content: result?.structuredContent ?? text, events };
        },
      };
    },
  };
}

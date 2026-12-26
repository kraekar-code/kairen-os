import assert from "node:assert/strict";
import test from "node:test";
import { createMcpConnector, mcpAccess } from "./mcp-connector";
import { collect, scriptedModel, testCore } from "./test-support";

/** A Backoffice-like MCP server: JSON for initialize and tools/list, an event stream for tools/call. */
function fakeServer() {
  const received: Array<{ method?: string; headers: Record<string, string>; params?: unknown }> = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const message = JSON.parse(String(init.body)) as { id?: number; method?: string; params?: { name?: string } };
    received.push({ method: message.method, headers, params: message.params });
    if (headers.authorization !== "Bearer backoffice-user-token") return new Response("unauthorized", { status: 401 });
    if (message.id === undefined) return new Response(null, { status: 202 });
    const reply = (result: unknown, extra: Record<string, string> = {}) => Response.json({ jsonrpc: "2.0", id: message.id, result }, { headers: extra });
    if (message.method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} } }, { "mcp-session-id": "s-1" });
    if (message.method === "tools/list") {
      return reply({
        tools: [
          { name: "get_diagram", description: "Reads a diagram", inputSchema: { type: "object", properties: { id: { type: "string" } } }, annotations: { readOnlyHint: true } },
          { name: "delete_diagram", description: "Deletes a diagram", annotations: { destructiveHint: true } },
        ],
      });
    }
    const frame = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text: `diagram ${JSON.stringify(message.params)}` }] } })}\n\n`;
    return new Response(frame, { headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  return { fetchImpl, received };
}

test("an MCP application joins Veqi: its tools are namespaced, graded by their annotations, called as the user, in one session", async () => {
  const server = fakeServer();
  const backoffice = createMcpConnector({
    id: "backoffice",
    name: "Backoffice",
    description: "Software architecture, systems and diagrams.",
    url: "https://backoffice.example.com/mcp",
    origins: ["https://backoffice.example.com"],
    workspaceOf: (url) => url.pathname.split("/")[2],
    authorize: async (connection) => (connection.subject === "backoffice-user" ? { authorization: "Bearer backoffice-user-token" } : undefined),
    fetch: server.fetchImpl,
  });
  const model = scriptedModel([{ calls: [{ name: "backoffice_get_diagram", arguments: { id: "d1" } }] }, { text: "Here is the diagram." }]);
  const core = testCore({ model, connectors: [backoffice], connectorForProvider: { backoffice: "backoffice" } });
  const account = await core.accounts.resolve({ provider: "backoffice", subject: "backoffice-user" });
  await core.accounts.updateConnection(account.id, "backoffice", { grants: { execute: false } });

  const events = await collect(core.engine.ask({ account, context: { surface: "extension", page: { url: "https://backoffice.example.com/systems/billing" } }, message: "Show diagram d1" }));
  assert.equal(events.at(-1)?.type, "done");
  assert.deepEqual(model.requests[0].tools?.map((tool) => tool.name).filter((name) => !name.startsWith("veqi_")), ["backoffice_get_diagram"], "the destructive tool is not granted");
  assert.match(model.requests[0].system, /The user is in Backoffice's workspace 'billing'/);
  assert.equal(model.requests[1].messages.at(-1)?.role, "tool");
  assert.match(JSON.stringify(model.requests[1].messages.at(-1)), /diagram/);
  assert.deepEqual(server.received.map((call) => call.method), ["initialize", "notifications/initialized", "tools/list", "tools/call"]);
  assert.deepEqual(server.received[3].params, { name: "get_diagram", arguments: { id: "d1" } });
  assert.equal(server.received[3].headers["mcp-session-id"], "s-1");
});

test("a connection with no credentials there leaves the application closed", async () => {
  const server = fakeServer();
  const connector = createMcpConnector({ id: "acme", name: "Acme", description: "Video", url: "https://acme.example.com/mcp", authorize: async () => undefined, fetch: server.fetchImpl });
  const model = scriptedModel([{ text: "ok" }]);
  const core = testCore({ model, connectors: [connector], connectorForProvider: { acme: "acme" } });
  const account = await core.accounts.resolve({ provider: "acme", subject: "u" });
  await collect(core.engine.ask({ account, context: { surface: "api" }, message: "hi" }));
  assert.equal(server.received.length, 0);
  assert.equal(mcpAccess({}), "write");
});

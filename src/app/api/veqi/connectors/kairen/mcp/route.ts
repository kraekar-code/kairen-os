import { getControlPlane } from "@/lib/control-plane/runtime";
import { createKairenConnector, createTurnRegistry } from "@/veqi/kairen/connector";
import { handleKairenMcp } from "@/veqi/kairen/mcp-server";

/**
 * Kairen's tools over MCP for Veqi's own service (src/veqi/kairen/mcp-server.ts):
 * 404 while no `VEQI_CONNECTOR_SECRET` is configured.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request): Promise<Response> {
  const secret = process.env.VEQI_CONNECTOR_SECRET?.trim();
  if (!secret || secret.length < 32) return Response.json({ error: "Not found" }, { status: 404 });
  const control = getControlPlane();
  const connector = createKairenConnector({
    service: control.service,
    store: control.store,
    agents: control.agents,
    gateway: control.gateway,
    origins: new Set<string>(),
    turns: createTurnRegistry(),
    // The asserted owner is admitted by the handler, against KAIREN_ALLOWED_EMAILS; the turn's cost is Veqi's service's.
    admits: () => true,
    recordRuns: false,
  });
  return handleKairenMcp({ connector, secret, allowedEmails: process.env.KAIREN_ALLOWED_EMAILS }, request);
}

export async function GET(): Promise<Response> {
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}

import type { NextRequest } from "next/server";
import { MCP_PATH, resourceMetadata } from "@/lib/connector/oauth";

export const dynamic = "force-dynamic";

/** Where the connector's callers learn who signs them in (RFC 9728), at the address and at the one made from the MCP path. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ path?: string[] }> }) {
  const { path } = await params;
  if (path && `/${path.join("/")}` !== MCP_PATH) return new Response(null, { status: 404 });
  return Response.json(resourceMetadata(request.nextUrl.origin));
}

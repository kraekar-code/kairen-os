import { after, type NextRequest } from "next/server";
import { connectedOwner } from "@/lib/connector/connections";
import { connectionDeps, foreignOrigin, signInFirst } from "@/lib/connector/http";
import { mcpResponse } from "@/lib/connector/mcp";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { errorMessage } from "@/lib/error-message";

/** Kairen as an MCP server: what Claude is given as the connector's address. Its callers sign in through /connect/authorize. */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  const { origin } = request.nextUrl;
  if (foreignOrigin(request, origin)) return new Response("Forbidden", { status: 403 });
  const { service, store, logger } = getControlPlane();
  const ownerId = await connectedOwner(request.headers.get("authorization"), connectionDeps(store, ""));
  if (!ownerId) return signInFirst(origin);
  const later = (event: string, details: Record<string, unknown>, work: () => Promise<unknown>) =>
    after(async () => {
      try {
        await work();
      } catch (error) {
        logger.log("error", event, { ...details, message: errorMessage(error) });
      }
    });
  return mcpResponse(
    request,
    {
      service,
      ownerId,
      origin,
      advance: (projectId) => later("control.advance_failed", { projectId }, () => service.advance(projectId)),
      answerExploration: (slug, number) => later("control.exploration_answer_failed", { slug, number }, () => service.answerExploration(ownerId, slug, number)),
    },
    logger,
  );
}

const notAllowed = () => new Response(null, { status: 405, headers: { Allow: "POST" } });

/** No stream and no session: every call stands alone. Without a token, it says where to sign in, as a POST does. */
export async function GET(request: NextRequest) {
  return request.headers.has("authorization") ? notAllowed() : signInFirst(request.nextUrl.origin);
}

export const DELETE = notAllowed;

import { AuthenticationRequiredError } from "@/lib/auth/access";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";
import { MOCKUP_RESPONSE_HEADERS } from "@/lib/control-plane/domain/mockups";
import { getControlPlane } from "@/lib/control-plane/runtime";

/**
 * Serves one mockup version Veqi had drawn in a conversation (`draw_mockup`),
 * as the HTML page it is, to the thread's frame or a tab of its own. The
 * response headers sandbox the document, as for the Explorer's mockups: no
 * script runs, no request leaves it, and it has no origin of its own. Only
 * the conversation's owner reaches it.
 */
export async function GET(_request: Request, context: RouteContext<"/mockups/[versionId]">) {
  const { versionId } = await context.params;
  let ownerId: string;
  try {
    ownerId = (await requireAuthenticatedIdentity()).id;
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) return new Response("Sign in to see this mockup", { status: 401 });
    throw error;
  }
  const version = await getControlPlane().store.getMockupVersion(ownerId, versionId);
  if (!version) return new Response("Mockup not found", { status: 404 });
  return new Response(version.html, { status: 200, headers: MOCKUP_RESPONSE_HEADERS });
}

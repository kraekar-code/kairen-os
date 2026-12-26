import { AuthenticationRequiredError } from "@/lib/auth/access";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";
import { MOCKUP_RESPONSE_HEADERS } from "@/lib/control-plane/domain/mockups";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { NotFoundError } from "@/lib/control-plane/service";

/**
 * Serves one mockup the Explorer drew, as the HTML page it is, to the
 * exploration's own frame or a tab of its own. The response headers sandbox
 * the document: no script runs, no request leaves it, and it has no origin
 * of its own, so a mockup can never act on Kairen. Only the project's owner
 * reaches it, like the exploration.
 */
export async function GET(_request: Request, context: RouteContext<"/projects/[slug]/explore/[number]/mockups/[mockupId]">) {
  const { slug, number: raw, mockupId } = await context.params;
  let ownerId: string;
  try {
    ownerId = (await requireAuthenticatedIdentity()).id;
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) return new Response("Sign in to see this mockup", { status: 401 });
    throw error;
  }
  try {
    const mockup = await getControlPlane().service.explorationMockup(ownerId, slug, Number.parseInt(raw, 10), mockupId);
    return new Response(mockup.html, { status: 200, headers: MOCKUP_RESPONSE_HEADERS });
  } catch (error) {
    if (error instanceof NotFoundError) return new Response("Mockup not found", { status: 404 });
    throw error;
  }
}

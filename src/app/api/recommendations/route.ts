import { AuthenticationRequiredError } from "@/lib/auth/access";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";
import { listRecommendationsResponse } from "@/lib/control-plane/recommendations-api";
import { getControlPlane } from "@/lib/control-plane/runtime";

/** Cost recommendations over HTTP (recommendations-api.ts): those made on the signed-in owner's merged missions. */

export async function GET(request: Request) {
  let owner: string;
  try {
    owner = (await requireAuthenticatedIdentity()).id;
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) return Response.json({ error: "Sign in to see your recommendations" }, { status: 401 });
    throw error;
  }
  const { service, logger } = getControlPlane();
  return listRecommendationsResponse(service, owner, request.url, logger);
}

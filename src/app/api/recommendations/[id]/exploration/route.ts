import { after } from "next/server";
import { AuthenticationRequiredError } from "@/lib/auth/access";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";
import { exploreRecommendationResponse } from "@/lib/control-plane/recommendations-api";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { errorMessage } from "@/lib/error-message";

/** Opens an exploration from the cost recommendation (recommendations-api.ts); the Explorer answers its first message after the response. */

export async function POST(_request: Request, ctx: RouteContext<"/api/recommendations/[id]/exploration">) {
  let owner: string;
  try {
    owner = (await requireAuthenticatedIdentity()).id;
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) return Response.json({ error: "Sign in to open an exploration" }, { status: 401 });
    throw error;
  }
  const { id } = await ctx.params;
  const { service, logger } = getControlPlane();
  const response = await exploreRecommendationResponse(service, owner, id, logger);
  if (response.status === 201) {
    const { projectSlug, exploration } = (await response.clone().json()) as { projectSlug: string; exploration: { number: number } };
    after(async () => {
      try {
        await service.answerExploration(owner, projectSlug, exploration.number);
      } catch (error) {
        logger.log("error", "control.exploration_answer_failed", { slug: projectSlug, number: exploration.number, message: errorMessage(error) });
      }
    });
  }
  return response;
}

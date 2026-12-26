import { after } from "next/server";
import { launchIdeaResponse } from "@/lib/control-plane/ideas-api";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { ownerId } from "../../owner";
import { errorMessage } from "@/lib/error-message";

/** Launches a mission from the idea (ideas-api.ts); the orchestration it unlocks runs after the response. */

export async function POST(request: Request, ctx: RouteContext<"/api/ideas/[id]/launch">) {
  const owner = await ownerId();
  if (owner instanceof Response) return owner;
  const { id } = await ctx.params;
  const { service, logger } = getControlPlane();
  const response = await launchIdeaResponse(service, owner, id, request, logger);
  if (response.ok) {
    const { idea } = (await response.clone().json()) as { idea: { projectId: string } };
    after(async () => {
      try {
        await service.advance(idea.projectId);
      } catch (error) {
        logger.log("error", "control.advance_failed", { projectId: idea.projectId, message: errorMessage(error) });
      }
    });
  }
  return response;
}

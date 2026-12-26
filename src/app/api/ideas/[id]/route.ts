import { deleteIdeaResponse, getIdeaResponse } from "@/lib/control-plane/ideas-api";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { ownerId } from "../owner";

/** One idea over HTTP (ideas-api.ts): read it with its exploration and prefilled mission, or delete it for good. */

export async function GET(_request: Request, ctx: RouteContext<"/api/ideas/[id]">) {
  const owner = await ownerId();
  if (owner instanceof Response) return owner;
  const { id } = await ctx.params;
  const { service, logger } = getControlPlane();
  return getIdeaResponse(service, owner, id, logger);
}

export async function DELETE(_request: Request, ctx: RouteContext<"/api/ideas/[id]">) {
  const owner = await ownerId();
  if (owner instanceof Response) return owner;
  const { id } = await ctx.params;
  const { service, logger } = getControlPlane();
  return deleteIdeaResponse(service, owner, id, logger);
}

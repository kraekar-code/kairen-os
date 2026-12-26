import { createIdeaResponse, listIdeasResponse } from "@/lib/control-plane/ideas-api";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { ownerId } from "./owner";

/** Ideas over HTTP (ideas-api.ts): the signed-in owner's list, and saving an exploration as one. */

export const maxDuration = 300;

export async function GET() {
  const owner = await ownerId();
  if (owner instanceof Response) return owner;
  return listIdeasResponse(getControlPlane().service, owner);
}

export async function POST(request: Request) {
  const owner = await ownerId();
  if (owner instanceof Response) return owner;
  const { service, logger } = getControlPlane();
  return createIdeaResponse(service, owner, request, logger);
}

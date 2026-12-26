import { deploymentEnvironment } from "@/lib/accounts";
import { missionsApiConfig } from "@/lib/control-plane/missions-api";
import { readProjectResponse, updateProjectResponse } from "@/lib/control-plane/projects-api";
import { getControlPlane } from "@/lib/control-plane/runtime";

/**
 * One project over HTTP (projects-api.ts): `GET` reads its editable fields,
 * `PATCH` edits those in the body as the settings form does. Same bearer
 * token and owner as /api/projects.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request, ctx: RouteContext<"/api/projects/[slug]">) {
  const { slug } = await ctx.params;
  const { service, logger } = getControlPlane();
  return readProjectResponse(service, missionsApiConfig(deploymentEnvironment()), request.headers.get("authorization"), slug, { logger });
}

export async function PATCH(request: Request, ctx: RouteContext<"/api/projects/[slug]">) {
  const { slug } = await ctx.params;
  const { service, logger } = getControlPlane();
  return updateProjectResponse(service, missionsApiConfig(deploymentEnvironment()), request.headers.get("authorization"), slug, request, { logger });
}

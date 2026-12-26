import { deploymentEnvironment } from "@/lib/accounts";
import { missionsApiConfig } from "@/lib/control-plane/missions-api";
import { createProjectResponse, readProjectsResponse } from "@/lib/control-plane/projects-api";
import { getControlPlane } from "@/lib/control-plane/runtime";

/**
 * Projects created over HTTP (projects-api.ts), as with the "New project"
 * form. Not behind the sign-in: callers prove themselves with
 * KAIREN_API_TOKEN in the Authorization header and act as
 * KAIREN_API_OWNER_ID, as for /api/missions. `GET` lists the owner's projects.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  const { service, logger } = getControlPlane();
  return readProjectsResponse(service, missionsApiConfig(deploymentEnvironment()), request.headers.get("authorization"), { logger });
}

export async function POST(request: Request) {
  const { service, logger } = getControlPlane();
  return createProjectResponse(service, missionsApiConfig(deploymentEnvironment()), request.headers.get("authorization"), request, { logger });
}

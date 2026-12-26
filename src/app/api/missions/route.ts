import { head } from "@vercel/blob";
import { after } from "next/server";
import { attachmentsEnabled } from "@/lib/attachments/blob";
import { AuthenticationRequiredError } from "@/lib/auth/access";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";
import { AttachmentError, MISSION_ATTACHMENT_LIMITS, verifyAttachments } from "@/lib/control-plane/domain/attachments";
import { createMissionResponse, missionsApiConfig, readMissionsResponse } from "@/lib/control-plane/missions-api";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { errorMessage } from "@/lib/error-message";

/** The signed-in owner, for a call without `Authorization` (the browser extension logged in to Kairen). */
async function sessionOwner(): Promise<string | undefined> {
  try {
    return (await requireAuthenticatedIdentity()).id;
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) return undefined;
    throw error;
  }
}

/**
 * Missions created over HTTP (missions-api.ts), as if typed in the composer:
 * the request is submitted, then the project advances after the response so
 * the Product Owner picks it up. Callers prove themselves with
 * KAIREN_API_TOKEN in the Authorization header and act as
 * KAIREN_API_OWNER_ID; one without the header acts as the signed-in owner. `GET` reads them back (list, or one mission with its
 * runs and activity).
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(request: Request) {
  const { service, logger } = getControlPlane();
  return readMissionsResponse(service, missionsApiConfig(process.env), request.headers.get("authorization"), new URL(request.url), { logger, session: sessionOwner });
}

export async function POST(request: Request) {
  const { service, logger } = getControlPlane();
  return createMissionResponse(service, missionsApiConfig(process.env), request.headers.get("authorization"), request, {
    logger,
    session: sessionOwner,
    verifyAttachments: async (references) => {
      if (!attachmentsEnabled()) throw new AttachmentError("Attachments need a Vercel Blob store (BLOB_READ_WRITE_TOKEN)");
      return verifyAttachments(references, (url) => head(url), MISSION_ATTACHMENT_LIMITS);
    },
    advance: (projectId) =>
      after(async () => {
        try {
          await service.advance(projectId);
        } catch (error) {
          logger.log("error", "control.advance_failed", { projectId, message: errorMessage(error) });
        }
      }),
  });
}

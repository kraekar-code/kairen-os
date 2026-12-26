import { deploymentEnvironment } from "@/lib/accounts";
import { after } from "next/server";
import { AuthenticationRequiredError } from "@/lib/auth/access";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";
import { attachmentsEnabled, verifyUploads } from "@/lib/attachments/blob";
import { AttachmentError } from "@/lib/control-plane/domain/attachments";
import { INSTRUCTION_ATTACHMENT_LIMITS } from "@/lib/control-plane/domain/instruction-thread";
import { missionsApiConfig } from "@/lib/control-plane/missions-api";
import { instructionOwner, provideInstructionResponse } from "@/lib/control-plane/provide-instruction-api";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { errorMessage } from "@/lib/error-message";

/**
 * The mission page's "Provide instruction" panel (provide-instruction-api.ts):
 * the owner's instruction, and the file they attached, answer the mission's
 * block; the project advances after the response so Claude Code's new run
 * starts. An API caller may use it too, with `Bearer $KAIREN_API_TOKEN`
 * (`instructionOwner`).
 */

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request, ctx: RouteContext<"/api/missions/[id]/provide-instruction">) {
  const who = await instructionOwner(request.headers.get("authorization"), missionsApiConfig(deploymentEnvironment()), async () => {
    try {
      return (await requireAuthenticatedIdentity()).id;
    } catch (error) {
      if (error instanceof AuthenticationRequiredError) return undefined;
      throw error;
    }
  });
  if ("response" in who) return who.response;
  const { owner } = who;
  const { id } = await ctx.params;
  const { service, logger } = getControlPlane();
  const { response, projectId } = await provideInstructionResponse(service, owner, id, request, async (references) => {
    if (!attachmentsEnabled()) throw new AttachmentError("Attachments need a Vercel Blob store (BLOB_READ_WRITE_TOKEN)");
    return verifyUploads(owner, references, INSTRUCTION_ATTACHMENT_LIMITS);
  });
  if (projectId) {
    after(async () => {
      try {
        await service.advance(projectId);
      } catch (error) {
        logger.log("error", "control.advance_failed", { projectId, message: errorMessage(error) });
      }
    });
  }
  return response;
}

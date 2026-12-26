import { AttachmentError, parseAttachmentReferences, type AttachmentReference } from "./domain/attachments";
import { INSTRUCTION_ATTACHMENT_LIMITS, INSTRUCTION_MAX_CHARS } from "./domain/instruction-thread";
import type { MissionAttachment } from "./domain/types";
import type { MissionsApiConfig } from "./missions-api";
import { secretMatches } from "./recommendations-api";
import { NotFoundError, ValidationError, type ControlService } from "./service";

/**
 * Who sends the instruction. A request carrying an `Authorization` header is
 * an API caller (the browser extension): it must present
 * `Bearer $KAIREN_API_TOKEN` and acts as `KAIREN_API_OWNER_ID`, the session is
 * never consulted. Without the header, `session` is the signed-in owner (or
 * undefined when nobody is signed in).
 */
export async function instructionOwner(
  authorization: string | null,
  config: MissionsApiConfig | undefined,
  session: () => Promise<string | undefined>,
): Promise<{ owner: string } | { response: Response }> {
  if (authorization !== null) {
    if (!config) return { response: Response.json({ error: "KAIREN_API_TOKEN and KAIREN_API_OWNER_ID are not configured" }, { status: 503 }) };
    if (!secretMatches(config.token, authorization)) return { response: Response.json({ error: "Invalid API token" }, { status: 401 }) };
    return { owner: config.ownerId };
  }
  const owner = await session();
  return owner ? { owner } : { response: Response.json({ error: "Sign in to send an instruction" }, { status: 401 }) };
}

/**
 * `POST /api/missions/[id]/provide-instruction`, the mission page's "Provide
 * instruction" panel: `{ decisionId, instruction, attachment?: { url, name } }`.
 * The file was uploaded by the browser to Vercel Blob (`/api/attachments`);
 * `verify` re-reads it from the store before the mission keeps it. Answers
 * 200 `{ ok, message }`, 400 with `{ error }` when the request or the file is
 * refused, 404 when the mission is not the owner's, 409 when the mission is no
 * longer blocked on that decision.
 */
export async function provideInstructionResponse(
  service: Pick<ControlService, "provideInstruction">,
  owner: string,
  missionId: string,
  request: Request,
  verify: (references: AttachmentReference[]) => Promise<MissionAttachment[]>,
): Promise<{ response: Response; projectId?: string }> {
  let body: { decisionId?: unknown; instruction?: unknown; attachment?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return { response: Response.json({ error: "Expected a JSON body" }, { status: 400 }) };
  }
  const decisionId = typeof body?.decisionId === "string" ? body.decisionId : "";
  const instruction = typeof body?.instruction === "string" ? body.instruction.trim() : "";
  if (!decisionId) return { response: Response.json({ error: "Name the decision the instruction answers" }, { status: 400 }) };
  if (!instruction) return { response: Response.json({ error: "Write an instruction" }, { status: 400 }) };
  if (instruction.length > INSTRUCTION_MAX_CHARS) return { response: Response.json({ error: `Keep the instruction under ${INSTRUCTION_MAX_CHARS} characters` }, { status: 400 }) };

  let attachment: MissionAttachment | undefined;
  try {
    const references = body.attachment ? parseAttachmentReferences(JSON.stringify([body.attachment]), INSTRUCTION_ATTACHMENT_LIMITS) : [];
    [attachment] = references.length ? await verify(references) : [];
  } catch (error) {
    if (error instanceof AttachmentError) return { response: Response.json({ error: error.message }, { status: 400 }) };
    throw error;
  }

  try {
    const { project, result } = await service.provideInstruction(owner, missionId, { decisionId, text: instruction, ...(attachment ? { attachment } : {}) });
    return { response: Response.json(result, { status: result.ok ? 200 : 409 }), projectId: project.id };
  } catch (error) {
    if (error instanceof NotFoundError) return { response: Response.json({ error: "Mission not found" }, { status: 404 }) };
    if (error instanceof ValidationError) return { response: Response.json({ error: error.message }, { status: 409 }) };
    throw error;
  }
}

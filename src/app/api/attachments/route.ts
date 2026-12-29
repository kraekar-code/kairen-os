import { deploymentEnvironment } from "@/lib/accounts";
import { put } from "@vercel/blob";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { directUploadResponse, isDirectUpload } from "@/lib/attachments/direct-upload";
import { AuthenticationRequiredError } from "@/lib/auth/access";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";
import { accountLimits } from "@/lib/account-limits";
import { attachmentsEnabled, uploadedBytes } from "@/lib/attachments/blob";
import { uploadFolder } from "@/lib/attachments/folder";
import { uploadAuth } from "@/lib/attachments/upload-auth";
import { isAttachmentPathname, MAX_ATTACHMENT_BYTES, UPLOAD_CONTENT_TYPES } from "@/lib/control-plane/domain/attachments";

/**
 * Signs short-lived client tokens so the browser can upload mission
 * attachments straight to Vercel Blob; the files never pass through this
 * function (its body limit is 4.5 MB). Only a signed-in, allowed user gets a
 * token, only for a name under `missions/`, an allowed type and size. The
 * mission keeps a file only after the request action re-checks it.
 * An API caller (bearer token or the signed-in session) may instead send a
 * small image as the body, stored here (`direct-upload.ts`).
 */

export async function POST(request: Request) {
  if (!attachmentsEnabled()) return Response.json({ error: "Attachments are not configured" }, { status: 503 });
  const auth = uploadAuth(request.headers.get("authorization"), deploymentEnvironment());
  if (auth === "denied") return Response.json({ error: "Invalid API token" }, { status: 401 });
  let folder: string | undefined;
  let room = Number.POSITIVE_INFINITY;
  if (auth === "session") {
    try {
      const { id } = await requireAuthenticatedIdentity();
      folder = uploadFolder(id);
      const limits = accountLimits();
      if (limits) room = limits.storageMb * 1024 * 1024 - (await uploadedBytes(id));
      if (limits && room <= 0) return Response.json({ error: `Your files take ${limits.storageMb} MB, the most an account can store here. Ask the person who runs this Kairen for more room` }, { status: 413 });
    } catch (error) {
      if (error instanceof AuthenticationRequiredError) return Response.json({ error: "Sign in to attach files" }, { status: 401 });
      throw error;
    }
  }

  if (isDirectUpload(request)) {
    return directUploadResponse(request, (pathname, bytes, contentType) => put(pathname, Buffer.from(bytes), { access: "public", addRandomSuffix: true, contentType }), folder);
  }

  let body: HandleUploadBody;
  try {
    body = (await request.json()) as HandleUploadBody;
  } catch {
    return Response.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  // Kairen does not register an upload callback, so this route only ever signs tokens.
  if (body?.type !== "blob.generate-client-token") return Response.json({ error: "Unsupported request" }, { status: 400 });

  try {
    const result = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        if (!isAttachmentPathname(pathname, folder)) throw new Error("Invalid attachment name");
        return {
          // A mission's and a Veqi Focus conversation's types; each re-checks its own when it keeps a file.
          allowedContentTypes: [...UPLOAD_CONTENT_TYPES],
          maximumSizeInBytes: Math.min(MAX_ATTACHMENT_BYTES, room),
          addRandomSuffix: true,
          validUntil: Date.now() + 10 * 60 * 1000,
        };
      },
    });
    return Response.json(result);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Upload refused" }, { status: 400 });
  }
}

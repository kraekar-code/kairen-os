import { del, head } from "@vercel/blob";
import { attachmentsEnabled } from "@/lib/attachments/blob";
import { FOCUS_ATTACHMENT_LIMITS, verifyAttachments } from "@/lib/control-plane/domain/attachments";
import { focusIncognitoAttachResponse, focusIncognitoDiscardResponse } from "@/lib/control-plane/veqi-focus-api";
import { extractDocument } from "@/veqi/kairen/documents";
import { focusDocumentReader } from "@/veqi/kairen/runtime";
import { focusIdentity } from "../_auth";

/**
 * The files of an incognito Veqi Focus session (veqi-focus-api.ts): checked
 * when attached and kept on no conversation, then deleted from the store
 * when the session ends.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const user = await focusIdentity();
  if (user instanceof Response) return user;
  if (!attachmentsEnabled()) return Response.json({ error: "Attachments are not configured" }, { status: 503 });
  const reader = focusDocumentReader();
  return focusIncognitoAttachResponse(
    {
      verify: (references) => verifyAttachments(references, (url) => head(url), FOCUS_ATTACHMENT_LIMITS),
      extract: (attachment) => extractDocument(attachment, { fetch, ...(reader ? { reader } : {}) }),
    },
    request,
  );
}

export async function DELETE(request: Request) {
  const user = await focusIdentity();
  if (user instanceof Response) return user;
  if (!attachmentsEnabled()) return Response.json({ discarded: 0 });
  return focusIncognitoDiscardResponse({ remove: (urls) => del(urls) }, request);
}

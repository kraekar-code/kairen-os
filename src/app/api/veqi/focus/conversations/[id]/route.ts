import { head } from "@vercel/blob";
import { attachmentsEnabled } from "@/lib/attachments/blob";
import { FOCUS_ATTACHMENT_LIMITS, verifyAttachments } from "@/lib/control-plane/domain/attachments";
import { focusAttachResponse, focusConversationResponse, focusDeleteResponse, focusUpdateResponse } from "@/lib/control-plane/veqi-focus-api";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { kairenFocus } from "@/veqi/kairen/runtime";
import { focusIdentity } from "../../_auth";

/** One Veqi Focus conversation: its messages, what the owner may change, and the files they attach (veqi-focus-api.ts). */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: RouteContext<"/api/veqi/focus/conversations/[id]">) {
  const user = await focusIdentity();
  if (user instanceof Response) return user;
  return focusConversationResponse({ focus: kairenFocus(user) }, decodeURIComponent((await params).id));
}

export async function DELETE(_request: Request, { params }: RouteContext<"/api/veqi/focus/conversations/[id]">) {
  const user = await focusIdentity();
  if (user instanceof Response) return user;
  return focusDeleteResponse({ focus: kairenFocus(user) }, decodeURIComponent((await params).id));
}

export async function PATCH(request: Request, { params }: RouteContext<"/api/veqi/focus/conversations/[id]">) {
  const user = await focusIdentity();
  if (user instanceof Response) return user;
  return focusUpdateResponse({ focus: kairenFocus(user), service: getControlPlane().service }, user.id, decodeURIComponent((await params).id), request);
}

export async function POST(request: Request, { params }: RouteContext<"/api/veqi/focus/conversations/[id]">) {
  const user = await focusIdentity();
  if (user instanceof Response) return user;
  if (!attachmentsEnabled()) return Response.json({ error: "Attachments are not configured" }, { status: 503 });
  return focusAttachResponse(
    { focus: kairenFocus(user), service: getControlPlane().service, verify: (references) => verifyAttachments(references, (url) => head(url), FOCUS_ATTACHMENT_LIMITS) },
    user.id,
    decodeURIComponent((await params).id),
    request,
  );
}

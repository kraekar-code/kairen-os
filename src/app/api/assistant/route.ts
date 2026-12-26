import { AuthenticationRequiredError } from "@/lib/auth/access";
import { requireAuthenticatedIdentity, type AuthenticatedIdentity } from "@/lib/auth/server";
import { assistantResponse, assistantThreadResponse } from "@/lib/control-plane/assistant-api";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { kairenChat } from "@/veqi/kairen/runtime";

/**
 * Veqi in Kairen's web chat (assistant-api.ts): `POST` answers a message as
 * `text/event-stream`, on a project's thread or one of the owner's idea
 * sessions; `GET ?project=<slug>` reads a project's thread. Node runtime: the
 * model gateway and the stores need it. A tool loop can run long, so the
 * route takes the platform's whole ceiling.
 */
export const runtime = "nodejs";
export const maxDuration = 300;

async function identity(): Promise<AuthenticatedIdentity | Response> {
  try {
    return await requireAuthenticatedIdentity();
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) return Response.json({ error: "Sign in to use Veqi" }, { status: 401 });
    throw error;
  }
}

export async function POST(request: Request) {
  const user = await identity();
  if (user instanceof Response) return user;
  const { service, store, logger } = getControlPlane();
  return assistantResponse({ service, chat: kairenChat(user), store, logger }, user.id, request);
}

export async function GET(request: Request) {
  const user = await identity();
  if (user instanceof Response) return user;
  return assistantThreadResponse({ service: getControlPlane().service, chat: kairenChat(user) }, user.id, request);
}

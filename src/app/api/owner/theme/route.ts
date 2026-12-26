import { getOwnerThemeResponse, saveOwnerThemeResponse } from "@/lib/control-plane/owner-theme-api";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { AuthenticationRequiredError } from "@/lib/auth/access";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";

/** The signed-in owner's theme over HTTP (owner-theme-api.ts): GET reads it, POST saves it. */

/** The signed-in owner, or the 401 to answer. */
async function ownerId(): Promise<string | Response> {
  try {
    return (await requireAuthenticatedIdentity()).id;
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) return Response.json({ error: "Sign in to use your theme" }, { status: 401 });
    throw error;
  }
}

export async function GET() {
  const owner = await ownerId();
  if (owner instanceof Response) return owner;
  return getOwnerThemeResponse(getControlPlane().store, owner);
}

export async function POST(request: Request) {
  const owner = await ownerId();
  if (owner instanceof Response) return owner;
  const { store, logger } = getControlPlane();
  return saveOwnerThemeResponse(store, owner, request, { logger });
}

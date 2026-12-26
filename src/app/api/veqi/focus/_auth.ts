import { aiEnvironment } from "@/lib/control-plane/runtime";
import { AuthenticationRequiredError } from "@/lib/auth/access";
import { requireAuthenticatedIdentity, type AuthenticatedIdentity } from "@/lib/auth/server";

/** The signed-in owner, or the 401 Veqi Focus answers without one. */
export async function focusIdentity(): Promise<AuthenticatedIdentity | Response> {
  try {
    const identity = await requireAuthenticatedIdentity();
    // The keys entered in Kairen, before Veqi looks for one (a new instance has not read them yet).
    await aiEnvironment(identity.id);
    return identity;
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) return Response.json({ error: "Sign in to use Veqi" }, { status: 401 });
    throw error;
  }
}

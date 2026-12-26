import { AuthenticationRequiredError } from "@/lib/auth/access";
import { requireAuthenticatedIdentity } from "@/lib/auth/server";

/** The signed-in owner of the ideas routes, or the 401 to answer. */
export async function ownerId(): Promise<string | Response> {
  try {
    return (await requireAuthenticatedIdentity()).id;
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) return Response.json({ error: "Sign in to see your ideas" }, { status: 401 });
    throw error;
  }
}

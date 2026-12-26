import { auth } from "@/auth";
import { AuthenticationRequiredError, isAllowedEmail } from "./access";

export interface AuthenticatedIdentity {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
}

export async function getAuthenticatedIdentity(): Promise<AuthenticatedIdentity | null> {
  try {
    const session = await auth();
    const user = session?.user;
    const id = user?.id;
    const email = user?.email;
    if (!user || !id || !email || !isAllowedEmail(email, process.env.KAIREN_ALLOWED_EMAILS)) return null;

    return {
      id,
      email,
      name: user.name ?? null,
      image: user.image ?? null,
    };
  } catch {
    // Auth configuration/provider errors must fail closed.
    return null;
  }
}

export async function requireAuthenticatedIdentity(): Promise<AuthenticatedIdentity> {
  const identity = await getAuthenticatedIdentity();
  if (!identity) throw new AuthenticationRequiredError();
  return identity;
}

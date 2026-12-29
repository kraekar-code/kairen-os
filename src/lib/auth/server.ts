import { auth } from "@/auth";
import { AuthenticationRequiredError } from "./access";
import { memberStore } from "./member-store";
import { isAdmitted } from "./membership";

export interface AuthenticatedIdentity {
  id: string;
  /** What they signed in with, as shown: their Google address, or their GitHub username where accounts are separate. */
  handle: string;
  /** Their Google address; null with GitHub, which Kairen does not ask for it. */
  email: string | null;
  /** Their GitHub username; null with Google. */
  login: string | null;
  name: string | null;
  image: string | null;
}

export async function getAuthenticatedIdentity(): Promise<AuthenticatedIdentity | null> {
  try {
    const session = await auth();
    const user = session?.user;
    const id = user?.id;
    const email = user?.email ?? null;
    const login = user?.login ?? null;
    const handle = login ?? email;
    if (!user || !id || !handle || !(await isAdmitted({ id, email, login }, memberStore))) return null;

    return {
      id,
      handle,
      email,
      login,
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

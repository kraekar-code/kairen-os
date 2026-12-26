import type { AuthenticatedIdentity } from "@/lib/auth/server";
import { kairenIdentity } from "@/veqi/kairen/connector";
import { getVeqi } from "@/veqi/kairen/runtime";

/** The user's Veqi account and its profile (personality, voice), which follow them on every surface. */
export async function veqiAccountProfile(identity: AuthenticatedIdentity) {
  const { accounts } = getVeqi();
  const account = await accounts.resolve(kairenIdentity(identity));
  return { accounts, accountId: account.id, profile: await accounts.profile(account.id) };
}

export async function veqiProfile(identity: AuthenticatedIdentity) {
  return (await veqiAccountProfile(identity)).profile;
}

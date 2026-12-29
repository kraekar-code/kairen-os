"use server";

import { redirect } from "next/navigation";
import { signOut } from "@/auth";
import type { ActionState } from "@/components/control/action-state";
import { separateAccounts } from "@/lib/accounts";
import { isHost, normalizeLogin } from "@/lib/auth/membership";
import { getAuthenticatedIdentity } from "@/lib/auth/server";
import { eraseAccount, removePerson } from "@/lib/control-plane/account-deletion";
import { accountDeletion } from "@/lib/control-plane/account-deletion-runtime";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { errorMessage } from "@/lib/error-message";

/** Erases the signed-in person's account, for good. Not in the usage journal, which it erases too. */
export async function deleteAccountAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  const user = await getAuthenticatedIdentity();
  if (!user) redirect("/login");
  if (!separateAccounts()) return { error: "Accounts are shared on this Kairen: there is none of your own to delete" };
  const typed = form.get("login");
  if (typeof typed !== "string" || normalizeLogin(typed) !== normalizeLogin(user.handle)) return { error: `Type ${user.handle} to confirm`, field: "login" };
  const { store, logger } = getControlPlane();
  // A host has no invitation to lose: signing in again opens an empty account.
  const invited = !isHost(user.login);
  try {
    const member = await store.getMember(user.id);
    if (member?.joinedAt) await removePerson(member, accountDeletion());
    else await eraseAccount(user.id, !invited, accountDeletion());
  } catch (error) {
    logger.log("error", "control.account_deletion_failed", { message: errorMessage(error) });
    return { error: invited ? "The deletion stopped before the end. Your account is closed already: Kairen finishes it by itself within the hour" : "The deletion stopped before the end: try again to delete what is left" };
  }
  await signOut({ redirectTo: "/login?deleted=1" });
  return { ok: true };
}

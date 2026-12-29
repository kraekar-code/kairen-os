import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/control/action-state";
import { findGitHubUser } from "@/lib/auth/github-users";
import { githubOwnerId, isHost, normalizeLogin } from "@/lib/auth/membership";
import { type AuthenticatedIdentity, getAuthenticatedIdentity } from "@/lib/auth/server";
import { noteOwner } from "@/lib/control-plane/action-journal";
import { removePerson } from "@/lib/control-plane/account-deletion";
import { accountDeletion } from "@/lib/control-plane/account-deletion-runtime";
import { getControlPlane } from "@/lib/control-plane/runtime";
import { failure, text } from "../action-helpers";

/** Who may use this Kairen, from /settings/people: the hosts' commands, where accounts are separate. */

const NOT_A_HOST: ActionState = { error: "Only the people who run this Kairen can do this" };

async function host(): Promise<AuthenticatedIdentity | undefined> {
  const user = await getAuthenticatedIdentity();
  if (!user) redirect("/login");
  noteOwner(user.id);
  return isHost(user.login) ? user : undefined;
}

export async function invitePersonAction(_previous: ActionState, form: FormData): Promise<ActionState> {
  if (!(await host())) return NOT_A_HOST;
  const typed = normalizeLogin(text(form, "login"));
  if (!typed) return { error: "Enter one GitHub username, like octocat", field: "login" };
  if (isHost(typed)) return { error: `${typed} runs this Kairen already`, field: "login" };
  let login = typed;
  try {
    const user = await findGitHubUser(typed);
    if (!user) return { error: `There is nobody called ${typed} on GitHub`, field: "login" };
    login = user.login;
    if (!(await getControlPlane().store.inviteMember({ ownerId: githubOwnerId(user.id), login, invitedAt: new Date().toISOString() }))) return { error: `${login} is invited already`, field: "login" };
  } catch (error) {
    return failure(error);
  }
  refresh();
  return { ok: true, message: `${login} can sign in now. Kairen sends no message: send them the link to this Kairen yourself` };
}

/** Withdraws an invitation; the account of whoever took it up is erased with it. `joined`: whether someone had, as the page showed it. */
export async function removePersonAction(ownerId: string, joined: boolean): Promise<ActionState> {
  const user = await host();
  if (!user) return NOT_A_HOST;
  let login: string;
  try {
    const member = await getControlPlane().store.getMember(ownerId);
    if (!member) return { error: "This person is not in the list any more: reload the page" };
    if (member.joinedAt && !joined) return { error: "This person has signed in since: reload the page, then remove them with their account" };
    if (member.ownerId === user.id) return { error: "This is your own account: delete it from Account" };
    login = member.login;
    await removePerson(member, accountDeletion());
  } catch (error) {
    refresh();
    return failure(error);
  }
  refresh();
  return { ok: true, message: `${login} is removed` };
}

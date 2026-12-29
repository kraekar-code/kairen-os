import { separateAccounts } from "@/lib/accounts";
import { isAllowedEmail } from "./access";

/**
 * Who may use this Kairen.
 *
 * With shared accounts, people sign in with Google, and `KAIREN_ALLOWED_EMAILS`
 * names all of them. With separate accounts, they sign in with GitHub:
 * `KAIREN_HOSTS` names the hosts, by GitHub username, and everyone else is
 * someone they invited (`/settings/people`). An invitation is for a GitHub
 * account, by its number: a username given up and taken by someone else opens
 * nothing.
 */
export interface Member {
  /** The invited account, known from its GitHub number before it ever signs in: the invitation's key. */
  ownerId: string;
  /** Their GitHub username, as of the invitation, then of their last sign-in. */
  login: string;
  invitedAt: string;
  /** Their first sign-in; absent until then. */
  joinedAt?: string;
  /** Set while the account is being erased: nobody gets in with it any more. */
  leavingAt?: string;
}

export interface MemberStore {
  listMembers(): Promise<Member[]>;
  getMember(ownerId: string): Promise<Member | undefined>;
  /** False when the account is invited already, which stays as it was. */
  inviteMember(member: Member): Promise<boolean>;
  /** Notes a sign-in: the first one's date, and the username of today. Answers the invitation as it now is; one being erased is left as it was. */
  joinMember(ownerId: string, login: string, at: string): Promise<Member | undefined>;
  setMemberLeaving(ownerId: string, at: string): Promise<void>;
  removeMember(ownerId: string): Promise<void>;
}

type Environment = Readonly<Record<string, string | undefined>>;
type Store<T> = () => T | Promise<T>;

/** Someone signed in: with Google, their address; with GitHub, their username. */
export interface SignedIn {
  id: string;
  email?: string | null;
  login?: string | null;
}

/** The account of a GitHub user. */
export const githubOwnerId = (id: number | string): string => `github_${id}`;

/** A GitHub username as typed ("@Ada", "https://github.com/ada"), or null when it is not one. */
export function normalizeLogin(value: string | null | undefined): string | null {
  const login = (value ?? "").trim().replace(/^(?:https:\/\/)?github\.com\//i, "").replace(/^@/, "").replace(/\/$/, "").toLowerCase();
  return /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/.test(login) ? login : null;
}

/** Whether this GitHub username is one of the hosts'. Nobody hosts where accounts are shared. */
export function isHost(login: string | null | undefined, env: Environment = process.env): boolean {
  if (!separateAccounts(env)) return false;
  const wanted = normalizeLogin(login);
  return wanted !== null && (env.KAIREN_HOSTS ?? "").split(",").some((host) => normalizeLogin(host) === wanted);
}

/** The store is asked for only when it is needed: neither a host nor shared accounts read it here. */
export async function isAdmitted(user: SignedIn, store: Store<Pick<MemberStore, "getMember">>, env: Environment = process.env): Promise<boolean> {
  if (!user.id) return false;
  if (!separateAccounts(env)) return isAllowedEmail(user.email, env.KAIREN_ALLOWED_EMAILS);
  // Only a GitHub sign-in counts: a session from before the accounts were separate opens nothing.
  if (!user.login) return false;
  if (isHost(user.login, env)) return true;
  const member = await (await store()).getMember(user.id);
  return Boolean(member?.joinedAt && !member.leavingAt);
}

/** At a GitHub sign-in, where accounts are separate: a host, or someone invited. Keeps who they are on GitHub, for the access to their repositories. */
export async function admitGitHubUser(
  user: { id: number; login: string },
  store: Store<Pick<MemberStore, "joinMember"> & { saveGitHubIdentity(ownerId: string, identity: { id: number; login: string; connectedAt: string }): Promise<void> }>,
  env: Environment = process.env,
  now = () => new Date(),
): Promise<boolean> {
  if (!separateAccounts(env)) return false;
  const ownerId = githubOwnerId(user.id);
  const at = now().toISOString();
  const members = await store();
  const member = await members.joinMember(ownerId, user.login, at);
  if (!isHost(user.login, env) && (!member?.joinedAt || member.leavingAt)) return false;
  await members.saveGitHubIdentity(ownerId, { id: user.id, login: user.login, connectedAt: at });
  return true;
}

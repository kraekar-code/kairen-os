import { errorMessage } from "@/lib/error-message";
import type { ISODateTime, RepositoryRef } from "../domain/types";
import type { GitHubCredentials } from "./credentials";
import { GitHubError } from "./port";

/**
 * Which repositories an account may work on, once accounts are separate
 * (`accounts.ts`). The Kairen GitHub App reaches every repository any client
 * installed it on: without this check, typing another client's repository
 * would open it. The person proves who they are on GitHub (`connect.ts`), and
 * GitHub says, for each repository, whether that person can write to it.
 *
 * The check stands on the way to every token (`credentialsFor`), so nothing
 * Kairen does for a project can go round it.
 */

/** Who the owner of a Kairen account is on GitHub. No token is kept. */
export interface GitHubIdentity {
  id: number;
  login: string;
  connectedAt: ISODateTime;
}

export interface GitHubIdentityStore {
  getGitHubIdentity(ownerId: string): Promise<GitHubIdentity | undefined>;
  saveGitHubIdentity(ownerId: string, identity: GitHubIdentity): Promise<void>;
  deleteGitHubIdentity(ownerId: string): Promise<void>;
}

type Repository = Pick<RepositoryRef, "owner" | "name">;

/** How long GitHub's answer is trusted: access removed on GitHub ends here within this long. */
export const ACCESS_TTL_MS = 5 * 60_000;
/** A refusal is asked again sooner: the person may be fixing it. */
const REFUSAL_TTL_MS = 60_000;
const TIMEOUT_MS = 15_000;

export const CONNECT_GITHUB_FIRST = "Connect your GitHub account first (Settings, Connections): Kairen only opens the repositories you can write to";

export class RepositoryAccess {
  private readonly answers = new Map<string, { refusal?: string; until: number }>();

  constructor(
    private readonly options: { store: Pick<GitHubIdentityStore, "getGitHubIdentity">; credentials?: GitHubCredentials; fetchImpl?: typeof fetch; now?: () => number },
  ) {}

  /** Why this account may not work on the repository; undefined when it may. Throws when GitHub cannot answer. */
  async refusal(ownerId: string, repository: Repository, { fresh = false } = {}): Promise<string | undefined> {
    const now = this.options.now?.() ?? Date.now();
    const identity = await this.options.store.getGitHubIdentity(ownerId);
    if (!identity) return CONNECT_GITHUB_FIRST;
    // By GitHub identity: once it is disconnected or changed, on any instance, what was answered for it no longer counts.
    const key = `${identity.id}\n${repository.owner}/${repository.name}`.toLowerCase();
    const known = this.answers.get(key);
    if (!fresh && known && known.until > now) return known.refusal;
    const refusal = await this.ask(identity, repository);
    this.answers.set(key, { refusal, until: now + (refusal ? REFUSAL_TTL_MS : ACCESS_TTL_MS) });
    return refusal;
  }

  /** The app's credentials, for the repositories this account may work on only. */
  credentialsFor(ownerId: string): GitHubCredentials | undefined {
    const { credentials } = this.options;
    if (!credentials) return undefined;
    return {
      kind: credentials.kind,
      installUrl: credentials.installUrl,
      token: async (repository) => {
        const refusal = await this.refusal(ownerId, repository);
        if (refusal) throw new GitHubError(refusal, 403);
        return credentials.token(repository);
      },
      invalidate: (repository) => credentials.invalidate(repository),
      ...(credentials.appSlug ? { appSlug: () => credentials.appSlug!() } : {}),
    };
  }

  private async ask(identity: GitHubIdentity, repository: Repository): Promise<string | undefined> {
    const { credentials, fetchImpl = fetch } = this.options;
    if (!credentials) return "The Kairen GitHub App is not configured on this installation";
    // One answer for "the app is not there" and "you cannot write to it": it does not tell who else uses Kairen.
    const refused = `Kairen cannot open ${repository.owner}/${repository.name} for you: the Kairen GitHub App must be installed on it${credentials.installUrl ? ` (${credentials.installUrl})` : ""}, and ${identity.login} must be able to write to it on GitHub`;
    if (!/^[A-Za-z0-9-]+$/.test(repository.owner) || !/^[A-Za-z0-9._-]+$/.test(repository.name) || /^\.{1,2}$/.test(repository.name)) return refused;
    let token: string;
    try {
      token = await credentials.token(repository);
    } catch (error) {
      if (error instanceof GitHubError && (error.status === 404 || error.status === 422)) return refused;
      throw error;
    }
    let response: Response;
    try {
      response = await fetchImpl(`https://api.github.com/repos/${repository.owner}/${repository.name}/collaborators/${encodeURIComponent(identity.login)}/permission`, {
        headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "kairen-control-center" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      });
    } catch (error) {
      throw new GitHubError(`GitHub is unreachable: ${errorMessage(error)}`);
    }
    if (response.status === 404) return refused;
    if (response.status !== 200) throw new GitHubError(`GitHub could not say who can write to ${repository.owner}/${repository.name}: ${response.status}`, response.status);
    const body = (await response.json().catch(() => ({}))) as { permission?: string; user?: { id?: number } | null };
    // GitHub answers "write" for maintainers too. The id: a login given up can be taken by someone else.
    return body.user?.id === identity.id && (body.permission === "admin" || body.permission === "write") ? undefined : refused;
  }
}

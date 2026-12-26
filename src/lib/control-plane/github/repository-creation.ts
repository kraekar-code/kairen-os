import type { GitHubAppCredentials, GitHubCredentials } from "./credentials";
import { GitHubError } from "./port";
import { errorMessage } from "@/lib/error-message";

/**
 * Creating a project's repository on GitHub, from Kairen: private and
 * empty. The first commit is Kairen's own (`bootstrap.ts`, a README), as for
 * any empty repository.
 *
 * Who may create it depends on how Kairen reaches GitHub:
 * - a personal access token creates it for its own user (`POST /user/repos`)
 *   or in an organization it belongs to (`POST /orgs/{org}/repos`); a
 *   fine-grained token needs the Administration permission for that;
 * - the Kairen GitHub App creates it in an organization it is installed on,
 *   with the Administration permission (read and write). GitHub never lets an
 *   app create a repository on a personal account: there, the person creates
 *   it, empty, and Kairen starts it.
 */

export type RepositoryCreation = { status: "created"; url: string } | { status: "exists" };

export interface RepositoryCreator {
  create(input: { owner: string; name: string; description: string }): Promise<RepositoryCreation>;
}

const API = "https://api.github.com";
const TIMEOUT_MS = 15_000;

async function call<T>(fetchImpl: typeof fetch, token: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: T & { message?: string; errors?: Array<{ message?: string }> } }> {
  let response: Response;
  try {
    response = await fetchImpl(`${API}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "kairen-control-center",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (error) {
    throw new GitHubError(`GitHub is unreachable: ${errorMessage(error)}`);
  }
  return { status: response.status, body: (await response.json().catch(() => ({}))) as T & { message?: string } };
}

function isAppCredentials(credentials: GitHubCredentials): credentials is GitHubAppCredentials {
  return credentials.kind === "app" && typeof (credentials as Partial<GitHubAppCredentials>).accountToken === "function";
}

export function createRepositoryCreator(credentials: GitHubCredentials, fetchImpl: typeof fetch = fetch): RepositoryCreator {
  return {
    async create({ owner, name, description }) {
      const repository = `${owner}/${name}`;
      let token: string;
      let path: string;
      let permission: string;
      if (isAppCredentials(credentials)) {
        const account = await credentials.accountToken(owner);
        if (!account) {
          throw new GitHubError(`The Kairen GitHub App is not installed on ${owner}${credentials.installUrl ? ` — install it: ${credentials.installUrl}` : ""}, so it cannot create ${repository}`, 404);
        }
        if (account.accountType === "User") {
          throw new GitHubError(`GitHub does not let an app create a repository on a personal account: create ${repository} on GitHub yourself, empty, with the Kairen GitHub App given access to it, and Kairen makes its first commit`, 403);
        }
        token = account.token;
        path = `/orgs/${encodeURIComponent(owner)}/repos`;
        permission = "the Kairen GitHub App needs the Administration permission (read and write) on the organization";
      } else {
        token = await credentials.token({ owner, name });
        const user = await call<{ login?: string }>(fetchImpl, token, "GET", "/user");
        if (user.status !== 200 || typeof user.body.login !== "string") throw new GitHubError(`GitHub refused Kairen's token: ${user.status} ${user.body.message ?? ""}`.trim(), user.status);
        const own = user.body.login.toLowerCase() === owner.toLowerCase();
        path = own ? "/user/repos" : `/orgs/${encodeURIComponent(owner)}/repos`;
        permission = own ? "Kairen's token needs the Administration permission (read and write) on your account" : `Kairen's token needs to be allowed to create repositories in ${owner}`;
      }
      const created = await call<{ html_url?: string }>(fetchImpl, token, "POST", path, { name, description: description.slice(0, 350), private: true, auto_init: false, has_wiki: false });
      if (created.status === 201) return { status: "created", url: created.body.html_url ?? `https://github.com/${repository}` };
      const detail = [created.body.message, ...(created.body.errors ?? []).map((error) => error.message)].filter(Boolean).join(": ");
      if (created.status === 422 && /already exists/i.test(detail)) return { status: "exists" };
      if (created.status === 403 || created.status === 404) throw new GitHubError(`GitHub refused to create ${repository} (${created.status}${detail ? ` ${detail}` : ""}): ${permission}`, created.status);
      throw new GitHubError(`GitHub could not create ${repository}: ${created.status}${detail ? ` ${detail}` : ""}`, created.status);
    },
  };
}


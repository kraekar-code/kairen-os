const TIMEOUT_MS = 15_000;

export interface GitHubUser {
  id: number;
  login: string;
}

/** The person behind a GitHub username; undefined when there is none (an organization or a bot is nobody). Throws when GitHub cannot answer. */
export async function findGitHubUser(login: string, { env = process.env, fetchImpl = fetch }: { env?: Readonly<Record<string, string | undefined>>; fetchImpl?: typeof fetch } = {}): Promise<GitHubUser | undefined> {
  const ask = (authorization?: string) =>
    fetchImpl(`https://api.github.com/users/${encodeURIComponent(login)}`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "kairen-control-center", ...(authorization ? { Authorization: authorization } : {}) },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  const [id, secret] = [env.KAIREN_GITHUB_APP_CLIENT_ID?.trim(), env.KAIREN_GITHUB_APP_CLIENT_SECRET?.trim()];
  // As the app: anonymous requests share a small allowance with everyone on the same server.
  let response = await ask(id && secret ? `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}` : undefined);
  if (response.status === 401 || response.status === 403) response = await ask();
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`GitHub could not look this username up (${response.status}): try again in a few minutes`);
  const user = (await response.json()) as { id?: unknown; login?: unknown; type?: unknown };
  return typeof user.id === "number" && typeof user.login === "string" && user.type === "User" ? { id: user.id, login: user.login } : undefined;
}

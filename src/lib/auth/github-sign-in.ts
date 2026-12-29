import GitHub from "next-auth/providers/github";

/**
 * Signing in with GitHub, through the Kairen GitHub App, where accounts are
 * separate: it is also how Kairen knows whose repositories it may open. The
 * token GitHub gives is read once, for the name and number, then revoked and
 * never stored. Kairen asks for no address.
 */

const TIMEOUT_MS = 15_000;

export interface GitHubProfile {
  id: number;
  login: string;
  name: string | null;
  avatar_url: string;
}

/** Who the token belongs to; the token is revoked whatever GitHub answers. */
export async function readGitHubProfile(token: string, app: { clientId?: string; clientSecret?: string }, fetchImpl: typeof fetch = fetch): Promise<GitHubProfile> {
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "kairen-control-center" };
  const signal = () => AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await fetchImpl("https://api.github.com/user", { headers: { ...headers, Authorization: `Bearer ${token}` }, signal: signal(), cache: "no-store" });
    const user = (await response.json().catch(() => ({}))) as Partial<GitHubProfile>;
    if (!response.ok || typeof user.id !== "number" || typeof user.login !== "string") throw new Error(`GitHub did not say who signed in: ${response.status}`);
    return user as GitHubProfile;
  } finally {
    // Not kept: at worst it expires by itself, within hours.
    await fetchImpl(`https://api.github.com/applications/${encodeURIComponent(app.clientId ?? "")}/token`, {
      method: "DELETE",
      headers: { ...headers, Authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString("base64")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ access_token: token }),
      signal: signal(),
    }).catch(() => undefined);
  }
}

export function githubSignIn(env: Readonly<Record<string, string | undefined>>) {
  const app = { clientId: env.KAIREN_GITHUB_APP_CLIENT_ID?.trim(), clientSecret: env.KAIREN_GITHUB_APP_CLIENT_SECRET?.trim() };
  return GitHub({
    ...app,
    checks: ["pkce", "state"],
    // A GitHub App has permissions, not scopes.
    authorization: { params: { scope: "" } },
    userinfo: {
      url: "https://api.github.com/user",
      request: ({ tokens }: { tokens: { access_token?: string } }) => readGitHubProfile(tokens.access_token ?? "", app),
    },
    profile: ({ id, login, name, avatar_url }) => ({ id: String(id), name: name ?? login, email: null, image: avatar_url }),
  });
}

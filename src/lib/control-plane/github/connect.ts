import { createHash, randomBytes } from "node:crypto";
import { deriveKey, openSecret, sealSecret } from "@/lib/secret-box";
import type { GitHubIdentity } from "./access";

/**
 * "Connect GitHub": the person signs in on GitHub through the Kairen GitHub
 * App, and Kairen reads who they are, once. The token GitHub gives for that
 * is revoked right after and never stored: Kairen works with the app's own.
 *
 * The state is sealed to the signed-in account and to this browser (a random
 * value in an HttpOnly cookie, also the PKCE verifier): a link prepared by
 * someone else, or opened in another person's session, connects nothing.
 */

const LIFETIME_MS = 10 * 60_000;
const TIMEOUT_MS = 15_000;

export interface GitHubConnectConfig {
  clientId: string;
  clientSecret: string;
  authSecret: string;
}

export function githubConnectConfig(env: Readonly<Record<string, string | undefined>>): GitHubConnectConfig | undefined {
  const clientId = env.KAIREN_GITHUB_APP_CLIENT_ID?.trim();
  const clientSecret = env.KAIREN_GITHUB_APP_CLIENT_SECRET?.trim();
  const authSecret = env.AUTH_SECRET;
  return clientId && clientSecret && authSecret ? { clientId, clientSecret, authSecret } : undefined;
}

export type GitHubConnectNotice = "connected" | "denied" | "failed";

export const GITHUB_CONNECT_NOTICES: Record<GitHubConnectNotice, string> = {
  connected: "Your GitHub account is connected.",
  denied: "The connection was cancelled on GitHub: nothing was connected.",
  failed: "Kairen could not finish the connection to GitHub. Try again from this page.",
};

export function githubConnectNotice(value: string | string[] | undefined): GitHubConnectNotice | undefined {
  return typeof value === "string" && Object.hasOwn(GITHUB_CONNECT_NOTICES, value) ? (value as GitHubConnectNotice) : undefined;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("base64url");
const stateKey = (config: GitHubConnectConfig) => deriveKey(config.authSecret, "github-connect");

/** GitHub's page to send the browser to, and the value its cookie keeps until it is back. */
export function startGitHubConnect(config: GitHubConnectConfig, ownerId: string, redirectUri: string, now = Date.now()): { url: string; verifier: string } {
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", sealSecret(JSON.stringify({ ownerId, browser: sha256(verifier), until: now + LIFETIME_MS }), stateKey(config), "state"));
  url.searchParams.set("code_challenge", sha256(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  return { url: url.toString(), verifier };
}

function stateMatches(config: GitHubConnectConfig, state: string | null, ownerId: string, verifier: string | undefined, now: number): boolean {
  if (!state || !verifier) return false;
  try {
    const opened = JSON.parse(openSecret(state, stateKey(config), "state")) as { ownerId?: unknown; browser?: unknown; until?: unknown };
    return opened.ownerId === ownerId && opened.browser === sha256(verifier) && typeof opened.until === "number" && opened.until > now;
  } catch {
    return false;
  }
}

export type GitHubConnectOutcome = { ok: true; identity: GitHubIdentity } | { ok: false; notice: "denied" | "failed"; reason: string };

/** What GitHub sent back, checked, and exchanged for who the person is. */
export async function finishGitHubConnect(
  config: GitHubConnectConfig,
  input: { ownerId: string; params: URLSearchParams; verifier: string | undefined; redirectUri: string },
  { fetchImpl = fetch, now = Date.now() }: { fetchImpl?: typeof fetch; now?: number } = {},
): Promise<GitHubConnectOutcome> {
  if (!stateMatches(config, input.params.get("state"), input.ownerId, input.verifier, now)) return { ok: false, notice: "failed", reason: "state" };
  if (input.params.get("error") === "access_denied") return { ok: false, notice: "denied", reason: "denied" };
  const code = input.params.get("code");
  if (!code) return { ok: false, notice: "failed", reason: "no code" };
  const call = async (url: string, init: RequestInit) => {
    const response = await fetchImpl(url, { ...init, headers: { Accept: "application/json", "User-Agent": "kairen-control-center", ...init.headers }, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
    return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, unknown> };
  };
  try {
    const exchanged = await call("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: config.clientId, client_secret: config.clientSecret, code, redirect_uri: input.redirectUri, code_verifier: input.verifier }),
    });
    const token = exchanged.body.access_token;
    if (typeof token !== "string") return { ok: false, notice: "failed", reason: `exchange ${exchanged.status}` };
    try {
      const user = await call("https://api.github.com/user", { headers: { Authorization: `Bearer ${token}` } });
      const { id, login } = user.body;
      if (user.status !== 200 || typeof id !== "number" || typeof login !== "string") return { ok: false, notice: "failed", reason: `user ${user.status}` };
      return { ok: true, identity: { id, login, connectedAt: new Date(now).toISOString() } };
    } finally {
      // Not kept: at worst it expires by itself.
      await call(`https://api.github.com/applications/${encodeURIComponent(config.clientId)}/token`, {
        method: "DELETE",
        headers: { Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`, "Content-Type": "application/json" },
        body: JSON.stringify({ access_token: token }),
      }).catch(() => undefined);
    }
  } catch {
    return { ok: false, notice: "failed", reason: "unreachable" };
  }
}

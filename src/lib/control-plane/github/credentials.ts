import { createPrivateKey, createSign, type KeyObject } from "node:crypto";
import type { RepositoryRef } from "../domain/types";
import { GitHubError } from "./port";
import { errorMessage } from "@/lib/error-message";

/**
 * How Kairen authenticates to GitHub, per repository.
 *
 * - `token`: one token for every repository — a fine-grained personal access
 *   token (`KAIREN_GITHUB_TOKEN`). Kairen then acts as that person.
 * - `app`: the Kairen GitHub App (`KAIREN_GITHUB_APP_ID` and
 *   `KAIREN_GITHUB_APP_PRIVATE_KEY`). Kairen acts as `<app>[bot]`, only on the
 *   repositories the app is installed on, with installation tokens that live
 *   one hour and are renewed here before they expire.
 */

export interface GitHubCredentials {
  readonly kind: "token" | "app";
  /** A token valid for this repository's API right now. */
  token(repository: Pick<RepositoryRef, "owner" | "name">): Promise<string>;
  /** Forget what is cached for the repository (after a 401). */
  invalidate(repository: Pick<RepositoryRef, "owner" | "name">): void;
  /** Where to install the app on a repository, when it is not installed there. */
  readonly installUrl?: string;
  /** The GitHub App's URL name (its bot comments as `<slug>[bot]`); absent for a personal token. */
  appSlug?(): Promise<string | undefined>;
}

export class StaticTokenCredentials implements GitHubCredentials {
  readonly kind = "token";
  constructor(private readonly value: string) {}
  async token(): Promise<string> {
    return this.value;
  }
  invalidate(): void {}
}

const API = "https://api.github.com";
const TIMEOUT_MS = 15_000;
/** Renew an installation token this long before GitHub expires it. */
const RENEW_BEFORE_MS = 5 * 60_000;
/** How long a repository's installation id is trusted before it is looked up again. */
const INSTALLATION_TTL_MS = 30 * 60_000;

function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

/**
 * The private key as Vercel or a `.env` file may hold it: a PEM with real or
 * escaped newlines, or the whole PEM base64-encoded on one line.
 */
export function parsePrivateKey(value: string): KeyObject {
  let pem = value.trim().replace(/^"|"$/g, "").replace(/\\n/g, "\n");
  if (!pem.includes("-----BEGIN")) pem = Buffer.from(pem, "base64").toString("utf8");
  try {
    return createPrivateKey(pem);
  } catch {
    throw new Error("KAIREN_GITHUB_APP_PRIVATE_KEY is not a valid private key: paste the .pem file GitHub generated for the app");
  }
}

/** The short-lived JWT a GitHub App signs to act as itself (RS256, 9 minutes, issued a minute early for clock drift). */
export function appJwt(appId: string, key: KeyObject, now: Date = new Date()): string {
  const seconds = Math.floor(now.getTime() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ iat: seconds - 60, exp: seconds + 9 * 60, iss: appId }));
  const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(key);
  return `${header}.${payload}.${base64url(signature)}`;
}

export interface GitHubAppOptions {
  appId: string;
  privateKey: string;
  /** The app's URL name, for the install link shown when it is missing on a repository. */
  slug?: string;
  /** Each token opens its one repository, not the whole installation: an installation of an organization covers repositories its members may not all see. */
  perRepository?: boolean;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export class GitHubAppCredentials implements GitHubCredentials {
  readonly kind = "app";
  readonly installUrl?: string;
  private slug?: Promise<string | undefined>;
  private readonly appId: string;
  private readonly key: KeyObject;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private readonly perRepository: boolean;
  private readonly installations = new Map<string, { id: number; until: number }>();
  private readonly tokens = new Map<string, { value: string; expiresAt: number }>();
  /** One request per installation at a time, so concurrent calls share a renewal. */
  private readonly pending = new Map<string, Promise<string>>();

  constructor(options: GitHubAppOptions) {
    if (!/^\d+$/.test(options.appId.trim())) throw new Error("KAIREN_GITHUB_APP_ID must be the numeric App ID shown on the app's settings page");
    this.appId = options.appId.trim();
    this.key = parsePrivateKey(options.privateKey);
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.perRepository = options.perRepository ?? false;
    this.now = options.now ?? (() => new Date());
    this.installUrl = options.slug ? `https://github.com/apps/${options.slug.trim()}/installations/new` : undefined;
    if (options.slug?.trim()) this.slug = Promise.resolve(options.slug.trim());
  }

  /** The app's URL name, which is also its bot's login without `[bot]`: the configured one, else GitHub's. */
  appSlug(): Promise<string | undefined> {
    this.slug ??= this.call<{ slug?: string }>("GET", "/app").then(
      ({ status, body }) => (status === 200 && typeof body.slug === "string" ? body.slug : undefined),
      () => undefined,
    );
    const pending = this.slug;
    // An answer GitHub could not give is asked again next time.
    void pending.then((slug) => {
      if (!slug && this.slug === pending) this.slug = undefined;
    });
    return pending;
  }

  private static key(repository: Pick<RepositoryRef, "owner" | "name">): string {
    return `${repository.owner}/${repository.name}`.toLowerCase();
  }

  /** What a cached token opens: its installation, or one repository of it. */
  private scope(id: number, repository: Pick<RepositoryRef, "owner" | "name">): string {
    return this.perRepository ? `${id}:${GitHubAppCredentials.key(repository)}` : String(id);
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T & { message?: string } }> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${API}${path}`, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${appJwt(this.appId, this.key, this.now())}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "kairen-control-center",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      });
    } catch (error) {
      throw new GitHubError(`GitHub is unreachable: ${errorMessage(error)}`);
    }
    return { status: response.status, body: (await response.json().catch(() => ({}))) as T & { message?: string } };
  }

  private async installationId(repository: Pick<RepositoryRef, "owner" | "name">): Promise<number> {
    const key = GitHubAppCredentials.key(repository);
    const cached = this.installations.get(key);
    if (cached && cached.until > this.now().getTime()) return cached.id;
    const { status, body } = await this.call<{ id: number }>("GET", `/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.name)}/installation`);
    if (status === 404) {
      throw new GitHubError(
        `The Kairen GitHub App is not installed on ${repository.owner}/${repository.name}${this.installUrl ? ` — install it: ${this.installUrl}` : ""}`,
        404,
      );
    }
    if (status === 401) throw new GitHubError("GitHub refused the Kairen GitHub App's credentials: check KAIREN_GITHUB_APP_ID and KAIREN_GITHUB_APP_PRIVATE_KEY", 401);
    if (status !== 200 || typeof body.id !== "number") throw new GitHubError(`GitHub could not find the app installation: ${status} ${body.message ?? ""}`.trim(), status);
    this.installations.set(key, { id: body.id, until: this.now().getTime() + INSTALLATION_TTL_MS });
    return body.id;
  }

  /**
   * A token of the app's installation on an account rather than on one of its
   * repositories, with the account's kind: what creating a repository there
   * needs. Undefined when the app is not installed on the account.
   */
  async accountToken(owner: string): Promise<{ token: string; accountType: "Organization" | "User" } | undefined> {
    for (const kind of ["orgs", "users"] as const) {
      const { status, body } = await this.call<{ id: number; account?: { type?: string } }>("GET", `/${kind}/${encodeURIComponent(owner)}/installation`);
      if (status === 404) continue;
      if (status === 401) throw new GitHubError("GitHub refused the Kairen GitHub App's credentials: check KAIREN_GITHUB_APP_ID and KAIREN_GITHUB_APP_PRIVATE_KEY", 401);
      if (status !== 200 || typeof body.id !== "number") throw new GitHubError(`GitHub could not find the app installation on ${owner}: ${status} ${body.message ?? ""}`.trim(), status);
      const issued = await this.call<{ token: string }>("POST", `/app/installations/${body.id}/access_tokens`);
      if (issued.status !== 201 || typeof issued.body.token !== "string") throw new GitHubError(`GitHub did not issue an installation token: ${issued.status} ${issued.body.message ?? ""}`.trim(), issued.status);
      return { token: issued.body.token, accountType: body.account?.type === "Organization" || kind === "orgs" ? "Organization" : "User" };
    }
    return undefined;
  }

  async token(repository: Pick<RepositoryRef, "owner" | "name">): Promise<string> {
    const key = GitHubAppCredentials.key(repository);
    const running = this.pending.get(key);
    if (running) return running;
    const next = (async () => {
      const id = await this.installationId(repository);
      const scope = this.scope(id, repository);
      const cached = this.tokens.get(scope);
      if (cached && cached.expiresAt - RENEW_BEFORE_MS > this.now().getTime()) return cached.value;
      const { status, body } = await this.call<{ token: string; expires_at: string }>("POST", `/app/installations/${id}/access_tokens`, this.perRepository ? { repositories: [repository.name] } : undefined);
      if (status === 404) {
        // Uninstalled since it was looked up.
        this.installations.delete(key);
        throw new GitHubError(`The Kairen GitHub App is no longer installed on ${repository.owner}/${repository.name}${this.installUrl ? ` — install it: ${this.installUrl}` : ""}`, 404);
      }
      if (status !== 201 || typeof body.token !== "string") throw new GitHubError(`GitHub did not issue an installation token: ${status} ${body.message ?? ""}`.trim(), status);
      this.tokens.set(scope, { value: body.token, expiresAt: Date.parse(body.expires_at) || this.now().getTime() + 55 * 60_000 });
      return body.token;
    })().finally(() => this.pending.delete(key));
    this.pending.set(key, next);
    return next;
  }

  invalidate(repository: Pick<RepositoryRef, "owner" | "name">): void {
    const key = GitHubAppCredentials.key(repository);
    const installation = this.installations.get(key);
    if (installation) this.tokens.delete(this.scope(installation.id, repository));
    this.installations.delete(key);
  }
}

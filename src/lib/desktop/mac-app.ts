import type { GitHubCredentials } from "@/lib/control-plane/github/credentials";
import { errorMessage } from "@/lib/error-message";

/**
 * Kairen for macOS, from the web app: which .dmg the Desktop workflow
 * (`.github/workflows/desktop.yml`) last built, a build of the app for the
 * current Kairen release, and the download. The repository is private, so the
 * file is never linked directly: `/api/desktop/mac-app` asks GitHub for a
 * short-lived download URL with Kairen's GitHub credentials and redirects to
 * it. The installed app updates itself the same way (`/api/desktop/update`),
 * from the signed update package built next to the .dmg.
 */

const API = "https://api.github.com";
const TIMEOUT_MS = 15_000;
export const MAC_APP_WORKFLOW = "desktop.yml";
const VERSION = /^\d+\.\d+\.\d+$/;

export interface MacAppConfig {
  repository: { owner: string; name: string };
  workflow: string;
  /** The branch the build runs from. */
  ref: string;
}

/**
 * The repository that builds the app: `KAIREN_DESKTOP_REPOSITORY` (owner/name),
 * else Kairen's own repository as Vercel names it to every deployment built
 * from GitHub. Undefined without either.
 */
export function macAppConfigFromEnv(env: NodeJS.ProcessEnv): MacAppConfig | undefined {
  const explicit = env.KAIREN_DESKTOP_REPOSITORY?.trim();
  const onGitHub = !env.VERCEL_GIT_PROVIDER || env.VERCEL_GIT_PROVIDER === "github";
  const owner = env.VERCEL_GIT_REPO_OWNER?.trim();
  const slug = env.VERCEL_GIT_REPO_SLUG?.trim();
  const named = explicit || (onGitHub && owner && slug ? `${owner}/${slug}` : undefined);
  const match = named ? /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(named) : null;
  if (!match) return undefined;
  const ref = (env.KAIREN_DESKTOP_REF?.trim() || "main").replace(/^refs\/heads\//, "");
  return { repository: { owner: match[1], name: match[2] }, workflow: MAC_APP_WORKFLOW, ref };
}

/** The version in the name Tauri gives the .dmg (`Kairen_0.45.1_universal.dmg`). */
export function dmgVersion(assetName: string): string | undefined {
  return /_(\d+\.\d+\.\d+)_[^_]*\.dmg$/i.exec(assetName)?.[1];
}

/** Negative when `a` is older than `b`; both are `x.y.z`. */
export function compareVersions(a: string, b: string): number {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

export interface MacAppBuild {
  version: string;
  assetId: number;
  assetName: string;
  size: number;
  publishedAt: string;
  releaseUrl: string;
  /** The update package built with it (`.app.tar.gz` and its `.sig`), when the build had the updater key. */
  update?: { assetId: number; assetName: string; signatureAssetId: number };
}

/** A release asset to download. */
export interface MacAppAsset {
  assetId: number;
  assetName: string;
}

/** The dynamic update answer Tauri's updater reads: the newest build when it is newer than the app's. */
export interface MacAppUpdate {
  version: string;
  notes: string;
  pub_date: string;
  url: string;
  signature: string;
}

/** The build the app at `current` should update to: the newest one, if it is newer and has an update package. */
export function updateFor(status: MacAppStatus, current: string): MacAppBuild | undefined {
  const latest = status.latest;
  if (!latest?.update || !VERSION.test(current)) return undefined;
  return compareVersions(latest.version, current) > 0 ? latest : undefined;
}

export interface MacAppStatus {
  /** The newest .dmg built, if any. */
  latest?: MacAppBuild;
  /** The version of Kairen's latest release (its `vX.Y.Z` tag), if any. */
  kairenVersion?: string;
  /** A Desktop workflow run that has not finished yet. */
  building?: { url: string; startedAt: string };
}

/** What the "Build" button should do now. */
export type MacAppBuildPlan = { kind: "build"; version: string } | { kind: "building" } | { kind: "current" } | { kind: "no-release" };

export function macAppBuildPlan(status: MacAppStatus): MacAppBuildPlan {
  if (status.building) return { kind: "building" };
  if (!status.kairenVersion) return { kind: "no-release" };
  if (status.latest && compareVersions(status.latest.version, status.kairenVersion) >= 0) return { kind: "current" };
  return { kind: "build", version: status.kairenVersion };
}

interface RawRelease {
  tag_name: string;
  html_url: string;
  draft: boolean;
  prerelease: boolean;
  created_at: string;
  published_at: string | null;
  assets?: Array<{ id: number; name: string; size: number }>;
}

interface RawRun {
  status: string;
  html_url: string;
  run_started_at?: string;
  created_at: string;
}

export class MacAppError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MacAppError";
  }
}

export class MacAppReleases {
  constructor(
    private readonly config: MacAppConfig,
    private readonly credentials: GitHubCredentials,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async status(): Promise<MacAppStatus> {
    const [releases, runs] = await Promise.all([
      this.json<RawRelease[]>(`/releases?per_page=100`),
      this.json<{ workflow_runs: RawRun[] }>(`/actions/workflows/${encodeURIComponent(this.config.workflow)}/runs?per_page=10`),
    ]);
    let latest: MacAppBuild | undefined;
    let kairenVersion: string | undefined;
    for (const release of releases) {
      const web = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name);
      if (web && !release.draft && !release.prerelease) {
        if (!kairenVersion || compareVersions(web[1], kairenVersion) > 0) kairenVersion = web[1];
        continue;
      }
      if (!release.tag_name.startsWith("desktop-")) continue;
      const assets = release.assets ?? [];
      const archive = assets.find((asset) => asset.name.endsWith(".app.tar.gz"));
      const signature = archive && assets.find((asset) => asset.name === `${archive.name}.sig`);
      const update = archive && signature ? { assetId: archive.id, assetName: archive.name, signatureAssetId: signature.id } : undefined;
      for (const asset of assets) {
        const version = dmgVersion(asset.name);
        if (!version) continue;
        const publishedAt = release.published_at ?? release.created_at;
        const newer = !latest || compareVersions(version, latest.version) > 0 || (version === latest.version && publishedAt > latest.publishedAt);
        if (newer) latest = { version, assetId: asset.id, assetName: asset.name, size: asset.size, publishedAt, releaseUrl: release.html_url, ...(update ? { update } : {}) };
      }
    }
    const running = runs.workflow_runs.find((run) => run.status !== "completed");
    return { latest, kairenVersion, building: running ? { url: running.html_url, startedAt: running.run_started_at ?? running.created_at } : undefined };
  }

  /** Starts the Desktop workflow, which builds `version` into the release `desktop-v<version>`. */
  async startBuild(version: string): Promise<void> {
    if (!VERSION.test(version)) throw new MacAppError(`'${version}' is not a version (x.y.z)`);
    await this.call("POST", `/actions/workflows/${encodeURIComponent(this.config.workflow)}/dispatches`, { ref: this.config.ref, inputs: { version } });
  }

  /** A short-lived URL GitHub serves the asset from, without authentication. */
  async downloadUrl(asset: MacAppAsset): Promise<string> {
    const response = await this.call("GET", `/releases/assets/${asset.assetId}`, undefined, { accept: "application/octet-stream", redirect: "manual" });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) return location;
    throw new MacAppError(`GitHub did not return a download link for ${asset.assetName} (HTTP ${response.status})`);
  }

  /** The update package's signature, the text of its `.sig` asset. */
  async signature(build: MacAppBuild): Promise<string> {
    if (!build.update) throw new MacAppError(`Kairen ${build.version} has no update package`);
    const url = await this.downloadUrl({ assetId: build.update.signatureAssetId, assetName: `${build.update.assetName}.sig` });
    let response: Response;
    try {
      // GitHub's signed URL needs no token, and must not get one.
      response = await this.fetchImpl(url, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
    } catch (error) {
      throw new MacAppError(`GitHub is unreachable: ${errorMessage(error)}`);
    }
    if (!response.ok) throw new MacAppError(`GitHub did not serve the signature of Kairen ${build.version} (HTTP ${response.status})`);
    return (await response.text()).trim();
  }

  private async json<T>(path: string): Promise<T> {
    return (await (await this.call("GET", path)).json()) as T;
  }

  private async call(method: string, path: string, body?: unknown, options: { accept?: string; redirect?: RequestRedirect } = {}, retried = false): Promise<Response> {
    const { owner, name } = this.config.repository;
    const token = await this.credentials.token(this.config.repository);
    let response: Response;
    try {
      response = await this.fetchImpl(`${API}/repos/${owner}/${name}${path}`, {
        method,
        headers: {
          Accept: options.accept ?? "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "kairen-control-center",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: options.redirect ?? "follow",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      });
    } catch (error) {
      throw new MacAppError(`GitHub is unreachable: ${errorMessage(error)}`);
    }
    if ((response.status === 401 || response.status === 403) && this.credentials.kind === "app" && !retried) {
      // An installation token revoked early, or minted before the app had the permission: renew it once.
      this.credentials.invalidate(this.config.repository);
      return this.call(method, path, body, options, true);
    }
    if (response.status >= 400) {
      const payload = (await response.json().catch(() => ({}))) as { message?: string };
      throw new MacAppError(`GitHub refused ${method} ${path} (HTTP ${response.status}${payload.message ? `: ${payload.message}` : ""})`);
    }
    return response;
  }
}

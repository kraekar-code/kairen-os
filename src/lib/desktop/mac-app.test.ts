import assert from "node:assert/strict";
import test from "node:test";
import { StaticTokenCredentials } from "@/lib/control-plane/github/credentials";
import { compareVersions, dmgVersion, macAppBuildPlan, macAppConfigFromEnv, MacAppError, MacAppReleases, updateFor } from "./mac-app";

const CONFIG = { repository: { owner: "acme", name: "kairen" }, workflow: "desktop.yml", ref: "main" };

interface Call {
  method: string;
  url: string;
  body?: unknown;
  accept?: string;
  redirect?: RequestRedirect;
}

function github(routes: Record<string, () => Response>): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = init?.headers as Record<string, string>;
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined, accept: headers.Accept, redirect: init?.redirect });
    const route = routes[`${method} ${url.replace("https://api.github.com/repos/acme/kairen", "")}`];
    return route ? route() : new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const json = (value: unknown) => () => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });

const RELEASES = [
  { tag_name: "v0.45.1", html_url: "https://github.com/acme/kairen/releases/tag/v0.45.1", draft: false, prerelease: false, created_at: "2026-10-16T07:43:00Z", published_at: "2026-10-16T07:43:27Z", assets: [] },
  { tag_name: "v0.44.0", html_url: "u", draft: false, prerelease: false, created_at: "2026-10-16T06:21:00Z", published_at: "2026-10-16T06:21:14Z", assets: [] },
  { tag_name: "v0.46.0", html_url: "u", draft: true, prerelease: false, created_at: "2026-10-17T00:00:00Z", published_at: null, assets: [] },
  {
    tag_name: "desktop-dev-1fb5d63",
    html_url: "https://github.com/acme/kairen/releases/tag/untagged-a71a",
    draft: true,
    prerelease: false,
    created_at: "2026-10-17T14:41:00Z",
    published_at: null,
    assets: [
      { id: 7, name: "Kairen_0.1.0_universal.dmg", size: 12_400_000 },
      { id: 8, name: "Kairen_universal.app.tar.gz", size: 12_000_000 },
    ],
  },
];

test("the repository comes from KAIREN_DESKTOP_REPOSITORY, else from Vercel's Git variables", () => {
  assert.deepEqual(macAppConfigFromEnv({ KAIREN_DESKTOP_REPOSITORY: "acme/kairen" } as unknown as NodeJS.ProcessEnv), CONFIG);
  assert.deepEqual(macAppConfigFromEnv({ VERCEL_GIT_PROVIDER: "github", VERCEL_GIT_REPO_OWNER: "acme", VERCEL_GIT_REPO_SLUG: "kairen" } as unknown as NodeJS.ProcessEnv), CONFIG);
  assert.equal(macAppConfigFromEnv({ VERCEL_GIT_PROVIDER: "gitlab", VERCEL_GIT_REPO_OWNER: "acme", VERCEL_GIT_REPO_SLUG: "kairen" } as unknown as NodeJS.ProcessEnv), undefined);
  assert.equal(macAppConfigFromEnv({ KAIREN_DESKTOP_REPOSITORY: "not a repository" } as unknown as NodeJS.ProcessEnv), undefined);
  assert.equal(macAppConfigFromEnv({} as unknown as NodeJS.ProcessEnv), undefined);
});

test("the version is read from Tauri's .dmg name, and versions compare as numbers", () => {
  assert.equal(dmgVersion("Kairen_0.45.1_universal.dmg"), "0.45.1");
  assert.equal(dmgVersion("Kairen_0.45.1_aarch64.dmg"), "0.45.1");
  assert.equal(dmgVersion("Kairen_universal.app.tar.gz"), undefined);
  assert.ok(compareVersions("0.9.0", "0.10.0") < 0);
  assert.equal(compareVersions("1.2.3", "1.2.3"), 0);
});

test("status finds the newest .dmg, the latest published Kairen release and a running build", async () => {
  const { fetchImpl } = github({
    "GET /releases?per_page=100": json(RELEASES),
    "GET /actions/workflows/desktop.yml/runs?per_page=10": json({ workflow_runs: [{ status: "in_progress", html_url: "https://github.com/acme/kairen/actions/runs/1", run_started_at: "2026-10-17T15:00:00Z", created_at: "2026-10-17T15:00:00Z" }] }),
  });
  const status = await new MacAppReleases(CONFIG, new StaticTokenCredentials("t"), fetchImpl).status();
  assert.equal(status.kairenVersion, "0.45.1", "drafts are not releases");
  assert.deepEqual(status.latest, { version: "0.1.0", assetId: 7, assetName: "Kairen_0.1.0_universal.dmg", size: 12_400_000, publishedAt: "2026-10-17T14:41:00Z", releaseUrl: "https://github.com/acme/kairen/releases/tag/untagged-a71a" });
  assert.deepEqual(status.building, { url: "https://github.com/acme/kairen/actions/runs/1", startedAt: "2026-10-17T15:00:00Z" });
});

test("the build plan builds the latest Kairen release only when no build runs and the app is older", () => {
  const latest = { version: "0.1.0", assetId: 7, assetName: "Kairen_0.1.0_universal.dmg", size: 1, publishedAt: "", releaseUrl: "" };
  assert.deepEqual(macAppBuildPlan({ latest, kairenVersion: "0.45.1" }), { kind: "build", version: "0.45.1" });
  assert.deepEqual(macAppBuildPlan({ kairenVersion: "0.45.1" }), { kind: "build", version: "0.45.1" });
  assert.deepEqual(macAppBuildPlan({ latest: { ...latest, version: "0.45.1" }, kairenVersion: "0.45.1" }), { kind: "current" });
  assert.deepEqual(macAppBuildPlan({ latest, kairenVersion: "0.45.1", building: { url: "u", startedAt: "" } }), { kind: "building" });
  assert.deepEqual(macAppBuildPlan({ latest }), { kind: "no-release" });
});

test("startBuild dispatches the Desktop workflow on the branch with the version, and refuses anything else", async () => {
  const { fetchImpl, calls } = github({ "POST /actions/workflows/desktop.yml/dispatches": () => new Response(null, { status: 204 }) });
  const releases = new MacAppReleases(CONFIG, new StaticTokenCredentials("t"), fetchImpl);
  await releases.startBuild("0.45.1");
  assert.deepEqual(calls[0].body, { ref: "main", inputs: { version: "0.45.1" } });
  await assert.rejects(releases.startBuild("0.45.1; rm -rf"), MacAppError);
  assert.equal(calls.length, 1);
});

test("downloadUrl returns the short-lived URL GitHub redirects the asset to, without following it", async () => {
  const { fetchImpl, calls } = github({ "GET /releases/assets/7": () => new Response(null, { status: 302, headers: { Location: "https://objects.githubusercontent.com/signed" } }) });
  const releases = new MacAppReleases(CONFIG, new StaticTokenCredentials("t"), fetchImpl);
  const build = { version: "0.1.0", assetId: 7, assetName: "Kairen_0.1.0_universal.dmg", size: 1, publishedAt: "", releaseUrl: "" };
  assert.equal(await releases.downloadUrl(build), "https://objects.githubusercontent.com/signed");
  assert.equal(calls[0].accept, "application/octet-stream");
  assert.equal(calls[0].redirect, "manual");
});

test("a GitHub refusal becomes a MacAppError with the status", async () => {
  const { fetchImpl } = github({});
  await assert.rejects(new MacAppReleases(CONFIG, new StaticTokenCredentials("t"), fetchImpl).status(), (error: unknown) => error instanceof MacAppError && /HTTP 404/.test(error.message));
});

const SIGNED_RELEASE = {
  tag_name: "desktop-v0.46.0",
  html_url: "https://github.com/acme/kairen/releases/tag/desktop-v0.46.0",
  draft: false,
  prerelease: true,
  created_at: "2026-10-18T09:00:00Z",
  published_at: "2026-10-18T09:10:00Z",
  assets: [
    { id: 20, name: "Kairen_0.46.0_universal.dmg", size: 12_500_000 },
    { id: 21, name: "Kairen_universal.app.tar.gz", size: 12_100_000 },
    { id: 22, name: "Kairen_universal.app.tar.gz.sig", size: 400 },
  ],
};

test("a build with an update package and its signature carries them; one without the signature does not", async () => {
  const { fetchImpl } = github({
    "GET /releases?per_page=100": json([...RELEASES, SIGNED_RELEASE]),
    "GET /actions/workflows/desktop.yml/runs?per_page=10": json({ workflow_runs: [] }),
  });
  const status = await new MacAppReleases(CONFIG, new StaticTokenCredentials("t"), fetchImpl).status();
  assert.equal(status.latest?.version, "0.46.0");
  assert.deepEqual(status.latest?.update, { assetId: 21, assetName: "Kairen_universal.app.tar.gz", signatureAssetId: 22 });
  assert.equal(status.building, undefined);
});

test("the app updates only to a newer build that has an update package", () => {
  const signed = { version: "0.46.0", assetId: 20, assetName: "Kairen_0.46.0_universal.dmg", size: 1, publishedAt: "", releaseUrl: "", update: { assetId: 21, assetName: "Kairen_universal.app.tar.gz", signatureAssetId: 22 } };
  assert.equal(updateFor({ latest: signed }, "0.45.1"), signed);
  assert.equal(updateFor({ latest: signed }, "0.46.0"), undefined, "the same version");
  assert.equal(updateFor({ latest: signed }, "0.47.0"), undefined, "never a downgrade");
  assert.equal(updateFor({ latest: { ...signed, update: undefined } }, "0.1.0"), undefined, "no package");
  assert.equal(updateFor({ latest: signed }, "not-a-version"), undefined);
  assert.equal(updateFor({}, "0.1.0"), undefined);
});

test("signature reads the .sig asset through GitHub's signed URL, without sending the token there", async () => {
  const calls: Array<{ url: string; authorization?: string }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, authorization: (init?.headers as Record<string, string> | undefined)?.Authorization });
    if (url.endsWith("/releases/assets/22")) return new Response(null, { status: 302, headers: { Location: "https://objects.githubusercontent.com/sig" } });
    if (url === "https://objects.githubusercontent.com/sig") return new Response("dW50cnVzdGVkIGNvbW1lbnQ=\n", { status: 200 });
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  const build = { version: "0.46.0", assetId: 20, assetName: "Kairen_0.46.0_universal.dmg", size: 1, publishedAt: "", releaseUrl: "", update: { assetId: 21, assetName: "Kairen_universal.app.tar.gz", signatureAssetId: 22 } };
  assert.equal(await new MacAppReleases(CONFIG, new StaticTokenCredentials("t"), fetchImpl).signature(build), "dW50cnVzdGVkIGNvbW1lbnQ=");
  assert.equal(calls[0].authorization, "Bearer t");
  assert.equal(calls[1].authorization, undefined);
  await assert.rejects(new MacAppReleases(CONFIG, new StaticTokenCredentials("t"), fetchImpl).signature({ ...build, update: undefined }), MacAppError);
});

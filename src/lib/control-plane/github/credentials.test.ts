import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import { githubCredentialsFromEnv } from "../runtime";
import { appJwt, GitHubAppCredentials, parsePrivateKey, StaticTokenCredentials } from "./credentials";
import { RestGitHubClient } from "./rest-client";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const REPO = { owner: "acme", name: "snapnotes", defaultBranch: "main" };

const env = (values: Record<string, string>) => values as NodeJS.ProcessEnv;

function decode(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

interface Call {
  method: string;
  path: string;
  authorization: string;
}

/** GitHub's App endpoints: one installation on acme/snapnotes, tokens numbered in order. */
function githubApp(options: { installed?: boolean; expiresInMs?: number; now: () => Date; rejectToken?: string; forbidToken?: string } = { now: () => new Date() }) {
  const calls: Call[] = [];
  let issued = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).replace("https://api.github.com", "");
    const authorization = (init?.headers as Record<string, string>).Authorization;
    calls.push({ method: init?.method ?? "GET", path, authorization });
    if (path === "/repos/acme/snapnotes/installation") {
      return options.installed === false ? new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }) : new Response(JSON.stringify({ id: 42 }), { status: 200 });
    }
    if (path === "/app/installations/42/access_tokens") {
      issued += 1;
      return new Response(JSON.stringify({ token: `ghs_${issued}`, expires_at: new Date(options.now().getTime() + (options.expiresInMs ?? 3_600_000)).toISOString() }), { status: 201 });
    }
    if (path === "/repos/acme/snapnotes") {
      if (authorization === `Bearer ${options.rejectToken}`) return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
      if (authorization === `Bearer ${options.forbidToken}` || options.forbidToken === "*") return new Response(JSON.stringify({ message: "Resource not accessible by integration" }), { status: 403 });
      return new Response(JSON.stringify({ default_branch: "main", html_url: "https://github.com/acme/snapnotes", private: true, description: null }), { status: 200 });
    }
    return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

test("the app JWT is RS256, signed by the app's key, issued a minute early and valid nine minutes", () => {
  const now = new Date("2026-09-26T10:00:00Z");
  const jwt = appJwt("123456", parsePrivateKey(PEM), now);
  const [header, payload, signature] = jwt.split(".");
  assert.deepEqual(decode(header), { alg: "RS256", typ: "JWT" });
  const seconds = now.getTime() / 1000;
  assert.deepEqual(decode(payload), { iat: seconds - 60, exp: seconds + 540, iss: "123456" });
  assert.equal(createVerify("RSA-SHA256").update(`${header}.${payload}`).verify(publicKey, Buffer.from(signature, "base64url")), true);
});

test("the private key is accepted with escaped newlines, quoted, or base64-encoded", () => {
  const escaped = `"${PEM.trim().replace(/\n/g, "\\n")}"`;
  const encoded = Buffer.from(PEM).toString("base64");
  for (const value of [PEM, escaped, encoded]) assert.equal(parsePrivateKey(value).asymmetricKeyType, "rsa");
  assert.throws(() => parsePrivateKey("not a key"), /paste the \.pem file/);
});

test("installation tokens are fetched per repository, shared, cached and renewed before they expire", async () => {
  let clock = new Date("2026-09-26T10:00:00Z");
  const now = () => clock;
  const github = githubApp({ now });
  const credentials = new GitHubAppCredentials({ appId: "123456", privateKey: PEM, fetchImpl: github.fetchImpl, now });
  const [first, concurrent] = await Promise.all([credentials.token(REPO), credentials.token(REPO)]);
  assert.equal(first, "ghs_1");
  assert.equal(concurrent, "ghs_1");
  assert.deepEqual(
    github.calls.map((call) => `${call.method} ${call.path}`),
    ["GET /repos/acme/snapnotes/installation", "POST /app/installations/42/access_tokens"],
  );
  assert.match(github.calls[0].authorization, /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);

  clock = new Date(clock.getTime() + 50 * 60_000);
  assert.equal(await credentials.token(REPO), "ghs_1", "still valid for ten minutes");
  clock = new Date(clock.getTime() + 6 * 60_000);
  assert.equal(await credentials.token(REPO), "ghs_2", "renewed five minutes before expiry");
  // The installation is looked up again after 30 minutes, so an uninstalled app is noticed.
  assert.equal(github.calls.filter((call) => call.path.endsWith("/installation")).length, 2);
  assert.equal(await credentials.token(REPO), "ghs_2");
  assert.equal(github.calls.filter((call) => call.path.endsWith("/installation")).length, 2, "the installation id is cached in between");
});

test("a repository without the app says so, with the install link", async () => {
  const github = githubApp({ installed: false, now: () => new Date() });
  const credentials = new GitHubAppCredentials({ appId: "123456", privateKey: PEM, slug: "kairen-app", fetchImpl: github.fetchImpl });
  await assert.rejects(credentials.token(REPO), /The Kairen GitHub App is not installed on acme\/snapnotes — install it: https:\/\/github\.com\/apps\/kairen-app\/installations\/new/);
  const client = new RestGitHubClient(REPO, credentials, github.fetchImpl);
  await assert.rejects(client.getRepository(), /not installed on acme\/snapnotes/);
});

test("the REST client uses the installation token and renews it once when GitHub rejects it", async () => {
  const github = githubApp({ now: () => new Date(), rejectToken: "ghs_1" });
  const credentials = new GitHubAppCredentials({ appId: "123456", privateKey: PEM, fetchImpl: github.fetchImpl });
  const client = new RestGitHubClient(REPO, credentials, github.fetchImpl);
  assert.equal((await client.getRepository()).defaultBranch, "main");
  const repositoryCalls = github.calls.filter((call) => call.path === "/repos/acme/snapnotes");
  assert.deepEqual(repositoryCalls.map((call) => call.authorization), ["Bearer ghs_1", "Bearer ghs_2"]);
});

test("a token minted before the app got a permission is renewed once on a 403; a permission it lacks is still refused", async () => {
  const granted = githubApp({ now: () => new Date(), forbidToken: "ghs_1" });
  const client = new RestGitHubClient(REPO, new GitHubAppCredentials({ appId: "123456", privateKey: PEM, fetchImpl: granted.fetchImpl }), granted.fetchImpl);
  assert.equal((await client.getRepository()).defaultBranch, "main");
  assert.deepEqual(granted.calls.filter((call) => call.path === "/repos/acme/snapnotes").map((call) => call.authorization), ["Bearer ghs_1", "Bearer ghs_2"]);

  const lacking = githubApp({ now: () => new Date(), forbidToken: "*" });
  const refused = new RestGitHubClient(REPO, new GitHubAppCredentials({ appId: "123456", privateKey: PEM, fetchImpl: lacking.fetchImpl }), lacking.fetchImpl);
  await assert.rejects(refused.getRepository(), /403 Resource not accessible by integration/);
  assert.equal(lacking.calls.filter((call) => call.path === "/repos/acme/snapnotes").length, 2, "one renewal, not a loop");
});

test("the environment selects the app over a personal token, and never falls back from a half-configured app", () => {
  const logged: string[] = [];
  const logger = { log: (_level: string, _event: string, fields: Record<string, unknown>) => void logged.push(String(fields.message)) };
  assert.equal(githubCredentialsFromEnv(env({ KAIREN_GITHUB_APP_ID: "123", KAIREN_GITHUB_APP_PRIVATE_KEY: PEM, KAIREN_GITHUB_TOKEN: "pat" }))?.kind, "app");
  assert.equal(githubCredentialsFromEnv(env({ KAIREN_GITHUB_APP_ID: "123", KAIREN_GITHUB_APP_PRIVATE_KEY: PEM, KAIREN_GITHUB_APP_SLUG: "kairen-app" }))?.installUrl, "https://github.com/apps/kairen-app/installations/new");
  assert.ok(githubCredentialsFromEnv(env({ KAIREN_GITHUB_TOKEN: "pat" })) instanceof StaticTokenCredentials);
  assert.equal(githubCredentialsFromEnv(env({})), undefined);
  assert.equal(githubCredentialsFromEnv(env({ KAIREN_GITHUB_APP_ID: "123", KAIREN_GITHUB_TOKEN: "pat" }), { logger: logger as never }), undefined);
  assert.equal(githubCredentialsFromEnv(env({ KAIREN_GITHUB_APP_ID: "kairen", KAIREN_GITHUB_APP_PRIVATE_KEY: PEM }), { logger: logger as never }), undefined);
  assert.deepEqual(logged, ["Set both KAIREN_GITHUB_APP_ID and KAIREN_GITHUB_APP_PRIVATE_KEY (missing the private key)", "KAIREN_GITHUB_APP_ID must be the numeric App ID shown on the app's settings page"]);
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { GoogleSignIn } from "@/veqi/core/google-signin";
import { fakeConnector, testCore } from "@/veqi/core/test-support";
import { kairenAdmits, kairenIdentity } from "./connector";
import { allowedExtensionRedirect, googleCallbackUrl, googleIdentity, googleSignInFromEnv } from "./google";
import { handleVeqiRequest, type VeqiHttpDeps } from "@/veqi/core/api";

const asEnv = (values: Record<string, string>) => values as Readonly<Record<string, string | undefined>>;
const EXTENSION = "abcdefghijklmnopabcdefghijklmnop";
const REDIRECT = `https://${EXTENSION}.chromiumapp.org/veqi`;
const BASE = "https://kairen.example.com/api/veqi/v1";
const VERIFIER = "v".repeat(43);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const ENV = asEnv({ KAIREN_ALLOWED_EMAILS: "owner@example.com" });

function idToken(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part(claims)}.sig`;
}

function setup(email = "owner@example.com") {
  let nonce = "";
  const google = new GoogleSignIn({
    clientId: "client",
    clientSecret: "secret",
    secret: "k".repeat(40),
    allowRedirect: (url) => allowedExtensionRedirect(url, ENV),
    fetch: (async () => Response.json({ id_token: idToken({ iss: "https://accounts.google.com", aud: "client", sub: "42", email, email_verified: true, name: "Owner", nonce, exp: Math.floor(Date.now() / 1000) + 600 }) })) as typeof fetch,
  });
  const core = testCore({ connectors: [fakeConnector("kairen", () => undefined)], connectorForProvider: { kairen: "kairen" } });
  let session: { id: string; email: string } | null = null;
  const deps: VeqiHttpDeps = {
    veqi: { ...core, origins: new Set() },
    session: async () => (session ? kairenIdentity(session) : null),
    google: { signIn: google, identity: (profile) => googleIdentity(profile, ENV), callbackUrl: (request) => googleCallbackUrl(request, {}) },
  };
  const call = (method: string, path: string, init: { body?: unknown; headers?: Record<string, string> } = {}) =>
    handleVeqiRequest(deps, new Request(`${BASE}/${path}`, { method, redirect: "manual", headers: { "content-type": "application/json", ...init.headers }, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) }), path.split("?")[0].split("/"));

  /** The extension's whole sign-in: start, Google, callback, token. */
  async function signInWithGoogle(): Promise<{ token: string; account: { id: string } }> {
    const start = await call("GET", `auth/google/start?challenge=${CHALLENGE}&redirect_uri=${encodeURIComponent(REDIRECT)}`);
    assert.equal(start.status, 302);
    const authorize = new URL(start.headers.get("location") ?? "");
    assert.equal(authorize.searchParams.get("redirect_uri"), "https://kairen.example.com/api/veqi/v1/auth/google/callback");
    nonce = authorize.searchParams.get("nonce") ?? "";
    const callback = await call("GET", `auth/google/callback?code=g&state=${encodeURIComponent(authorize.searchParams.get("state") ?? "")}`);
    assert.equal(callback.status, 302);
    const back = new URL(callback.headers.get("location") ?? "");
    assert.equal(`${back.origin}${back.pathname}`, REDIRECT);
    const token = await call("POST", "auth/google/token", { body: { code: back.searchParams.get("code"), verifier: VERIFIER, label: "Chrome" } });
    assert.equal(token.status, 201);
    return (await token.json()) as { token: string; account: { id: string } };
  }
  return { core, call, signInWithGoogle, signInToKairen: () => (session = { id: "google_42", email }) };
}

test("signing in with Google, with no Kairen session, reaches the same Veqi account as Kairen, connected to Kairen", async () => {
  const { call, signInWithGoogle, signInToKairen, core } = setup();
  const google = await signInWithGoogle();
  const me = (await (await call("GET", "me", { headers: { authorization: `Bearer ${google.token}` } })).json()) as { account: { id: string; identities: Array<{ provider: string; subject: string }> }; connections: Array<{ connector: string; subject: string }> };
  assert.deepEqual(me.account.identities.map((identity) => `${identity.provider}:${identity.subject}`), ["google:42", "kairen:google_42"]);
  assert.deepEqual(me.connections.map((connection) => `${connection.connector}:${connection.subject}`), ["kairen:google_42"]);

  signInToKairen();
  const viaKairen = (await (await call("GET", "me")).json()) as { account: { id: string } };
  assert.equal(viaKairen.account.id, google.account.id);
  assert.equal((await core.accounts.resolve(kairenIdentity({ id: "google_42", email: "owner@example.com" }))).id, google.account.id);
});

test("a Kairen account signing in with Google later gets the same account too", async () => {
  const { call, signInWithGoogle, signInToKairen } = setup();
  signInToKairen();
  const viaKairen = (await (await call("GET", "me")).json()) as { account: { id: string } };
  const google = await signInWithGoogle();
  assert.equal(google.account.id, viaKairen.account.id);
});

test("a Google account Kairen does not admit gets a Veqi account of its own, with no Kairen connection", async () => {
  const { call, signInWithGoogle } = setup("stranger@example.com");
  const google = await signInWithGoogle();
  const me = (await (await call("GET", "me", { headers: { authorization: `Bearer ${google.token}` } })).json()) as { connections: unknown[] };
  assert.deepEqual(me.connections, []);
});

test("a forged code, a wrong verifier or an unknown extension get nothing", async () => {
  const { call } = setup();
  assert.equal((await call("POST", "auth/google/token", { body: { code: "forged", verifier: VERIFIER } })).status, 400);
  assert.equal((await call("GET", `auth/google/start?challenge=${CHALLENGE}&redirect_uri=${encodeURIComponent("https://evil.example.com/")}`)).status, 400);
  assert.equal((await call("GET", "auth/google/callback?code=x&state=forged")).status, 400);
  const unconfigured: VeqiHttpDeps = { veqi: { ...testCore(), origins: new Set() }, session: async () => null };
  assert.equal((await handleVeqiRequest(unconfigured, new Request(`${BASE}/auth/google/start`), ["auth", "google", "start"])).status, 404);
});

test("only extension redirects are allowed, only listed ones when VEQI_EXTENSION_IDS is set, and production requires the list", () => {
  assert.equal(allowedExtensionRedirect(new URL(REDIRECT), asEnv({})), true);
  assert.equal(allowedExtensionRedirect(new URL("https://evil.example.com/"), asEnv({})), false);
  assert.equal(allowedExtensionRedirect(new URL(REDIRECT), asEnv({ VEQI_EXTENSION_IDS: "ponmlkjihgfedcbaponmlkjihgfedcba" })), false);
  assert.equal(allowedExtensionRedirect(new URL(REDIRECT), asEnv({ VEQI_EXTENSION_IDS: EXTENSION })), true);
  assert.equal(allowedExtensionRedirect(new URL(REDIRECT), asEnv({ VERCEL_ENV: "production" })), false);
  assert.equal(allowedExtensionRedirect(new URL(REDIRECT), asEnv({ VERCEL_ENV: "production", VEQI_EXTENSION_IDS: EXTENSION })), true);
});

test("Google sign-in is configured from Veqi's own client, else Kairen's, and needs a long enough secret", () => {
  assert.equal(googleSignInFromEnv(asEnv({})), undefined);
  assert.equal(googleSignInFromEnv(asEnv({ AUTH_GOOGLE_ID: "id", AUTH_GOOGLE_SECRET: "s", AUTH_SECRET: "short" })), undefined);
  assert.ok(googleSignInFromEnv(asEnv({ AUTH_GOOGLE_ID: "id", AUTH_GOOGLE_SECRET: "s", AUTH_SECRET: "x".repeat(32) })));
  assert.equal(googleCallbackUrl(new Request("https://preview.example.com/api/veqi/v1/auth/google/start"), asEnv({ VEQI_PUBLIC_URL: "https://kairen.example.com/" })), "https://kairen.example.com/api/veqi/v1/auth/google/callback");
});

test("Kairen admits an account as an owner only while that owner's email is allowed", async () => {
  const core = testCore();
  const account = await core.accounts.resolve(kairenIdentity({ id: "google_42", email: "owner@example.com" }));
  assert.equal(kairenAdmits(account, "google_42", "owner@example.com"), true);
  assert.equal(kairenAdmits(account, "google_42", "someone@example.com"), false);
  assert.equal(kairenAdmits(account, "google_99", "owner@example.com"), false);
});

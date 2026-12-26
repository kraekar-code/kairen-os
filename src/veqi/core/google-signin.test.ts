import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { GOOGLE_TOKEN_URL, GoogleSignIn, GoogleSignInError, HANDOFF_TTL_MS, jwtClaims, seal, unseal, verifyIdTokenClaims } from "./google-signin";

const CLIENT = "veqi-client.apps.googleusercontent.com";
const SECRET = "s".repeat(40);
const REDIRECT = "https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/veqi";
const CALLBACK = "https://kairen.example.com/api/veqi/v1/auth/google/callback";
const VERIFIER = "v".repeat(43);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

function idToken(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part(claims)}.signature`;
}

/** Google's token endpoint, answering with an ID token built from the nonce the authorize URL carried. */
function fakeGoogle(overrides: Record<string, unknown> = {}) {
  const exchanges: URLSearchParams[] = [];
  let nonce = "";
  const fetchImpl = (async (url: string, init: RequestInit) => {
    assert.equal(url, GOOGLE_TOKEN_URL);
    const form = new URLSearchParams(String(init.body));
    exchanges.push(form);
    return Response.json({
      id_token: idToken({ iss: "https://accounts.google.com", aud: CLIENT, sub: "1234567890", email: "owner@example.com", email_verified: true, name: "Owner", nonce, exp: Math.floor(Date.now() / 1000) + 600, ...overrides }),
    });
  }) as typeof fetch;
  return { fetchImpl, exchanges, setNonce: (value: string) => (nonce = value) };
}

function signIn(google: ReturnType<typeof fakeGoogle>, now?: () => number) {
  return new GoogleSignIn({ clientId: CLIENT, clientSecret: "client-secret", secret: SECRET, allowRedirect: (url) => url.hostname.endsWith(".chromiumapp.org"), fetch: google.fetchImpl, ...(now ? { now } : {}) });
}

/** Runs start → Google → callback, and returns the device's redirect. */
async function signInFlow(google: ReturnType<typeof fakeGoogle>, flow = signIn(google)) {
  const authorize = new URL(flow.start({ challenge: CHALLENGE, redirectUri: REDIRECT, callbackUrl: CALLBACK }));
  google.setNonce(authorize.searchParams.get("nonce") ?? "");
  return { authorize, back: new URL(await flow.callback({ code: "google-code", state: authorize.searchParams.get("state"), error: null })), flow };
}

test("start sends the browser to Google with Veqi's client, its callback, a nonce and a sealed state", async () => {
  const google = fakeGoogle();
  const { authorize } = await signInFlow(google);
  assert.equal(authorize.origin + authorize.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(authorize.searchParams.get("client_id"), CLIENT);
  assert.equal(authorize.searchParams.get("redirect_uri"), CALLBACK);
  assert.equal(authorize.searchParams.get("scope"), "openid email profile");
  assert.ok(!authorize.toString().includes(CHALLENGE), "the challenge travels sealed");
});

test("the whole flow: Google's code is exchanged on Veqi's callback, and only the device's verifier redeems the handoff code", async () => {
  const google = fakeGoogle();
  const { back, flow } = await signInFlow(google);
  assert.equal(back.origin + back.pathname, REDIRECT);
  assert.equal(google.exchanges[0].get("redirect_uri"), CALLBACK);
  assert.equal(google.exchanges[0].get("grant_type"), "authorization_code");
  const code = back.searchParams.get("code");
  assert.equal(flow.redeem({ code, verifier: "w".repeat(43) }), undefined, "another verifier");
  assert.deepEqual(flow.redeem({ code, verifier: VERIFIER }), { sub: "1234567890", email: "owner@example.com", name: "Owner" });
});

test("a handoff code expires after a minute", async () => {
  let now = Date.now();
  const google = fakeGoogle();
  const { back, flow } = await signInFlow(google, signIn(google, () => now));
  now += HANDOFF_TTL_MS + 1;
  assert.equal(flow.redeem({ code: back.searchParams.get("code"), verifier: VERIFIER }), undefined);
});

test("start refuses a missing challenge and a redirect Veqi does not allow", () => {
  const flow = signIn(fakeGoogle());
  assert.throws(() => flow.start({ challenge: "short", redirectUri: REDIRECT, callbackUrl: CALLBACK }), (error: unknown) => error instanceof GoogleSignInError && error.code === "invalid_request");
  assert.throws(() => flow.start({ challenge: CHALLENGE, redirectUri: "https://evil.example.com/", callbackUrl: CALLBACK }), (error: unknown) => error instanceof GoogleSignInError && error.code === "redirect_not_allowed");
  assert.throws(() => flow.start({ challenge: CHALLENGE, redirectUri: "http://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/", callbackUrl: CALLBACK }), GoogleSignInError);
});

test("a forged state is refused, and a denied consent goes back to the device as an error, with no code", async () => {
  const flow = signIn(fakeGoogle());
  await assert.rejects(flow.callback({ code: "x", state: seal("another-secret-another-secret-123", "google-state-v1", { v: 1 }), error: null }), (error: unknown) => error instanceof GoogleSignInError && error.code === "invalid_state");
  const state = new URL(flow.start({ challenge: CHALLENGE, redirectUri: REDIRECT, callbackUrl: CALLBACK })).searchParams.get("state");
  const back = new URL(await flow.callback({ code: null, state, error: "access_denied" }));
  assert.equal(back.searchParams.get("error"), "access_denied");
  assert.equal(back.searchParams.get("code"), null);
});

test("an ID token for another client, another sign-in or an unverified email is refused", async () => {
  for (const overrides of [{ aud: "someone-else" }, { nonce: "replayed" }, { email_verified: false }, { iss: "https://evil.example.com" }, { exp: 1 }]) {
    const google = fakeGoogle(overrides);
    await assert.rejects(signInFlow(google), (error: unknown) => error instanceof GoogleSignInError && error.code === "invalid_token", JSON.stringify(overrides));
  }
  assert.throws(() => verifyIdTokenClaims(jwtClaims("not.a-jwt"), { clientId: CLIENT, nonce: "n", now: Date.now() }), GoogleSignInError);
});

test("sealed values open only with the same secret and purpose", () => {
  const sealed = seal(SECRET, "a", { x: 1 });
  assert.deepEqual(unseal(SECRET, "a", sealed), { x: 1 });
  assert.equal(unseal(SECRET, "b", sealed), undefined);
  assert.equal(unseal("t".repeat(40), "a", sealed), undefined);
  assert.throws(() => new GoogleSignIn({ clientId: CLIENT, clientSecret: "x", secret: "short", allowRedirect: () => true }), GoogleSignInError);
});

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { CODE_TTL_MS, challengeOf, desktopCallbackUrl, desktopCodeOutcome, isChallenge, issueDesktopCode, redeemDesktopCode } from "./desktop-handoff";

const SECRET = "test-secret-at-least-32-characters-long";
const ALLOWED = "owner@example.com";
const identity = { id: "google_123", email: "owner@example.com", name: "Owner", image: null };
const verifier = randomBytes(32).toString("base64url");
const challenge = challengeOf(verifier);
const NOW = 1_800_000_000_000;

function issue(overrides: Partial<Parameters<typeof issueDesktopCode>[0]> = {}) {
  return issueDesktopCode({ identity, challenge, secret: SECRET, now: NOW, ...overrides });
}

test("a code redeemed with its verifier, in time, gives back the identity it was issued for", () => {
  assert.equal(isChallenge(challenge), true);
  assert.deepEqual(redeemDesktopCode({ code: issue(), verifier, secret: SECRET, now: NOW + CODE_TTL_MS, allowedEmails: ALLOWED }), identity);
});

test("a code is refused with another verifier, after it expires, or under another secret", () => {
  const code = issue();
  const other = randomBytes(32).toString("base64url");
  assert.equal(redeemDesktopCode({ code, verifier: other, secret: SECRET, now: NOW, allowedEmails: ALLOWED }), null, "a stolen code without the app's verifier");
  assert.equal(redeemDesktopCode({ code, verifier, secret: SECRET, now: NOW + CODE_TTL_MS + 1, allowedEmails: ALLOWED }), null, "expired");
  assert.equal(redeemDesktopCode({ code, verifier, secret: "another-secret-of-at-least-32-chars!!", now: NOW, allowedEmails: ALLOWED }), null, "another deployment's secret");
});

test("a tampered or malformed code is refused without throwing", () => {
  const code = issue();
  const tampered = Buffer.from(code, "base64url");
  tampered[tampered.length - 1] ^= 1;
  for (const bad of [tampered.toString("base64url"), "", "not a code", "AAAA"]) {
    assert.equal(redeemDesktopCode({ code: bad, verifier, secret: SECRET, now: NOW, allowedEmails: ALLOWED }), null);
  }
  assert.equal(redeemDesktopCode({ code, verifier: "short", secret: SECRET, now: NOW, allowedEmails: ALLOWED }), null);
});

test("an email removed from the allowlist since the code was issued is refused", () => {
  assert.equal(redeemDesktopCode({ code: issue(), verifier, secret: SECRET, now: NOW, allowedEmails: "someone@else.com" }), null);
});

test("only an S256 challenge is accepted, and the callback is the app's URL scheme", () => {
  assert.equal(isChallenge("too-short"), false);
  assert.equal(isChallenge(`${challenge}x`), false);
  assert.throws(() => issue({ challenge: "nope" }));
  assert.equal(desktopCallbackUrl("a+b/c"), "kairen://auth?code=a%2Bb%2Fc");
});

test("the confirmation post gets a code only from Kairen's origin, with a valid challenge and a session", () => {
  const base = { appOrigin: "https://kairen.example", challenge, identity, secret: SECRET, now: NOW };
  assert.deepEqual(desktopCodeOutcome({ ...base, origin: "https://evil.example" }), { status: 403 });
  assert.deepEqual(desktopCodeOutcome({ ...base, origin: null }), { status: 403 });
  assert.deepEqual(desktopCodeOutcome({ ...base, origin: base.appOrigin, challenge: "short" }), { status: 400 });
  assert.deepEqual(desktopCodeOutcome({ ...base, origin: base.appOrigin, secret: undefined }), { status: 400 });
  assert.deepEqual(desktopCodeOutcome({ ...base, origin: base.appOrigin, identity: null }), { status: 303, location: `https://kairen.example/desktop/connect?challenge=${challenge}` });

  const issued = desktopCodeOutcome({ ...base, origin: base.appOrigin });
  assert.equal(issued.status, 303);
  const code = new URL((issued as { location: string }).location).searchParams.get("code")!;
  assert.ok((issued as { location: string }).location.startsWith("kairen://auth?code="));
  assert.deepEqual(redeemDesktopCode({ code, verifier, secret: SECRET, now: NOW, allowedEmails: ALLOWED }), identity);
});

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { decode } from "next-auth/jwt";
import { NextRequest } from "next/server";
import { challengeOf, issueDesktopCode } from "@/lib/auth/desktop-handoff";
import { GET } from "./route";

const SECRET = "test-secret-at-least-32-characters-long";

test("a valid code and verifier set the session cookie Auth.js reads, then open the dashboard", async () => {
  process.env.AUTH_SECRET = SECRET;
  process.env.KAIREN_ALLOWED_EMAILS = "owner@example.com";
  const verifier = randomBytes(32).toString("base64url");
  const code = issueDesktopCode({ identity: { id: "google_1", email: "owner@example.com", name: "Owner", image: null }, challenge: challengeOf(verifier), secret: SECRET, now: Date.now() });

  const response = await GET(new NextRequest(`https://kairen.example/api/desktop/session?code=${code}&verifier=${verifier}`));
  assert.equal(new URL(response.headers.get("location")!).pathname, "/");
  const cookie = response.cookies.get("__Secure-authjs.session-token");
  assert.ok(cookie, "the secure session cookie is set");
  assert.equal(cookie.httpOnly, true);
  const token = await decode({ token: cookie.value, secret: SECRET, salt: "__Secure-authjs.session-token" });
  assert.equal(token?.kairenUserId, "google_1");
  assert.equal(token?.email, "owner@example.com");

  const refused = await GET(new NextRequest(`https://kairen.example/api/desktop/session?code=${code}&verifier=${randomBytes(32).toString("base64url")}`));
  assert.equal(new URL(refused.headers.get("location")!).pathname, "/login");
  assert.equal(refused.cookies.get("__Secure-authjs.session-token"), undefined);
});

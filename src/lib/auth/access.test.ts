import assert from "node:assert/strict";
import test from "node:test";
import { isAllowedEmail, normalizeEmail, sanitizeCallbackPath } from "./access";

test("email allowlist is normalized and fails closed", () => {
  const allowlist = " owner@example.com,SECOND@example.com ";
  assert.equal(normalizeEmail(" OWNER@EXAMPLE.COM "), "owner@example.com");
  assert.equal(isAllowedEmail("Owner@example.com", allowlist), true);
  assert.equal(isAllowedEmail("second@example.com", allowlist), true);
  assert.equal(isAllowedEmail("other@example.com", allowlist), false);
  assert.equal(isAllowedEmail("owner@example.com", ""), false);
  assert.equal(isAllowedEmail(undefined, allowlist), false);
});

test("callback URLs preserve safe deep links and reject open redirects", () => {
  assert.equal(sanitizeCallbackPath("/"), "/");
  assert.equal(sanitizeCallbackPath("/projects/snapnotes/missions/4?tab=spec"), "/projects/snapnotes/missions/4?tab=spec");
  assert.equal(sanitizeCallbackPath("/council"), "/", "the council was removed: its old links land on the home page");
  assert.equal(sanitizeCallbackPath("https://evil.example/projects"), "/");
  assert.equal(sanitizeCallbackPath("//evil.example/projects"), "/");
  assert.equal(sanitizeCallbackPath("/login"), "/");
  assert.equal(sanitizeCallbackPath("/projectsevil"), "/");
  assert.equal(sanitizeCallbackPath("/api/auth/signout"), "/");
  assert.equal(sanitizeCallbackPath("/connect/authorize?client_id=v1.a&state=b"), "/connect/authorize?client_id=v1.a&state=b", "connecting Claude comes back after /login");
  assert.equal(sanitizeCallbackPath("/desktop/connect?challenge=abc"), "/desktop/connect?challenge=abc", "the macOS app's sign-in comes back after /login");
  assert.equal(sanitizeCallbackPath("/desktop/other"), "/");
  assert.equal(sanitizeCallbackPath("/m"), "/m");
  assert.equal(sanitizeCallbackPath("/m/decision%3Aabc?x=1"), "/m/decision%3Aabc?x=1");
  assert.equal(sanitizeCallbackPath("/mx"), "/");
  assert.equal(sanitizeCallbackPath("//m"), "/");
  assert.equal(sanitizeCallbackPath("https://evil.example/m"), "/");
});

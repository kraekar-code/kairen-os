import assert from "node:assert/strict";
import test from "node:test";
import { MAX_MESSAGE_MOCKUPS, MOCKUP_HTML_CHARS, MOCKUP_RESPONSE_HEADERS, mockupHref, normalizeMockup, normalizeMockups } from "./mockups";

test("a mockup is bounded: its title tidied, its HTML cut, its viewport clamped, an empty page dropped", () => {
  assert.equal(normalizeMockup({ html: "   " }), undefined);
  assert.equal(normalizeMockup({}), undefined);
  const long = normalizeMockup({ title: "  Mission \n screen  ", html: `<html>${"x".repeat(MOCKUP_HTML_CHARS)}</html>`, width: 12, height: 1e9 });
  assert.equal(long?.title, "Mission screen");
  assert.equal(long?.html.length, MOCKUP_HTML_CHARS);
  assert.deepEqual([long?.width, long?.height], [320, 6000]);
  const bare = normalizeMockup({ title: "", html: "<html></html>", width: Number.NaN, height: undefined });
  assert.deepEqual(bare, { title: "Mockup", html: "<html></html>", width: 1280, height: 800 });
  assert.deepEqual(normalizeMockup({ html: "<html></html>", width: 1279.6, height: 799.4 })?.width, 1280);
});

test("an answer keeps at most a few mockups, each with a fresh id", () => {
  let next = 0;
  const drafts = Array.from({ length: MAX_MESSAGE_MOCKUPS + 2 }, (_, index) => ({ title: `Screen ${index}`, html: `<html>${index}</html>`, width: 1280, height: 800 }));
  const kept = normalizeMockups([{ html: "" }, ...drafts], () => `id-${(next += 1)}`);
  assert.equal(kept.length, MAX_MESSAGE_MOCKUPS);
  assert.deepEqual(kept.map((mockup) => [mockup.id, mockup.title]), [
    ["id-1", "Screen 0"],
    ["id-2", "Screen 1"],
    ["id-3", "Screen 2"],
  ]);
  assert.deepEqual(normalizeMockups(undefined, () => "never"), []);
});

test("a mockup is served on its own URL under a policy that sandboxes it", () => {
  assert.equal(mockupHref("my-app", 7, "k 1/2"), "/projects/my-app/explore/7/mockups/k%201%2F2");
  const policy = MOCKUP_RESPONSE_HEADERS["content-security-policy"];
  assert.match(policy, /^sandbox; /, "no script, no form, no navigation, and an opaque origin");
  assert.match(policy, /default-src 'none'/);
  assert.match(policy, /frame-ancestors 'self'/);
  assert.doesNotMatch(policy, /script-src/);
  assert.equal(MOCKUP_RESPONSE_HEADERS["content-type"], "text/html; charset=utf-8");
  assert.equal(MOCKUP_RESPONSE_HEADERS["x-content-type-options"], "nosniff");
});

import assert from "node:assert/strict";
import test from "node:test";
import manifest from "@/app/manifest";
import { isIos, isStandalone, needsHomeScreenInstall } from "./standalone";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120";

test("manifest names Kairen Pocket, starts at /m and is standalone", () => {
  const m = manifest();
  assert.equal(m.name, "Kairen Pocket");
  assert.equal(m.start_url, "/m");
  assert.equal(m.display, "standalone");
});

test("manifest has 192 and 512 px icons", () => {
  const sizes = (manifest().icons ?? []).map((i) => i.sizes);
  assert.ok(sizes.includes("192x192"));
  assert.ok(sizes.includes("512x512"));
});

test("iOS detection covers iPhone and iPadOS", () => {
  assert.equal(isIos({ userAgent: IPHONE }), true);
  assert.equal(isIos({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 }), true);
  assert.equal(isIos({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 0 }), false);
  assert.equal(isIos({ userAgent: ANDROID }), false);
});

test("standalone detection reads navigator.standalone and display-mode", () => {
  assert.equal(isStandalone({ userAgent: IPHONE, navigatorStandalone: true }), true);
  assert.equal(isStandalone({ userAgent: IPHONE, displayModeStandalone: true }), true);
  assert.equal(isStandalone({ userAgent: IPHONE }), false);
});

test("the hint is needed only on iOS outside standalone", () => {
  assert.equal(needsHomeScreenInstall({ userAgent: IPHONE }), true);
  assert.equal(needsHomeScreenInstall({ userAgent: IPHONE, navigatorStandalone: true }), false);
  assert.equal(needsHomeScreenInstall({ userAgent: ANDROID }), false);
});

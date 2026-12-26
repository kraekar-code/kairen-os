import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { featureFlagEnvName, isFeatureEnabled } from "./feature-flags";

// A release activates a flag by flipping its file, so these tests read the
// registered value instead of assuming the flag is still off.
test("patch-release-cadence is registered in feature-flags.json, and the file decides without an override", () => {
  const flags = JSON.parse(readFileSync(path.join(process.cwd(), "feature-flags.json"), "utf8"));
  assert.equal(typeof flags["patch-release-cadence"]?.enabled, "boolean");
  assert.equal(isFeatureEnabled("patch-release-cadence", { env: {} }), flags["patch-release-cadence"].enabled);
});

test("the environment override wins over feature-flags.json, either way", () => {
  assert.equal(featureFlagEnvName("patch-release-cadence"), "FEATURE_FLAG_PATCH_RELEASE_CADENCE");
  const on = { "patch-release-cadence": { enabled: true } };
  const off = { "patch-release-cadence": { enabled: false } };
  assert.equal(isFeatureEnabled("patch-release-cadence", { env: { FEATURE_FLAG_PATCH_RELEASE_CADENCE: "true" }, flags: off }), true);
  assert.equal(isFeatureEnabled("patch-release-cadence", { env: { FEATURE_FLAG_PATCH_RELEASE_CADENCE: "false" }, flags: on }), false);
  assert.equal(isFeatureEnabled("patch-release-cadence", { env: {}, flags: on }), true);
  // Anything but true or false leaves the file in charge; an unregistered flag is off.
  assert.equal(isFeatureEnabled("patch-release-cadence", { env: { FEATURE_FLAG_PATCH_RELEASE_CADENCE: "yes" }, flags: off }), false);
  assert.equal(isFeatureEnabled("patch-release-cadence", { env: {}, flags: {} }), false);
});

test("a value per environment: QA on and production off reads on in a preview, off on the production deployment", () => {
  const qaOnly = { "patch-release-cadence": { enabled: { qa: true, production: false } } };
  assert.equal(isFeatureEnabled("patch-release-cadence", { env: { VERCEL_ENV: "preview" }, flags: qaOnly }), true);
  assert.equal(isFeatureEnabled("patch-release-cadence", { env: { VERCEL_ENV: "production" }, flags: qaOnly }), false);
  assert.equal(isFeatureEnabled("patch-release-cadence", { env: { VERCEL_ENV: "production", FEATURE_FLAG_PATCH_RELEASE_CADENCE: "true" }, flags: qaOnly }), true);
});

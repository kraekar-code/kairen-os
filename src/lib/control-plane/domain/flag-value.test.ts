import assert from "node:assert/strict";
import test from "node:test";
import { enabledFieldOf, flagEnabledIn, flagValueOf, runtimeFlagEnvironment } from "./flag-value";

test("an enabled field is one value everywhere, or one per environment; anything else is off", () => {
  assert.deepEqual(flagValueOf(true), { qa: true, production: true });
  assert.deepEqual(flagValueOf(false), { qa: false, production: false });
  assert.deepEqual(flagValueOf("true"), { qa: false, production: false });
  assert.deepEqual(flagValueOf({ qa: true, production: false }), { qa: true, production: false });
  assert.deepEqual(flagValueOf({ qa: "yes" }), { qa: false, production: false });
  assert.deepEqual(flagValueOf([true]), { qa: false, production: false });
});

test("environments that agree are written as a plain boolean", () => {
  assert.equal(enabledFieldOf({ qa: true, production: true }), true);
  assert.equal(enabledFieldOf({ qa: false, production: false }), false);
  assert.deepEqual(enabledFieldOf({ qa: true, production: false }), { qa: true, production: false });
});

test("the running environment: KAIREN_ENVIRONMENT, else production on a Vercel production deployment, else QA", () => {
  assert.equal(runtimeFlagEnvironment({}), "qa");
  assert.equal(runtimeFlagEnvironment({ VERCEL_ENV: "preview" }), "qa");
  assert.equal(runtimeFlagEnvironment({ VERCEL_ENV: "production" }), "production");
  assert.equal(runtimeFlagEnvironment({ VERCEL_ENV: "production", KAIREN_ENVIRONMENT: "qa" }), "qa");
  assert.equal(runtimeFlagEnvironment({ KAIREN_ENVIRONMENT: " Production " }), "production");
  assert.equal(runtimeFlagEnvironment({ VERCEL_ENV: "preview", KAIREN_ENVIRONMENT: "staging" }), "qa", "an unknown value is ignored");
  const qaOnly = { qa: true, production: false };
  assert.equal(flagEnabledIn(qaOnly, { VERCEL_ENV: "preview" }), true);
  assert.equal(flagEnabledIn(qaOnly, { VERCEL_ENV: "production" }), false);
  assert.equal(flagEnabledIn(true, { VERCEL_ENV: "production" }), true);
});

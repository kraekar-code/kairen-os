import assert from "node:assert/strict";
import test from "node:test";
import { uploadAuth } from "./upload-auth";

const ENV = { KAIREN_API_TOKEN: "s3cret-token" };

test("a valid bearer token is accepted", () => {
  assert.equal(uploadAuth("Bearer s3cret-token", ENV), "bearer");
});

test("an invalid, malformed or unconfigured bearer token is denied", () => {
  assert.equal(uploadAuth("Bearer wrong", ENV), "denied");
  assert.equal(uploadAuth("s3cret-token", ENV), "denied");
  assert.equal(uploadAuth("Bearer ", ENV), "denied");
  assert.equal(uploadAuth("Bearer s3cret-token", {}), "denied");
  assert.equal(uploadAuth("Bearer ", { KAIREN_API_TOKEN: " " }), "denied");
});

test("without an Authorization header the session decides", () => {
  assert.equal(uploadAuth(null, ENV), "session");
  assert.equal(uploadAuth(null, {}), "session");
});

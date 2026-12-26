import assert from "node:assert/strict";
import { test } from "node:test";
import { clearMicGranted, isMicReady, MIC_GRANTED_KEY, requestMic, type MicPermissionState } from "./mic.js";
import type { StorageArea } from "./settings.js";

function memoryArea(): StorageArea & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  return {
    data,
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((k) => k in data).map((k) => [k, data[k]]));
    },
    async set(items) {
      Object.assign(data, items);
    },
  };
}

const state = (value: MicPermissionState | undefined) => async () => value;

test("first use: no stored flag means the panel is not ready", async () => {
  assert.equal(await isMicReady(memoryArea(), state("granted")), false);
});

test("a granted request stores the flag, then the panel starts without a prompt", async () => {
  const storage = memoryArea();
  let stopped = 0;
  const result = await requestMic(storage, async () => ({ getTracks: () => [{ stop: () => void (stopped += 1) }] }));
  assert.deepEqual(result, { ok: true });
  assert.equal(stopped, 1);
  assert.equal(storage.data[MIC_GRANTED_KEY], true);
  assert.equal(await isMicReady(storage, state("granted")), true);
  assert.equal(await isMicReady(storage, state(undefined)), true);
});

test("a refused request leaves the flag false with a message", async () => {
  const storage = memoryArea();
  const denied = Object.assign(new Error("denied"), { name: "NotAllowedError" });
  const result = await requestMic(storage, async () => {
    throw denied;
  });
  assert.equal(result.ok, false);
  assert.equal(storage.data[MIC_GRANTED_KEY], false);
  assert.equal(await isMicReady(storage, state("granted")), false);
});

test("a permission the browser took back sends the owner to onboarding again", async () => {
  const storage = memoryArea();
  storage.data[MIC_GRANTED_KEY] = true;
  assert.equal(await isMicReady(storage, state("prompt")), false);
  assert.equal(await isMicReady(storage, state("denied")), false);
  assert.equal(await isMicReady(storage, async () => Promise.reject(new Error("unsupported"))), true);
  await clearMicGranted(storage);
  assert.equal(await isMicReady(storage, state("granted")), false);
});

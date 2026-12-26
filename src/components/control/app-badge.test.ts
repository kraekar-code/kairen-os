import assert from "node:assert/strict";
import test from "node:test";
import { syncAppBadge, type BadgingNavigator } from "./app-badge";

function recorder() {
  const calls: string[] = [];
  const navigator: BadgingNavigator = {
    setAppBadge: async (count) => void calls.push(`set:${count}`),
    clearAppBadge: async () => void calls.push("clear"),
  };
  return { navigator, calls };
}

test("syncAppBadge sets the count when there is something unread and clears it at zero", () => {
  const { navigator, calls } = recorder();
  syncAppBadge(navigator, 3);
  syncAppBadge(navigator, 0);
  assert.deepEqual(calls, ["set:3", "clear"]);
});

test("syncAppBadge does nothing without the Badging API and swallows its rejections", async () => {
  assert.doesNotThrow(() => syncAppBadge(undefined, 2));
  assert.doesNotThrow(() => syncAppBadge({}, 2));
  const rejecting: BadgingNavigator = { setAppBadge: () => Promise.reject(new Error("denied")) };
  assert.doesNotThrow(() => syncAppBadge(rejecting, 2));
  await new Promise((resolve) => setTimeout(resolve, 0));
});

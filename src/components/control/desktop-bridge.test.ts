import assert from "node:assert/strict";
import test from "node:test";
import { isDesktopApp, reportAttentionToDesktop, type DesktopWindow } from "./desktop-bridge";

function app() {
  const calls: [string, unknown][] = [];
  const win: DesktopWindow = { __KAIREN_DESKTOP__: true, __TAURI_INTERNALS__: { invoke: async (command, args) => void calls.push([command, args]) } };
  return { win, calls };
}

test("the count goes to the macOS app as a whole, non-negative number", () => {
  const { win, calls } = app();
  assert.equal(isDesktopApp(win), true);
  reportAttentionToDesktop(win, 3);
  reportAttentionToDesktop(win, -2);
  reportAttentionToDesktop(win, 2.7);
  assert.deepEqual(calls, [["report_attention", { unread: 3 }], ["report_attention", { unread: 0 }], ["report_attention", { unread: 2 }]]);
});

test("in a browser, or a web view that is not Kairen's app, nothing is called and nothing throws", () => {
  assert.equal(isDesktopApp(undefined), false);
  assert.equal(isDesktopApp({}), false);
  assert.equal(isDesktopApp({ __KAIREN_DESKTOP__: true }), false, "marked but without Tauri's bridge");
  const { win, calls } = app();
  assert.equal(isDesktopApp({ __TAURI_INTERNALS__: win.__TAURI_INTERNALS__ }), false, "another Tauri app's web view");
  assert.doesNotThrow(() => reportAttentionToDesktop({}, 1));
  assert.deepEqual(calls, []);
  const rejecting: DesktopWindow = { __KAIREN_DESKTOP__: true, __TAURI_INTERNALS__: { invoke: () => Promise.reject(new Error("denied")) } };
  assert.doesNotThrow(() => reportAttentionToDesktop(rejecting, 1));
});

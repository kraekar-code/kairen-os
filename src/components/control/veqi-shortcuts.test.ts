import assert from "node:assert/strict";
import test from "node:test";
import { veqiShortcut } from "./veqi-shortcuts";

const key = (key: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "shiftKey" | "altKey", boolean>> = {}) => ({ key, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods });

test("⌘K and Ctrl+K open the dock", () => {
  assert.equal(veqiShortcut(key("k", { metaKey: true })), "dock");
  assert.equal(veqiShortcut(key("k", { ctrlKey: true })), "dock");
});

test("⇧⌘K and Ctrl+Shift+K open Focus, the key reading as an upper-case K", () => {
  assert.equal(veqiShortcut(key("K", { metaKey: true, shiftKey: true })), "focus");
  assert.equal(veqiShortcut(key("K", { ctrlKey: true, shiftKey: true })), "focus");
});

test("K alone, with Alt, or another key opens nothing", () => {
  assert.equal(veqiShortcut(key("k")), null);
  assert.equal(veqiShortcut(key("K", { shiftKey: true })), null);
  assert.equal(veqiShortcut(key("k", { metaKey: true, altKey: true })), null);
  assert.equal(veqiShortcut(key("j", { metaKey: true })), null);
});

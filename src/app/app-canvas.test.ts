import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * The app canvas behind the workspace (Mission #310; the topbar it once covered
 * is gone). Source-text checks on globals.css, like theme.test.ts.
 */

const CSS = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = CSS.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `${selector} has a rule`);
  return match[1];
}

test("the canvas gradient is a viewport-pinned layer, not a fixed attachment Safari scrolls", () => {
  assert.doesNotMatch(CSS, /background-attachment:\s*fixed/);
  const layer = rule(".app-canvas::before");
  assert.match(layer, /position:\s*fixed/);
  assert.match(layer, /inset:\s*0/);
  assert.match(layer, /z-index:\s*-1/);
  assert.match(layer, /background:\s*var\(--app-background-gradient\)/);
  // Without its own stacking context, the -1 layer would sit under the body's background.
  assert.match(rule(".app-canvas"), /isolation:\s*isolate/);
});

test("no light line between the sidebar and the workspace: its border shows the canvas", () => {
  assert.match(rule(".app-workspace"), /background-clip:\s*padding-box/);
});


import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { desktopManifest } from "./manifest";

test("the desktop manifest names Kairen, opens the dashboard and is standalone", () => {
  const m = desktopManifest();
  assert.equal(m.name, "Kairen");
  assert.equal(m.start_url, "/");
  assert.equal(m.display, "standalone");
});

test("the desktop manifest's icons are PNG files that exist, up to 1024 px", () => {
  const icons = desktopManifest().icons ?? [];
  assert.ok(icons.some((icon) => icon.sizes === "1024x1024"));
  for (const icon of icons) {
    assert.equal(icon.type, "image/png");
    assert.ok(existsSync(path.join(process.cwd(), "public", icon.src)), icon.src);
  }
});

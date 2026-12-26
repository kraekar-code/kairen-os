import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * design/tokens.json mirrors the color variables of globals.css: :root for the
 * light theme, and the prefers-color-scheme: dark block for the variables it
 * redefines. Both directions are checked.
 */

const CSS = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
const TOKENS = JSON.parse(
  readFileSync(path.join(process.cwd(), "design/tokens.json"), "utf8"),
) as { colors: Record<string, { light?: string; dark?: string }> };

// Variables in :root that are not colors.
const NON_COLOR = new Set(["radius"]);

function variables(block: string): Map<string, string> {
  const vars = new Map<string, string>();
  const stripped = block.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of stripped.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
    vars.set(m[1], m[2].trim());
  }
  return vars;
}

const lightMatch = CSS.match(/:root\s*{([^}]*)}/);
const darkMatch = CSS.match(/@media \(prefers-color-scheme: dark\)\s*{\s*:root\s*{([^}]*)}/);
assert.ok(lightMatch, "expected a :root block in globals.css");
assert.ok(darkMatch, "expected a prefers-color-scheme: dark :root block in globals.css");

const light = variables(lightMatch[1]);
const dark = variables(darkMatch[1]);
for (const name of NON_COLOR) {
  light.delete(name);
  dark.delete(name);
}

test("every tokens.json color has a CSS variable of the same name", () => {
  for (const name of Object.keys(TOKENS.colors)) {
    assert.ok(light.has(name), `tokens.json color "${name}" has no --${name} in :root`);
  }
});

test("every color variable in :root is in tokens.json with the same light value", () => {
  for (const [name, value] of light) {
    const token = TOKENS.colors[name];
    assert.ok(token, `--${name} is missing from tokens.json`);
    assert.equal(token.light, value, `light value of "${name}" differs from :root`);
  }
});

test("dark values match the dark block, only for variables redefined there", () => {
  for (const [name, value] of dark) {
    const token = TOKENS.colors[name];
    assert.ok(token, `--${name} (dark block) is missing from tokens.json`);
    assert.equal(token.dark, value, `dark value of "${name}" differs from the dark block`);
  }
  for (const [name, token] of Object.entries(TOKENS.colors)) {
    if (token.dark !== undefined) {
      assert.ok(dark.has(name), `tokens.json has a dark value for "${name}", the dark block does not redefine it`);
    }
  }
});

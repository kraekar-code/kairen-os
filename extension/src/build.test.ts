import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Compiled to extension/.test-dist/build.test.js.
const root = join(__dirname, "..");
const repo = join(root, "..");
const dist = join(root, "dist");

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

test("dist holds a Manifest V3 manifest whose files all exist", () => {
  const manifest = readJson<{
    manifest_version: number;
    name: string;
    version: string;
    background: { service_worker: string };
    action: { default_popup: string };
    options_page: string;
  }>(join(dist, "manifest.json"));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.name);
  assert.match(manifest.version, /^\d+(\.\d+){0,3}$/);
  for (const file of [
    manifest.background.service_worker,
    manifest.action.default_popup,
    manifest.options_page,
    "popup.js",
    "options.js",
    "content.js",
    "picker.js",
    "selector.js",
    "kairen.js",
    "pending.js",
    "session.js",
    "sidepanel.js",
    "veqi.js",
    "veqi-chat.js",
    "mic.html",
    "mic-page.js",
    "mic.js",
    "sidepanel.css",
    "tokens.css",
  ]) {
    assert.ok(existsSync(join(dist, file)), `${file} missing from dist`);
  }
});

test("the side panel is registered and styled only with Kairen's design tokens", () => {
  const manifest = readJson<{ permissions: string[]; side_panel: { default_path: string }; host_permissions: string[] }>(join(dist, "manifest.json"));
  assert.ok(manifest.permissions.includes("sidePanel"));
  assert.ok(manifest.host_permissions.includes("<all_urls>"), "the session check needs the Kairen domain's host permission");
  assert.ok(existsSync(join(dist, manifest.side_panel.default_path)));
  const html = readFileSync(join(dist, manifest.side_panel.default_path), "utf8");
  assert.match(html, /Se connecter à Kairen/);
  assert.doesNotMatch(html, /<iframe/i);
  for (const file of ["sidepanel.css", "sidepanel.html"]) {
    assert.doesNotMatch(readFileSync(join(dist, file), "utf8"), /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, `${file} hardcodes a color`);
  }
  const tokens = readFileSync(join(dist, "tokens.css"), "utf8");
  const design = readJson<{ colors: Record<string, { light: string; dark?: string }> }>(join(repo, "design", "tokens.json"));
  for (const [name, value] of Object.entries(design.colors)) {
    assert.ok(tokens.includes(`--${name}: ${value.light};`), `--${name} missing from tokens.css`);
    if (value.dark) assert.ok(tokens.includes(`--${name}: ${value.dark};`), `dark --${name} missing from tokens.css`);
  }
});

test("the injected content script is a classic script that loads the web-accessible picker", () => {
  const content = readFileSync(join(dist, "content.js"), "utf8");
  assert.doesNotMatch(content, /^\s*(import|export)\b/m, "content scripts cannot be modules");
  assert.match(content, /import\(chrome\.runtime\.getURL\("picker\.js"\)\)/);
  const manifest = readJson<{ permissions: string[]; web_accessible_resources: { resources: string[] }[] }>(join(dist, "manifest.json"));
  for (const permission of ["storage", "activeTab", "scripting", "identity"]) assert.ok(manifest.permissions.includes(permission), `${permission} permission missing`);
  const accessible = manifest.web_accessible_resources.flatMap((r) => r.resources);
  for (const file of ["picker.js", "selector.js"]) assert.ok(accessible.includes(file), `${file} is not web-accessible`);
});

test("Vercel builds extension/ on every deploy for the download page; the Next.js project ignores it", () => {
  // Mission #401: the app's build zips extension/dist, so Vercel uploads the sources (not a local build) and a change to them deploys.
  const vercelignore = readFileSync(join(repo, ".vercelignore"), "utf8");
  assert.doesNotMatch(vercelignore, /^\/?extension\/?$/m);
  assert.match(vercelignore, /^\/?extension\/dist\/?$/m);
  const vercel = readJson<{ ignoreCommand: string }>(join(repo, "vercel.json"));
  assert.ok(!vercel.ignoreCommand.includes("':(exclude)extension'"));
  assert.ok(!vercel.ignoreCommand.includes("''"));
  const scripts = readJson<{ scripts: Record<string, string> }>(join(repo, "package.json")).scripts;
  assert.ok(scripts.build.startsWith("node extension/scripts/build.mjs && "));
  const tsconfig = readJson<{ exclude: string[] }>(join(repo, "tsconfig.json"));
  assert.ok(tsconfig.exclude.includes("extension"));
});

test("the side panel ships Veqi's voice bundle: session cookie, voice endpoint, no token", () => {
  const voice = readFileSync(join(dist, "voice.js"), "utf8");
  assert.ok(voice.includes("mountVoice"));
  assert.ok(voice.includes("/api/assistant/voice"));
  assert.ok(/credentials:\s*"include"/.test(voice));
  assert.ok(existsSync(join(dist, "voice.css")));
  const html = readFileSync(join(dist, "sidepanel.html"), "utf8");
  assert.ok(html.includes('id="voice-dock"'));
  // Veqi's chat has a message box and a "share this page" checkbox; there is still no field to paste a token in.
  const inputs = html.match(/<input[^>]*>/gi) ?? [];
  assert.ok(inputs.every((input) => /type="checkbox"/.test(input)), "no token field in the side panel");
  assert.ok(!/(id|name|for)="[^"]*token/i.test(html), "no token field in the side panel");
});

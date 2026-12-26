"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const node_test_1 = require("node:test");
// Compiled to extension/.test-dist/build.test.js.
const root = (0, node_path_1.join)(__dirname, "..");
const repo = (0, node_path_1.join)(root, "..");
const dist = (0, node_path_1.join)(root, "dist");
function readJson(path) {
    return JSON.parse((0, node_fs_1.readFileSync)(path, "utf8"));
}
(0, node_test_1.test)("dist holds a Manifest V3 manifest whose files all exist", () => {
    const manifest = readJson((0, node_path_1.join)(dist, "manifest.json"));
    strict_1.default.equal(manifest.manifest_version, 3);
    strict_1.default.ok(manifest.name);
    strict_1.default.match(manifest.version, /^\d+(\.\d+){0,3}$/);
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
        strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(dist, file)), `${file} missing from dist`);
    }
});
(0, node_test_1.test)("the side panel is registered and styled only with Kairen's design tokens", () => {
    const manifest = readJson((0, node_path_1.join)(dist, "manifest.json"));
    strict_1.default.ok(manifest.permissions.includes("sidePanel"));
    strict_1.default.ok(manifest.host_permissions.includes("<all_urls>"), "the session check needs the Kairen domain's host permission");
    strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(dist, manifest.side_panel.default_path)));
    const html = (0, node_fs_1.readFileSync)((0, node_path_1.join)(dist, manifest.side_panel.default_path), "utf8");
    strict_1.default.match(html, /Se connecter à Kairen/);
    strict_1.default.doesNotMatch(html, /<iframe/i);
    for (const file of ["sidepanel.css", "sidepanel.html"]) {
        strict_1.default.doesNotMatch((0, node_fs_1.readFileSync)((0, node_path_1.join)(dist, file), "utf8"), /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i, `${file} hardcodes a color`);
    }
    const tokens = (0, node_fs_1.readFileSync)((0, node_path_1.join)(dist, "tokens.css"), "utf8");
    const design = readJson((0, node_path_1.join)(repo, "design", "tokens.json"));
    for (const [name, value] of Object.entries(design.colors)) {
        strict_1.default.ok(tokens.includes(`--${name}: ${value.light};`), `--${name} missing from tokens.css`);
        if (value.dark)
            strict_1.default.ok(tokens.includes(`--${name}: ${value.dark};`), `dark --${name} missing from tokens.css`);
    }
});
(0, node_test_1.test)("the injected content script is a classic script that loads the web-accessible picker", () => {
    const content = (0, node_fs_1.readFileSync)((0, node_path_1.join)(dist, "content.js"), "utf8");
    strict_1.default.doesNotMatch(content, /^\s*(import|export)\b/m, "content scripts cannot be modules");
    strict_1.default.match(content, /import\(chrome\.runtime\.getURL\("picker\.js"\)\)/);
    const manifest = readJson((0, node_path_1.join)(dist, "manifest.json"));
    for (const permission of ["storage", "activeTab", "scripting", "identity"])
        strict_1.default.ok(manifest.permissions.includes(permission), `${permission} permission missing`);
    const accessible = manifest.web_accessible_resources.flatMap((r) => r.resources);
    for (const file of ["picker.js", "selector.js"])
        strict_1.default.ok(accessible.includes(file), `${file} is not web-accessible`);
});
(0, node_test_1.test)("Vercel builds extension/ on every deploy for the download page; the Next.js project ignores it", () => {
    // Mission #401: the app's build zips extension/dist, so Vercel uploads the sources (not a local build) and a change to them deploys.
    const vercelignore = (0, node_fs_1.readFileSync)((0, node_path_1.join)(repo, ".vercelignore"), "utf8");
    strict_1.default.doesNotMatch(vercelignore, /^\/?extension\/?$/m);
    strict_1.default.match(vercelignore, /^\/?extension\/dist\/?$/m);
    const vercel = readJson((0, node_path_1.join)(repo, "vercel.json"));
    strict_1.default.ok(!vercel.ignoreCommand.includes("':(exclude)extension'"));
    strict_1.default.ok(!vercel.ignoreCommand.includes("''"));
    const scripts = readJson((0, node_path_1.join)(repo, "package.json")).scripts;
    strict_1.default.ok(scripts.build.startsWith("node extension/scripts/build.mjs && "));
    const tsconfig = readJson((0, node_path_1.join)(repo, "tsconfig.json"));
    strict_1.default.ok(tsconfig.exclude.includes("extension"));
});
(0, node_test_1.test)("the side panel ships Veqi's voice bundle: session cookie, voice endpoint, no token", () => {
    const voice = (0, node_fs_1.readFileSync)((0, node_path_1.join)(dist, "voice.js"), "utf8");
    strict_1.default.ok(voice.includes("mountVoice"));
    strict_1.default.ok(voice.includes("/api/assistant/voice"));
    strict_1.default.ok(/credentials:\s*"include"/.test(voice));
    strict_1.default.ok((0, node_fs_1.existsSync)((0, node_path_1.join)(dist, "voice.css")));
    const html = (0, node_fs_1.readFileSync)((0, node_path_1.join)(dist, "sidepanel.html"), "utf8");
    strict_1.default.ok(html.includes('id="voice-dock"'));
    // Veqi's chat has a message box and a "share this page" checkbox; there is still no field to paste a token in.
    const inputs = html.match(/<input[^>]*>/gi) ?? [];
    strict_1.default.ok(inputs.every((input) => /type="checkbox"/.test(input)), "no token field in the side panel");
    strict_1.default.ok(!/(id|name|for)="[^"]*token/i.test(html), "no token field in the side panel");
});

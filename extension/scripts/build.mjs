// Builds the unpacked extension into extension/dist: compiles src/ with tsc
// (no runtime dependency, the repository's TypeScript is enough for this
// skeleton) and copies static/ (manifest.json, HTML pages) next to it.
// It also writes tokens.css from design/tokens.json, so the side panel uses
// Kairen's color tokens (light, and dark under prefers-color-scheme) without
// a color of its own.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

/** `:root` custom properties for every token, the dark values in their media query. */
function tokensCss(tokens) {
  const entries = Object.entries(tokens.colors);
  const light = entries.map(([name, value]) => `  --${name}: ${value.light};`);
  const dark = entries.filter(([, value]) => value.dark).map(([name, value]) => `    --${name}: ${value.dark};`);
  return `/* Generated from design/tokens.json by scripts/build.mjs. */\n:root {\n  color-scheme: light dark;\n${light.join("\n")}\n}\n\n@media (prefers-color-scheme: dark) {\n  :root {\n${dark.join("\n")}\n  }\n}\n`;
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const tscBin = join(root, "..", "node_modules", "typescript", "bin", "tsc");
const entries = ["background.ts", "popup.ts", "options.ts", "content.ts", "picker.ts", "sidepanel.ts", "mic-page.ts"].map((f) => join(root, "src", f));
execFileSync(
  process.execPath,
  [
    tscBin,
    "--outDir", dist,
    "--rootDir", join(root, "src"),
    "--target", "ES2022",
    "--module", "ES2022",
    "--moduleResolution", "bundler",
    "--lib", "ES2022,DOM,DOM.Iterable",
    "--strict",
    "--skipLibCheck",
    "--types", "node",
    join(root, "src", "chrome.d.ts"),
    ...entries,
  ],
  { stdio: "inherit", cwd: root },
);

cpSync(join(root, "static"), dist, { recursive: true });
const tokens = JSON.parse(readFileSync(join(root, "..", "design", "tokens.json"), "utf8"));
writeFileSync(join(dist, "tokens.css"), tokensCss(tokens));

// Veqi's voice: the app's own React components, bundled apart (voice.js) and
// loaded by the side panel once the Kairen session is detected.
const repo = join(root, "..");
await build({
  entryPoints: [join(root, "src", "voice-host.tsx")],
  outfile: join(dist, "voice.js"),
  bundle: true,
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  minify: true,
  // The components read `process.env.NODE_ENV` (React) and nothing else of Node.
  define: { "process.env.NODE_ENV": '"production"' },
  alias: { "@": join(repo, "src") },
  logLevel: "warning",
});

// The Tailwind utilities those components use, over the same color tokens
// (var(--surface) etc. come from tokens.css), scanned from their sources only.
const colorTheme = Object.keys(tokens.colors).map((name) => `  --color-${name}: var(--${name});`);
const voiceCss = [
  '@import "tailwindcss/theme.css" layer(theme);',
  '@import "tailwindcss/utilities.css" layer(utilities);',
  `@source "${join(repo, "src", "components", "speech")}";`,
  `@source "${join(root, "src", "voice-host.tsx")}";`,
  `@theme inline {\n${colorTheme.join("\n")}\n}`,
  "@layer base { *, ::before, ::after { border: 0 solid; } }",
].join("\n");
const compiled = await postcss([tailwindcss()]).process(voiceCss, { from: join(root, "voice.css") });
writeFileSync(join(dist, "voice.css"), compiled.css);
console.log("Extension built in", dist);

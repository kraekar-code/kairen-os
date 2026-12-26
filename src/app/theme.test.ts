import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * Mission #12: dark theme foundation. These are plain source-text checks
 * (not a render test) because layout.tsx imports next/font/google, which
 * only works under Next's own compiler, not the plain tsc + node:test setup
 * this suite runs under.
 */

const CSS = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
const LAYOUT = readFileSync(path.join(process.cwd(), "src/app/layout.tsx"), "utf8");

const THEME_TOKENS = [
  "--background",
  "--foreground",
  "--surface",
  "--surface-alt",
  "--surface-border",
  "--surface-border-strong",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-strong",
  "--accent-soft",
  "--accent-foreground",
];

function rootBlock(css: string): string {
  const match = css.match(/:root\s*{([^}]*)}/);
  assert.ok(match, "expected a :root block in globals.css");
  return match[1];
}

function darkBlock(css: string): string {
  const match = css.match(/@media \(prefers-color-scheme: dark\)\s*{\s*:root\s*{([^}]*)}/);
  assert.ok(match, "expected a `@media (prefers-color-scheme: dark) { :root { ... } }` block");
  return match[1];
}

// Mission #13: the status tints the control center paints its badges, alerts
// and rows with. Each -soft background switches with its -strong text, so the
// pair stays legible in both themes.
const STATUS_TINT_TOKENS = [
  "--success-soft",
  "--success-strong",
  "--warning-soft",
  "--warning-strong",
  "--info-soft",
  "--info-strong",
  "--danger-soft",
  "--danger-border",
  "--danger-strong",
];

// Solid fills painted under white text: the same in both themes, since a light
// dark-mode value would drop that contrast.
const FIXED_FILL_TOKENS = ["--accent-emphasis", "--success-emphasis", "--danger"];

const TOKEN_VALUE = String.raw`(#[0-9a-fA-F]{3,8}|oklch\([^)]*\))`;

function tokenValue(block: string, token: string): string | undefined {
  return block.match(new RegExp(`${token}:\\s*${TOKEN_VALUE};`))?.[1];
}

test("globals.css declares every semantic theme token in :root, with light values", () => {
  const root = rootBlock(CSS);
  for (const token of THEME_TOKENS) {
    assert.match(root, new RegExp(`${token}:\\s*#[0-9a-fA-F]{3,8};`), `${token} should have a hex value in :root`);
  }
});

// --accent and --accent-foreground are deliberately unchanged: the light-theme
// blue already meets AA contrast against both --accent-foreground and the dark
// --background (see the comments in globals.css), so solid accent buttons and
// badges don't need a separate dark value.
const TOKENS_THAT_MUST_CHANGE = THEME_TOKENS.filter((token) => token !== "--accent" && token !== "--accent-foreground");

test("prefers-color-scheme: dark redeclares every semantic token", () => {
  const dark = darkBlock(CSS);
  for (const token of THEME_TOKENS) {
    assert.match(dark, new RegExp(`${token}:\\s*#[0-9a-fA-F]{3,8};`), `${token} should be redefined under prefers-color-scheme: dark`);
  }
});

test("prefers-color-scheme: dark gives most tokens a different value than light", () => {
  const root = rootBlock(CSS);
  const dark = darkBlock(CSS);
  for (const token of TOKENS_THAT_MUST_CHANGE) {
    const lightValue = root.match(new RegExp(`${token}:\\s*(#[0-9a-fA-F]{3,8});`))?.[1];
    const darkValue = dark.match(new RegExp(`${token}:\\s*(#[0-9a-fA-F]{3,8});`))?.[1];
    assert.notEqual(darkValue, lightValue, `${token} dark value should differ from its light value`);
  }
});

test("dark background and surfaces are not pure white", () => {
  const dark = darkBlock(CSS);
  for (const token of ["--background", "--surface", "--surface-alt"]) {
    const value = dark.match(new RegExp(`${token}:\\s*(#[0-9a-fA-F]{3,8});`))?.[1].toLowerCase();
    assert.notEqual(value, "#ffffff", `${token} should not be pure white in dark mode`);
    assert.notEqual(value, "#fff", `${token} should not be pure white in dark mode`);
  }
});

test("the OS preference alone switches the dark theme on", () => {
  assert.match(rootBlock(CSS), /color-scheme:\s*light dark;/);
  assert.doesNotMatch(CSS, /data-theme/, "no attribute gates the dark theme any more");
});

test("status tints switch with the theme, their -soft background and -strong text together", () => {
  const root = rootBlock(CSS);
  const dark = darkBlock(CSS);
  for (const token of STATUS_TINT_TOKENS) {
    const lightValue = tokenValue(root, token);
    const darkValue = tokenValue(dark, token);
    assert.ok(lightValue, `${token} should have a light value in :root`);
    assert.ok(darkValue, `${token} should be redefined under prefers-color-scheme: dark`);
    assert.notEqual(darkValue, lightValue, `${token} dark value should differ from its light value`);
  }
});

test("solid fills under white text keep one value in both themes", () => {
  const root = rootBlock(CSS);
  const dark = darkBlock(CSS);
  for (const token of FIXED_FILL_TOKENS) {
    assert.ok(tokenValue(root, token), `${token} should have a value in :root`);
    assert.equal(tokenValue(dark, token), undefined, `${token} should not be redefined for dark mode`);
  }
});

test("elevated surfaces (menus, dialogs) have a dark value above --surface", () => {
  const dark = darkBlock(CSS);
  assert.ok(tokenValue(rootBlock(CSS), "--surface-elevated"));
  assert.notEqual(tokenValue(dark, "--surface-elevated"), tokenValue(dark, "--surface"));
});

test("every semantic token is exposed as a Tailwind color utility", () => {
  const theme = CSS.match(/@theme inline\s*{([^}]*)}/)?.[1];
  assert.ok(theme, "expected an @theme inline block");
  for (const token of [...THEME_TOKENS, "--surface-elevated", ...STATUS_TINT_TOKENS, ...FIXED_FILL_TOKENS]) {
    const utility = `--color${token.replace("--", "-")}`;
    assert.ok(theme.includes(`${utility}: var(${token});`), `${utility} should map to var(${token})`);
  }
});

test("body and html consume the tokens instead of hardcoded colors", () => {
  assert.match(CSS, /body\s*{[^}]*background:\s*var\(--background\);[^}]*color:\s*var\(--foreground\);/);

  // className may be a plain string literal or a JSX expression (e.g. a
  // template literal interpolating font variables), so match on the
  // rendered attributes of the tag rather than assuming a quoted literal.
  const bodyTag = LAYOUT.match(/<body\b[^>]*>/)?.[0];
  assert.ok(bodyTag, "expected a <body> tag in layout.tsx");
  assert.match(bodyTag, /\bbg-background\b/, "body should use the bg-background utility");
  assert.match(bodyTag, /\btext-foreground\b/, "body should use the text-foreground utility");
  assert.doesNotMatch(bodyTag, /#[0-9a-fA-F]{3,8}|rgb\(/, "body should not hardcode colors");

  const htmlTag = LAYOUT.match(/<html\b[^>]*>/)?.[0];
  assert.ok(htmlTag, "expected an <html> tag in layout.tsx");
  assert.doesNotMatch(htmlTag, /#[0-9a-fA-F]{3,8}|rgb\(/, "html should not hardcode colors");
});

test("the root layout lets native controls follow the OS preference too", () => {
  assert.match(LAYOUT, /colorScheme:\s*"light dark"/);
});

function luminance(hex: string): number {
  const full = hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join("")}` : hex;
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// The dark block only redeclares what changes, so fall back to :root.
function themes(): Record<"light" | "dark", (token: string) => string> {
  const root = rootBlock(CSS);
  const dark = darkBlock(CSS);
  const lookup = (block: string, fallback?: string) => (token: string) => {
    const value = tokenValue(block, token) ?? (fallback ? tokenValue(fallback, token) : undefined);
    assert.ok(value?.startsWith("#"), `${token} should have a hex value`);
    return value as string;
  };
  return { light: lookup(root), dark: lookup(dark, root) };
}

test("--muted reads as text (4.5:1) on --surface and --surface-alt in both themes", () => {
  for (const [name, get] of Object.entries(themes())) {
    for (const bg of ["--surface", "--surface-alt"]) {
      const ratio = contrast(get("--muted"), get(bg));
      assert.ok(ratio >= 4.5, `${name}: --muted on ${bg} is ${ratio.toFixed(2)}:1`);
    }
  }
});

test("--surface-border-strong reaches 3:1 on --surface in both themes", () => {
  for (const [name, get] of Object.entries(themes())) {
    const ratio = contrast(get("--surface-border-strong"), get("--surface"));
    assert.ok(ratio >= 3, `${name}: --surface-border-strong on --surface is ${ratio.toFixed(2)}:1`);
  }
});

test("--muted-foreground keeps 4.5:1 and stays above --muted in both themes", () => {
  for (const [name, get] of Object.entries(themes())) {
    for (const bg of ["--surface", "--surface-alt"]) {
      const ratio = contrast(get("--muted-foreground"), get(bg));
      assert.ok(ratio >= 4.5, `${name}: --muted-foreground on ${bg} is ${ratio.toFixed(2)}:1`);
    }
    assert.ok(
      contrast(get("--muted-foreground"), get("--surface")) > contrast(get("--muted"), get("--surface")),
      `${name}: --muted-foreground should be more contrasted than --muted`,
    );
  }
});

// Mission #419: proposal card text must stay readable in light mode.
test("proposal card text tokens reach 4.5:1 on the card surface in light mode, dark unchanged", () => {
  const { light, dark } = themes();
  for (const token of ["--foreground", "--muted-foreground"]) {
    const ratio = contrast(light(token), light("--surface"));
    assert.ok(ratio >= 4.5, `light: ${token} on --surface is ${ratio.toFixed(2)}:1`);
  }
  const pill = contrast(light("--accent-strong"), light("--accent-soft"));
  assert.ok(pill >= 4.5, `light: --accent-strong on --accent-soft is ${pill.toFixed(2)}:1`);
  for (const token of ["--foreground", "--muted-foreground"]) {
    assert.ok(contrast(dark(token), dark("--surface")) >= 4.5, `dark: ${token} on --surface`);
  }
});

test("every proposal card paints its text with --foreground or --muted-foreground, never the lighter --muted", () => {
  const chat = readFileSync(path.join(process.cwd(), "src/components/control/assistant-chat.tsx"), "utf8");
  const frame = readFileSync(path.join(process.cwd(), "src/components/control/mockup-frame.tsx"), "utf8");
  for (const source of [chat, frame]) {
    assert.doesNotMatch(source, /\btext-muted(?![-\w])/, "a card text class uses the low-contrast --muted token");
  }
  assert.match(chat, /const CARD = "[^"]*\bbg-surface\b/);
  assert.match(chat, /const EYEBROW = "[^"]*\btext-muted-foreground\b/);
});

// Mission #344: typed text was light gray on the fields' white background.
test("text fields paint typed text in --input-foreground, paired with --input-background", () => {
  const workspace = CSS.match(/:root\s*{([^}]*--input-background[^}]*)}/)?.[1];
  assert.ok(workspace, "expected the :root block declaring --input-background");
  assert.match(workspace, /--input-background:\s*var\(--surface-elevated\);/);
  assert.match(workspace, /--input-foreground:\s*var\(--foreground\);/);
  const field = CSS.match(/\n\.field\s*{([^}]*)}/)?.[1];
  assert.ok(field, "expected a .field rule");
  assert.match(field, /background-color:\s*var\(--input-background\);/);
  assert.match(field, /(?<!-)color:\s*var\(--input-foreground\);/);
});

// Mission #439: var() in :root resolves at :root, so Focus text stayed the page's gray/dark.
test("Veqi Focus re-resolves the field and card tokens against its own ink --foreground", () => {
  const focus = CSS.match(/\n\.veqi-focus\s*{([^}]*)}/)?.[1];
  assert.ok(focus, "expected a .veqi-focus rule");
  assert.match(focus, /--foreground:\s*#f1f5f9;/);
  assert.match(focus, /--input-foreground:\s*var\(--foreground\);/);
  assert.match(focus, /--input-background:\s*var\(--surface-elevated\);/);
  assert.match(focus, /--surface-border-soft:/);
});

test("textareas and text inputs default to --foreground instead of inheriting a muted color", () => {
  const base = CSS.match(/@layer base\s*{\s*([^{]*){([^}]*)}/);
  assert.ok(base, "expected an @layer base rule");
  assert.match(base[1], /\btextarea\b/);
  assert.match(base[1], /\binput\b/);
  assert.match(base[2], /color:\s*var\(--foreground\);/);
});

test("typed text reaches 4.5:1 on the field backgrounds in both themes", () => {
  for (const [name, get] of Object.entries(themes())) {
    for (const bg of ["--surface-elevated", "--surface"]) {
      const ratio = contrast(get("--foreground"), get(bg));
      assert.ok(ratio >= 4.5, `${name}: --foreground on ${bg} is ${ratio.toFixed(2)}:1`);
    }
  }
});

test("the disabled primary button shows white text at 4.5:1 in both themes", () => {
  const ui = readFileSync(path.join(process.cwd(), "src/components/control/ui.tsx"), "utf8");
  const primary = ui.match(/primary:\s*"([^"]*)"/)?.[1];
  assert.ok(primary, "expected a primary entry in BUTTON");
  assert.match(primary, /\btext-white\b/);
  const fill = primary.match(/\bdisabled:bg-([a-z-]+)\b/)?.[1];
  assert.ok(fill, "expected a disabled:bg-* class on the primary button");
  for (const [name, get] of Object.entries(themes())) {
    const ratio = contrast("#ffffff", get(`--${fill}`));
    assert.ok(ratio >= 4.5, `${name}: white on --${fill} is ${ratio.toFixed(2)}:1`);
  }
});

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

// White panels, pastel tints and their dark text: legible only on a light page.
// Solid mid-tone fills (bg-red-600 under white text) read in both themes, and a
// line that pairs a tint with its dark: counterpart is themed already.
const LIGHT_ONLY = /\b(?:bg|border|ring|divide|from|to|via)-white\b|\b(?:bg|border|ring|divide)-(?:slate|gray|zinc|neutral|red|orange|amber|yellow|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|100|200|300)\b|\btext-(?:slate|gray|zinc|neutral|red|orange|amber|yellow|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:700|800|900|950)\b|\btext-black\b/;

test("the control center and its routes paint no light-only colors", () => {
  const files = [...sourceFiles(path.join(process.cwd(), "src/components/control")), ...sourceFiles(path.join(process.cwd(), "src/app/(app)")), path.join(process.cwd(), "src/components/Logo.tsx")];
  const offenders = files.flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => LIGHT_ONLY.test(line) && !line.includes("dark:"))
      .map(({ line, index }) => `${path.relative(process.cwd(), file)}:${index + 1}: ${line.trim().slice(0, 120)}`),
  );
  assert.deepEqual(offenders, []);
});

test("the Logo renders the checked-in K icon, which is also the favicon", () => {
  const logo = readFileSync(path.join(process.cwd(), "src/components/Logo.tsx"), "utf8");
  assert.match(logo, /"\/brand\/kairen-k\.png"/);
  assert.doesNotMatch(logo, /<svg|<path/);
  const mark = readFileSync(path.join(process.cwd(), "public/brand/kairen-k.png"));
  assert.ok(mark.equals(readFileSync(path.join(process.cwd(), "src/app/icon.png"))));
  // A favicon.ico beside icon.png would be linked too, and browsers could keep showing the old one.
  assert.equal(existsSync(path.join(process.cwd(), "src/app/favicon.ico")), false);
});

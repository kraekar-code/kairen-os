import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  DARK_THEME,
  DARK_THEMES,
  DEFAULT_THEME_PREFERENCE,
  LIGHT_THEME,
  LIGHT_THEMES,
  PRESET_THEMES,
  THEME_COLOR_KEYS,
  THEMES,
  isThemeId,
  skinTheme,
  themeUnderSkin,
  normalizeThemePreference,
  resolveTheme,
  themeById,
  themeIdOf,
  themePreferenceFromId,
  type Theme,
} from "./themes";

const TOKENS = JSON.parse(readFileSync(path.join(process.cwd(), "design/tokens.json"), "utf8")) as { colors: Record<string, { light?: string; dark?: string }> };

test("the library holds Light, Dark and the three presets, with unique ids", () => {
  assert.deepEqual(
    THEMES.map((theme) => theme.name),
    ["Light", "Dark", "Midnight Ink", "Champagne", "Slate & Jade", "Lagoon", "Blossom", "Citrus", "Lavender", "Sky", "Aurora", "Neon Dusk", "Ember", "Deep Sea", "Matcha", "Peach", "Mint", "Cosmos", "Forest", "Sangria"],
  );
  assert.equal(new Set(THEMES.map((theme) => theme.id)).size, THEMES.length);
  assert.deepEqual(PRESET_THEMES.map((theme) => theme.id), ["midnight-ink", "champagne", "slate-jade", "lagoon", "blossom", "citrus", "lavender", "sky", "aurora", "neon-dusk", "ember", "deep-sea", "matcha", "peach", "mint", "cosmos", "forest", "sangria"]);
});

test("every theme defines every color, and nothing else", () => {
  for (const theme of THEMES) {
    assert.deepEqual(Object.keys(theme.colors).sort(), [...THEME_COLOR_KEYS].sort(), theme.id);
    for (const key of THEME_COLOR_KEYS) assert.ok(theme.colors[key].trim(), `${theme.id} ${key}`);
    assert.ok(theme.label.trim(), theme.id);
  }
});

test("Light is the current palette's light values, Dark its dark values over the light ones", () => {
  for (const key of THEME_COLOR_KEYS) {
    assert.equal(LIGHT_THEME.colors[key], TOKENS.colors[key].light, key);
    assert.equal(DARK_THEME.colors[key], TOKENS.colors[key].dark ?? TOKENS.colors[key].light, key);
  }
  assert.equal(LIGHT_THEME.colors.background, "#f6f8fc");
  assert.equal(DARK_THEME.colors.background, "#0b1220");
  assert.equal(LIGHT_THEME.scheme, "light");
  assert.equal(DARK_THEME.scheme, "dark");
});

test("an unknown, absent or deleted theme id falls back to Light", () => {
  assert.equal(themeById("champagne").name, "Champagne");
  assert.equal(themeById("dark"), DARK_THEME);
  assert.equal(themeById("a-preset-since-deleted"), LIGHT_THEME);
  assert.equal(themeById(null), LIGHT_THEME);
  assert.equal(themeById(undefined), LIGHT_THEME);
  assert.equal(isThemeId("slate-jade"), true);
  assert.equal(isThemeId("a-preset-since-deleted"), false);
  assert.equal(isThemeId(42), false);
});

test("the light palettes are the light-scheme themes, the dark palettes the dark-scheme ones, built-in first", () => {
  assert.deepEqual(LIGHT_THEMES.map((theme) => theme.id), ["light", "champagne", "lagoon", "blossom", "citrus", "lavender", "sky", "matcha", "peach", "mint"]);
  assert.deepEqual(DARK_THEMES.map((theme) => theme.id), ["dark", "midnight-ink", "slate-jade", "aurora", "neon-dusk", "ember", "deep-sea", "cosmos", "forest", "sangria"]);
});

test("the mode picks the palette: Light and Dark always theirs, System the one the device prefers", () => {
  const preference = { lightThemeId: "champagne", darkThemeId: "slate-jade" };
  assert.equal(resolveTheme({ ...preference, mode: "light" }, true).id, "champagne");
  assert.equal(resolveTheme({ ...preference, mode: "dark" }, false).id, "slate-jade");
  assert.equal(resolveTheme({ ...preference, mode: "system" }, false).id, "champagne");
  assert.equal(resolveTheme({ ...preference, mode: "system" }, true).id, "slate-jade");
  assert.equal(themeIdOf({ ...preference, mode: "system" }), "champagne");
  assert.equal(themeIdOf({ ...preference, mode: "dark" }), "slate-jade");
});

test("a preference is checked field by field: an unknown mode gives System, a palette of the wrong scheme or deleted gives the built-in one", () => {
  assert.deepEqual(DEFAULT_THEME_PREFERENCE, { mode: "system", lightThemeId: "light", darkThemeId: "dark" });
  assert.deepEqual(normalizeThemePreference({ mode: "dark", lightThemeId: "champagne", darkThemeId: "midnight-ink" }), { mode: "dark", lightThemeId: "champagne", darkThemeId: "midnight-ink" });
  assert.deepEqual(normalizeThemePreference({ mode: "sepia", lightThemeId: "midnight-ink", darkThemeId: "a-preset-since-deleted" }), DEFAULT_THEME_PREFERENCE);
  assert.deepEqual(normalizeThemePreference(null), DEFAULT_THEME_PREFERENCE);
});

test("a single theme id saved before modes existed stands for its scheme's fixed mode", () => {
  assert.deepEqual(themePreferenceFromId("slate-jade"), { mode: "dark", lightThemeId: "light", darkThemeId: "slate-jade" });
  assert.deepEqual(themePreferenceFromId("champagne"), { mode: "light", lightThemeId: "champagne", darkThemeId: "dark" });
  assert.deepEqual(themePreferenceFromId("a-preset-since-deleted"), { mode: "light", lightThemeId: "light", darkThemeId: "dark" });
});

/** WCAG relative luminance of a `#rrggbb` color. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

test("every preset, light or dark, keeps text readable: 7:1 body, 4.5:1 muted and accent text, 3:1 strong borders", () => {
  const checks: Array<[keyof Theme["colors"], keyof Theme["colors"], number]> = [
    ["foreground", "background", 7],
    ["foreground", "surface", 7],
    // Typed text on a text field's background (--input-background).
    ["foreground", "surface-elevated", 4.5],
    ["muted", "surface", 4.5],
    ["muted", "surface-alt", 4.5],
    ["muted-foreground", "surface", 4.5],
    ["muted-foreground", "surface-alt", 4.5],
    ["accent-strong", "accent-soft", 4.5],
    ["accent-strong", "surface", 4.5],
    ["accent-foreground", "accent", 4.5],
    ["surface-border-strong", "surface", 3],
  ];
  for (const theme of PRESET_THEMES) {
    for (const [text, background, minimum] of checks) {
      const ratio = contrast(theme.colors[text], theme.colors[background]);
      assert.ok(ratio >= minimum, `${theme.id}: ${text} on ${background} is ${ratio.toFixed(2)}:1, below ${minimum}:1`);
    }
    assert.ok(contrast("#ffffff", theme.colors["accent-emphasis"]) >= 4.5, `${theme.id}: white on accent-emphasis`);
  }
});

/** The hue of a `#rrggbb` color, in degrees. */
function hue(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  if (delta === 0) return 0;
  const sector = max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return sector * 60;
}

test("every preset pairs its accent with a glow of another hue, at least 60° apart, so no preset is a single color", () => {
  for (const theme of PRESET_THEMES) {
    const distance = Math.abs(hue(theme.colors.accent) - hue(theme.colors.glow)) % 360;
    assert.ok(Math.min(distance, 360 - distance) >= 60, `${theme.id}: accent and glow are ${Math.round(Math.min(distance, 360 - distance))}° apart`);
  }
});

const SKINS = JSON.parse(readFileSync(path.join(process.cwd(), "design/skins.json"), "utf8")) as { instrument: Record<"light" | "dark", Record<string, string>> };

test("the Instrument skin replaces the built-in Light and Dark, and leaves a preset the owner picked as it is", () => {
  assert.equal(themeUnderSkin(LIGHT_THEME, "instrument").colors.background, "#e9ecf0");
  assert.equal(themeUnderSkin(LIGHT_THEME, "instrument").id, "light");
  assert.equal(themeUnderSkin(DARK_THEME, "instrument").colors.background, "#111419");
  assert.equal(themeUnderSkin(DARK_THEME, "instrument").scheme, "dark");
  assert.equal(themeUnderSkin(themeById("champagne"), "instrument"), themeById("champagne"));
  assert.equal(themeUnderSkin(LIGHT_THEME, undefined), LIGHT_THEME);
  assert.equal(themeUnderSkin(LIGHT_THEME, "unknown"), LIGHT_THEME);
});

test("the Instrument palettes set every theme color and keep text readable, like the presets", () => {
  for (const base of [LIGHT_THEME, DARK_THEME]) {
    const theme = skinTheme("instrument", base);
    for (const key of THEME_COLOR_KEYS) assert.match(theme.colors[key] ?? "", /^#[0-9a-f]{6}$/, `${base.scheme} ${key}`);
    const checks: Array<[keyof Theme["colors"], keyof Theme["colors"], number]> = [
      ["foreground", "background", 7],
      ["foreground", "surface", 7],
      ["foreground", "surface-elevated", 4.5],
      ["muted", "surface", 4.5],
      ["muted", "surface-alt", 4.5],
      ["muted-foreground", "surface", 4.5],
      ["accent-strong", "accent-soft", 4.5],
      ["accent-strong", "surface", 4.5],
      ["accent-foreground", "accent", 4.5],
      ["surface-border-strong", "surface", 3],
    ];
    for (const [text, background, minimum] of checks) {
      const ratio = contrast(theme.colors[text], theme.colors[background]);
      assert.ok(ratio >= minimum, `instrument ${base.scheme}: ${text} on ${background} is ${ratio.toFixed(2)}:1, below ${minimum}:1`);
    }
    assert.ok(contrast("#ffffff", theme.colors["accent-emphasis"]) >= 4.5, `instrument ${base.scheme}: white on accent-emphasis`);
  }
});

test("globals.css paints the Instrument skin with the colors of design/skins.json, before useTheme runs", () => {
  const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
  const start = css.indexOf(':root[data-skin="instrument"] {');
  const darkStart = css.indexOf("@media (prefers-color-scheme: dark) {\n  :root[data-skin=\"instrument\"] {");
  assert.ok(start >= 0 && darkStart > start, "globals.css has the skin's light and dark blocks");
  const light = css.slice(start, css.indexOf("}", start));
  const dark = css.slice(darkStart, css.indexOf("}", darkStart + 40));
  for (const key of THEME_COLOR_KEYS) {
    assert.ok(light.includes(`--${key}: ${SKINS.instrument.light[key]};`), `light --${key}`);
    assert.ok(dark.includes(`--${key}: ${SKINS.instrument.dark[key]};`), `dark --${key}`);
  }
});

test("globals.css gives .card-premium the --foreground text color, so card text is light on dark and navy surfaces", () => {
  const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
  const start = css.indexOf("\n.card-premium {");
  assert.ok(start >= 0, "globals.css has the .card-premium rule");
  assert.match(css.slice(start, css.indexOf("}", start)), /\n\s*color: var\(--foreground\);/);
});

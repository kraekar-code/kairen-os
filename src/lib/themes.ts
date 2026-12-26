import PRESETS from "../../design/themes.json";
import SKINS from "../../design/skins.json";
import TOKENS from "../../design/tokens.json";

/**
 * The owner's theme library: Light and Dark, derived from the current palette
 * (design/tokens.json, the mirror of globals.css), and hardcoded presets
 * (design/themes.json) the owner cannot edit. A theme is applied by writing
 * each of its colors to the CSS variable of the same name (`useTheme`).
 */

/** Every CSS variable a theme sets, without its leading `--`. */
export const THEME_COLOR_KEYS = [
  "background",
  "foreground",
  "surface",
  "surface-elevated",
  "surface-alt",
  "surface-border",
  "surface-border-strong",
  "muted",
  "muted-foreground",
  "accent",
  "accent-strong",
  "accent-soft",
  "accent-foreground",
  "accent-emphasis",
  "glow",
  "success",
  "success-soft",
  "success-strong",
  "warning",
  "warning-soft",
  "warning-strong",
  "info",
  "info-soft",
  "info-strong",
  "danger",
  "danger-soft",
  "danger-border",
  "danger-strong",
] as const;

export type ThemeColorKey = (typeof THEME_COLOR_KEYS)[number];

export interface Theme {
  id: string;
  name: string;
  /** One line under the name: what the theme looks like. */
  label: string;
  /** The `color-scheme` it sets, so native controls and scrollbars follow. */
  scheme: "light" | "dark";
  colors: Record<ThemeColorKey, string>;
}

export const LIGHT_THEME_ID = "light";
export const DARK_THEME_ID = "dark";

type TokenValues = Record<string, { light?: string; dark?: string }>;

function fromTokens(mode: "light" | "dark"): Record<ThemeColorKey, string> {
  const tokens = TOKENS.colors as TokenValues;
  return Object.fromEntries(
    THEME_COLOR_KEYS.map((key) => {
      const token = tokens[key];
      // The dark block redefines only some variables: the others keep their light value.
      const value = mode === "dark" ? (token?.dark ?? token?.light) : token?.light;
      if (!value) throw new Error(`design/tokens.json has no value for ${key}`);
      return [key, value];
    }),
  ) as Record<ThemeColorKey, string>;
}

export const LIGHT_THEME: Theme = { id: LIGHT_THEME_ID, name: "Light", label: "Warm paper, indigo accent, champagne glow", scheme: "light", colors: fromTokens("light") };
export const DARK_THEME: Theme = { id: DARK_THEME_ID, name: "Dark", label: "Ink surfaces, indigo accent, champagne glow", scheme: "dark", colors: fromTokens("dark") };

/** The built-in pair the Theme section offers. */
export const BUILT_IN_THEMES: readonly Theme[] = [LIGHT_THEME, DARK_THEME];

/** The theme library's presets, in the order the library lists them. */
export const PRESET_THEMES: readonly Theme[] = (PRESETS.presets as Theme[]).map((preset) => ({ ...preset, colors: { ...preset.colors } }));

export const THEMES: readonly Theme[] = [...BUILT_IN_THEMES, ...PRESET_THEMES];

/** The skins: each restyles the whole app and replaces the built-in Light and Dark palettes (globals.css `[data-skin]`). */
export const SKIN_IDS = ["instrument"] as const;
export type SkinId = (typeof SKIN_IDS)[number];

export function isSkinId(value: unknown): value is SkinId {
  return typeof value === "string" && (SKIN_IDS as readonly string[]).includes(value);
}

/** A skin's palette for one scheme, as the theme it stands in for: same id, so the owner's preference is unchanged. */
export function skinTheme(skin: SkinId, base: Theme): Theme {
  const entry = SKINS[skin];
  return { ...base, label: entry.label, colors: { ...(entry[base.scheme] as Record<ThemeColorKey, string>) } };
}

/** The theme to paint: under a skin, the built-in Light or Dark becomes the skin's palette; a preset stays itself. */
export function themeUnderSkin(theme: Theme, skin: string | undefined): Theme {
  if (!isSkinId(skin)) return theme;
  return theme.id === LIGHT_THEME_ID || theme.id === DARK_THEME_ID ? skinTheme(skin, theme) : theme;
}

/** Whether `id` names a theme that exists today. */
export function isThemeId(id: unknown): id is string {
  return typeof id === "string" && THEMES.some((theme) => theme.id === id);
}

/** The theme `id` names, or Light when it names none (absent, or a preset since removed). */
export function themeById(id: string | null | undefined): Theme {
  return THEMES.find((theme) => theme.id === id) ?? LIGHT_THEME;
}

/**
 * The owner's choice is a mode and two palettes: the light-scheme theme shown
 * in Light mode, the dark-scheme one shown in Dark mode, and System shows
 * one or the other as the device's `prefers-color-scheme` says.
 */
export const THEME_MODES = ["light", "dark", "system"] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

export interface ThemePreference {
  mode: ThemeMode;
  /** A theme whose scheme is light. */
  lightThemeId: string;
  /** A theme whose scheme is dark. */
  darkThemeId: string;
}

/** The themes a palette slot offers, built-in first. */
export const LIGHT_THEMES: readonly Theme[] = THEMES.filter((theme) => theme.scheme === "light");
export const DARK_THEMES: readonly Theme[] = THEMES.filter((theme) => theme.scheme === "dark");

/** What an owner who never chose sees: the device decides, with the built-in pair. */
export const DEFAULT_THEME_PREFERENCE: ThemePreference = { mode: "system", lightThemeId: LIGHT_THEME_ID, darkThemeId: DARK_THEME_ID };

export function isThemeMode(value: unknown): value is ThemeMode {
  return typeof value === "string" && (THEME_MODES as readonly string[]).includes(value);
}

/** Whether `id` names a theme of `scheme`. */
export function isSchemeThemeId(id: unknown, scheme: Theme["scheme"]): id is string {
  return isThemeId(id) && themeById(id).scheme === scheme;
}

/**
 * A preference as read from storage or the database, each field checked on
 * its own: an unknown mode gives System, an id that names no theme of the
 * slot's scheme (a deleted preset) gives the built-in one.
 */
export function normalizeThemePreference(value: unknown): ThemePreference {
  const raw = (value && typeof value === "object" ? value : {}) as Partial<Record<keyof ThemePreference, unknown>>;
  return {
    mode: isThemeMode(raw.mode) ? raw.mode : DEFAULT_THEME_PREFERENCE.mode,
    lightThemeId: isSchemeThemeId(raw.lightThemeId, "light") ? raw.lightThemeId : LIGHT_THEME_ID,
    darkThemeId: isSchemeThemeId(raw.darkThemeId, "dark") ? raw.darkThemeId : DARK_THEME_ID,
  };
}

/**
 * The preference a single saved theme id stood for, before modes existed: its
 * scheme fixed, that theme in its slot, the built-in one in the other. An id
 * that names no theme any more gives Light.
 */
export function themePreferenceFromId(id: string | null | undefined): ThemePreference {
  const theme = themeById(id);
  return theme.scheme === "dark"
    ? { mode: "dark", lightThemeId: LIGHT_THEME_ID, darkThemeId: theme.id }
    : { mode: "light", lightThemeId: theme.id, darkThemeId: DARK_THEME_ID };
}

/** The theme `preference` shows on a device that prefers dark (`systemDark`) or not. */
export function resolveTheme(preference: ThemePreference, systemDark: boolean): Theme {
  const dark = preference.mode === "dark" || (preference.mode === "system" && systemDark);
  return themeById(dark ? preference.darkThemeId : preference.lightThemeId);
}

/** The single theme id that stands for `preference` to a reader that knows no modes: System gives its light palette. */
export function themeIdOf(preference: ThemePreference): string {
  return preference.mode === "dark" ? preference.darkThemeId : preference.lightThemeId;
}

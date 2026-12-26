"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  DEFAULT_THEME_PREFERENCE,
  THEME_COLOR_KEYS,
  THEMES,
  isThemeMode,
  normalizeThemePreference,
  resolveTheme,
  themePreferenceFromId,
  themeUnderSkin,
  type Theme,
  type ThemePreference,
} from "../themes";

/**
 * The owner's theme in the browser. The owner chooses a mode (Light, Dark or
 * System) and a palette for each scheme (`ThemePreference`); the theme shown
 * is the palette the mode picks, System following the device's
 * `prefers-color-scheme` live. It is applied by writing its colors to the CSS
 * variables on <html>, synchronously, so a switch shows at once without a
 * reload; the preference is remembered in localStorage for the next load, and
 * in the database (`/api/owner/theme`) once the owner saves it.
 *
 * On load the local copy wins. Without one (first visit on this browser, or a
 * browser that refuses localStorage) the database's choice is read and
 * applied; with neither, System with the built-in palettes. A palette that
 * names no theme any more (a deleted preset) falls back to the built-in one.
 * A local copy or database record saved before modes existed holds a single
 * theme id, read as that theme in its scheme's fixed mode.
 */

export const THEME_STORAGE_KEY = "kairen.theme";
export const OWNER_THEME_ENDPOINT = "/api/owner/theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";
/** Dispatched on window when one picker changes the preference, so every `useTheme` on the page follows. */
const PREFERENCE_EVENT = "kairen:theme-preference";

/** The slice of `Storage` the hook uses. */
export type ThemeStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The slice of an element the hook writes to: <html> in the app. */
export interface ThemeTarget {
  style: Pick<CSSStyleDeclaration, "setProperty">;
  dataset: Record<string, string | undefined>;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Pick<Response, "ok" | "json">>;

/** Writes every color of `theme` to its CSS variable on `target`: under a skin (`data-skin`), the built-in Light and Dark take the skin's palette. */
export function applyTheme(theme: Theme, target: ThemeTarget): void {
  const painted = themeUnderSkin(theme, target.dataset.skin);
  for (const key of THEME_COLOR_KEYS) target.style.setProperty(`--${key}`, painted.colors[key]);
  target.style.setProperty("color-scheme", theme.scheme);
  target.dataset.theme = theme.id;
}

/** Whether the device prefers dark; false where the browser cannot tell. */
export function systemPrefersDark(scope: { matchMedia?: (query: string) => { matches: boolean } } = globalThis as never): boolean {
  try {
    return scope.matchMedia?.(DARK_QUERY).matches ?? false;
  } catch {
    return false;
  }
}

/** localStorage when the browser lets the page use it, undefined when it refuses (disabled storage, some private modes). */
export function themeStorage(scope: { localStorage?: Storage } = globalThis as { localStorage?: Storage }): ThemeStorage | undefined {
  try {
    const storage = scope.localStorage;
    if (!storage) return undefined;
    const probe = `${THEME_STORAGE_KEY}.probe`;
    storage.setItem(probe, "1");
    storage.removeItem(probe);
    return storage;
  } catch {
    return undefined;
  }
}

/** Remembers `preference` locally; false when the storage is missing or refuses it. */
export function storeThemePreference(storage: ThemeStorage | undefined, preference: ThemePreference): boolean {
  if (!storage) return false;
  try {
    storage.setItem(THEME_STORAGE_KEY, JSON.stringify(preference));
    return true;
  } catch {
    return false;
  }
}

/** A stored value: the preference as JSON, or a bare theme id kept before modes existed. */
function parsePreference(value: string): ThemePreference {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object") return normalizeThemePreference(parsed);
  } catch {
    // A bare theme id: not JSON.
  }
  return themePreferenceFromId(value);
}

/** The preference kept locally, or undefined when nothing is kept. A legacy or stale value is rewritten in today's shape. */
export function localThemePreference(storage: ThemeStorage | undefined): ThemePreference | undefined {
  if (!storage) return undefined;
  let value: string | null;
  try {
    value = storage.getItem(THEME_STORAGE_KEY);
  } catch {
    return undefined;
  }
  if (!value) return undefined;
  const preference = parsePreference(value);
  if (JSON.stringify(preference) !== value) storeThemePreference(storage, preference);
  return preference;
}

/** The owner's preference from the database, or undefined when there is none or it cannot be read (signed out, offline). */
export async function fetchOwnerThemePreference(fetchImpl: FetchLike = fetch): Promise<ThemePreference | undefined> {
  try {
    const response = await fetchImpl(OWNER_THEME_ENDPOINT, { cache: "no-store" });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { mode?: unknown; themeId?: unknown } | null;
    if (isThemeMode(body?.mode)) return normalizeThemePreference(body);
    return typeof body?.themeId === "string" ? themePreferenceFromId(body.themeId) : undefined;
  } catch {
    return undefined;
  }
}

/** Saves `preference` as the owner's; false when the server refused or could not be reached. */
export async function saveOwnerThemePreference(preference: ThemePreference, fetchImpl: FetchLike = fetch): Promise<boolean> {
  try {
    const response = await fetchImpl(OWNER_THEME_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: preference.mode, lightThemeId: preference.lightThemeId, darkThemeId: preference.darkThemeId }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * The preference to show on load: the local copy, else the database's choice
 * (kept locally when the browser allows it), else the default.
 */
export async function loadOwnerThemePreference(storage: ThemeStorage | undefined, fetchPreference: () => Promise<ThemePreference | undefined>): Promise<ThemePreference> {
  const local = localThemePreference(storage);
  if (local) return local;
  const stored = await fetchPreference();
  if (!stored) return DEFAULT_THEME_PREFERENCE;
  storeThemePreference(storage, stored);
  return stored;
}

export interface UseTheme {
  /** The mode and palettes chosen. */
  preference: ThemePreference;
  /** The theme applied now: the palette the mode picks. */
  theme: Theme;
  themes: readonly Theme[];
  /** Applies the preference at once and remembers it locally. Does not save it to the database. */
  setPreference(preference: ThemePreference): Theme;
  /** Saves the preference (the current one by default) to the database, without blocking the UI. */
  savePreference(preference?: ThemePreference): Promise<boolean>;
}

export function useTheme(): UseTheme {
  const [preference, setPreferenceState] = useState<ThemePreference>(DEFAULT_THEME_PREFERENCE);
  const [systemDark, setSystemDark] = useState(() => systemPrefersDark());
  // Set once the owner picks: the database answer arriving after it must not undo the pick.
  const picked = useRef(false);
  const current = useRef(preference);
  useLayoutEffect(() => {
    current.current = preference;
  }, [preference]);

  useLayoutEffect(() => {
    let cancelled = false;
    const dark = systemPrefersDark();
    const storage = themeStorage();
    // The local copy is read and applied synchronously, so it shows before the first paint.
    const local = localThemePreference(storage);
    if (local) applyTheme(resolveTheme(local, dark), document.documentElement);
    void (local ? Promise.resolve(local) : loadOwnerThemePreference(storage, () => fetchOwnerThemePreference())).then((loaded) => {
      if (cancelled || picked.current) return;
      applyTheme(resolveTheme(loaded, systemPrefersDark()), document.documentElement);
      setPreferenceState(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // System follows the device as it switches; another picker on the page changing the preference is followed too.
  useEffect(() => {
    const media = typeof window.matchMedia === "function" ? window.matchMedia(DARK_QUERY) : undefined;
    const onSystemChange = (event: { matches: boolean }) => {
      setSystemDark(event.matches);
      if (current.current.mode === "system") applyTheme(resolveTheme(current.current, event.matches), document.documentElement);
    };
    const onPreference = (event: Event) => {
      picked.current = true;
      setPreferenceState((event as CustomEvent<ThemePreference>).detail);
    };
    media?.addEventListener?.("change", onSystemChange);
    window.addEventListener(PREFERENCE_EVENT, onPreference);
    return () => {
      media?.removeEventListener?.("change", onSystemChange);
      window.removeEventListener(PREFERENCE_EVENT, onPreference);
    };
  }, []);

  const setPreference = useCallback((value: ThemePreference) => {
    const next = normalizeThemePreference(value);
    const theme = resolveTheme(next, systemPrefersDark());
    picked.current = true;
    applyTheme(theme, document.documentElement);
    storeThemePreference(themeStorage(), next);
    setPreferenceState(next);
    window.dispatchEvent?.(new CustomEvent(PREFERENCE_EVENT, { detail: next }));
    return theme;
  }, []);

  const savePreference = useCallback((value?: ThemePreference) => saveOwnerThemePreference(normalizeThemePreference(value ?? current.current)), []);

  return { preference, theme: resolveTheme(preference, systemDark), themes: THEMES, setPreference, savePreference };
}

/** Applies the owner's theme on load, for a layout that renders no theme picker. */
export function OwnerThemeSync(): null {
  useTheme();
  return null;
}

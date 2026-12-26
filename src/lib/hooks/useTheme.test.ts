import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_THEME_PREFERENCE, LIGHT_THEME, THEME_COLOR_KEYS, themeById, type ThemePreference } from "../themes";
import {
  OWNER_THEME_ENDPOINT,
  THEME_STORAGE_KEY,
  applyTheme,
  fetchOwnerThemePreference,
  loadOwnerThemePreference,
  localThemePreference,
  saveOwnerThemePreference,
  storeThemePreference,
  systemPrefersDark,
  themeStorage,
  type ThemeStorage,
  type ThemeTarget,
} from "./useTheme";

const JADE_AT_NIGHT: ThemePreference = { mode: "system", lightThemeId: "champagne", darkThemeId: "slate-jade" };
const json = (preference: ThemePreference) => JSON.stringify(preference);

function memoryStorage(initial: Record<string, string> = {}): ThemeStorage & { items: Map<string, string> } {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

/** A browser that refuses localStorage: every call throws, as in a disabled-storage mode. */
const refusingStorage: ThemeStorage = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("SecurityError");
  },
  removeItem: () => {
    throw new Error("SecurityError");
  },
};

function target(): ThemeTarget & { vars: Map<string, string> } {
  const vars = new Map<string, string>();
  return { vars, style: { setProperty: (name: string, value: string | null) => void vars.set(name, value ?? "") }, dataset: {} };
}

test("applying a theme writes every color to its CSS variable and the color scheme, synchronously", () => {
  const root = target();
  applyTheme(themeById("midnight-ink"), root);
  for (const key of THEME_COLOR_KEYS) assert.equal(root.vars.get(`--${key}`), themeById("midnight-ink").colors[key], key);
  assert.equal(root.vars.get("--background"), "#1b1d2a");
  assert.equal(root.vars.get("--accent"), "#8b9bff");
  assert.equal(root.vars.get("color-scheme"), "dark");
  assert.equal(root.dataset.theme, "midnight-ink");

  applyTheme(LIGHT_THEME, root);
  assert.equal(root.vars.get("--background"), LIGHT_THEME.colors.background);
  assert.equal(root.vars.get("--surface"), LIGHT_THEME.colors.surface);
  assert.equal(root.vars.get("color-scheme"), "light");
  assert.equal(root.dataset.theme, "light");
});

test("under the Instrument skin, the built-in Light paints the skin's palette and a picked preset keeps its own", () => {
  const root = target();
  root.dataset.skin = "instrument";
  applyTheme(LIGHT_THEME, root);
  assert.equal(root.vars.get("--background"), "#e9ecf0");
  assert.equal(root.vars.get("--accent"), "#2a66d6");
  assert.equal(root.dataset.theme, "light");
  applyTheme(themeById("midnight-ink"), root);
  assert.equal(root.vars.get("--background"), "#1b1d2a");
});

test("themeStorage returns localStorage when usable and undefined when it is missing or refused", () => {
  const storage = memoryStorage();
  assert.equal(themeStorage({ localStorage: storage as unknown as Storage }), storage);
  assert.equal(storage.items.size, 0, "the probe is removed");
  assert.equal(themeStorage({}), undefined);
  assert.equal(themeStorage({ localStorage: refusingStorage as unknown as Storage }), undefined);
  const throwingGetter = Object.defineProperty({}, "localStorage", {
    get() {
      throw new Error("SecurityError");
    },
  });
  assert.equal(themeStorage(throwingGetter), undefined);
});

test("the device's dark preference is read from matchMedia, false where it cannot be", () => {
  assert.equal(systemPrefersDark({ matchMedia: (query) => ({ matches: query === "(prefers-color-scheme: dark)" }) }), true);
  assert.equal(systemPrefersDark({ matchMedia: () => ({ matches: false }) }), false);
  assert.equal(systemPrefersDark({}), false);
  assert.equal(
    systemPrefersDark({
      matchMedia: () => {
        throw new Error("unsupported");
      },
    }),
    false,
  );
});

test("storing a preference keeps it locally as JSON, and reports a missing or refusing storage", () => {
  const storage = memoryStorage();
  assert.equal(storeThemePreference(storage, JADE_AT_NIGHT), true);
  assert.equal(storage.items.get(THEME_STORAGE_KEY), json(JADE_AT_NIGHT));
  assert.equal(storeThemePreference(undefined, JADE_AT_NIGHT), false);
  assert.equal(storeThemePreference(refusingStorage, JADE_AT_NIGHT), false);
});

test("the local preference is the stored one, and nothing when nothing is kept", () => {
  assert.deepEqual(localThemePreference(memoryStorage({ [THEME_STORAGE_KEY]: json(JADE_AT_NIGHT) })), JADE_AT_NIGHT);
  assert.equal(localThemePreference(memoryStorage()), undefined);
  assert.equal(localThemePreference(undefined), undefined);
  assert.equal(localThemePreference(refusingStorage), undefined);
});

test("a theme id kept before modes existed reads as its scheme's fixed mode, and is rewritten as a preference", () => {
  const dark = memoryStorage({ [THEME_STORAGE_KEY]: "midnight-ink" });
  assert.deepEqual(localThemePreference(dark), { mode: "dark", lightThemeId: "light", darkThemeId: "midnight-ink" });
  assert.equal(dark.items.get(THEME_STORAGE_KEY), json({ mode: "dark", lightThemeId: "light", darkThemeId: "midnight-ink" }));
  assert.deepEqual(localThemePreference(memoryStorage({ [THEME_STORAGE_KEY]: "champagne" })), { mode: "light", lightThemeId: "champagne", darkThemeId: "dark" });

  const stale = memoryStorage({ [THEME_STORAGE_KEY]: "a-preset-since-deleted" });
  assert.deepEqual(localThemePreference(stale), { mode: "light", lightThemeId: "light", darkThemeId: "dark" });
});

test("a kept palette that names a deleted preset, or a theme of the other scheme, falls back to the built-in one", () => {
  const stale = memoryStorage({ [THEME_STORAGE_KEY]: JSON.stringify({ mode: "dark", lightThemeId: "midnight-ink", darkThemeId: "a-preset-since-deleted" }) });
  assert.deepEqual(localThemePreference(stale), { mode: "dark", lightThemeId: "light", darkThemeId: "dark" });
  assert.equal(stale.items.get(THEME_STORAGE_KEY), json({ mode: "dark", lightThemeId: "light", darkThemeId: "dark" }));
});

test("on load the local copy wins without asking the database", async () => {
  let asked = 0;
  const preference = await loadOwnerThemePreference(memoryStorage({ [THEME_STORAGE_KEY]: json(JADE_AT_NIGHT) }), async () => {
    asked += 1;
    return DEFAULT_THEME_PREFERENCE;
  });
  assert.deepEqual(preference, JADE_AT_NIGHT);
  assert.equal(asked, 0);
});

test("without localStorage the preference is read from the database, on every load", async () => {
  for (const storage of [undefined, refusingStorage]) {
    assert.deepEqual(await loadOwnerThemePreference(storage, async () => JADE_AT_NIGHT), JADE_AT_NIGHT);
  }
});

test("with an empty localStorage the database's preference is applied and kept locally for the next load", async () => {
  const storage = memoryStorage();
  assert.deepEqual(await loadOwnerThemePreference(storage, async () => JADE_AT_NIGHT), JADE_AT_NIGHT);
  assert.equal(storage.items.get(THEME_STORAGE_KEY), json(JADE_AT_NIGHT));
});

test("with no preference anywhere, or a database out of reach, System with the built-in palettes is shown and nothing is kept", async () => {
  const storage = memoryStorage();
  assert.deepEqual(await loadOwnerThemePreference(storage, async () => undefined), { mode: "system", lightThemeId: "light", darkThemeId: "dark" });
  assert.equal(storage.items.size, 0);
});

test("the database preference is read with GET, from either shape, and undefined when there is none or the request fails", async () => {
  const calls: Array<[string, RequestInit | undefined]> = [];
  const ok = async (input: string, init?: RequestInit) => {
    calls.push([input, init]);
    return { ok: true, json: async () => ({ ...JADE_AT_NIGHT, themeId: "champagne" }) };
  };
  assert.deepEqual(await fetchOwnerThemePreference(ok), JADE_AT_NIGHT);
  assert.equal(calls[0][0], OWNER_THEME_ENDPOINT);
  assert.equal(calls[0][1]?.method, undefined);

  assert.deepEqual(await fetchOwnerThemePreference(async () => ({ ok: true, json: async () => ({ themeId: "slate-jade" }) })), {
    mode: "dark",
    lightThemeId: "light",
    darkThemeId: "slate-jade",
  });
  assert.equal(await fetchOwnerThemePreference(async () => ({ ok: true, json: async () => ({ mode: null, lightThemeId: null, darkThemeId: null, themeId: null }) })), undefined);
  assert.equal(await fetchOwnerThemePreference(async () => ({ ok: false, json: async () => ({}) })), undefined);
  assert.equal(
    await fetchOwnerThemePreference(async () => {
      throw new TypeError("offline");
    }),
    undefined,
  );
});

test("saving posts the mode and both palettes as JSON and reports whether the server took it", async () => {
  const calls: Array<[string, RequestInit | undefined]> = [];
  const saved = await saveOwnerThemePreference(JADE_AT_NIGHT, async (input: string, init?: RequestInit) => {
    calls.push([input, init]);
    return { ok: true, json: async () => ({}) };
  });
  assert.equal(saved, true);
  assert.equal(calls[0][0], OWNER_THEME_ENDPOINT);
  assert.equal(calls[0][1]?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0][1]?.body)), JADE_AT_NIGHT);

  assert.equal(await saveOwnerThemePreference(JADE_AT_NIGHT, async () => ({ ok: false, json: async () => ({}) })), false);
  assert.equal(
    await saveOwnerThemePreference(JADE_AT_NIGHT, async () => {
      throw new TypeError("offline");
    }),
    false,
  );
});

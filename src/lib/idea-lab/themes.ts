import type { SqlClient } from "@/lib/council/sql";
import { IDEA_LAB_THEMES } from "./analyst";

/**
 * The theme list the Analyst tags inspirations with, edited on
 * /idea-lab/settings. Stored in `idea_lab_settings` under the key `themes`;
 * until the owner saves one, `IDEA_LAB_THEMES`. Removing a theme leaves the
 * analyses that carry it unchanged: only later analyses use the new list.
 */

export const THEMES_SETTING = "themes";
export const MAX_THEMES = 50;
export const MAX_THEME_LENGTH = 40;

export interface ThemeStore {
  /** The list in force: the owner's, else the defaults. */
  getThemes(): Promise<string[]>;
  saveThemes(themes: readonly string[], updatedAt: string): Promise<string[]>;
}

export type ThemeListResult = { ok: true; themes: string[] } | { ok: false; error: string };

/**
 * Reads the Settings field: one theme per line (commas also separate),
 * trimmed, lower case, inner spaces as hyphens, each once, in the order
 * written. Refuses an empty list, too many themes, or a theme too long or
 * with characters other than letters, digits and hyphens.
 */
export function parseThemeList(text: string): ThemeListResult {
  const themes = [
    ...new Set(
      text
        .split(/[\n,]/)
        .map((theme) => theme.trim().toLowerCase().replace(/\s+/g, "-"))
        .filter(Boolean),
    ),
  ];
  if (!themes.length) return { ok: false, error: "Keep at least one theme." };
  if (themes.length > MAX_THEMES) return { ok: false, error: `Keep at most ${MAX_THEMES} themes.` };
  const long = themes.find((theme) => theme.length > MAX_THEME_LENGTH);
  if (long) return { ok: false, error: `“${long}” is longer than ${MAX_THEME_LENGTH} characters.` };
  const invalid = themes.find((theme) => !/^[\p{L}\p{N}]+(-[\p{L}\p{N}]+)*$/u.test(theme));
  if (invalid) return { ok: false, error: `“${invalid}”: use letters, digits and hyphens only.` };
  return { ok: true, themes };
}

/** Saves the Settings field's list; refuses, saving nothing, a list `parseThemeList` refuses. */
export async function saveThemeList(store: Pick<ThemeStore, "saveThemes">, text: string, now: Date = new Date()): Promise<ThemeListResult> {
  const parsed = parseThemeList(text);
  if (!parsed.ok) return parsed;
  return { ok: true, themes: await store.saveThemes(parsed.themes, now.toISOString()) };
}

function storedList(value: unknown): string[] | undefined {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  return Array.isArray(parsed) && parsed.length ? parsed.map(String) : undefined;
}

export class PostgresThemeStore implements ThemeStore {
  /** `ready` applies the schema (the control store's `ensureSchema`) before the first query. */
  constructor(
    private readonly client: SqlClient,
    private readonly ready: () => Promise<void> = async () => {},
  ) {}

  async getThemes(): Promise<string[]> {
    await this.ready();
    const rows = await this.client.query<{ value: unknown }>(`SELECT value FROM idea_lab_settings WHERE key = $1`, [THEMES_SETTING]);
    return storedList(rows[0]?.value) ?? [...IDEA_LAB_THEMES];
  }

  async saveThemes(themes: readonly string[], updatedAt: string): Promise<string[]> {
    await this.ready();
    await this.client.query(
      `INSERT INTO idea_lab_settings (key, value, updated_at) VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
      [THEMES_SETTING, JSON.stringify(themes), updatedAt],
    );
    return [...themes];
  }
}

/** For development without a database: lost when the process ends. */
export class MemoryThemeStore implements ThemeStore {
  private themes: string[] | undefined;

  async getThemes(): Promise<string[]> {
    return [...(this.themes ?? IDEA_LAB_THEMES)];
  }

  async saveThemes(themes: readonly string[]): Promise<string[]> {
    this.themes = [...themes];
    return [...themes];
  }
}

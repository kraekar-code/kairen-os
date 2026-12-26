import type { CouncilLogger } from "@/lib/council/logger";
import { isSchemeThemeId, isThemeId, isThemeMode, normalizeThemePreference, themeIdOf, themePreferenceFromId, type ThemePreference } from "@/lib/themes";
import type { OwnerSettings } from "./domain/types";
import type { ControlStore } from "./store/store";
import { errorMessage } from "@/lib/error-message";

/**
 * The HTTP side of the owner's theme (`/api/owner/theme`), apart from
 * authentication so the Node test runner can reach it: GET reads the theme
 * saved on the owner's record, POST saves one.
 *
 * GET answers `{ mode, lightThemeId, darkThemeId, themeId }`: the saved mode
 * and palettes (a deleted preset replaced by the built-in palette of its
 * scheme), and `themeId` the single theme that stands for them; every field
 * is `null` before the first save. POST takes `{ mode, lightThemeId,
 * darkThemeId }` (or `{ themeId }`, the shape a page loaded before modes
 * existed still sends) and answers 400 for a malformed body, 422 for a mode
 * or palette that is not one, 500 when the store fails.
 */

export const OWNER_THEME_SAVE_FAILED = "Couldn’t save your theme. Try again.";

type OwnerThemeStore = Pick<ControlStore, "getOwnerSettings" | "saveOwnerSettings">;

const NO_STORE = { "cache-control": "no-store" };

/** The preference an owner's record holds, whichever shape it was saved in. */
export function ownerThemePreference(settings: OwnerSettings): ThemePreference {
  if (settings.themeMode === undefined) return themePreferenceFromId(settings.themeId);
  return normalizeThemePreference({ mode: settings.themeMode, lightThemeId: settings.lightThemeId, darkThemeId: settings.darkThemeId });
}

function body(preference: ThemePreference | null) {
  return preference ? { ...preference, themeId: themeIdOf(preference) } : { mode: null, lightThemeId: null, darkThemeId: null, themeId: null };
}

export async function getOwnerThemeResponse(store: OwnerThemeStore, ownerId: string): Promise<Response> {
  const settings = await store.getOwnerSettings(ownerId);
  return Response.json(body(settings ? ownerThemePreference(settings) : null), { headers: NO_STORE });
}

function invalid(error: string, field: string): Response {
  return Response.json({ error, field }, { status: 422 });
}

/** The preference a POST body names, or the 400/422 to answer. */
function parsePreference(raw: Record<string, unknown> | null): ThemePreference | Response {
  if (raw && raw.mode === undefined && typeof raw.themeId === "string") {
    return isThemeId(raw.themeId) ? themePreferenceFromId(raw.themeId) : invalid(`No theme is named “${raw.themeId}”`, "themeId");
  }
  if (!raw || typeof raw.mode !== "string" || typeof raw.lightThemeId !== "string" || typeof raw.darkThemeId !== "string") {
    return Response.json({ error: "Expected { mode: string, lightThemeId: string, darkThemeId: string }" }, { status: 400 });
  }
  if (!isThemeMode(raw.mode)) return invalid(`“${raw.mode}” is not a mode: light, dark or system`, "mode");
  if (!isSchemeThemeId(raw.lightThemeId, "light")) return invalid(`No light theme is named “${raw.lightThemeId}”`, "lightThemeId");
  if (!isSchemeThemeId(raw.darkThemeId, "dark")) return invalid(`No dark theme is named “${raw.darkThemeId}”`, "darkThemeId");
  return { mode: raw.mode, lightThemeId: raw.lightThemeId, darkThemeId: raw.darkThemeId };
}

export async function saveOwnerThemeResponse(store: OwnerThemeStore, ownerId: string, request: Request, options: { now?: () => string; logger?: CouncilLogger } = {}): Promise<Response> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return Response.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const preference = parsePreference(raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null);
  if (preference instanceof Response) return preference;

  const themeId = themeIdOf(preference);
  try {
    await store.saveOwnerSettings({
      ownerId,
      themeId,
      themeMode: preference.mode,
      lightThemeId: preference.lightThemeId,
      darkThemeId: preference.darkThemeId,
      updatedAt: (options.now ?? (() => new Date().toISOString()))(),
    });
  } catch (error) {
    options.logger?.log("error", "control.owner_theme_save_failed", { themeId, message: errorMessage(error) });
    return Response.json({ error: OWNER_THEME_SAVE_FAILED }, { status: 500 });
  }
  return Response.json(body(preference), { headers: NO_STORE });
}

"use client";

import { useCallback, useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { useTheme } from "@/lib/hooks/useTheme";
import { BUILT_IN_THEMES, DARK_THEMES, LIGHT_THEMES, type Theme, type ThemeColorKey, type ThemeMode, type ThemePreference } from "@/lib/themes";
import { ConnectionTab } from "./ai-connection";
import { AgencyTab, type AgencySeat } from "./settings-agency";
import { buttonClass, cx } from "./ui";

/**
 * The owner's Settings overlay (Mission #294): a 460 px panel on the right of
 * the screen from `lg:`, full-screen below, over a backdrop. Opened from the
 * account menu (`SettingsLauncher`), closed by ✕, a click on the backdrop,
 * Escape or Cancel.
 *
 * The Appearance tab picks a mode (Light, Dark, System) and the palette each
 * scheme uses: Light mode shows the light palette, Dark the dark one, System
 * whichever the device prefers. Every change previews live
 * (`useTheme().setPreference`); "Save changes" saves it through
 * POST /api/owner/theme. Closing without saving puts back the preference in
 * force when the panel opened.
 */

/** The tokens of the Current palette grid, in its order. */
export const PALETTE_TOKENS = ["background", "surface", "accent", "glow", "success", "warning", "info", "danger"] as const satisfies readonly ThemeColorKey[];

/** The colors of the strip above the grid. */
const STRIP_TOKENS = ["background", "surface", "accent", "success", "warning", "danger"] as const satisfies readonly ThemeColorKey[];

const SECTION_LABEL = "mb-2.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground";

type SettingsTab = "appearance" | "agency" | "connection";

const TABS: { id: SettingsTab; label: string }[] = [
  { id: "appearance", label: "Appearance" },
  { id: "agency", label: "Agency" },
  { id: "connection", label: "AI connection" },
];

/** The account menu's "Settings" entry, and the overlay it opens on `document.body`. */
export function SettingsLauncher({ agency }: { agency?: readonly AgencySeat[] }) {
  const [open, setOpen] = useState(false);

  const openPanel = (event: MouseEvent<HTMLButtonElement>) => {
    // Fold the account menu away: the overlay lives outside it.
    event.currentTarget.closest("details")?.removeAttribute("open");
    setOpen(true);
  };

  return (
    <>
      <button type="button" onClick={openPanel} className="w-full rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground hover:bg-surface-alt pointer-coarse:min-h-11">
        Settings
      </button>
      {open ? createPortal(<SettingsPanel agency={agency} onClose={() => setOpen(false)} />, document.body) : null}
    </>
  );
}

/** `agency` is the owner team's seats for the Agency tab; absent when they could not be read. */
export function SettingsPanel({ agency, onClose }: { agency?: readonly AgencySeat[]; onClose: () => void }) {
  const { preference, theme, setPreference, savePreference } = useTheme();
  const [changed, setChanged] = useState(false);
  // The preference in force before the first change, put back when the owner leaves without saving.
  const opening = useRef(preference);
  const [tab, setTab] = useState<SettingsTab>("appearance");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  const change = (patch: Partial<ThemePreference>) => {
    if (!changed) opening.current = preference;
    setPreference({ ...preference, ...patch });
    setChanged(true);
    setError(null);
  };

  const cancel = useCallback(() => {
    if (changed) setPreference(opening.current);
    onClose();
  }, [changed, setPreference, onClose]);

  const save = async () => {
    setSaving(true);
    setError(null);
    const saved = await savePreference(preference);
    setSaving(false);
    if (saved) onClose();
    else setError("Your theme could not be saved. Try again.");
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [cancel]);

  return (
    <div
      data-settings-overlay=""
      className="fixed inset-0 z-50 flex justify-end bg-navy/40"
      onClick={(event) => {
        if (event.target === event.currentTarget) cancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        className="flex h-dvh w-full flex-col bg-surface-elevated shadow-2xl lg:w-[460px] lg:border-l lg:border-surface-border"
      >
        <div className="flex shrink-0 items-start justify-between px-6 pt-[22px]">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.3em] text-muted-foreground">Account</p>
            <h2 id={`${id}-title`} className="mt-1 text-[21px] font-bold tracking-tight text-foreground">
              Settings
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close settings"
            onClick={cancel}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-surface-alt hover:text-foreground pointer-coarse:h-11 pointer-coarse:w-11"
          >
            ✕
          </button>
        </div>

        <div role="tablist" aria-label="Settings" className="scrollbar-none mx-6 mt-[18px] flex shrink-0 gap-[22px] overflow-x-auto border-b border-surface-border">
          {TABS.map((item) => {
            const active = item.id === tab;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`${id}-tab-${item.id}`}
                aria-selected={active}
                aria-controls={`${id}-panel-${item.id}`}
                onClick={() => setTab(item.id)}
                className={cx(
                  "-mb-px shrink-0 border-b-2 px-1 py-2.5 text-[13.5px] pointer-coarse:min-h-11",
                  active ? "border-accent font-semibold text-accent-strong" : "border-transparent font-medium text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div role="tabpanel" id={`${id}-panel-${tab}`} aria-labelledby={`${id}-tab-${tab}`} data-settings-body="" className="min-h-0 flex-1 overflow-y-auto px-6 pb-2.5 pt-[22px]">
          {tab === "appearance" ? (
            <AppearanceTab preference={preference} theme={theme} onChange={change} />
          ) : tab === "agency" ? (
            <AgencyTab seats={agency} onNavigate={cancel} />
          ) : (
            <ConnectionTab onNavigate={cancel} />
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-surface-border px-6 pb-[max(1rem,env(safe-area-inset-bottom))] pt-4">
          {error ? (
            <p role="alert" className="mr-auto text-xs text-danger-strong">
              {error}
            </p>
          ) : null}
          <button type="button" onClick={cancel} className={buttonClass("secondary")}>
            Cancel
          </button>
          <button type="button" onClick={save} disabled={saving} className={buttonClass("primary")}>
            {saving ? "Saving…" : "Save changes"}
          </button>
        </div>
      </div>
    </div>
  );
}

const MODES: { id: ThemeMode; label: string; hint: string }[] = [
  { id: "light", label: "Light", hint: "Always the light palette, whatever your device uses." },
  { id: "dark", label: "Dark", hint: "Always the dark palette, whatever your device uses." },
  { id: "system", label: "System", hint: "Follows your device: the light palette by day, the dark one when it switches to dark." },
];

function AppearanceTab({ preference, theme, onChange }: { preference: ThemePreference; theme: Theme; onChange: (patch: Partial<ThemePreference>) => void }) {
  const mode = MODES.find((item) => item.id === preference.mode)!;
  const slots = [
    { scheme: "light" as const, label: "Light palette", themes: LIGHT_THEMES, selectedId: preference.lightThemeId },
    { scheme: "dark" as const, label: "Dark palette", themes: DARK_THEMES, selectedId: preference.darkThemeId },
  ].filter((slot) => preference.mode === "system" || slot.scheme === preference.mode);

  return (
    <>
      <p className={SECTION_LABEL}>Mode</p>
      <div className="grid grid-cols-3 gap-1 rounded-xl border border-surface-border bg-surface p-1">
        {MODES.map((item) => {
          const selected = item.id === preference.mode;
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={selected}
              data-theme-mode={item.id}
              onClick={() => onChange({ mode: item.id })}
              className={cx(
                "rounded-lg px-2 py-1.5 text-[12.5px] transition-colors focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11",
                selected ? "bg-accent-soft font-semibold text-accent-strong" : "font-medium text-muted-foreground hover:bg-surface-alt hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <p className="mb-6 mt-2 text-[11.5px] text-muted-foreground">{mode.hint}</p>

      {slots.map((slot) => (
        <section key={slot.scheme} className="mb-6" data-palette-slot={slot.scheme}>
          <p className={cx(SECTION_LABEL, "flex items-center gap-2")}>
            {slot.label}
            {preference.mode === "system" && theme.scheme === slot.scheme ? (
              <span className="rounded-full bg-accent-soft px-2 py-px text-[10px] font-semibold normal-case tracking-normal text-accent-strong">In use now</span>
            ) : null}
          </p>
          <ul className="rounded-2xl border border-surface-border bg-surface px-1.5 py-1 shadow-card">
            {slot.themes.map((option) => {
              const selected = option.id === slot.selectedId;
              return (
                <li key={option.id} className="border-b border-surface-border last:border-b-0">
                  <button
                    type="button"
                    aria-pressed={selected}
                    data-theme-card={option.id}
                    onClick={() => onChange(slot.scheme === "light" ? { lightThemeId: option.id } : { darkThemeId: option.id })}
                    className="my-1 flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left hover:bg-surface-alt focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11"
                  >
                    <span className="flex shrink-0 gap-[3px]" aria-hidden="true">
                      {(["background", "surface", "accent"] as const).map((key) => (
                        <span key={key} className="h-3.5 w-3.5 rounded-[4px] border border-surface-border" style={{ background: option.colors[key] }} />
                      ))}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[12.5px] font-medium text-foreground">{BUILT_IN_THEMES.includes(option) ? "Default" : option.name}</span>
                      <span className="block truncate text-[10.5px] text-muted-foreground">{option.label}</span>
                    </span>
                    {selected ? <SelectedCheck /> : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <div className="mb-[22px] h-px bg-surface-border" />

      <p className={SECTION_LABEL}>Current palette · {theme.name}</p>
      <div className="mb-2.5 flex h-3.5 overflow-hidden rounded-[10px]" aria-hidden="true">
        {STRIP_TOKENS.map((key) => (
          <span key={key} className="flex-1" style={{ background: theme.colors[key] }} />
        ))}
      </div>
      <ul className="mt-1 grid grid-cols-4 gap-2.5" aria-label={`${theme.name} palette`}>
        {PALETTE_TOKENS.map((key) => (
          <li key={key} data-token={key} className="min-w-0 text-center">
            <span className="mb-1.5 block h-10 w-full rounded-[10px] border border-surface-border" style={{ background: theme.colors[key] }} aria-hidden="true" />
            <span className="block font-mono text-[10px] text-muted-foreground">{key}</span>
            <span className="block truncate font-mono text-[10px] text-muted" title={theme.colors[key]}>
              {theme.colors[key]}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

function SelectedCheck({ className }: { className?: string }) {
  return (
    <span className={cx("flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-accent text-[11px] text-accent-foreground", className)}>
      <span aria-hidden="true">✓</span>
      <span className="sr-only">Selected</span>
    </span>
  );
}

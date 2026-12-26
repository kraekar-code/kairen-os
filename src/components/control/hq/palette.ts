"use client";

import { useEffect, useState } from "react";
import TOKENS from "../../../../design/tokens.json";
import { LIGHT_THEME } from "@/lib/themes";

/**
 * HQ's colours come from the app's theme tokens, never from fixed values:
 * the scene reads the CSS variables on <html> (which `useTheme` writes), and
 * reads them again whenever the theme changes, so the building follows Light,
 * Dark and every preset.
 */

export const PALETTE_TOKENS = {
  background: "--background",
  foreground: "--foreground",
  surface: "--surface",
  surfaceElevated: "--surface-elevated",
  surfaceAlt: "--surface-alt",
  border: "--surface-border",
  borderStrong: "--surface-border-strong",
  muted: "--muted",
  accent: "--accent",
  glow: "--glow",
  success: "--success",
  warning: "--warning",
  info: "--info",
  danger: "--danger",
  navy: "--navy",
  navyRaised: "--navy-raised",
} as const;

export type PaletteKey = keyof typeof PALETTE_TOKENS;
/** Every token as `#rrggbb`. */
export type HqPalette = Record<PaletteKey, string>;

/** Used only before the first read of the page's tokens: the built-in light theme, the fixed navy tokens. Non-hex values fall back to the foreground. */
export const FALLBACK_PALETTE: HqPalette = (() => {
  const tokens = TOKENS.colors as Record<string, { light?: string }>;
  const value = (key: string) => (LIGHT_THEME.colors as Record<string, string>)[key] ?? tokens[key]?.light ?? "";
  const foreground = value("foreground");
  const entries = (Object.keys(PALETTE_TOKENS) as PaletteKey[]).map((key) => {
    const color = value(PALETTE_TOKENS[key].slice(2));
    return [key, /^#[0-9a-f]{6}$/i.test(color) ? color : foreground];
  });
  return Object.fromEntries(entries) as HqPalette;
})();

function hex(value: number): string {
  return Math.round(Math.min(255, Math.max(0, value)))
    .toString(16)
    .padStart(2, "0");
}

function parseHex(color: string): [number, number, number] {
  const value = color.replace("#", "");
  const full = value.length === 3 ? value.replace(/./g, (c) => c + c) : value.slice(0, 6);
  const number = Number.parseInt(full, 16);
  return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
}

/** `a` blended toward `b` by `t` (0 = a, 1 = b). */
export function mix(a: string, b: string, t: number): string {
  const [ar, ag, ab] = parseHex(a);
  const [br, bg, bb] = parseHex(b);
  return `#${hex(ar + (br - ar) * t)}${hex(ag + (bg - ag) * t)}${hex(ab + (bb - ab) * t)}`;
}

/** Relative luminance, 0 (black) to 1 (white). */
export function luminance(color: string): number {
  const [r, g, b] = parseHex(color).map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The architecture's colours, each derived from the theme's tokens. */
export function sceneColors(palette: HqPalette) {
  const dark = luminance(palette.background) < 0.2;
  return {
    dark,
    background: palette.background,
    floor: mix(palette.surfaceAlt, palette.borderStrong, dark ? 0.24 : 0.08),
    slabEdge: mix(palette.border, palette.borderStrong, 0.5),
    wall: mix(palette.navyRaised, palette.borderStrong, dark ? 0.12 : 0.22),
    wood: mix(palette.glow, palette.muted, 0.38),
    woodLight: mix(palette.glow, palette.surface, 0.25),
    steel: mix(palette.borderStrong, palette.navy, 0.3),
    glass: mix(palette.surfaceElevated, palette.info, 0.06),
    fabric: mix(palette.muted, palette.surface, dark ? 0.05 : 0.35),
    fabricDark: mix(palette.muted, palette.navy, 0.45),
    leaf: mix(palette.success, palette.navy, 0.5),
    leafLight: mix(palette.success, palette.navy, 0.3),
    planter: mix(palette.navyRaised, palette.borderStrong, 0.35),
    deskTop: mix(palette.surface, palette.glow, 0.3),
    screenOff: palette.navyRaised,
    screenFrame: palette.navy,
    board: palette.surfaceElevated,
    light: palette.glow,
    accent: palette.accent,
    info: palette.info,
    success: palette.success,
    warning: palette.warning,
    danger: palette.danger,
    muted: palette.muted,
    foreground: palette.foreground,
    surface: palette.surface,
    border: palette.border,
  };
}

export type SceneColors = ReturnType<typeof sceneColors>;

/** The CSS colour `value` (any syntax the browser knows: hex, rgb, oklch…) as `#rrggbb`, read back from a 1-px canvas. */
function resolveColor(context: CanvasRenderingContext2D, value: string, fallback: string): string {
  if (!value) return fallback;
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = fallback;
  context.fillStyle = value;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** The theme's tokens as the page applies them now. */
export function readPalette(root: HTMLElement = document.documentElement): HqPalette {
  const style = getComputedStyle(root);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return FALLBACK_PALETTE;
  const entries = (Object.keys(PALETTE_TOKENS) as PaletteKey[]).map((key) => [key, resolveColor(context, style.getPropertyValue(PALETTE_TOKENS[key]).trim(), FALLBACK_PALETTE[key])]);
  return Object.fromEntries(entries) as HqPalette;
}

/** The palette, read again each time the theme changes (`useTheme` rewrites <html>'s style and data-theme; the device can switch scheme). */
export function useHqPalette(): HqPalette {
  const [palette, setPalette] = useState<HqPalette>(FALLBACK_PALETTE);
  useEffect(() => {
    let frame = 0;
    const refresh = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() =>
        setPalette((current) => {
          const next = readPalette();
          return JSON.stringify(next) === JSON.stringify(current) ? current : next;
        }),
      );
    };
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-theme"] });
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    media?.addEventListener?.("change", refresh);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      media?.removeEventListener?.("change", refresh);
    };
  }, []);
  return palette;
}

/** The colour of each state, from the status tokens: working is success green, blocked danger, a celebration warning gold. */
export function stateColor(colors: SceneColors, state: "working" | "idle" | "moving" | "collaborating" | "blocked" | "success"): string {
  switch (state) {
    case "working":
      return colors.success;
    case "idle":
      return colors.muted;
    case "moving":
      return colors.info;
    case "collaborating":
      return colors.accent;
    case "blocked":
      return colors.danger;
    case "success":
      return colors.warning;
  }
}

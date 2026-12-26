import { sanitizeAttachmentName } from "./attachments";
import type { ExplorationMockup } from "./types";

/**
 * Mockups the Explorer draws during an exploration: a screen as one
 * self-contained HTML page (markup and CSS), when the human asks what
 * something would look like. Kairen never renders that HTML in its own
 * pages: each mockup is served on its own URL under a sandboxing
 * Content-Security-Policy and shown in a sandboxed frame, so nothing in it
 * runs, reaches the network, or sees Kairen's origin, cookies or storage.
 */

/** Mockups one answer may carry; the Explorer draws one per answer, the human asks for the next. */
export const MAX_MESSAGE_MOCKUPS = 3;
/** Characters of HTML one mockup may hold: a full screen with its styles fits well within it. */
export const MOCKUP_HTML_CHARS = 80_000;
export const MOCKUP_TITLE_CHARS = 80;
/** The viewport a mockup is drawn for, in CSS pixels: from a phone to a wide desktop. */
export const MOCKUP_MIN_WIDTH = 320;
export const MOCKUP_MAX_WIDTH = 1920;
export const MOCKUP_MIN_HEIGHT = 240;
export const MOCKUP_MAX_HEIGHT = 6000;
export const MOCKUP_DEFAULT_WIDTH = 1280;
export const MOCKUP_DEFAULT_HEIGHT = 800;

/** Mockups a mission may carry over from its exploration, as the human ticks them. */
export const MAX_MISSION_MOCKUPS = 5;

/** The type a mission records for a mockup it carries: its HTML source (a `MissionAttachment`). */
export const MOCKUP_CONTENT_TYPE = "text/html";

/** A mockup as an agent returns it, before Kairen gives it an id. */
export type MockupDraft = Omit<ExplorationMockup, "id">;

/**
 * The headers a mockup is served with. `sandbox` gives the document an
 * opaque origin and forbids scripts, forms, popups and navigation; the
 * source lists let it load only its own inline styles and Google Fonts,
 * never a script, an image or a request elsewhere. `frame-ancestors`
 * keeps it inside Kairen's own pages.
 */
export const MOCKUP_RESPONSE_HEADERS: Readonly<Record<string, string>> = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": [
    "sandbox",
    "default-src 'none'",
    "style-src 'unsafe-inline' https://fonts.googleapis.com",
    "font-src https://fonts.gstatic.com data:",
    "img-src data:",
    "frame-ancestors 'self'",
  ].join("; "),
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "private, no-store",
};

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}

/** Bounds a mockup an agent returned; an empty page is dropped (undefined). */
export function normalizeMockup(draft: Partial<MockupDraft>): MockupDraft | undefined {
  const html = typeof draft.html === "string" ? draft.html.trim().slice(0, MOCKUP_HTML_CHARS) : "";
  if (!html) return undefined;
  const title = typeof draft.title === "string" ? draft.title.replace(/\s+/g, " ").trim().slice(0, MOCKUP_TITLE_CHARS) : "";
  return {
    title: title || "Mockup",
    html,
    width: clamp(draft.width, MOCKUP_MIN_WIDTH, MOCKUP_MAX_WIDTH, MOCKUP_DEFAULT_WIDTH),
    height: clamp(draft.height, MOCKUP_MIN_HEIGHT, MOCKUP_MAX_HEIGHT, MOCKUP_DEFAULT_HEIGHT),
  };
}

/** The mockups an answer keeps: bounded, each with its id. */
export function normalizeMockups(drafts: readonly Partial<MockupDraft>[] | undefined, newId: () => string): ExplorationMockup[] {
  return (drafts ?? [])
    .map((draft) => normalizeMockup(draft))
    .filter((mockup): mockup is MockupDraft => Boolean(mockup))
    .slice(0, MAX_MESSAGE_MOCKUPS)
    .map((mockup) => ({ id: newId(), ...mockup }));
}

/** Where a mockup is served, framed by the exploration's page and openable on its own. */
export function mockupHref(slug: string, explorationNumber: number, mockupId: string): string {
  return `/projects/${encodeURIComponent(slug)}/explore/${explorationNumber}/mockups/${encodeURIComponent(mockupId)}`;
}

/** The file name a mission carries a mockup under: its title, as an HTML page. */
export function mockupFileName(mockup: Pick<ExplorationMockup, "title">): string {
  return `${sanitizeAttachmentName(mockup.title).slice(0, 110)}.html`;
}

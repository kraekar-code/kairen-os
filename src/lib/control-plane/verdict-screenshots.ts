import type { Mission, QaScreenshot } from "./domain/types";

/**
 * The screenshots QA takes while it uses the application on Kairen's runner
 * (`ProjectSettings.qaOpensApp`, `remote-verdict.ts`): the runner posts each
 * one to `/api/runner/verdict/screenshots` before the verdict, with the
 * dispatch's token. They come from a machine where the pull request's own code
 * ran, so the bytes are checked here: a real PNG or JPEG, small, and few.
 */

/** Per verdict; the runner keeps no more (MAX_SCREENSHOTS in scripts/runner/lib.sh). */
export const MAX_SCREENSHOTS = 6;
/** Of one screenshot (MAX_SCREENSHOT_BYTES in scripts/runner/lib.sh). */
export const MAX_SCREENSHOT_BYTES = 2_000_000;
/** Of one mission, over all its rounds: past it, a round's screenshots are not kept. */
export const MAX_MISSION_SCREENSHOTS = 60;

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.(png|jpg|jpeg)$/;

/** The image's type, read from its first bytes and never from what the sender says; undefined when it is neither. */
export function screenshotType(bytes: Uint8Array): "image/png" | "image/jpeg" | undefined {
  const starts = (signature: readonly number[]) => signature.every((byte, index) => bytes[index] === byte);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (starts([0xff, 0xd8, 0xff])) return "image/jpeg";
  return undefined;
}

export function validScreenshotName(name: string): boolean {
  return NAME.test(name);
}

/** What a screenshot shows, from the name QA gave its file: `02-empty-cart.jpeg` is "Empty cart". */
export function screenshotCaption(name: string): string {
  const words = name
    .replace(/\.[^.]+$/, "")
    .replace(/^\d+[-_. ]*/, "")
    .replace(/[-_.]+/g, " ")
    .trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "Screenshot";
}

/** The screenshots of the mission's current QA verdict, in the order QA took them. */
export function verdictScreenshots(mission: Pick<Mission, "qa" | "qaScreenshots">): QaScreenshot[] {
  const dispatchId = mission.qa?.live?.dispatchId;
  if (!dispatchId) return [];
  return (mission.qaScreenshots ?? []).filter((shot) => shot.dispatchId === dispatchId).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
}

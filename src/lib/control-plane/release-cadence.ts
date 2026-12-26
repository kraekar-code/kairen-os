import type { Mission, PatchReleaseCadence } from "./domain/types";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface PatchWindow {
  /** A patch release may go out in this pass. */
  due: boolean;
  /** When the window opens: `since` itself for "every-merge". */
  next: Date;
}

/**
 * The patch window `cadence` opens after `since` (the last release, or the
 * first merge still waiting for one, whichever is later), all in UTC:
 * "every-merge" at once, "daily" at the next 00:00, "weekly" at the next
 * Monday 00:00. A window falling exactly on `since` is the next one, so a
 * release made at 00:00 does not open the window again.
 */
export function patchWindow(now: Date, since: Date, cadence: PatchReleaseCadence): PatchWindow {
  const next = nextWindow(since, cadence);
  return { due: now.getTime() >= next.getTime(), next };
}

/**
 * The project's cadence anchor for the patches waiting in the next release:
 * the last release, or the first time a mission it ships was merged when
 * that is later. A mission's first merge never moves, so later merges in the
 * same batch (in this pass or a later one) do not push the window back.
 * Undefined when nothing was released or merged yet.
 */
export function patchWindowSince(releasedAts: readonly string[], shipped: readonly Pick<Mission, "history">[]): string | undefined {
  const merges = shipped.map(firstMergedAt).filter((at): at is string => Boolean(at));
  const earliestMerge = merges.sort()[0];
  const lastRelease = [...releasedAts].sort().at(-1);
  if (!earliestMerge) return lastRelease;
  return lastRelease && lastRelease > earliestMerge ? lastRelease : earliestMerge;
}

/**
 * When the next patch release goes out on a "daily" or "weekly" cadence: the
 * window counted from `since`, or the next pass (`now`) when that window is
 * already due; with nothing waiting (`since` undefined), the next window
 * after `now`. Undefined on "every-merge".
 */
export function nextPatchRelease(now: Date, since: string | undefined, cadence: PatchReleaseCadence): Date | undefined {
  if (cadence === "every-merge") return undefined;
  if (!since) return nextWindow(now, cadence);
  const window = patchWindow(now, new Date(since), cadence);
  return window.due ? now : window.next;
}

/** The Releases page's indicator, `Next patch release: 2026-10-12 00:00 UTC`; undefined on "every-merge". */
export function nextPatchReleaseLabel(now: Date, since: string | undefined, cadence: PatchReleaseCadence): string | undefined {
  const next = nextPatchRelease(now, since, cadence);
  return next ? `Next patch release: ${next.toISOString().slice(0, 16).replace("T", " ")} UTC` : undefined;
}

function firstMergedAt(mission: Pick<Mission, "history">): string | undefined {
  return mission.history.find((change) => change.to === "merged")?.at;
}

function nextWindow(since: Date, cadence: PatchReleaseCadence): Date {
  if (cadence === "every-merge") return since;
  const midnight = Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate());
  if (cadence === "daily") return new Date(midnight + DAY_MS);
  // getUTCDay: 0 is Sunday, 1 Monday. A Monday counts as a full week ahead.
  const daysToMonday = ((8 - new Date(midnight).getUTCDay()) % 7) || 7;
  return new Date(midnight + daysToMonday * DAY_MS);
}

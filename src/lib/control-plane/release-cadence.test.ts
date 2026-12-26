import assert from "node:assert/strict";
import test from "node:test";
import type { Mission } from "./domain/types";
import { nextPatchReleaseLabel, patchWindow, patchWindowSince } from "./release-cadence";

const utc = (iso: string) => new Date(iso);

test("every merge: the window is due at once and opens at the reference time", () => {
  const since = utc("2026-10-07T15:30:00.000Z");
  assert.deepEqual(patchWindow(since, since, "every-merge"), { due: true, next: since });
});

test("daily: the window opens at the next 00:00 UTC, not before", () => {
  const since = utc("2026-10-07T00:00:01.000Z");
  const next = utc("2026-10-08T00:00:00.000Z");
  assert.deepEqual(patchWindow(utc("2026-10-07T23:59:59.999Z"), since, "daily"), { due: false, next });
  assert.deepEqual(patchWindow(next, since, "daily"), { due: true, next });
  assert.equal(patchWindow(utc("2026-10-09T08:00:00.000Z"), since, "daily").due, true);
});

test("daily: a release made exactly at 00:00 UTC waits for the following midnight", () => {
  const since = utc("2026-10-08T00:00:00.000Z");
  assert.deepEqual(patchWindow(since, since, "daily"), { due: false, next: utc("2026-10-09T00:00:00.000Z") });
});

test("daily: the window crosses month and year boundaries", () => {
  assert.equal(patchWindow(utc("2026-12-31T12:00:00.000Z"), utc("2026-12-31T10:00:00.000Z"), "daily").next.toISOString(), "2027-01-01T00:00:00.000Z");
});

test("weekly: the window opens on the next Monday 00:00 UTC, from any day of the week", () => {
  // 2026-10-05 is a Monday.
  const monday = "2026-10-12T00:00:00.000Z";
  for (const since of ["2026-10-05T00:00:00.000Z", "2026-10-05T09:00:00.000Z", "2026-10-07T12:00:00.000Z", "2026-10-10T23:59:59.000Z", "2026-10-11T23:59:59.999Z"]) {
    assert.equal(patchWindow(utc(since), utc(since), "weekly").next.toISOString(), monday, since);
  }
});

test("weekly: due on or after Monday 00:00 UTC, not on the Sunday before", () => {
  const since = utc("2026-10-07T12:00:00.000Z");
  assert.equal(patchWindow(utc("2026-10-11T23:59:59.999Z"), since, "weekly").due, false);
  assert.equal(patchWindow(utc("2026-10-12T00:00:00.000Z"), since, "weekly").due, true);
  assert.equal(patchWindow(utc("2026-10-14T06:00:00.000Z"), since, "weekly").due, true);
});

const merged = (...ats: string[]): Pick<Mission, "history"> => ({ history: ats.map((at) => ({ from: "in_progress", to: "merged", at, reason: "merged" })) });

test("the cadence anchor is the first merge waiting, and later merges never move it", () => {
  const first = merged("2026-10-07T09:00:00.000Z");
  const later = merged("2026-10-07T22:00:00.000Z");
  // A mission merged again (after a revert) keeps its first merge as the anchor.
  const remerged = merged("2026-10-07T10:00:00.000Z", "2026-10-08T03:00:00.000Z");
  assert.equal(patchWindowSince(["2026-10-01T00:00:00.000Z"], [later, first, remerged]), "2026-10-07T09:00:00.000Z");
  // A merge on 2026-10-07 is still published at the first pass after 2026-10-08 00:00, whatever merged since.
  assert.equal(patchWindow(utc("2026-10-08T00:05:00.000Z"), utc(patchWindowSince([], [first, later, remerged])!), "daily").due, true);
  // The last release counts when it is later than the first merge, and alone when nothing waits.
  assert.equal(patchWindowSince(["2026-10-07T12:00:00.000Z", "2026-10-02T00:00:00.000Z"], [first]), "2026-10-07T12:00:00.000Z");
  assert.equal(patchWindowSince(["2026-10-02T00:00:00.000Z"], []), "2026-10-02T00:00:00.000Z");
  assert.equal(patchWindowSince([], []), undefined);
});

test("the Releases page's indicator: shown for 'daily' and 'weekly', absent for 'every merge'", () => {
  const now = utc("2026-10-07T15:00:00.000Z");
  assert.equal(nextPatchReleaseLabel(now, "2026-10-07T09:00:00.000Z", "daily"), "Next patch release: 2026-10-08 00:00 UTC");
  assert.equal(nextPatchReleaseLabel(now, "2026-10-07T09:00:00.000Z", "weekly"), "Next patch release: 2026-10-12 00:00 UTC");
  assert.equal(nextPatchReleaseLabel(now, undefined, "daily"), "Next patch release: 2026-10-08 00:00 UTC");
  // Already due: it goes out at the next pass.
  assert.equal(nextPatchReleaseLabel(now, "2026-10-05T09:00:00.000Z", "daily"), "Next patch release: 2026-10-07 15:00 UTC");
  assert.equal(nextPatchReleaseLabel(now, "2026-10-07T09:00:00.000Z", "every-merge"), undefined);
  assert.equal(nextPatchReleaseLabel(now, undefined, "every-merge"), undefined);
});

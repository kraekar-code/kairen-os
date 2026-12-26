import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { NextReleaseEmpty, NextReleaseError, NextReleasePanel, NextReleaseSkeleton, releaseStep, type NextReleasePanelProps } from "./next-release";

const noop = async () => ({ ok: true, message: "" });

function panel(overrides: Partial<NextReleasePanelProps> = {}) {
  const props: NextReleasePanelProps = {
    slug: "storefront",
    version: "1.17.0",
    status: "planned",
    missions: [{ id: "m1", number: 12, title: "Style templates", status: "merged", integrated: true }],
    commits: [],
    blockers: [],
    readiness: { ready: 1, total: 1 },
    canPublish: true,
    publishVersion: "1.17.0",
    publishConfirm: "Publish v1.17.0? Kairen tags it and publishes the GitHub release.",
    majorVersion: "2.0.0",
    majorConfirm: "Publish v2.0.0 now, as a major release?",
    majorDisabled: false,
    actions: { prepare: noop, generateNotes: noop, publish: noop, publishMajor: noop },
    ...overrides,
  };
  return renderToStaticMarkup(<NextReleasePanel {...props} />);
}

/** The primary button: the first submit button outside the ⋯ menu. */
const primaryLabel = (html: string) => html.split('role="menu"')[0].match(/<button type="submit"[^>]*>([^<]+)<\/button>/)?.[1];
const menu = (html: string) => html.slice(html.indexOf('role="menu"'));
const stepStates = (html: string) => [...html.matchAll(/data-step="(\w+)" data-state="(\w+)"/g)].map((match) => `${match[1]}:${match[2]}`);

test("releaseStep maps the real release state onto the four steps", () => {
  assert.equal(releaseStep({ status: "planned", canPublish: false, notesNeeded: true, hasNotes: false }), "prepare");
  assert.equal(releaseStep({ status: "planned", canPublish: true, notesNeeded: true, hasNotes: false }), "notes");
  assert.equal(releaseStep({ status: "planned", canPublish: true, notesNeeded: true, hasNotes: true }), "review");
  assert.equal(releaseStep({ status: "ready", canPublish: true, notesNeeded: true, hasNotes: true }), "publish");
  // A patch of commits alone has no missions to write notes from.
  assert.equal(releaseStep({ status: "planned", canPublish: true, notesNeeded: false, hasNotes: false }), "review");
});

test("the panel shows the version, status, summary, tracker, included missions and target date", () => {
  const html = panel({ summary: "New editing tools.", targetDate: "2026-10-19 00:00 UTC", notes: "## New\n- Style templates" });
  assert.match(html, /<p class="[^"]*font-mono[^"]*tabular-nums[^"]*">v1\.17\.0<\/p>/);
  assert.ok(html.includes(">Planned</span>"));
  assert.match(html, /<p class="mt-1 text-sm text-foreground">New editing tools\.<\/p>/);
  assert.deepEqual(stepStates(html), ["prepare:done", "notes:done", "review:current", "publish:upcoming"]);
  assert.ok(html.includes('aria-current="step"'));
  assert.ok(html.includes("Target date"));
  assert.ok(html.includes("2026-10-19 00:00 UTC"));
  assert.ok(html.includes('href="/projects/storefront/missions/12"'));
  assert.ok(html.includes(">#12</span>"));
  assert.ok(html.includes("1 mission"));
});

test("without a summary, a target date or missions, none of their lines render", () => {
  const html = panel({ missions: [], canPublish: false, readiness: undefined });
  assert.ok(!html.includes("text-sm text-foreground\">"), "no empty summary line");
  assert.ok(!html.includes("Target date"));
  assert.ok(!html.includes("Included missions"));
  assert.ok(!html.includes("Included commits"));
});

test("the commits of a patch show their short SHA in mono", () => {
  const html = panel({ missions: [], readiness: { ready: 0, total: 0 }, commits: [{ sha: "abcdef1234567", message: "Toggle export flag", url: "https://github.com/o/r/commit/abcdef1" }], branches: { defaultBranch: "main", productionBranch: "production" }, publishVersion: "1.16.1" });
  assert.match(html, /<code class="[^"]*font-mono text-xs text-muted-foreground[^"]*">abcdef1<\/code>/);
  assert.ok(html.includes("1 commit"));
  assert.equal(primaryLabel(html), "Publish");
});

test("the primary action is Generate Notes when notes are missing, and Publish once the release is ready", () => {
  const missing = panel();
  assert.equal(primaryLabel(missing), "Generate Notes");
  assert.equal((missing.match(/<button type="submit"[^>]*>Generate Notes</g) ?? []).length, 1, "a single primary action");

  const ready = panel({ status: "ready", notes: "## New\n- Style templates" });
  assert.equal(primaryLabel(ready), "Publish");
  assert.ok(ready.includes(">Ready to publish</span>"));
  assert.deepEqual(stepStates(ready), ["prepare:done", "notes:done", "review:done", "publish:current"]);

  const blocked = panel({ canPublish: false, blockers: ["Mission #13 is in review"], readiness: { ready: 0, total: 1 } });
  assert.equal(primaryLabel(blocked), "Prepare release");
  assert.ok(blocked.includes(">Waiting on missions</span>"));
  assert.ok(blocked.includes("Mission #13 is in review"));
});

test("the primary action is a primary button, full width and 44px high below sm", () => {
  const html = panel();
  const button = html.split('role="menu"')[0].match(/<button type="submit"[^>]*class="([^"]*)"/)?.[1] ?? "";
  assert.ok(button.includes("bg-accent"), "buttonClass('primary')");
  assert.ok(button.includes("w-full") && button.includes("max-sm:min-h-11") && button.includes("sm:w-auto"));
});

test("Publish major version and the other actions sit in a ⋯ menu, with their confirmations", () => {
  const html = panel();
  assert.match(html, /<button type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="[^"]+" aria-label="More release actions"/);
  const items = menu(html);
  assert.match(items, /^role="menu"[^>]*hidden=""/, "closed until the trigger opens it");
  assert.match(items, /role="menuitem"[^>]*>Publish major version v2\.0\.0</);
  assert.match(items, /role="menuitem"[^>]*>Prepare release</);
  assert.match(items, /role="menuitem"[^>]*>Publish the release</);
  assert.ok(!items.includes(">Generate release notes<"), "the primary action is not repeated in the menu");

  const ready = menu(panel({ status: "ready", notes: "notes" }));
  assert.match(ready, /role="menuitem"[^>]*>Regenerate release notes</);
  assert.ok(!ready.includes(">Publish the release<"), "Publish is the primary action");
});

test("the major release is disabled while included missions are in flight", () => {
  const html = menu(panel({ majorDisabled: true, canPublish: false, blockers: ["Mission #13 is in review"] }));
  assert.match(html, /role="menuitem" disabled=""[^>]*>Publish major version v2\.0\.0</);
  assert.match(html, /role="menuitem" disabled=""[^>]*>Publish the release</);
});

test("loading shows a skeleton shaped like the panel, with motion only when allowed", () => {
  const html = renderToStaticMarkup(<NextReleaseSkeleton />);
  assert.ok(html.includes('aria-busy="true"'));
  assert.ok(html.includes("motion-safe:animate-pulse"));
  assert.ok(!html.includes("data-step"), "no real tracker while loading");
  assert.ok(!html.includes("<button"));
});

test("with no upcoming release, an empty state and no tracker", () => {
  const html = renderToStaticMarkup(<NextReleaseEmpty prepare={noop} />);
  assert.ok(html.includes("No upcoming release yet"));
  assert.ok(!html.includes("data-step"));
  assert.ok(!html.includes("aria-haspopup"));
});

test("an error shows a danger banner and nothing else", () => {
  const html = renderToStaticMarkup(<NextReleaseError message="GitHub did not answer." />);
  assert.match(html, /<p role="alert" class="[^"]*bg-danger-soft[^"]*text-danger-strong[^"]*">Couldn&#x27;t load the next release: GitHub did not answer\.<\/p>/);
  assert.ok(!html.includes("data-step"));
  assert.ok(!html.includes("<button"));
});

test("below sm the panel is one column: header, tracker and meta stack, nothing forces a width", () => {
  const html = panel({ summary: "s", targetDate: "2026-10-19 00:00 UTC" });
  assert.match(html, /class="flex flex-col gap-3 px-5 py-4 sm:flex-row/);
  assert.match(html, /<ol aria-label="Release progress" class="flex flex-col gap-2 sm:flex-row/);
  assert.match(html, /class="flex flex-col gap-1 border-t[^"]*sm:flex-row/);
  assert.match(html, /role="menu"[^>]*max-w-\[calc\(100vw-2rem\)\]/);
  assert.doesNotMatch(html, /\bmin-w-\[|\bw-\[\d|\bw-(9[6-9]|\d{3})\b/, "no fixed width wider than a phone");
});

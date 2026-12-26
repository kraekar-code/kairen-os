import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ReleaseHistorySkeleton, ReleaseHistoryTable } from "./release-history";
import { filterReleases, paginate, RELEASES_PER_PAGE, releaseTitle, sortReleasesNewestFirst, type ReleaseHistoryRow } from "./release-history-model";

const NOW = Date.parse("2026-10-14T12:00:00Z");

/** Release n: version 1.n.0, released n days after Sep 1, 2026 (so a higher n is newer). */
function row(n: number, overrides: Partial<ReleaseHistoryRow> = {}): ReleaseHistoryRow {
  return {
    id: `release-${n}`,
    version: `1.${n}.0`,
    title: `Release number ${n}`,
    releasedAt: new Date(Date.parse("2026-09-01T10:00:00Z") + n * 86_400_000).toISOString(),
    missions: [{ number: 100 + n, title: `Mission for ${n}` }],
    ...overrides,
  };
}

const many = Array.from({ length: 23 }, (_, index) => row(index + 1));

function render(props: Partial<Parameters<typeof ReleaseHistoryTable>[0]> = {}): string {
  return renderToStaticMarkup(
    <ReleaseHistoryTable slug="storefront" releases={many} now={NOW} emptyTitle="Nothing released yet" query="" page={1} onQuery={() => undefined} onPage={() => undefined} onToggle={() => undefined} {...props} />,
  );
}

function tableRows(html: string): string[] {
  const table = html.slice(html.indexOf("<tbody"), html.indexOf("</tbody>"));
  return [...table.matchAll(/font-mono font-semibold tabular-nums">v([\d.]+)</g)].map((match) => match[1]);
}

test("releases sort newest first by release date, undated last", () => {
  const sorted = sortReleasesNewestFirst([row(2), row(5, { releasedAt: undefined }), row(9), row(1)]);
  assert.deepEqual(sorted.map((r) => r.version), ["1.9.0", "1.2.0", "1.1.0", "1.5.0"]);
});

test("pagination cuts 10 per page, clamps the page and counts at least one page", () => {
  assert.equal(RELEASES_PER_PAGE, 10);
  const first = paginate(many, 1);
  assert.equal(first.rows.length, 10);
  assert.equal(first.pages, 3);
  assert.deepEqual(paginate(many, 3).rows.length, 3);
  assert.equal(paginate(many, 9).page, 3);
  assert.equal(paginate(many, 0).page, 1);
  assert.deepEqual(paginate([], 1), { rows: [], page: 1, pages: 1 });
});

test("search matches the version (with or without a v) or the title, ignoring case and accents", () => {
  const rows = [row(1), row(12, { title: "Éditeur vidéo" }), row(3, { title: "Billing" })];
  assert.deepEqual(filterReleases(rows, "1.12").map((r) => r.id), ["release-12"]);
  assert.deepEqual(filterReleases(rows, "v1.3").map((r) => r.id), ["release-3"]);
  assert.deepEqual(filterReleases(rows, "editeur VIDEO").map((r) => r.id), ["release-12"]);
  assert.deepEqual(filterReleases(rows, "bill").map((r) => r.id), ["release-3"]);
  assert.equal(filterReleases(rows, "  ").length, 3);
});

test("a release's title is its plan summary, else the first line of its notes", () => {
  assert.equal(releaseTitle("Faster exports", "# Notes"), "Faster exports");
  assert.equal(releaseTitle(undefined, "\n## New editor\n- thing"), "New editor");
  assert.equal(releaseTitle("", undefined), "");
});

test("the table shows the 10 newest releases on page 1, with Page 1 of 3 and Previous disabled", () => {
  const html = render();
  assert.ok(html.includes("<table"), html);
  assert.deepEqual(tableRows(html), ["1.23.0", "1.22.0", "1.21.0", "1.20.0", "1.19.0", "1.18.0", "1.17.0", "1.16.0", "1.15.0", "1.14.0"]);
  assert.ok(html.includes("Page 1 of 3"));
  assert.match(html, /aria-label="Previous page" disabled=""/);
  assert.doesNotMatch(html, /aria-label="Next page" disabled=""/);
  for (const column of ["Version", "Title", "Status", "Released", "Missions"]) assert.ok(html.includes(`>${column}</th>`), column);
});

test("the last page holds the oldest releases and disables Next", () => {
  const html = render({ page: 3 });
  assert.deepEqual(tableRows(html), ["1.3.0", "1.2.0", "1.1.0"]);
  assert.ok(html.includes("Page 3 of 3"));
  assert.match(html, /aria-label="Next page" disabled=""/);
});

test("a search filters the table and the filtered count drives the pages", () => {
  const html = render({ query: "1.1", page: 1 });
  assert.deepEqual(tableRows(html), ["1.19.0", "1.18.0", "1.17.0", "1.16.0", "1.15.0", "1.14.0", "1.13.0", "1.12.0", "1.11.0", "1.10.0"]);
  assert.ok(html.includes("Page 1 of 2"));
  assert.ok(html.includes("11 of 23 releases"));
  assert.ok(html.includes('type="search"') && html.includes("Search releases"));
  const none = render({ query: "zzz" });
  assert.ok(none.includes("No release matches"));
  assert.ok(!none.includes("<table"));
});

test("a collapsed row hides its details; expanding it shows its linked missions and its notes", () => {
  const collapsed = render();
  assert.ok(!collapsed.includes("data-release-details"));
  assert.match(collapsed, /aria-expanded="false" aria-controls="[^"]+"/);
  const releases = [row(1, { notes: "## Billing\n- Pay by card\n## Fixes\n- Crash fixed", githubUrl: "https://github.com/acme/storefront/releases/v1.1.0" })];
  const html = render({ releases, expanded: "release-1" });
  assert.match(html, /aria-expanded="true"/);
  assert.ok(html.includes('href="/projects/storefront/missions/101"') && html.includes("Mission #101 — Mission for 1"));
  assert.ok(html.indexOf("Billing") < html.indexOf("Pay by card") && html.indexOf("Pay by card") < html.indexOf("Crash fixed"));
  assert.ok(html.includes("Open the GitHub release"));
});

test("without releases the history shows its empty state and no table or pagination", () => {
  const html = render({ releases: [] });
  assert.ok(html.includes("Nothing released yet"));
  assert.ok(!html.includes("<table") && !html.includes("Next page") && !html.includes('type="search"'));
});

test("when release data fails to load the history shows an alert instead of the table", () => {
  const html = render({ error: "the database is unreachable." });
  assert.match(html, /role="alert"[^>]*>The release history could not be loaded: the database is unreachable\. Reload the page to try again\./);
  assert.ok(!html.includes("<table") && !html.includes("data-release-history") && !html.includes("Next page"));
});

test("below 640px the rows reflow to single-column cards; the table only shows from sm:", () => {
  const html = render();
  assert.match(html, /<table class="hidden [^"]*sm:table"/);
  assert.match(html, /<ul class="[^"]*sm:hidden" data-release-history="cards"/);
  assert.match(html, /flex min-w-0 flex-col gap-1 rounded-xl border border-surface-border p-3/);
  assert.equal((html.match(/rounded-xl border border-surface-border p-3/g) ?? []).length, 10);
  assert.doesNotMatch(html, /overflow-x-auto|min-w-\[/);
});

test("the loading placeholder says the releases are loading", () => {
  assert.ok(renderToStaticMarkup(<ReleaseHistorySkeleton />).includes("Loading releases…"));
});

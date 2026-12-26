import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MergedBehindFlags, ReleaseFlagField } from "./release-flag-field";

test("the dark missions of the next release are listed under Merged behind <flag>, linked to their pages", () => {
  const html = renderToStaticMarkup(
    <MergedBehindFlags slug="kairen" groups={[{ flag: "new-export", deliverableName: "Export", missions: [{ id: "m1", number: 1, title: "Export as Markdown" }] }]} />,
  );
  assert.match(html, /Merged behind <code[^>]*>new-export<\/code>/);
  assert.ok(html.includes('href="/projects/kairen/missions/1"'));
  assert.ok(html.includes("Mission #1 — Export as Markdown"));
  assert.ok(html.includes("Export is not complete"));
});

test("Mission #246: the Merged behind copy shows no French text", () => {
  const html = renderToStaticMarkup(
    <MergedBehindFlags slug="kairen" groups={[{ flag: "new-export", deliverableName: "Export", missions: [{ id: "m1", number: 1, title: "Export as Markdown" }] }]} />,
  );
  assert.doesNotMatch(html.replace(/<[^>]+>/g, " "), /[àâçéèêëîïôûùœ]|\b(le|la|les|des|une|du|derrière|fusionnée?s?|livrable|drapeau|pas|terminé)\b/i);
});

test("without dark missions nothing is shown", () => {
  assert.equal(renderToStaticMarkup(<MergedBehindFlags slug="kairen" groups={[]} />), "");
});

const hidden = (html: string, name: string) => html.match(new RegExp(`<input type="hidden" name="${name}" value="([^"]*)"`))?.[1];

test("Accept and Dismiss send the proposal and the missions the page shows, as last rendered", () => {
  const action = async () => ({ ok: true, message: "" });
  const field = (props: { releaseFlag?: string; proposedReleaseFlag?: string; missionNumbers: number[]; updatedAt: string }) =>
    renderToStaticMarkup(<ReleaseFlagField action={action} deliverableName="Notes tags" {...props} />);

  // The page as loaded: Accept and Dismiss for the proposal, with the proposal and its missions.
  const loaded = field({ proposedReleaseFlag: "notes-tags", missionNumbers: [3, 4], updatedAt: "2026-10-04T15:00:00.000Z" });
  assert.equal(hidden(loaded, "proposedReleaseFlag"), "notes-tags");
  assert.equal(hidden(loaded, "missionNumbers"), "3,4");
  assert.equal(hidden(loaded, "updatedAt"), "2026-10-04T15:00:00.000Z");
  assert.ok(loaded.includes('aria-label="Accept release flag notes-tags for Notes tags"'));

  // Refreshed after a mission joined the deliverable: the next Accept carries the fresh state.
  const refreshed = field({ proposedReleaseFlag: "notes-tags", missionNumbers: [3, 4, 7], updatedAt: "2026-10-04T15:05:00.000Z" });
  assert.equal(hidden(refreshed, "missionNumbers"), "3,4,7");
  assert.equal(hidden(refreshed, "updatedAt"), "2026-10-04T15:05:00.000Z");

  // Accepted: the flag shows, and neither the proposal, its hidden fields nor its Accept and Dismiss remain.
  const accepted = field({ releaseFlag: "notes-tags", missionNumbers: [3, 4, 7], updatedAt: "2026-10-04T15:06:00.000Z" });
  assert.match(accepted, /data-release-flag="notes-tags"/);
  assert.equal(hidden(accepted, "proposedReleaseFlag"), undefined);
  assert.ok(!accepted.includes("Accept release flag") && !accepted.includes("Dismiss release flag"));
});

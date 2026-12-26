import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { at, makeMission } from "@/lib/control-plane/testing";
import type { Mission } from "@/lib/control-plane/domain/types";
import { PausedMissionPanel } from "./paused-mission";

/** Mission #453: a paused mission's description, editable, with the Product Owner's last review beside it. */

const noop = async () => ({});

function panel(pause: NonNullable<Mission["pause"]>, running = false): string {
  const mission = makeMission(7, { status: "testing", pause });
  return renderToStaticMarkup(<PausedMissionPanel mission={{ ...mission, pause }} saveAction={noop} resumeAction={noop} maxLength={4000} running={running} now={Date.parse(at(30))} />);
}

test("while paused, the description is an editable textarea with Save and Resume", () => {
  const html = panel({ since: at(0), by: "owner", description: "Export notes to Markdown." });
  assert.match(html, /<textarea[^>]*name="description"[^>]*>Export notes to Markdown\.<\/textarea>/);
  assert.match(html, />Save</);
  assert.match(html, />Resume</);
  assert.doesNotMatch(html, /acceptance|out of scope/i, "only the description is editable");
});

test("a rejection shows the Product Owner's reason next to the description", () => {
  const html = panel({ since: at(0), by: "owner", description: "PDF too.", review: { outcome: "rejected", reason: "PDF is out of scope.", at: at(10) } });
  assert.match(html, /Rejected by the Product Owner/);
  assert.match(html, /PDF is out of scope\./);
});

test("Resume is disabled while the Product Owner's question waits for an answer or a run is still going", () => {
  const asking = panel({ since: at(0), by: "owner", description: "x", decisionId: "d1", review: { outcome: "clarification", reason: "Which file name?", at: at(10) } });
  assert.match(asking, /Which file name\?/);
  assert.match(asking, /Needs your attention/);
  assert.match(asking, /<button type="submit" disabled=""[^>]*>Resume<\/button>/);
  assert.match(panel({ since: at(0), by: "owner", description: "x" }, true), /<button type="submit" disabled=""[^>]*>Resume<\/button>/);
});

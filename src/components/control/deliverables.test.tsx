import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Deliverable } from "@/lib/control-plane/domain/types";
import { at, makeMission } from "@/lib/control-plane/testing";
import { DeliverableList, deliverableGroups } from "./deliverables";

const deliverable = (id: string, name: string, missionNumbers: number[], summary = ""): Deliverable => ({ id, projectId: "project-1", name, summary, missionNumbers, source: "dependency", createdAt: at(0), updatedAt: at(0) });

const missions = [
  makeMission(1, { status: "merged" }),
  makeMission(2, { status: "in_progress" }),
  makeMission(3, { status: "ready_for_release" }),
  makeMission(4, { type: "bug", title: "Fix the crash" }),
  makeMission(5, { type: "chore", status: "released", title: "Old chore" }),
  makeMission(6, { type: "improvement", title: "Faster search" }),
];
const deliverables = [deliverable("d1", "Billing", [1, 2], "Pay by card."), deliverable("d2", "Search", [3, 6])];

test("each deliverable shows its name, summary and an n/m merged count from its missions' statuses", () => {
  const html = renderToStaticMarkup(<DeliverableList slug="kairen" deliverables={deliverables} missions={missions} />);
  assert.ok(html.includes("Billing") && html.includes("Pay by card."));
  assert.ok(html.includes("1/2 merged"), html);
  assert.ok(html.includes("1/2 merged") && html.split("merged").length >= 3);
  assert.ok(html.includes("Mission #1") && html.includes("Mission #2"));
});

test("unlinked bug, improvement and chore missions are listed under Fixes & improvements, outside any deliverable", () => {
  const { groups, fixes } = deliverableGroups(deliverables, missions);
  assert.deepEqual(groups.map((group) => [group.deliverable.name, group.merged, group.missions.length]), [["Billing", 1, 2], ["Search", 1, 2]]);
  assert.deepEqual(fixes.map((mission) => mission.number), [4]);
  const html = renderToStaticMarkup(<DeliverableList slug="kairen" deliverables={deliverables} missions={missions} />);
  const fixesAt = html.indexOf("Fixes &amp; improvements");
  assert.ok(fixesAt > 0);
  assert.ok(html.indexOf("Fix the crash") > fixesAt, "the loose bug is in the Fixes list");
  assert.ok(!html.includes("Old chore"), "released missions are never listed");
  assert.ok(html.indexOf("Faster search") < fixesAt, "a linked improvement stays in its deliverable");
});

test("without any loose fix the Fixes list is not shown", () => {
  const html = renderToStaticMarkup(<DeliverableList slug="kairen" deliverables={deliverables} missions={missions.filter((mission) => mission.number !== 4)} />);
  assert.ok(!html.includes("Fixes &amp; improvements"));
});

test("with the actions, each deliverable has a rename field and each mission a move control", () => {
  const action = async () => ({});
  const html = renderToStaticMarkup(<DeliverableList slug="kairen" deliverables={deliverables} missions={missions} renameAction={action} moveAction={action} />);
  assert.ok(html.includes('aria-label="Rename Billing"'));
  assert.ok(html.includes('aria-label="Move mission #1"'));
  assert.ok(html.includes("No deliverable"), "a deliverable's mission can leave every deliverable");
  assert.ok(html.includes('aria-label="Move mission #4"'));
});

test("each deliverable shows its release flag, with a labelled field to set it and a Remove button when one is set", () => {
  const action = async () => ({});
  const flagged = [{ ...deliverables[0], releaseFlag: "diagnose-flow" }, deliverables[1]];
  const html = renderToStaticMarkup(<DeliverableList slug="kairen" deliverables={flagged} missions={missions} releaseFlagAction={action} />);
  assert.ok(html.includes('data-release-flag="diagnose-flow"'), html);
  assert.ok(html.includes('aria-label="Release flag of Billing"') && html.includes('aria-label="Release flag of Search"'));
  assert.equal(html.split('value="remove"').length - 1, 1, "only the flagged deliverable can remove its flag");
  assert.ok(html.includes(">Release flag</label>"));
  // Without the action the flag is still shown.
  const readOnly = renderToStaticMarkup(<DeliverableList slug="kairen" deliverables={flagged} missions={missions} />);
  assert.ok(readOnly.includes("diagnose-flow") && !readOnly.includes('name="releaseFlag"'));
});

test("a release flag the Release Manager proposed shows with Accept and Dismiss, and not once a flag is set", () => {
  const action = async () => ({});
  const proposed = [{ ...deliverables[0], proposedReleaseFlag: "billing-flow" }, { ...deliverables[1], releaseFlag: "search-flow", proposedReleaseFlag: "stale-flow" }];
  const html = renderToStaticMarkup(<DeliverableList slug="kairen" deliverables={proposed} missions={missions} releaseFlagAction={action} />);
  assert.ok(html.includes('data-proposed-release-flag="billing-flow"'), html);
  assert.equal(html.split('value="accept"').length - 1, 1);
  assert.equal(html.split('value="dismiss"').length - 1, 1);
  assert.ok(html.includes(">Accept</button>") && html.includes(">Dismiss</button>"));
  assert.ok(html.includes('aria-label="Accept release flag billing-flow for Billing"'));
  assert.ok(!html.includes("stale-flow"));
});

test("Mission #246: the deliverable list and its flag proposal show no French text", () => {
  const action = async () => ({});
  const proposed = [{ ...deliverables[0], proposedReleaseFlag: "billing-flow" }, { ...deliverables[1], releaseFlag: "search-flow" }];
  const html = renderToStaticMarkup(<DeliverableList slug="kairen" deliverables={proposed} missions={missions} renameAction={action} moveAction={action} releaseFlagAction={action} />);
  const text = html.replace(/<[^>]+>/g, " ");
  const labels = [...html.matchAll(/(?:aria-label|placeholder|title)="([^"]*)"/g)].map((match) => match[1]).join(" ");
  assert.doesNotMatch(`${text} ${labels}`, /[àâçéèêëîïôûùœ]|\b(le|la|les|des|une|du|aucun|aucune|livrable|drapeau|fusionnée?s?|accepter|ignorer|renommer|déplacer)\b/i);
  assert.ok(html.includes("Fixes &amp; improvements") && html.includes(">Accept</button>") && html.includes(">Dismiss</button>"));
});

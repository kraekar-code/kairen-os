import assert from "node:assert/strict";
import test from "node:test";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ActionState } from "./action-state";
import type { ExplorationPlan } from "@/lib/control-plane/domain/types";
import { MvpPlanPanel } from "./mvp-plan";

const action = async (): Promise<ActionState> => ({});

const PLAN: ExplorationPlan = {
  summary: "Notes for students.",
  items: [
    { title: "Set up the app skeleton", request: "The skeleton.", acceptanceCriteria: ["The home page answers 200"], dependsOn: [] },
    { title: "Build the main screen", request: "The list.", acceptanceCriteria: [], dependsOn: [1] },
    { title: "Add creating a note", request: "The form.", acceptanceCriteria: [], dependsOn: [1, 2] },
  ],
  at: "2026-10-08T10:00:00.000Z",
};

function panel(props: Partial<ComponentProps<typeof MvpPlanPanel>> = {}): string {
  return renderToStaticMarkup(<MvpPlanPanel status="open" defaultMode="autopilot" missionsHref="/projects/demo/missions" draftAction={action} convertAction={action} {...props} />);
}

test("without a plan, the card offers to draft one, and waits while the Explorer owes an answer", () => {
  const html = panel();
  assert.match(html, /id="plan"/);
  assert.match(html, />Draft an MVP plan</);
  assert.doesNotMatch(html, /Create \d+ missions/);
  assert.match(panel({ awaiting: true }), /<button type="submit" disabled=""[^>]*>Draft an MVP plan/);
});

test("a drafted plan lists every mission with its order, editable, kept by default, and creates them all", () => {
  const html = panel({ plan: PLAN });
  assert.match(html, /name="planItems" value="3"/);
  for (const name of ["item-0-title", "item-1-request", "item-2-criteria", "item-2-after", "item-0-keep"]) assert.match(html, new RegExp(`name="${name}"`));
  assert.match(html, /value="1, 2"/, "the dependencies are editable by number");
  assert.match(html, /can start first/);
  assert.match(html, /after 1, 2/);
  assert.equal(html.match(/name="item-\d-keep" checked=""/g)?.length, 3);
  assert.match(html, />Create 3 missions</);
  assert.match(html, /Redraft the plan/);
});

test("a converted plan links each mission; a plan created in part offers to create the rest", () => {
  const created = { ...PLAN, items: PLAN.items.map((item, index) => ({ ...item, mission: { id: `m${index}`, number: 10 + index } })) };
  const converted = panel({ status: "converted", plan: created });
  assert.match(converted, /MVP plan · 3 missions created/);
  assert.match(converted, /href="\/projects\/demo\/missions\/12"/);
  assert.doesNotMatch(converted, /<form/);

  const partial = { ...PLAN, items: PLAN.items.map((item, index) => (index === 0 ? { ...item, mission: { id: "m0", number: 10 } } : item)) };
  const resumed = panel({ plan: partial });
  assert.match(resumed, />Create the 2 missions left</);
  assert.match(resumed, /href="\/projects\/demo\/missions\/10"/);
  assert.match(resumed, /not created/);
  assert.doesNotMatch(resumed, /name="item-0-title"/, "a plan partly built is no longer edited");

  assert.equal(panel({ status: "archived", plan: PLAN }), "");
  assert.equal(panel({ status: "converted" }), "", "an exploration converted into one mission shows no plan");
});

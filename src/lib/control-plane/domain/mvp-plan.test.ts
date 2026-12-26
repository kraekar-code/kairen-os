import assert from "node:assert/strict";
import test from "node:test";
import { agreedCriteria } from "../acceptance-criteria";
import { keepPlanItems, MAX_PLAN_ITEMS, normalizePlan, planItemRequest, PlanError, PLAN_REQUEST_CHARS, remainingPlanItems } from "./mvp-plan";

const item = (title: string, dependsOn: number[] = []) => ({ title, request: `Build ${title}.`, acceptanceCriteria: [`${title} shows`], dependsOn });

test("normalizePlan keeps dependencies on earlier items only, each once, and refuses plans out of bounds", () => {
  const plan = normalizePlan("  A notes app.  ", [item("Skeleton", [1, 2]), item("List", [1, 1, 3, 0, 1.5]), item("Create", [2, 1])]);
  assert.equal(plan.summary, "A notes app.");
  assert.deepEqual(
    plan.items.map((entry) => entry.dependsOn),
    [[], [1], [1, 2]],
    "a dependency on itself, a later, unknown or fractional position is dropped; the rest is sorted",
  );

  assert.throws(() => normalizePlan("", [item("Only")]), PlanError, "one mission is a draft, not a plan");
  assert.throws(() => normalizePlan("", Array.from({ length: MAX_PLAN_ITEMS + 1 }, (_, index) => item(`Part ${index}`))), PlanError);
  assert.throws(() => normalizePlan("", [item("One"), { ...item("Two"), title: "  " }]), /Mission 2 of the plan has no title/);
  assert.throws(() => normalizePlan("", [item("One"), { ...item("Two"), request: " \n" }]), /Mission 2 of the plan has no brief/);
  const long = normalizePlan("", [item("One"), { ...item("Two"), request: "x".repeat(PLAN_REQUEST_CHARS + 50), acceptanceCriteria: [" ", "Shown", ...Array.from({ length: 12 }, () => "More")] }]);
  assert.equal(long.items[1].request.length, PLAN_REQUEST_CHARS);
  assert.equal(long.items[1].acceptanceCriteria[0], "Shown", "blank criteria are dropped");
  assert.equal(long.items[1].acceptanceCriteria.length, 8);
});

test("keepPlanItems renumbers the kept items, and an item left out passes its own dependencies on", () => {
  const items = [item("Skeleton"), item("Auth", [1]), item("List", [2]), item("Create", [1, 3])];
  const kept = keepPlanItems(items, [true, false, true, true]);
  assert.deepEqual(
    kept.map((entry) => [entry.title, entry.dependsOn]),
    [
      ["Skeleton", []],
      ["List", [1]],
      ["Create", [1, 2]],
    ],
    "List waited on Auth, which waited on Skeleton: List now waits on Skeleton",
  );
  assert.deepEqual(keepPlanItems(items, [false, false, true, true]).map((entry) => entry.dependsOn), [[], [1]]);
  assert.equal(keepPlanItems(items, []).length, 4, "nothing unticked keeps everything");
});

test("each mission's request carries the plan, what comes before it, and that its siblings are no duplicates", () => {
  const plan = {
    summary: "A notes app for students.",
    items: [{ ...item("Skeleton"), mission: { id: "m1", number: 7 } }, item("List", [1]), item("Create", [1, 2])],
  };
  const request = planItemRequest({ number: 4 }, plan, 2);
  assert.match(request, /^Build Create\./);
  assert.match(request, /Acceptance criteria agreed in Exploration #4:\n- Create shows/);
  assert.match(request, /part 3 of 3 of the MVP plan agreed in Exploration #4/);
  assert.match(request, /The MVP: A notes app for students\./);
  assert.match(request, /builds on Mission #7 \(Skeleton\), part 2 \(List\), which come first/);
  assert.match(request, /not duplicates of this one[\s\S]*1\. Skeleton\n2\. List$/);
  assert.deepEqual(remainingPlanItems(plan), [1, 2]);
});

test("the Product Owner reads each plan mission's criteria as agreed in the exploration, and only those", () => {
  const plan = { summary: "Notes.", items: [item("Skeleton"), { ...item("List", [1]), acceptanceCriteria: ["The list shows the stored notes", "An empty list says so"] }] };
  assert.deepEqual(agreedCriteria(planItemRequest({ number: 4 }, plan, 1)), ["The list shows the stored notes", "An empty list says so"]);
  assert.deepEqual(agreedCriteria(planItemRequest({ number: 4 }, { ...plan, items: [item("Skeleton"), { ...item("List"), acceptanceCriteria: [] }] }, 1)), [], "the plan's own list is not taken for criteria");
});

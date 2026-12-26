import assert from "node:assert/strict";
import test from "node:test";
import { agreedCriteria, uncoveredAgreedCriteria, uncoveredAgreedCriteriaNote, vagueCriteria, vagueCriteriaNote } from "./acceptance-criteria";
import { explorationRequest } from "./explorations";

test("vagueCriteria flags criteria that name a quality instead of an observable result", () => {
  const vague = vagueCriteria([
    "The verification script works correctly and is robust.",
    "`npm run verify` exits non-zero when `npm run lint` reports an error.",
    "La page se charge rapidement et fonctionne bien.",
  ]);
  assert.deepEqual(
    vague.map((item) => [item.index, item.words]),
    [
      [0, ["works correctly", "robust"]],
      [2, ["fonctionne bien"]],
    ],
  );
});

test("vagueCriteria matches whole words only", () => {
  assert.deepEqual(
    vagueCriteria([
      "The cleanup job deletes rows older than 30 days",
      "rapidement",
    ]),
    [],
  );
});

test("vagueCriteriaNote quotes each vague criterion with its words", () => {
  const note = vagueCriteriaNote(vagueCriteria(["It works properly"]));
  assert.match(note, /Rewrite these acceptance criteria/);
  assert.match(note, /"It works properly" \(“properly”\)/);
});

test("agreedCriteria reads the criteria an exploration's request lists, in order, and nothing else", () => {
  const request = explorationRequest(
    { number: 3 },
    { title: "Board", request: "Rework the board.\n\n- A list in the request itself", acceptanceCriteria: ["The board shows 8 slots", "An empty slot shows a dashed outline"], impactedAreas: ["src/board.tsx"], outOfScope: ["Voting"] },
  );
  assert.deepEqual(agreedCriteria(request), ["The board shows 8 slots", "An empty slot shows a dashed outline"]);
  assert.deepEqual(agreedCriteria("Acceptance criteria agreed in Exploration #2:\n- The page shows\n  the total\n- It exits 0\n\nOut of scope:\n- More"), ["The page shows the total", "It exits 0"]);
  assert.deepEqual(agreedCriteria("Export notes as Markdown.\n\n- The file is notes.md"), []);
});

test("uncoveredAgreedCriteria finds agreed criteria with no criterion, an invalid one, or one already claimed", () => {
  const agreed = ["A", "B", "C", "D"];
  assert.deepEqual(uncoveredAgreedCriteria(agreed, [2, 1, 4, 3], 4), []);
  assert.deepEqual(
    uncoveredAgreedCriteria(agreed, [1, 1, 9], 4).map((item) => [item.index, item.criterion]),
    [[1, "B"], [2, "C"], [3, "D"]],
  );
  assert.deepEqual(uncoveredAgreedCriteria(agreed, [0, 2.5, 2, 3], 3).map((item) => item.index), [0, 1]);
  assert.deepEqual(uncoveredAgreedCriteria([], [1], 1), []);
});

test("uncoveredAgreedCriteriaNote quotes each uncovered agreed criterion with its number", () => {
  const note = uncoveredAgreedCriteriaNote([{ index: 1, criterion: "An empty slot shows a dashed outline" }]);
  assert.match(note, /^## Keep these agreed acceptance criteria\n/);
  assert.match(note, /- Agreed criterion 2: "An empty slot shows a dashed outline"$/);
});

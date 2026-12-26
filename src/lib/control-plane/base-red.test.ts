import assert from "node:assert/strict";
import test from "node:test";
import { classifyCiFailures, failingTests, failureLabel, onlyBaseFailures } from "./base-red";
import type { GitHubFailedCheck } from "./github/port";

function check(name: string, annotations: string[] = []): GitHubFailedCheck {
  return { name, conclusion: "failure", url: `https://github.com/acme/snapnotes/runs/${name}`, annotations };
}

test("failingTests reads path:line from the annotations, once each, ignoring those without a location", () => {
  assert.deepEqual(
    failingTests(check("e2e", ["tests/graph.spec.ts:45: Error: expect(received).toBe(expected)", "tests/graph.spec.ts:45: again", "Timed out", "tests/registry-import.spec.ts:7: Error"])),
    ["tests/graph.spec.ts:45", "tests/registry-import.spec.ts:7"],
  );
  assert.deepEqual(failingTests(check("lint")), []);
});

test("a pull request check failing on the base too, on the same tests, is base-shared", () => {
  const pr = [check("e2e", ["tests/graph.spec.ts:45: Error"])];
  const base = [check("e2e", ["tests/graph.spec.ts:45: Error", "tests/registry-import.spec.ts:7: Error"]), check("lint")];
  const classification = classifyCiFailures(pr, base);
  assert.deepEqual(classification.shared.map((entry) => entry.name), ["e2e"]);
  assert.deepEqual(classification.specific, []);
  assert.equal(onlyBaseFailures(classification), true);
});

test("a check the base does not fail, or a test it does not name, is the pull request's own", () => {
  const base = [check("e2e", ["tests/graph.spec.ts:45: Error"])];
  const classification = classifyCiFailures([check("e2e", ["tests/graph.spec.ts:45: Error", "tests/editor.spec.ts:12: Error"]), check("typecheck"), check("lint")], base);
  assert.deepEqual(classification.shared, []);
  assert.deepEqual(classification.specific.map((entry) => entry.name), ["e2e", "typecheck", "lint"]);
  assert.equal(onlyBaseFailures(classification), false);
});

test("a check without annotations matches on its name; one with tests needs the base to name them", () => {
  assert.equal(onlyBaseFailures(classifyCiFailures([check("build")], [check("build", ["src/a.ts:1: x"])])), true);
  assert.equal(onlyBaseFailures(classifyCiFailures([check("e2e", ["tests/graph.spec.ts:45: Error"])], [check("e2e")])), false);
});

test("some shared and some own failures, or none at all, are not only base failures", () => {
  const mixed = classifyCiFailures([check("e2e"), check("lint")], [check("e2e")]);
  assert.deepEqual([mixed.shared.map((entry) => entry.name), mixed.specific.map((entry) => entry.name)], [["e2e"], ["lint"]]);
  assert.equal(onlyBaseFailures(mixed), false);
  assert.equal(onlyBaseFailures(classifyCiFailures([], [check("e2e")])), false);
});

test("failureLabel names the check and its tests", () => {
  assert.equal(failureLabel(check("e2e", ["tests/graph.spec.ts:45: Error"])), "e2e (tests/graph.spec.ts:45)");
  assert.equal(failureLabel(check("lint")), "lint");
});

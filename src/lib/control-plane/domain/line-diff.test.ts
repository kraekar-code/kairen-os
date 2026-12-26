import assert from "node:assert/strict";
import test from "node:test";
import { lineDiff } from "./line-diff";

const render = (before: string, after: string) => lineDiff(before, after).map((line) => `${line.kind === "same" ? " " : line.kind === "added" ? "+" : "-"}${line.text}`);

test("lineDiff keeps the common lines and marks those removed and added, in reading order", () => {
  assert.deepEqual(render("a\nb\nc", "a\nb\nc"), [" a", " b", " c"]);
  assert.deepEqual(render("a\nb", "a\nb\nc"), [" a", " b", "+c"]);
  assert.deepEqual(render("a\nb\nc", "a\nc"), [" a", "-b", " c"]);
  assert.deepEqual(render("a\nb\nc\nd", "a\nx\nc\ny\nd"), [" a", "-b", "+x", " c", "+y", " d"]);
  assert.deepEqual(render("", "a\nb"), ["+a", "+b"]);
  assert.deepEqual(render("a", ""), ["-a"]);
});

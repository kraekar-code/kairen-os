import assert from "node:assert/strict";
import test from "node:test";
import { findHardcodedColors, hardcodedColorRemarks } from "./design-colors";

const patch = (...added: string[]) => `@@ -10,2 +10,${added.length + 2} @@\n context\n${added.map((line) => `+${line}`).join("\n")}\n context`;

test("an added hex color in a className of a .tsx file is reported with its file and line", () => {
  const found = findHardcodedColors([{ filename: "src/components/Card.tsx", patch: patch('<div className="text-[#ff0000]">x</div>') }], "design/");
  assert.deepEqual(found, [{ file: "src/components/Card.tsx", line: 11, color: "#ff0000" }]);
});

test("rgb() and hsl() are caught in .tsx, .ts and .css files", () => {
  const found = findHardcodedColors(
    [
      { filename: "a.tsx", patch: patch('const c = "rgb(255 0 0)";') },
      { filename: "b.ts", patch: patch("const c = `hsl(0, 100%, 50%)`;") },
      { filename: "c.css", patch: patch(".x { color: rgba(0, 0, 0, 0.5); }") },
    ],
    "design/",
  );
  assert.deepEqual(found.map((finding) => [finding.file, finding.line, finding.color]), [
    ["a.tsx", 11, "rgb(255 0 0)"],
    ["b.ts", 11, "hsl(0, 100%, 50%)"],
    ["c.css", 11, "rgba(0, 0, 0, 0.5)"],
  ]);
});

test("a token class, colors inside the design system folder, removed and context lines and other file types report nothing", () => {
  assert.deepEqual(findHardcodedColors([{ filename: "a.tsx", patch: patch('<p className="text-accent-strong bg-surface">x</p>') }], "design/"), []);
  assert.deepEqual(findHardcodedColors([{ filename: "design/tokens.css", patch: patch(".x { color: #ff0000; }") }], "design/"), []);
  assert.deepEqual(findHardcodedColors([{ filename: "a.tsx", patch: "@@ -1,2 +1,2 @@\n-const c = '#ff0000';\n const d = '#00ff00';\n+const e = 1;" }], "design/"), []);
  assert.deepEqual(findHardcodedColors([{ filename: "README.md", patch: patch("Use #ff0000") }, { filename: "a.tsx" }], "design/"), []);
  assert.deepEqual(findHardcodedColors([{ filename: "a.ts", patch: patch("// see issue #1234567x and #abcdefg") }], "design/"), []);
});

test("CSS custom properties outside the design system folder are reported", () => {
  const colors = (line: string, filename = "globals.css") => findHardcodedColors([{ filename, patch: patch(line) }], "design/").map((finding) => finding.color);
  assert.deepEqual(colors("  --accent: rgb(255 0 0);"), ["rgb(255 0 0)"]);
  assert.deepEqual(colors("  --accent: hsl(0 100% 50%);"), ["hsl(0 100% 50%)"]);
  assert.deepEqual(colors("  --accent: #ff0000;"), ["#ff0000"]);
  assert.deepEqual(colors("  --accent: rgb(255 0 0);", "design/tokens.css"), []);
});

test("line numbers follow the hunks and skip removed lines", () => {
  const found = findHardcodedColors([{ filename: "a.tsx", patch: "@@ -1,3 +1,3 @@\n keep\n-old\n+new\n keep\n@@ -20,2 +20,3 @@\n keep\n+const c = '#fff';\n keep" }], "design/");
  assert.deepEqual(found, [{ file: "a.tsx", line: 21, color: "#fff" }]);
});

test("the remarks name each color and its place, and count what is beyond the cap", () => {
  assert.deepEqual(hardcodedColorRemarks([]), []);
  const remarks = hardcodedColorRemarks(Array.from({ length: 12 }, (_, index) => ({ file: "a.tsx", line: index + 1, color: "#fff" })));
  assert.equal(remarks.length, 11);
  assert.match(remarks[0], /#fff.*a\.tsx:1/);
  assert.match(remarks[10], /2 more/);
});

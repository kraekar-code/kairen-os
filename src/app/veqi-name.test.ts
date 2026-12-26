import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * The assistant is Veqi, no longer Ren. Source-text checks: no file the app or
 * the browser extension ships names Ren, except a line that also says what Ren
 * became (the prompts that tell Veqi it was called Ren, the notes on the keys
 * kept from that time, the Architect's first name); and the pages named after Ren redirect to their new
 * paths.
 */

const ROOT = process.cwd();
const SHIPPED = ["src", "extension/src", "extension/static"];

function sourceFiles(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const relative = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(relative);
    return /\.(tsx?|css|html)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [relative] : [];
  });
}

test("no shipped file names Ren, except alongside Veqi, the note that the assistant was called Ren, or the Architect's first name", () => {
  const offending = SHIPPED.flatMap(sourceFiles).flatMap((file) =>
    readFileSync(path.join(ROOT, file), "utf8")
      .split("\n")
      .map((line, index) => ({ line, at: `${file}:${index + 1}` }))
      .filter(({ line }) => /\bRen\b/.test(line) && !/Veqi|assistant was called Ren|firstName: "Ren"/.test(line))
      .map(({ at }) => at),
  );
  assert.deepEqual(offending, []);
});

test("the pages named after Ren redirect permanently to their Veqi paths", () => {
  const config = readFileSync(path.join(ROOT, "next.config.ts"), "utf8");
  assert.match(config, /\{ source: "\/ideas\/new-with-ren", destination: "\/ideas\/new-with-veqi", permanent: true \}/);
  assert.match(config, /\{ source: "\/ren-lab", destination: "\/veqi-lab", permanent: true \}/);
});

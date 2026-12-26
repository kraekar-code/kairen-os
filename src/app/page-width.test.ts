import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * Mission #283: the main column beside the sidebar spans the window. These
 * are source-text checks, like theme.test.ts: the pages are server
 * components that load data, so they are not rendered here.
 */

const ROOT = process.cwd();
const APP = path.join(ROOT, "src/app/(app)");

/** Forms keep a reading cap: a form stretched across a wide screen is harder to fill in. */
const CAPPED_FORMS = new Set(["projects/new/page.tsx", "idea-lab/settings/page.tsx"]);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return /\.tsx$/.test(name) && !/\.test\.tsx$/.test(name) ? [full] : [];
  });
}

const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

test("no page wrapper of the app shell caps its width", () => {
  const files = [...sources(APP), path.join(ROOT, "src/components/control/idea-lab-detail.tsx")];
  const capped = files
    .filter((file) => !CAPPED_FORMS.has(path.relative(APP, file).split(path.sep).join("/")))
    .filter((file) => /className="mx-auto max-w-(5xl|6xl|7xl)/.test(readFileSync(file, "utf8")))
    .map((file) => path.relative(ROOT, file));
  assert.deepEqual(capped, []);
});

test("the project pages' layout and the dashboard are full width", () => {
  assert.match(read("src/app/(app)/projects/[slug]/layout.tsx"), /<div className="space-y-6 px-4 py-6 sm:px-6 lg:px-8">/);
  for (const page of ["(dashboard)/page.tsx", "missions/page.tsx", "projects/page.tsx", "workflows/page.tsx"]) {
    assert.doesNotMatch(read(`src/app/(app)/${page}`), /max-w-[567]xl/, page);
  }
});

test("the project cards gain a fourth column from 2xl", () => {
  assert.match(read("src/app/(app)/projects/page.tsx"), /grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4/);
});

test("the shell's sidebar and mobile header keep their sizes", () => {
  const nav = read("src/components/control/navigation.tsx");
  assert.match(nav, /APP_SIDEBAR_CLASS =\s*"sticky top-0 hidden h-dvh w-60 shrink-0/);
  assert.match(read("src/app/(app)/layout.tsx"), /<div className="app-workspace flex min-w-0 flex-1 flex-col bg-background">/);
});

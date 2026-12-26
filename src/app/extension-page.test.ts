import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

/**
 * Mission #401: the browser extension download page. Source-text checks,
 * like verify-script.test.ts: the sign-in proxy, the account menu link and
 * the build that regenerates the extension on every deploy.
 */

const ROOT = process.cwd();
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

test("signed out, /extension redirects to the login page like the other app pages", () => {
  const proxy = read("src/proxy.ts");
  const matcher = proxy.match(/matcher:\s*\[([^\]]*)\]/);
  assert.ok(matcher, "the proxy has a matcher");
  assert.ok(matcher[1].includes('"/extension"'), "the proxy guards /extension");
  assert.ok(matcher[1].includes('"/mac-app"'), "as it guards /mac-app");
  assert.match(proxy, /new URL\("\/login"/);
});

test("signed out, the download route answers 401 before zipping anything", () => {
  const route = read("src/app/api/extension/download/route.ts");
  const guard = route.indexOf('if (!(await getAuthenticatedIdentity())) return new NextResponse("Sign in to Kairen first.", { status: 401 });');
  assert.ok(guard >= 0, "the route checks the session");
  assert.ok(route.indexOf("return extensionDownloadResponse()") > guard, "the zip is built after the check");
});

test("the account menu links the extension page right after the Mac app", () => {
  const topbar = read("src/components/control/topbar.tsx");
  const mac = topbar.indexOf('<MenuLink href="/mac-app"');
  const extension = topbar.indexOf('<MenuLink href="/extension"');
  assert.ok(mac >= 0 && extension > mac, "the Browser extension entry follows the Mac app entry");
  assert.match(topbar.slice(extension), /^<MenuLink href="\/extension"[^>]*>\s*Browser extension\s*<\/MenuLink>/);
});

test("the page offers the download and the load-unpacked steps", () => {
  const page = read("src/app/(app)/extension/page.tsx");
  assert.match(page, /href="\/api\/extension\/download"/);
  assert.match(page, /Download for Chrome\/Edge/);
  assert.match(page, /chrome:\/\/extensions/);
  assert.match(page, /Developer mode/);
  assert.match(page, /Load unpacked/);
  assert.match(page, /await currentUser\(\)/);
});

test("every deploy rebuilds the extension before the app and ships its build to the download route", () => {
  const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts;
  assert.equal(scripts.build, "node extension/scripts/build.mjs && next build");
  assert.match(read("next.config.ts"), /"\/api\/extension\/download": \["\.\/extension\/dist\/\*\*\/\*"\]/);
  const vercel = JSON.parse(read("vercel.json")) as { ignoreCommand: string };
  assert.ok(!vercel.ignoreCommand.includes(":(exclude)extension"), "a change to the extension alone still deploys");
});

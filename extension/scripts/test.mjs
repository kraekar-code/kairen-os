// Builds the extension, compiles the tests to .test-dist and runs them with node:test.
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, ".test-dist");
rmSync(out, { recursive: true, force: true });

const tscBin = join(root, "..", "node_modules", "typescript", "bin", "tsc");
execFileSync(process.execPath, [join(root, "scripts", "build.mjs")], { stdio: "inherit", cwd: root });
execFileSync(process.execPath, [tscBin, "-p", "tsconfig.test.json"], { stdio: "inherit", cwd: root });

// The package is ESM; the compiled tests are CommonJS.
writeFileSync(join(out, "package.json"), '{"type":"commonjs"}\n');
const tests =readdirSync(out)
  .filter((f) => f.endsWith(".test.js"))
  .map((f) => join(out, f));
execFileSync(process.execPath, ["--test", ...tests], { stdio: "inherit", cwd: root });

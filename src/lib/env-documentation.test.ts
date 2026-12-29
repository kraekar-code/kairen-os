import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

/** Keeps the documented variables and the ones the code reads the same: a new one is documented, a removed one leaves the page. */

const root = process.cwd();
const REFERENCE = "docs/control-center/configuration.md";

function files(folder: string, keep: (file: string) => boolean): string[] {
  if (!existsSync(path.join(root, folder))) return [];
  return readdirSync(path.join(root, folder), { recursive: true, encoding: "utf8" })
    .map((file) => path.join(folder, file))
    .filter((file) => /\.\w+$/.test(file) && keep(file));
}

const read = (file: string) => readFileSync(path.join(root, file), "utf8");

/** What the platform, the tools or a workflow Kairen writes (BILLING) set, never the person who deploys Kairen. */
const PLATFORM = /^(?:NODE_ENV|PORT|CI|BILLING|VERCEL|VERCEL_\w+|NEXT_\w+)$/;

/** Extensions document their own variables, and are not in the public copy. */
const source = files("src", (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.startsWith("src/extensions/")).map(read).join("\n");

const variablesRead = [...new Set([...source.matchAll(/\benv\??\.([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)\b|"((?:KAIREN|VEQI|IDEA_LAB|ELEVENLABS|OPENAI|ANTHROPIC|TWILIO)_[A-Z0-9_]+)"/g)].map((match) => match[1] ?? match[2]))].filter((name) => !PLATFORM.test(name)).sort();

test("every variable the code reads is in the documentation", () => {
  assert.ok(variablesRead.length > 60, `only ${variablesRead.length} variables found: the search no longer matches the code`);
  // docs/operations and docs/superpowers are this deployment's own notes, not the product's documentation.
  const docs = [...files("docs", (file) => file.endsWith(".md") && !/^docs\/(?:operations|superpowers)\//.test(file)), ".env.example"].map(read).join("\n");
  assert.deepEqual(variablesRead.filter((name) => !new RegExp(`\\b${name}\\b`).test(docs)), []);
});

test("every variable the reference lists exists", () => {
  const listed = [...read(REFERENCE).matchAll(/^\| (`[A-Z][^|]*) \|/gm)].flatMap(([, cell]) => [...cell.matchAll(/`([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)`/g)].map((match) => match[1]));
  assert.ok(listed.length > 60, `only ${listed.length} variables found in ${REFERENCE}`);
  const code = [source, ...files("scripts", (file) => /\.(?:mjs|cjs|sh|ts)$/.test(file)).map(read), ...files(".github", (file) => /\.ya?ml$/.test(file)).map(read)].join("\n");
  // VEQI_MODEL_<LEVEL> is built from the effort level's name.
  assert.deepEqual([...new Set(listed)].filter((name) => !/^VEQI_MODEL_(?:SIMPLE|BALANCED|COMPLEX)$/.test(name) && !new RegExp(`\\b${name}\\b`).test(code)), []);
});

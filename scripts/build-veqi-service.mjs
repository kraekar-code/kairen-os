// Bundles Veqi's own service (src/veqi/service/main.ts) into one ES module,
// dist-veqi/server.mjs, with its only dependency (the Neon driver) inside:
// `node dist-veqi/server.mjs` is all a host needs. Nothing of Kairen is in it.
// dist-veqi/copy-database.mjs moves Veqi's tables to its own database.
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

await build({
  entryPoints: { server: join(root, "src", "veqi", "service", "main.ts"), "copy-database": join(root, "src", "veqi", "service", "copy-database-main.ts") },
  outdir: join(root, "dist-veqi"),
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  // Some bundled CommonJS calls require(): give the ES module one.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: "info",
});

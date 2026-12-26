import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { directoryEntries, zipEntries } from "./zip";

/**
 * The browser extension download (Mission #401). `npm run build` runs
 * `extension/scripts/build.mjs` before `next build`, so every deploy has a
 * fresh `extension/dist` (traced into the download route by next.config.ts);
 * the route zips it on request.
 */
export const EXTENSION_DIST = path.join(process.cwd(), "extension", "dist");

export interface ExtensionArchive {
  version: string;
  fileName: string;
  zip: Buffer;
}

/** The built extension as a ZIP with manifest.json at its root, or null when `dist` holds no build. */
export function extensionArchive(dist: string = EXTENSION_DIST): ExtensionArchive | null {
  const manifestPath = path.join(dist, "manifest.json");
  if (!existsSync(manifestPath)) return null;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { version?: unknown };
  const version = typeof manifest.version === "string" ? manifest.version : "0.0.0";
  return { version, fileName: `kairen-extension-${version}.zip`, zip: zipEntries(directoryEntries(dist)) };
}

/** The version of the built extension, for the download page; null when there is no build. */
export function extensionVersion(dist: string = EXTENSION_DIST): string | null {
  try {
    const manifest = JSON.parse(readFileSync(path.join(dist, "manifest.json"), "utf8")) as { version?: unknown };
    return typeof manifest.version === "string" ? manifest.version : null;
  } catch {
    return null;
  }
}

/** The download itself: the ZIP as an attachment, or a 503 when the deploy carries no build. */
export function extensionDownloadResponse(dist: string = EXTENSION_DIST): Response {
  const archive = extensionArchive(dist);
  if (!archive) return new Response("The browser extension has not been built for this deploy.", { status: 503 });
  return new Response(new Uint8Array(archive.zip), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${archive.fileName}"`,
      "Content-Length": String(archive.zip.length),
      "Cache-Control": "no-store",
    },
  });
}

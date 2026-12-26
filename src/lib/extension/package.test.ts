import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { extensionArchive, extensionDownloadResponse, extensionVersion } from "./package";
import { crc32, unzipEntries, zipEntries } from "./zip";

const MANIFEST = { manifest_version: 3, name: "Kairen", version: "1.2.3", background: { service_worker: "background.js", type: "module" }, action: { default_popup: "popup.html" } };

function fixtureBuild(): string {
  const dist = mkdtempSync(path.join(tmpdir(), "kairen-extension-"));
  writeFileSync(path.join(dist, "manifest.json"), JSON.stringify(MANIFEST));
  writeFileSync(path.join(dist, "background.js"), "chrome.runtime.onInstalled.addListener(() => {});\n");
  writeFileSync(path.join(dist, "content.js"), "console.log('content');\n");
  writeFileSync(path.join(dist, "popup.js"), "console.log('popup');\n");
  writeFileSync(path.join(dist, "popup.html"), "<!doctype html><script type=module src=popup.js></script>\n");
  mkdirSync(path.join(dist, "icons"));
  writeFileSync(path.join(dist, "icons", "icon.txt"), "nested\n");
  return dist;
}

test("crc32 matches the reference value", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
});

test("zipEntries and unzipEntries round-trip files", () => {
  const entries = [
    { name: "a.txt", data: Buffer.from("hello") },
    { name: "dir/b.bin", data: Buffer.from([0, 1, 2, 255]) },
    { name: "empty", data: Buffer.alloc(0) },
  ];
  const archive = zipEntries(entries);
  assert.equal(archive.readUInt32LE(0), 0x04034b50, "starts with a local file header");
  assert.deepEqual(unzipEntries(archive), entries);
});

test("the download is a zip of the build with a valid manifest.json at its root", async () => {
  const dist = fixtureBuild();
  try {
    const response = extensionDownloadResponse(dist);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/zip");
    assert.equal(response.headers.get("content-disposition"), 'attachment; filename="kairen-extension-1.2.3.zip"');
    const files = unzipEntries(Buffer.from(await response.arrayBuffer()));
    const names = files.map((file) => file.name);
    assert.deepEqual(names, ["background.js", "content.js", "icons/icon.txt", "manifest.json", "popup.html", "popup.js"]);
    const manifest = JSON.parse(files.find((file) => file.name === "manifest.json")!.data.toString("utf8"));
    assert.deepEqual(manifest, MANIFEST);
    assert.equal(manifest.manifest_version, 3);
    assert.ok(names.includes(manifest.background.service_worker), "the service worker the manifest names is in the archive");
    assert.ok(names.includes(manifest.action.default_popup), "the popup the manifest names is in the archive");
    assert.equal(files.find((file) => file.name === "background.js")!.data.toString("utf8"), readFileSync(path.join(dist, "background.js"), "utf8"));
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});

test("without a build, the download answers 503 and the page shows no version", () => {
  const empty = mkdtempSync(path.join(tmpdir(), "kairen-extension-empty-"));
  try {
    assert.equal(extensionArchive(empty), null);
    assert.equal(extensionVersion(empty), null);
    assert.equal(extensionDownloadResponse(empty).status, 503);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("the version comes from the built manifest", () => {
  const dist = fixtureBuild();
  try {
    assert.equal(extensionVersion(dist), "1.2.3");
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});

test("the shipped manifest names scripts the extension build produces", () => {
  const root = process.cwd();
  const manifest = JSON.parse(readFileSync(path.join(root, "extension", "static", "manifest.json"), "utf8"));
  const build = readFileSync(path.join(root, "extension", "scripts", "build.mjs"), "utf8");
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.background.service_worker, "background.js");
  for (const source of ["background.ts", "content.ts", "popup.ts"]) assert.ok(build.includes(`"${source}"`), `build.mjs compiles ${source}`);
});

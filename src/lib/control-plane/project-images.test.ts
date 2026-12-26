import assert from "node:assert/strict";
import test from "node:test";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { PROJECT_IMAGE_LIMITS, verifyAttachments } from "./domain/attachments";
import { projectSettingsFingerprint } from "./service";
import { PostgresControlStore } from "./store/postgres-store";
import { RevisionConflictError, type ControlStore } from "./store/store";
import { createHarness, OWNER } from "./test-harness";

/** `ControlService.updateProjectImage`: the project's logo and favicon (Kairen Mission #284). */

const BLOB = "https://abc123.public.blob.vercel-storage.com/missions";

const STORES: Array<{ name: string; open(): Promise<{ store?: ControlStore; close(): Promise<void> }> }> = [
  { name: "memory", open: async () => ({ close: async () => {} }) },
  {
    name: "postgres",
    async open() {
      const handle = await createPgliteSqlClient();
      return { store: new PostgresControlStore({ client: handle.client }), close: () => handle.close() };
    },
  },
];

async function setup(store: ControlStore | undefined) {
  const deleted: string[][] = [];
  const harness = createHarness({ store, deleteAttachments: async (urls) => void deleted.push([...urls]) });
  const project = await harness.createProject();
  return { harness, project, deleted };
}

for (const { name, open } of STORES) {
  test(`${name}: a project without images keeps the default mark: no logo, no favicon, and none in the sidebar`, async () => {
    const { store, close } = await open();
    try {
      const { harness, project } = await setup(store);
      const read = await harness.service.project(OWNER, project.slug);
      assert.equal(read.logoUrl, undefined);
      assert.equal(read.faviconUrl, undefined);
      const [entry] = await harness.service.sidebar(OWNER);
      assert.equal("faviconUrl" in entry, false);
    } finally {
      await close();
    }
  });

  test(`${name}: saving a logo and a favicon stores each on its own revision, read back with the project and in the sidebar`, async () => {
    const { store, close } = await open();
    try {
      const { harness, project, deleted } = await setup(store);
      const withLogo = await harness.service.updateProjectImage(OWNER, project.slug, "logo", `${BLOB}/logo.png`, project.revision);
      assert.equal(withLogo.logoUrl, `${BLOB}/logo.png`);
      assert.equal(withLogo.faviconUrl, undefined);
      assert.equal(withLogo.revision, project.revision + 1);

      const withBoth = await harness.service.updateProjectImage(OWNER, project.slug, "favicon", `${BLOB}/favicon.png`, withLogo.revision);
      const read = await harness.service.project(OWNER, project.slug);
      assert.equal(read.logoUrl, `${BLOB}/logo.png`);
      assert.equal(read.faviconUrl, `${BLOB}/favicon.png`);
      assert.equal(read.revision, withBoth.revision);
      const [entry] = await harness.service.sidebar(OWNER);
      assert.equal(entry.faviconUrl, `${BLOB}/favicon.png`);
      assert.deepEqual(deleted, []);
    } finally {
      await close();
    }
  });

  test(`${name}: replacing an image shows the new one and deletes the old file; removing it reverts to the default mark`, async () => {
    const { store, close } = await open();
    try {
      const { harness, project, deleted } = await setup(store);
      const first = await harness.service.updateProjectImage(OWNER, project.slug, "favicon", `${BLOB}/one.png`, project.revision);
      const second = await harness.service.updateProjectImage(OWNER, project.slug, "favicon", `${BLOB}/two.png`, first.revision, first.faviconUrl);
      assert.equal(second.faviconUrl, `${BLOB}/two.png`);
      assert.deepEqual(deleted, [[`${BLOB}/one.png`]]);

      const removed = await harness.service.updateProjectImage(OWNER, project.slug, "favicon", undefined, second.revision, second.faviconUrl);
      assert.equal(removed.faviconUrl, undefined);
      assert.equal((await harness.service.project(OWNER, project.slug)).faviconUrl, undefined);
      const [entry] = await harness.service.sidebar(OWNER);
      assert.equal(entry.faviconUrl, undefined);
      assert.deepEqual(deleted, [[`${BLOB}/one.png`], [`${BLOB}/two.png`]]);
    } finally {
      await close();
    }
  });

  test(`${name}: an image changed elsewhere since the page was loaded refuses the save and keeps the other one`, async () => {
    const { store, close } = await open();
    try {
      const { harness, project } = await setup(store);
      // Two pages loaded at the same revision, with no logo; the first saves one.
      const saved = await harness.service.updateProjectImage(OWNER, project.slug, "logo", `${BLOB}/mine.png`, project.revision);
      await assert.rejects(harness.service.updateProjectImage(OWNER, project.slug, "logo", `${BLOB}/theirs.png`, project.revision), RevisionConflictError);
      assert.equal((await harness.service.project(OWNER, project.slug)).logoUrl, saved.logoUrl);
    } finally {
      await close();
    }
  });

  test(`${name}: a save still goes through when only other fields moved the revision since the page was loaded`, async () => {
    const { store, close } = await open();
    try {
      const { harness, project } = await setup(store);
      // The favicon's save moves the revision; the logo form, loaded before, still shows no logo, as stored.
      await harness.service.updateProjectImage(OWNER, project.slug, "favicon", `${BLOB}/favicon.png`, project.revision);
      const saved = await harness.service.updateProjectImage(OWNER, project.slug, "logo", `${BLOB}/logo.png`, project.revision);
      assert.equal(saved.logoUrl, `${BLOB}/logo.png`);
      assert.equal(saved.faviconUrl, `${BLOB}/favicon.png`);
    } finally {
      await close();
    }
  });
}

test("saving the project settings keeps its images, and saving an image does not make the settings form stale", async () => {
  const harness = createHarness({ deleteAttachments: async () => {} });
  const project = await harness.createProject();
  const fingerprint = projectSettingsFingerprint(project);
  await harness.service.updateProjectImage(OWNER, project.slug, "logo", `${BLOB}/logo.png`, project.revision);

  const saved = await harness.service.updateProject(OWNER, project.slug, {
    name: "Renamed",
    description: project.description,
    brief: project.brief,
    knowledge: project.knowledge,
    techStack: project.techStack.join(", "),
    currentVersion: project.currentVersion,
    expectedRevision: project.revision,
    expectedFingerprint: fingerprint,
  });
  assert.equal(saved.name, "Renamed");
  assert.equal(saved.logoUrl, `${BLOB}/logo.png`);
});

test("an image's replaced file failing to delete from Blob leaves the save in place", async () => {
  const harness = createHarness({ deleteAttachments: async () => { throw new Error("Blob store unavailable"); } });
  const project = await harness.createProject();
  const first = await harness.service.updateProjectImage(OWNER, project.slug, "logo", `${BLOB}/one.png`, project.revision);
  const second = await harness.service.updateProjectImage(OWNER, project.slug, "logo", `${BLOB}/two.png`, first.revision, first.logoUrl);
  assert.equal(second.logoUrl, `${BLOB}/two.png`);
});

test("deleteProject deletes the project's logo and favicon from Blob too", async () => {
  const deleted: string[][] = [];
  const harness = createHarness({ deleteAttachments: async (urls) => void deleted.push([...urls]) });
  const project = await harness.createProject();
  const withLogo = await harness.service.updateProjectImage(OWNER, project.slug, "logo", `${BLOB}/logo.png`, project.revision);
  await harness.service.updateProjectImage(OWNER, project.slug, "favicon", `${BLOB}/favicon.png`, withLogo.revision);

  await harness.service.deleteProject(OWNER, project.slug);
  assert.deepEqual([...deleted.at(-1)!].sort(), [`${BLOB}/favicon.png`, `${BLOB}/logo.png`]);
});

test("a project image is one PNG, JPEG, GIF or WebP file of at most 2 MB", async () => {
  const blob = (contentType: string, size: number) => async (url: string) => ({ url, pathname: "missions/logo.png", contentType, size });
  const reference = [{ url: `${BLOB}/logo.png`, name: "logo.png" }];
  assert.equal((await verifyAttachments(reference, blob("image/png", 1024), PROJECT_IMAGE_LIMITS))[0].url, `${BLOB}/logo.png`);
  await assert.rejects(verifyAttachments(reference, blob("application/pdf", 1024), PROJECT_IMAGE_LIMITS), /PNG, JPEG, GIF or WebP/);
  await assert.rejects(verifyAttachments(reference, blob("image/png", 3 * 1024 * 1024), PROJECT_IMAGE_LIMITS), /larger than 2\.0 MB/);
  await assert.rejects(verifyAttachments([...reference, { url: `${BLOB}/other.png`, name: "other.png" }], blob("image/png", 1024), PROJECT_IMAGE_LIMITS), /at most 1 files/);
});

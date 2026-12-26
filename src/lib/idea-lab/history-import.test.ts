import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { IdeaLabSettings } from "@/components/control/idea-lab-settings";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { CONTROL_POSTGRES_SCHEMA_STATEMENTS } from "@/lib/control-plane/store/postgres-store";
import { ideaLabLaunchEnabled } from "@/lib/feature-flags";
import { importSavedHistory, parseSavedCollections } from "./history-import";
import { MAX_ANALYSIS_ATTEMPTS, MemoryInspirationStore, PostgresInspirationStore, type IdeaLabStore } from "./store";

const collection = (name: string) => ({
  title: "Collection",
  media_map_data: {},
  string_map_data: { Name: { value: name }, "Creation Time": { timestamp: 1_700_000_000 }, "Update Time": { timestamp: 1_700_000_100 } },
});

const post = (href: string, author: string) => ({
  title: "",
  media_map_data: {},
  string_map_data: { Name: { href, value: author }, "Added Time": { timestamp: 1_700_000_200 } },
});

/** An Instagram export's saved_collections.json: 3 posts in "Ideas", 2 in "Recettes". */
const EXPORT = JSON.stringify({
  saved_saved_collections: [
    collection("Recettes"),
    post("https://www.instagram.com/p/RECIPE1/", "chef"),
    post("https://www.instagram.com/reel/RECIPE2/", "chef"),
    collection("Ideas"),
    post("https://www.instagram.com/reel/IDEA1/?igsh=abc", "builder"),
    post("https://www.instagram.com/p/IDEA2/", "founder"),
    post("https://www.instagram.com/reels/IDEA3/", "maker"),
  ],
});

const IDEAS = ["https://www.instagram.com/reel/IDEA1/", "https://www.instagram.com/p/IDEA2/", "https://www.instagram.com/reel/IDEA3/"];

test("the export's posts are read with their collection, links in canonical form", () => {
  assert.deepEqual(parseSavedCollections(EXPORT), [
    { collection: "Recettes", url: "https://www.instagram.com/p/RECIPE1/" },
    { collection: "Recettes", url: "https://www.instagram.com/reel/RECIPE2/" },
    ...IDEAS.map((url) => ({ collection: "Ideas", url })),
  ]);
  assert.equal(parseSavedCollections("not json"), undefined);
  assert.equal(parseSavedCollections(JSON.stringify({ something: "else" })), undefined);
});

async function checkImport(store: IdeaLabStore) {
  // A post already shared through the bot keeps its row.
  await store.addInspiration({ sourceUrl: IDEAS[1], platform: "instagram", userNote: "partagé" });

  const first = await importSavedHistory(store, EXPORT);
  assert.deepEqual(first, { ok: true, found: 3, created: 2, duplicates: 1 });
  let stored = await store.listInspirations();
  assert.deepEqual(stored.map((item) => item.sourceUrl).sort(), [...IDEAS].sort());
  assert.ok(stored.every((item) => item.status === "received" && item.platform === "instagram"));
  assert.ok(!stored.some((item) => item.sourceUrl.includes("RECIPE")), "posts outside Ideas are not imported");

  const second = await importSavedHistory(store, EXPORT);
  assert.deepEqual(second, { ok: true, found: 3, created: 0, duplicates: 3 });
  stored = await store.listInspirations();
  assert.equal(stored.length, 3);

  // They go through the normal queue.
  const claimed = await store.claimNextInspiration(MAX_ANALYSIS_ATTEMPTS);
  assert.ok(claimed && IDEAS.includes(claimed.sourceUrl));
}

test("an export with 3 Ideas posts and 2 elsewhere creates the 3 Ideas inspirations once (memory store)", async () => {
  const store = new MemoryInspirationStore();
  const result = await importSavedHistory(store, EXPORT);
  assert.deepEqual(result, { ok: true, found: 3, created: 3, duplicates: 0 });
  const stored = await store.listInspirations();
  assert.equal(stored.length, 3);
  assert.ok(stored.every((item) => item.status === "received"));
  assert.deepEqual(await importSavedHistory(store, EXPORT), { ok: true, found: 3, created: 0, duplicates: 3 });
  assert.equal((await store.listInspirations()).length, 3);
  await checkImport(new MemoryInspirationStore());
});

test("the Postgres store deduplicates the import by source_url", async () => {
  const handle = await createPgliteSqlClient();
  try {
    for (const statement of CONTROL_POSTGRES_SCHEMA_STATEMENTS) await handle.client.query(statement);
    await checkImport(new PostgresInspirationStore(handle.client));
  } finally {
    await handle.close();
  }
});

test("a file that is not an export, or without an Ideas post, creates nothing and says why", async () => {
  const store = new MemoryInspirationStore();
  const notExport = await importSavedHistory(store, "{}");
  assert.equal(notExport.ok, false);
  const noIdeas = await importSavedHistory(store, JSON.stringify({ saved_saved_collections: [collection("Recettes"), post("https://www.instagram.com/p/RECIPE1/", "chef")] }));
  assert.deepEqual(noIdeas, { ok: false, error: "No post of the “Ideas” collection in this file." });
  assert.equal((await store.listInspirations()).length, 0);
});

test("the import is behind the idea-lab-launch flag: while it is off the action refuses and the page passes no import action", () => {
  assert.equal(ideaLabLaunchEnabled({ FEATURE_FLAG_IDEA_LAB_LAUNCH: "false" }), false);
  assert.equal(ideaLabLaunchEnabled({ FEATURE_FLAG_IDEA_LAB: "true", FEATURE_FLAG_IDEA_LAB_LAUNCH: "true" }), true);
  const impl = readFileSync("src/app/(app)/actions-impl/ideas.ts", "utf8");
  assert.match(impl, /export async function importIdeaLabHistoryAction\([^)]*\): Promise<ActionState> \{\n\s+await ownerId\(\);\n\s+if \(!ideaLabLaunchEnabled\(\)\) return \{ error:/);
  assert.match(readFileSync("src/app/(app)/idea-lab/settings/page.tsx", "utf8"), /importHistory=\{ideaLabLaunchEnabled\(\) \? importIdeaLabHistoryAction : undefined\}/);

  const noop = async () => ({ ok: true });
  const props = { preferences: [], themes: ["luxury"], conceptTitles: {}, update: () => noop, remove: () => noop, saveThemes: noop, now: 0 };
  const off = renderToStaticMarkup(createElement(IdeaLabSettings, props));
  assert.doesNotMatch(off, /name="export"/);
  const on = renderToStaticMarkup(createElement(IdeaLabSettings, { ...props, importHistory: noop }));
  assert.match(on, /Instagram history/);
  assert.match(on, /type="file"[^>]*accept=".json,application\/json"|name="export"[^>]*type="file"/);
  assert.match(on, />Import</);
});

import assert from "node:assert/strict";
import test from "node:test";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { CONTROL_POSTGRES_SCHEMA_STATEMENTS } from "@/lib/control-plane/store/postgres-store";
import type { IdeaLabAnalysis } from "./analyst";
import { MemoryInspirationStore, PostgresInspirationStore, type IdeaLabStore } from "./store";

const ANALYSIS: Omit<IdeaLabAnalysis, "inspiration_id"> = {
  transcript: "Voici comment mon agent trie mes emails.",
  on_screen_text: "",
  summary: "Un agent trie les emails. Il se branche sur Gmail. Il fait gagner une heure.",
  core_idea: "Un agent IA qui trie les emails entrants.",
  ai_tech: ["GPT", "n8n"],
  themes: ["automation", "productivity"],
  hook_reason: "Une heure gagnée par jour.",
  uncertain: false,
  model: "claude-haiku-4-5",
  created_at: "2026-10-11T08:00:00.000Z",
};

/** Adds three inspirations (A1 oldest), analyses B2, and checks the library reads them newest first, joined with their analysis. */
async function checkLibrary(store: IdeaLabStore, age: () => Promise<void>) {
  for (const code of ["A1", "B2", "C3"]) await store.addInspiration({ sourceUrl: `https://www.instagram.com/reel/${code}/`, platform: "instagram", userNote: `note ${code}` });
  await age();
  const b2 = (await store.listInspirations()).find((item) => item.sourceUrl.endsWith("/B2/"));
  assert.ok(b2);
  await store.completeInspiration(b2.id, "analyzed", { caption: "caption", author: "creator.ai" }, { ...ANALYSIS, inspiration_id: b2.id });

  const library = await store.listLibrary();
  assert.deepEqual(
    library.map((entry) => entry.inspiration.sourceUrl),
    ["https://www.instagram.com/reel/C3/", "https://www.instagram.com/reel/B2/", "https://www.instagram.com/reel/A1/"],
  );
  assert.deepEqual(
    library.map((entry) => entry.analysis?.core_idea ?? null),
    [null, ANALYSIS.core_idea, null],
  );
  const entry = await store.getLibraryEntry(b2.id);
  assert.equal(entry?.inspiration.status, "analyzed");
  assert.equal(entry?.inspiration.userNote, "note B2");
  assert.deepEqual(entry?.analysis, { ...ANALYSIS, inspiration_id: b2.id });
  assert.equal(await store.getLibraryEntry("missing"), undefined);
}

test("the Postgres library joins each inspiration with its analysis, newest first", async () => {
  const handle = await createPgliteSqlClient();
  try {
    for (const statement of CONTROL_POSTGRES_SCHEMA_STATEMENTS) await handle.client.query(statement);
    await checkLibrary(new PostgresInspirationStore(handle.client), async () => {
      await handle.client.query(
        `UPDATE idea_lab_inspirations SET received_at = received_at - (CASE source_url WHEN 'https://www.instagram.com/reel/A1/' THEN INTERVAL '2 minutes' WHEN 'https://www.instagram.com/reel/B2/' THEN INTERVAL '1 minute' ELSE INTERVAL '0' END)`,
      );
    });
  } finally {
    await handle.close();
  }
});

test("the memory library does the same", async () => {
  await checkLibrary(new MemoryInspirationStore(), async () => {});
});

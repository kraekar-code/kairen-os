import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IdeaLabLibrary } from "@/components/control/idea-lab";
import { ideaLabLaunchEnabled } from "@/lib/feature-flags";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import type { SqlClient } from "@/lib/council/sql";
import { CONTROL_POSTGRES_SCHEMA_STATEMENTS } from "@/lib/control-plane/store/postgres-store";
import type { AnalystOutput, IdeaLabAnalysis } from "./analyst";
import { cosineSimilarity, createOpenAIEmbedder, EMBEDDING_MIGRATION_ID, embeddingBackfillMigration, semanticSearch, type Embedder } from "./embeddings";
import { rankLibrary } from "./library";
import { processInspirations } from "./processor";
import { MemoryInspirationStore, PostgresInspirationStore, type IdeaLabStore } from "./store";

/** A mocked embedding model: one dimension per word of a small vocabulary, counting its occurrences. */
const VOCABULARY = ["restaurant", "menu", "email", "agent", "video", "montage"];
function mockEmbedder(calls: string[][] = []): Embedder {
  return async (texts) => {
    calls.push([...texts]);
    return texts.map((text) => {
      const words = text.toLowerCase().split(/[^a-zà-ÿ]+/);
      return VOCABULARY.map((term) => words.filter((word) => word.startsWith(term)).length + 0.01);
    });
  };
}

function analysis(id: string, core: string, summary: string): IdeaLabAnalysis {
  return {
    inspiration_id: id,
    transcript: "",
    on_screen_text: "",
    summary,
    core_idea: core,
    ai_tech: ["n8n"],
    themes: ["automation"],
    hook_reason: "Un hook.",
    uncertain: false,
    model: "claude-haiku-4-5",
    created_at: "2026-10-01T00:00:00.000Z",
  };
}

const IDEAS = [
  { url: "https://www.instagram.com/reel/Resto1/", core: "Un menu de restaurant généré", summary: "Le restaurant écrit son menu chaque jour." },
  { url: "https://www.instagram.com/reel/Email1/", core: "Un agent qui trie les emails", summary: "Un agent lit chaque email et le classe." },
  { url: "https://www.instagram.com/reel/Video1/", core: "Un montage vidéo automatique", summary: "La vidéo est montée sans éditeur." },
];

/** The inspirations of IDEAS, analysed without an embedding (as stored before semantic search); returns their ids. */
async function seed(store: IdeaLabStore): Promise<string[]> {
  const ids: string[] = [];
  for (const idea of IDEAS) {
    const inspiration = await store.addInspiration({ sourceUrl: idea.url, platform: "instagram" });
    assert.ok(inspiration);
    await store.completeInspiration(inspiration.id, "analyzed", { caption: null, author: null }, analysis(inspiration.id, idea.core, idea.summary));
    ids.push(inspiration.id);
  }
  return ids;
}

async function withDatabase(run: (store: PostgresInspirationStore, client: SqlClient) => Promise<void>): Promise<void> {
  const handle = await createPgliteSqlClient();
  try {
    for (const statement of CONTROL_POSTGRES_SCHEMA_STATEMENTS) await handle.client.query(statement);
    await run(new PostgresInspirationStore(handle.client), handle.client);
  } finally {
    await handle.close();
  }
}

async function embeddings(client: SqlClient): Promise<Record<string, unknown>> {
  const rows = await client.query<{ inspiration_id: string; embedding: unknown }>(`SELECT inspiration_id, embedding FROM idea_lab_analyses ORDER BY inspiration_id`);
  return Object.fromEntries(rows.map((row) => [row.inspiration_id, row.embedding]));
}

test("the embedding backfill keeps its migration id, and the schema has its column", () => {
  assert.equal(EMBEDDING_MIGRATION_ID, "0002_fill_idea_lab_analysis_embeddings");
  assert.ok(CONTROL_POSTGRES_SCHEMA_STATEMENTS.includes("ALTER TABLE idea_lab_analyses ADD COLUMN IF NOT EXISTS embedding JSONB"));
});

test("the migration fills every analysis without an embedding, and a second run changes no row", async () => {
  await withDatabase(async (store, client) => {
    const ids = await seed(store);
    const kept = [9, 9, 9, 9, 9, 9];
    await client.query(`UPDATE idea_lab_analyses SET embedding = $2::jsonb WHERE inspiration_id = $1`, [ids[2], JSON.stringify(kept)]);
    const calls: string[][] = [];
    const migration = embeddingBackfillMigration(() => mockEmbedder(calls));
    await migration.run(client);

    const first = await embeddings(client);
    assert.equal(Object.keys(first).length, 3);
    for (const id of ids) assert.ok(Array.isArray(first[id]) && (first[id] as unknown[]).length === VOCABULARY.length, `embedding of ${id}`);
    assert.deepEqual(first[ids[2]], kept, "an embedding already there is not recomputed");
    assert.equal(calls.flat().length, 2);
    assert.match(calls.flat().join("\n"), /restaurant/);

    await migration.run(client);
    assert.deepEqual(await embeddings(client), first);
    assert.equal(calls.length, 1, "the second run embeds nothing");
  });
});

test("without an embedding model, or when it fails, the migration leaves the rows and does not fail", async () => {
  await withDatabase(async (store, client) => {
    await seed(store);
    const logged: string[] = [];
    const logger = { log: (_level: string, event: string) => void logged.push(event) };
    await embeddingBackfillMigration(() => undefined, logger).run(client);
    await embeddingBackfillMigration(() => async () => Promise.reject(new Error("503")), logger).run(client);
    assert.deepEqual(Object.values(await embeddings(client)), [null, null, null]);
    assert.deepEqual(logged, ["idea_lab.embeddings_skipped", "idea_lab.embeddings_unfinished"]);
  });
});

const OUTPUT: AnalystOutput = { summary: "Un agent lit chaque email.", core_idea: "Un agent qui trie les emails", ai_tech: ["n8n"], themes: ["automation"], hook_reason: "Un hook.", uncertain: false };

test("a new analysis is stored with its embedding, and the queue backfills those without one", async () => {
  await withDatabase(async (store, client) => {
    const [old] = await seed(store);
    const fresh = await store.addInspiration({ sourceUrl: "https://www.instagram.com/reel/New1/", platform: "instagram", userNote: "à voir" });
    assert.ok(fresh);
    const calls: string[][] = [];
    await processInspirations({
      store,
      fetchPost: async () => ({ caption: "caption", author: "creator.ai", videoUrl: null }),
      downloadMedia: async () => undefined,
      analyst: async () => ({ output: { ...OUTPUT }, model: "claude-haiku-4-5" }),
      embed: mockEmbedder(calls),
    });
    const stored = await embeddings(client);
    assert.deepEqual(stored[fresh.id], (await mockEmbedder()(["Un agent qui trie les emails\nUn agent lit chaque email.\nUn hook.\nn8n\nautomation"]))[0]);
    assert.ok(Array.isArray(stored[old]), "the older analysis was backfilled by the run");
    assert.match(calls[0][0], /^Un agent qui trie les emails/);
  });
});

test("an embedding failure leaves the analysis stored without one", async () => {
  const store = new MemoryInspirationStore();
  await store.addInspiration({ sourceUrl: "https://www.instagram.com/reel/New2/", platform: "instagram" });
  const summary = await processInspirations({
    store,
    fetchPost: async () => ({ caption: "caption", author: null, videoUrl: null }),
    downloadMedia: async () => undefined,
    analyst: async () => ({ output: { ...OUTPUT }, model: "m" }),
    embed: async () => Promise.reject(new Error("down")),
  });
  assert.deepEqual(summary, { analyzed: 0, partial: 1, failed: 0 });
  assert.deepEqual(await store.rankBySimilarity([1, 1, 1, 1, 1, 1]), []);
});

for (const kind of ["postgres", "memory"] as const) {
  test(`with the semantic toggle on, a query matching one analysis's meaning lists that inspiration first (${kind})`, async () => {
    const check = async (store: IdeaLabStore) => {
      const ids = await seed(store);
      await store.fillMissingEmbeddings(mockEmbedder());
      const result = await semanticSearch(store, mockEmbedder(), "  un agent pour mes emails  ");
      assert.ok("ids" in result);
      assert.equal(result.ids[0], ids[1]);
      assert.equal(result.ids.length, 3);
      const restaurant = await semanticSearch(store, mockEmbedder(), "carte de restaurant");
      assert.ok("ids" in restaurant);
      assert.equal(restaurant.ids[0], ids[0]);

      const entries = await store.listLibrary();
      assert.equal(rankLibrary(entries, result.ids, "")[0].inspiration.id, ids[1]);
      const html = renderToStaticMarkup(
        createElement(IdeaLabLibrary, { entries, now: 0, initialSearch: "un agent pour mes emails", initialSemantic: true, initialRankedIds: result.ids, semanticSearch: async () => result }),
      );
      assert.match(html, />Semantic search</);
      assert.match(html, /type="checkbox"[^>]*checked=""/);
      const order = IDEAS.map((idea) => html.indexOf(idea.core));
      assert.ok(order.every((index) => index >= 0), "every inspiration is listed");
      assert.ok(order[1] < order[0] && order[1] < order[2], "the email agent comes first");
    };
    if (kind === "memory") await check(new MemoryInspirationStore());
    else await withDatabase((store) => check(store));
  });
}

test("the semantic search reports a missing model or a failing one, and an empty query ranks nothing", async () => {
  const store = new MemoryInspirationStore();
  assert.deepEqual(await semanticSearch(store, mockEmbedder(), "   "), { ids: [] });
  const missing = await semanticSearch(store, undefined, "agent");
  assert.ok("error" in missing && /OPENAI_API_KEY/.test(missing.error));
  assert.ok("error" in (await semanticSearch(store, async () => Promise.reject(new Error("x")), "agent")));
});

test("rankLibrary keeps the theme filter and lists entries without an embedding after the ranked ones", async () => {
  const store = new MemoryInspirationStore();
  const ids = await seed(store);
  const entries = await store.listLibrary();
  assert.deepEqual(rankLibrary(entries, [ids[0]], "").map((entry) => entry.inspiration.id), [ids[0], ids[2], ids[1]]);
  assert.deepEqual(rankLibrary(entries, [ids[0]], "video"), []);
});

test("cosine similarity and OpenAI's embeddings answer", async () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1, 0], [1, 0, 0]), 0);
  const requests: { url: string; body: unknown }[] = [];
  const embed = createOpenAIEmbedder({
    apiKey: "sk",
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return Response.json({ data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] });
    },
  });
  assert.deepEqual(await embed(["a", "b"]), [[1, 0], [0, 1]]);
  assert.deepEqual(requests, [{ url: "https://api.openai.com/v1/embeddings", body: { model: "text-embedding-3-small", input: ["a", "b"] } }]);
  const failing = createOpenAIEmbedder({ apiKey: "sk", fetchImpl: async () => new Response("no", { status: 500 }) });
  await assert.rejects(failing(["a"]), /500/);
});

test("the semantic toggle is behind the idea-lab-launch flag", () => {
  assert.equal(ideaLabLaunchEnabled({ FEATURE_FLAG_IDEA_LAB_LAUNCH: "false" }), false);
  assert.equal(ideaLabLaunchEnabled({ FEATURE_FLAG_IDEA_LAB: "true", FEATURE_FLAG_IDEA_LAB_LAUNCH: "true" }), true);
  assert.match(readFileSync("src/app/(app)/idea-lab/page.tsx", "utf8"), /semanticSearch=\{ideaLabLaunchEnabled\(\) \? semanticIdeaLabSearchAction : undefined\}/);
  assert.match(readFileSync("src/app/(app)/actions-impl/ideas.ts", "utf8"), /export async function semanticIdeaLabSearchAction\(query: string\): Promise<SemanticSearchResult> \{\n\s+await ownerId\(\);\n\s+if \(!ideaLabLaunchEnabled\(\)\) return \{ error:/);
  const off = renderToStaticMarkup(createElement(IdeaLabLibrary, { entries: [], now: 0 }));
  assert.doesNotMatch(off, /Semantic search|type="checkbox"/);
});

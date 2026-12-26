import assert from "node:assert/strict";
import test from "node:test";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { ModelRegistry, type ModelGateway } from "@/lib/council/providers";
import type { SqlClient } from "@/lib/council/sql";
import { CONTROL_POSTGRES_SCHEMA_STATEMENTS } from "@/lib/control-plane/store/postgres-store";
import { ANALYST_OUTPUT_SCHEMA, analystModelId, createGatewayAnalyst, IDEA_LAB_ANALYSIS_FIELDS, IDEA_LAB_THEMES, parseAnalystOutput, parseIdeaLabAnalysis, type Analyst, type AnalystInput, type AnalystOutput } from "./analyst";
import { downloadInstagramMedia, parseInstagramPage, type DownloadedMedia, type InstagramPost } from "./media";
import { processIdeaLabResponse, processInspirations, type InspirationProcessorDeps } from "./processor";
import { MAX_ANALYSIS_ATTEMPTS, MemoryInspirationStore, PostgresInspirationStore, type IdeaLabStore } from "./store";

const SECRET = "cron-secret-123";
const REEL = "https://www.instagram.com/reel/DAbc123_xY/";
const NOW = new Date("2026-10-11T08:00:00.000Z");
const OUTPUT: AnalystOutput = {
  summary: "Un créateur montre un agent qui trie ses emails. Il le branche sur Gmail. Il gagne une heure par jour.",
  core_idea: "Un agent IA qui trie les emails entrants à la place de l'utilisateur.",
  ai_tech: ["GPT", "n8n"],
  themes: ["automation", "productivity"],
  hook_reason: "La promesse d'une heure gagnée par jour dès la première seconde.",
  uncertain: false,
};
const POST: InstagramPost = { caption: "Mon agent trie mes mails", author: "creator.ai", videoUrl: "https://cdn.example/video.mp4" };
const MEDIA: DownloadedMedia = { media: new Blob(["mp4"]), filename: "video.mp4" };

interface Calls {
  analyst: AnalystInput[];
  downloads: number;
  transcriptions: number;
}

function deps(store: IdeaLabStore, overrides: Partial<InspirationProcessorDeps> = {}, transcript = "Voici comment mon agent trie mes emails avec GPT et n8n.") {
  const calls: Calls = { analyst: [], downloads: 0, transcriptions: 0 };
  const analyst: Analyst = async (input) => {
    calls.analyst.push(input);
    return { output: { ...OUTPUT }, model: "claude-haiku-4-5" };
  };
  const resolved: InspirationProcessorDeps = {
    store,
    fetchPost: async () => ({ ...POST }),
    downloadMedia: async () => {
      calls.downloads += 1;
      return MEDIA;
    },
    transcribe: async () => {
      calls.transcriptions += 1;
      return transcript;
    },
    analyst,
    now: () => NOW,
    ...overrides,
  };
  return { deps: resolved, calls };
}

async function withDatabase(run: (store: PostgresInspirationStore, client: SqlClient) => Promise<void>) {
  const handle = await createPgliteSqlClient();
  try {
    for (const statement of CONTROL_POSTGRES_SCHEMA_STATEMENTS) await handle.client.query(statement);
    await run(new PostgresInspirationStore(handle.client), handle.client);
  } finally {
    await handle.close();
  }
}

async function inspirationRow(client: SqlClient) {
  const rows = await client.query<{ id: string; status: string; attempts: number; last_error: string | null; caption: string | null; author: string | null }>(
    `SELECT id, status, attempts, last_error, caption, author FROM idea_lab_inspirations`,
  );
  assert.equal(rows.length, 1);
  return rows[0];
}

async function analysisRows(client: SqlClient) {
  const rows = await client.query<Record<string, unknown>>(`SELECT * FROM idea_lab_analyses`);
  return rows.map((row): Record<string, unknown> => ({ ...row, created_at: new Date(row.created_at as string).toISOString() }));
}

test("the cron route without the cron authorization answers 401 and processes nothing", async () => {
  const store = new MemoryInspirationStore();
  await store.addInspiration({ sourceUrl: REEL, platform: "instagram" });
  const { deps: resolved, calls } = deps(store);
  let resolvedDeps = 0;
  const factory = () => {
    resolvedDeps += 1;
    return resolved;
  };
  for (const authorization of [undefined, "", "Bearer wrong", SECRET]) {
    const response = await processIdeaLabResponse(factory, SECRET, authorization ?? null);
    assert.equal(response.status, 401, String(authorization));
  }
  assert.equal((await processIdeaLabResponse(factory, undefined, `Bearer ${SECRET}`)).status, 503);
  assert.equal(resolvedDeps, 0);
  assert.equal(calls.analyst.length, 0);
  assert.equal((await store.listInspirations())[0].status, "received");
});

test("with the cron authorization, a received inspiration with a transcript ends analyzed with one schema-valid analysis row", async () => {
  await withDatabase(async (store, client) => {
    await store.addInspiration({ sourceUrl: REEL, platform: "instagram", userNote: "Idée pour les PME" });
    const { deps: resolved, calls } = deps(store);
    const response = await processIdeaLabResponse(() => resolved, SECRET, `Bearer ${SECRET}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { analyzed: 1, partial: 0, failed: 0 });

    const inspiration = await inspirationRow(client);
    assert.deepEqual({ ...inspiration, id: undefined }, { id: undefined, status: "analyzed", attempts: 0, last_error: null, caption: POST.caption, author: POST.author });
    const rows = await analysisRows(client);
    assert.equal(rows.length, 1);
    // Besides the analysis, the row holds the semantic search's embedding, null without an embedding model.
    assert.deepEqual(Object.keys(rows[0]).sort(), [...IDEA_LAB_ANALYSIS_FIELDS, "embedding"].sort());
    assert.equal(rows[0].embedding, null);
    const analysis = parseIdeaLabAnalysis(rows[0]);
    assert.deepEqual(analysis, {
      inspiration_id: inspiration.id,
      transcript: "Voici comment mon agent trie mes emails avec GPT et n8n.",
      on_screen_text: "",
      ...OUTPUT,
      model: "claude-haiku-4-5",
      created_at: NOW.toISOString(),
    });
    assert.deepEqual(await store.getAnalysis(inspiration.id), analysis);
    assert.deepEqual(calls.analyst, [{ sourceUrl: REEL, caption: POST.caption, author: POST.author, userNote: "Idée pour les PME", transcript: "Voici comment mon agent trie mes emails avec GPT et n8n." }]);

    // Nothing is left to pick.
    assert.deepEqual(await processInspirations(resolved), { analyzed: 0, partial: 0, failed: 0 });
    assert.equal(calls.analyst.length, 1);
  });
});

test("when the video cannot be downloaded or transcribed, the analysis runs on caption and note and the inspiration ends partial", async () => {
  const failures: Partial<InspirationProcessorDeps>[] = [
    {
      downloadMedia: async () => {
        throw new Error("Instagram answered 403");
      },
    },
    { downloadMedia: async () => undefined },
    {
      transcribe: async () => {
        throw new Error("Transcription failed with HTTP 500");
      },
    },
    { transcribe: undefined },
    {
      fetchPost: async () => {
        throw new Error("login wall");
      },
      downloadMedia: async () => undefined,
    },
  ];
  for (const [index, failure] of failures.entries()) {
    await withDatabase(async (store, client) => {
      await store.addInspiration({ sourceUrl: REEL, platform: "instagram", userNote: "à creuser" });
      const { deps: resolved, calls } = deps(store, failure);
      assert.deepEqual(await processInspirations(resolved), { analyzed: 0, partial: 1, failed: 0 }, `case ${index}`);
      const inspiration = await inspirationRow(client);
      assert.equal(inspiration.status, "partial");
      assert.equal(inspiration.attempts, 0);
      assert.equal(calls.analyst.length, 1);
      assert.equal(calls.analyst[0].transcript, "");
      assert.equal(calls.analyst[0].userNote, "à creuser");
      const rows = await analysisRows(client);
      assert.equal(rows.length, 1);
      const analysis = parseIdeaLabAnalysis(rows[0]);
      assert.equal(analysis.transcript, "");
      assert.equal(analysis.uncertain, true);
    });
  }
});

test("with an empty transcript the stored analysis has uncertain = true, even when the model says otherwise", async () => {
  await withDatabase(async (store, client) => {
    await store.addInspiration({ sourceUrl: REEL, platform: "instagram" });
    const { deps: resolved, calls } = deps(store, {}, "   ");
    assert.deepEqual(await processInspirations(resolved), { analyzed: 0, partial: 1, failed: 0 });
    assert.equal(calls.transcriptions, 1);
    const [row] = await analysisRows(client);
    assert.equal(row.transcript, "");
    assert.equal(row.uncertain, true);
  });
});

test("when the Analyst throws, the inspiration fails with its error and attempt counted, and after 3 failures the cron no longer picks it", async () => {
  await withDatabase(async (store, client) => {
    await store.addInspiration({ sourceUrl: REEL, platform: "instagram" });
    let analystCalls = 0;
    const { deps: resolved } = deps(store, {
      analyst: async () => {
        analystCalls += 1;
        throw new Error(`model overloaded #${analystCalls}`);
      },
    });
    for (let attempt = 1; attempt <= MAX_ANALYSIS_ATTEMPTS; attempt += 1) {
      const response = await processIdeaLabResponse(() => resolved, SECRET, `Bearer ${SECRET}`);
      assert.deepEqual(await response.json(), { analyzed: 0, partial: 0, failed: 1 });
      const inspiration = await inspirationRow(client);
      assert.equal(inspiration.status, "failed");
      assert.equal(inspiration.attempts, attempt);
      assert.equal(inspiration.last_error, `model overloaded #${attempt}`);
      // What the page gave is kept for the next attempt.
      assert.equal(inspiration.caption, POST.caption);
    }
    assert.deepEqual(await processInspirations(resolved), { analyzed: 0, partial: 0, failed: 0 });
    assert.equal(analystCalls, MAX_ANALYSIS_ATTEMPTS);
    assert.equal((await inspirationRow(client)).attempts, MAX_ANALYSIS_ATTEMPTS);
    assert.deepEqual(await analysisRows(client), []);
  });
});

test("a failed inspiration under 3 attempts is picked again and can end analyzed", async () => {
  await withDatabase(async (store, client) => {
    await store.addInspiration({ sourceUrl: REEL, platform: "instagram" });
    let fail = true;
    const { deps: resolved } = deps(store);
    const analyst = resolved.analyst;
    resolved.analyst = async (input) => {
      if (fail) throw new Error("timeout");
      return analyst(input);
    };
    assert.deepEqual(await processInspirations(resolved), { analyzed: 0, partial: 0, failed: 1 });
    fail = false;
    assert.deepEqual(await processInspirations(resolved), { analyzed: 1, partial: 0, failed: 0 });
    const inspiration = await inspirationRow(client);
    assert.equal(inspiration.status, "analyzed");
    assert.equal(inspiration.attempts, 1);
    assert.equal(inspiration.last_error, null);
    assert.equal((await analysisRows(client)).length, 1);
  });
});

test("an inspiration in processing, analyzed or partial is not picked, and claims go oldest first one at a time", async () => {
  await withDatabase(async (store, client) => {
    for (const code of ["A1", "B2", "C3"]) await store.addInspiration({ sourceUrl: `https://www.instagram.com/reel/${code}/`, platform: "instagram" });
    await client.query(`UPDATE idea_lab_inspirations SET received_at = received_at - (CASE source_url WHEN 'https://www.instagram.com/reel/A1/' THEN INTERVAL '2 minutes' WHEN 'https://www.instagram.com/reel/B2/' THEN INTERVAL '1 minute' ELSE INTERVAL '0' END)`);
    const first = await store.claimNextInspiration(MAX_ANALYSIS_ATTEMPTS);
    const second = await store.claimNextInspiration(MAX_ANALYSIS_ATTEMPTS);
    assert.equal(first?.sourceUrl, "https://www.instagram.com/reel/A1/");
    assert.equal(first?.status, "processing");
    assert.equal(second?.sourceUrl, "https://www.instagram.com/reel/B2/");
    await client.query(`UPDATE idea_lab_inspirations SET status = 'partial' WHERE source_url = 'https://www.instagram.com/reel/C3/'`);
    assert.equal(await store.claimNextInspiration(MAX_ANALYSIS_ATTEMPTS), undefined);
  });
});

test("the memory store follows the same transitions", async () => {
  const store = new MemoryInspirationStore();
  await store.addInspiration({ sourceUrl: REEL, platform: "instagram" });
  const failing = deps(store, {
    analyst: async () => {
      throw new Error("boom");
    },
  });
  for (let attempt = 0; attempt < MAX_ANALYSIS_ATTEMPTS; attempt += 1) await processInspirations(failing.deps);
  const [inspiration] = await store.listInspirations();
  assert.equal(inspiration.status, "failed");
  assert.equal(inspiration.attempts, MAX_ANALYSIS_ATTEMPTS);
  assert.equal(inspiration.lastError, "boom");
  assert.equal(await store.claimNextInspiration(MAX_ANALYSIS_ATTEMPTS), undefined);

  await store.addInspiration({ sourceUrl: "https://www.instagram.com/p/Other/", platform: "instagram" });
  assert.deepEqual(await processInspirations(deps(store).deps), { analyzed: 1, partial: 0, failed: 0 });
  const analyzed = (await store.listInspirations()).find((candidate) => candidate.status === "analyzed");
  assert.ok(analyzed);
  assert.equal(parseIdeaLabAnalysis(await store.getAnalysis(analyzed.id)).inspiration_id, analyzed.id);
});

test("no configured model answers 503 once authenticated, and a broken store answers 500", async () => {
  assert.equal((await processIdeaLabResponse(() => undefined, SECRET, `Bearer ${SECRET}`)).status, 503);
  const store = new MemoryInspirationStore();
  store.claimNextInspiration = async () => {
    throw new Error("database down");
  };
  assert.equal((await processIdeaLabResponse(() => deps(store).deps, SECRET, `Bearer ${SECRET}`)).status, 500);
});

test("the Analyst's output is checked against its schema", () => {
  assert.deepEqual(parseAnalystOutput(OUTPUT), OUTPUT);
  assert.deepEqual(ANALYST_OUTPUT_SCHEMA.required, ["summary", "core_idea", "ai_tech", "themes", "hook_reason", "uncertain"]);
  assert.throws(() => parseAnalystOutput({ ...OUTPUT, themes: ["astrology"] }), /outside the list/);
  assert.throws(() => parseAnalystOutput({ ...OUTPUT, uncertain: "no" }), /uncertain/);
  assert.throws(() => parseAnalystOutput({ ...OUTPUT, summary: "" }), /summary/);
  assert.throws(() => parseAnalystOutput({ ...OUTPUT, extra: 1 }), /unexpected/);
  const { ai_tech: _dropped, ...missing } = OUTPUT;
  assert.throws(() => parseAnalystOutput(missing), /ai_tech/);
  assert.ok(IDEA_LAB_THEMES.includes("automation"));
});

test("the gateway Analyst calls the chosen fast model with the strict schema and the no-invention rule", async () => {
  const requests: { modelId: string; request: Parameters<ModelGateway["invoke"]>[1] }[] = [];
  const gateway = {
    invoke: async (modelId: string, request: Parameters<ModelGateway["invoke"]>[1]) => {
      requests.push({ modelId, request });
      return { output: OUTPUT, model: "claude-haiku-4-5", requestedModel: "claude-haiku-4-5" };
    },
  } as unknown as Pick<ModelGateway, "invoke">;
  const analyst = createGatewayAnalyst(gateway, "claude.haiku-4-5");
  const result = await analyst({ sourceUrl: REEL, caption: null, author: "creator.ai", userNote: "note", transcript: "" });
  assert.deepEqual(result, { output: OUTPUT, model: "claude-haiku-4-5" });
  const [{ modelId, request }] = requests;
  assert.equal(modelId, "claude.haiku-4-5");
  assert.equal(request.response?.strict, true);
  assert.equal(request.response?.schema, ANALYST_OUTPUT_SCHEMA);
  assert.match(request.system, /Invent nothing/);
  assert.match(request.system, /uncertain to true when the transcript is empty/);
  assert.match(request.user, /Transcript:\n\(empty/);

  const registry = (ids: string[]) => new ModelRegistry(ids.map((id) => ({ id, label: id, provider: "anthropic" as const, model: id, family: id, capabilities: { structuredOutput: true, reasoningEffort: false, temperature: true } })));
  assert.equal(analystModelId(registry(["claude.opus-5-5", "claude.haiku-4-5"]), {}), "claude.haiku-4-5");
  assert.equal(analystModelId(registry(["claude.opus-5-5"]), {}), "claude.opus-5-5");
  assert.equal(analystModelId(registry(["claude.opus-5-5", "claude.haiku-4-5"]), { IDEA_LAB_ANALYST_MODEL: "claude.opus-5-5" }), "claude.opus-5-5");
  assert.equal(analystModelId(registry([]), {}), undefined);
});

test("parseInstagramPage reads caption, author and video from the Open Graph tags", () => {
  const html = `<html><head>
    <meta property="og:title" content="Creator on Instagram: &quot;Mon agent trie mes mails&quot;" />
    <meta property="og:description" content="1,234 likes, 56 comments - creator.ai on October 1, 2026: &quot;Mon agent trie mes mails &#x1F916;&quot;. " />
    <meta property="og:video:secure_url" content="https://cdn.example/v.mp4?x=1&amp;y=2" />
  </head></html>`;
  assert.deepEqual(parseInstagramPage(html), { caption: "Mon agent trie mes mails 🤖", author: "creator.ai", videoUrl: "https://cdn.example/v.mp4?x=1&y=2", imageUrl: null });
  assert.equal(parseInstagramPage(html.replace("</head>", `<meta property="og:image" content="https://cdn.example/cover.jpg" /></head>`)).imageUrl, "https://cdn.example/cover.jpg");
  assert.deepEqual(parseInstagramPage("<html><title>Login • Instagram</title></html>"), { caption: null, author: null, videoUrl: null, imageUrl: null });
});

test("downloadInstagramMedia downloads the video, and skips a post without one or a file too large", async () => {
  const fetchImpl = (async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "video/mp4" } })) as unknown as typeof fetch;
  const media = await downloadInstagramMedia(POST, fetchImpl);
  assert.equal(media?.filename, "video.mp4");
  assert.equal(media?.media.size, 3);
  assert.equal(await downloadInstagramMedia({ ...POST, videoUrl: null }, fetchImpl), undefined);
  const huge = (async () => new Response("x", { headers: { "content-length": String(100 * 1024 * 1024) } })) as unknown as typeof fetch;
  assert.equal(await downloadInstagramMedia(POST, huge), undefined);
  const denied = (async () => new Response("no", { status: 403 })) as unknown as typeof fetch;
  await assert.rejects(downloadInstagramMedia(POST, denied), /403/);
});

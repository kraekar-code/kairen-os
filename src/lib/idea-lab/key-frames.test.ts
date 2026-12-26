import assert from "node:assert/strict";
import test from "node:test";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { ModelRegistry, type ModelGateway } from "@/lib/council/providers";
import type { SqlClient } from "@/lib/council/sql";
import { CONTROL_POSTGRES_SCHEMA_STATEMENTS } from "@/lib/control-plane/store/postgres-store";
import { analystUserMessage, createGatewayAnalyst, parseIdeaLabAnalysis, type Analyst, type AnalystInput, type AnalystOutput } from "./analyst";
import { coverKeyFrames, createGatewayOnScreenTextReader, keyFrameDeps, MAX_KEY_FRAMES, ON_SCREEN_TEXT_SCHEMA, type KeyFrameDeps } from "./key-frames";
import type { DownloadedMedia, InstagramPost } from "./media";
import { processInspirations, type InspirationProcessorDeps } from "./processor";
import { MemoryInspirationStore, PostgresInspirationStore, type IdeaLabStore } from "./store";

const REEL = "https://www.instagram.com/reel/KeyFrames1/";
const POST: InstagramPost = { caption: "🎵", author: "creator.ai", videoUrl: "https://cdn.example/video.mp4", imageUrl: "https://cdn.example/cover.jpg" };
const MEDIA: DownloadedMedia = { media: new Blob(["mp4"]), filename: "video.mp4" };
const FRAMES = ["https://frames.example/1.jpg", "https://frames.example/2.jpg", "https://frames.example/3.jpg"];
const ON_SCREEN = "3 agents IA qui remplacent ton assistant\n1. Tri des emails avec n8n";
const OUTPUT: AnalystOutput = {
  summary: "Une vidéo musicale liste trois agents IA. Le premier trie les emails. Le texte à l'écran porte tout le propos.",
  core_idea: "Des agents IA qui remplacent un assistant.",
  ai_tech: ["n8n"],
  themes: ["automation"],
  hook_reason: "Une liste promise dès le premier écran.",
  uncertain: false,
};

interface Calls {
  analyst: AnalystInput[];
  extracted: DownloadedMedia[];
  read: (readonly string[])[];
}

/** A music-only video by default: downloaded, its transcript empty, its key frames read by a mocked multimodal model. */
function deps(store: IdeaLabStore, overrides: Partial<InspirationProcessorDeps> = {}, keyFrameOverrides: Partial<KeyFrameDeps> = {}) {
  const calls: Calls = { analyst: [], extracted: [], read: [] };
  const analyst: Analyst = async (input) => {
    calls.analyst.push(input);
    return { output: { ...OUTPUT }, model: "claude-haiku-4-5" };
  };
  const resolved: InspirationProcessorDeps = {
    store,
    fetchPost: async () => ({ ...POST }),
    downloadMedia: async () => MEDIA,
    transcribe: async () => "",
    analyst,
    keyFrames: {
      extractKeyFrames: async (media) => {
        calls.extracted.push(media);
        return FRAMES;
      },
      readOnScreenText: async (frames) => {
        calls.read.push(frames);
        return `  ${ON_SCREEN}  `;
      },
      ...keyFrameOverrides,
    },
    now: () => new Date("2026-10-11T08:00:00.000Z"),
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

test("for a downloaded video, the analysis stores the on_screen_text the multimodal model read on its key frames", async () => {
  await withDatabase(async (store, client) => {
    await store.addInspiration({ sourceUrl: REEL, platform: "instagram" });
    const { deps: resolved, calls } = deps(store);
    assert.deepEqual(await processInspirations(resolved), { analyzed: 0, partial: 1, failed: 0 });
    assert.deepEqual(calls.extracted, [MEDIA]);
    assert.deepEqual(calls.read, [FRAMES]);
    assert.equal(calls.analyst[0].onScreenText, ON_SCREEN);
    assert.equal(calls.analyst[0].transcript, "");

    const [row] = await client.query<Record<string, unknown>>(`SELECT * FROM idea_lab_analyses`);
    assert.equal(row.on_screen_text, ON_SCREEN);
    const analysis = parseIdeaLabAnalysis({ ...row, created_at: new Date(row.created_at as string).toISOString() });
    assert.equal(analysis.on_screen_text, ON_SCREEN);
    assert.deepEqual(await store.getAnalysis(analysis.inspiration_id), analysis);
    assert.equal((await store.listLibrary())[0].analysis?.on_screen_text, ON_SCREEN);
  });
});

test("with an empty transcript and non-empty on_screen_text, the analysis is not uncertain", async () => {
  await withDatabase(async (store, client) => {
    await store.addInspiration({ sourceUrl: REEL, platform: "instagram" });
    await processInspirations(deps(store).deps);
    const [row] = await client.query<{ transcript: string; on_screen_text: string; uncertain: boolean }>(`SELECT transcript, on_screen_text, uncertain FROM idea_lab_analyses`);
    assert.deepEqual(row, { transcript: "", on_screen_text: ON_SCREEN, uncertain: false });
  });
});

test("with an empty transcript and empty on_screen_text, the analysis stays uncertain even when the model says otherwise", async () => {
  const store = new MemoryInspirationStore();
  const added = await store.addInspiration({ sourceUrl: REEL, platform: "instagram" });
  assert.ok(added);
  await processInspirations(deps(store, {}, { readOnScreenText: async () => "   " }).deps);
  const analysis = await store.getAnalysis(added.id);
  assert.equal(analysis?.on_screen_text, "");
  assert.equal(analysis?.uncertain, true);
});

test("with a transcript, the analysis follows the model's uncertain and keeps the on-screen text alongside", async () => {
  const store = new MemoryInspirationStore();
  const added = await store.addInspiration({ sourceUrl: REEL, platform: "instagram" });
  assert.ok(added);
  const { deps: resolved, calls } = deps(store, { transcribe: async () => "Voici trois agents." });
  assert.deepEqual(await processInspirations(resolved), { analyzed: 1, partial: 0, failed: 0 });
  const analysis = await store.getAnalysis(added.id);
  assert.deepEqual({ transcript: analysis?.transcript, on_screen_text: analysis?.on_screen_text, uncertain: analysis?.uncertain }, { transcript: "Voici trois agents.", on_screen_text: ON_SCREEN, uncertain: false });
  assert.equal(calls.read.length, 1);
});

test("key frames are extracted only for a downloaded video, and are skipped without error otherwise", async () => {
  const cases: Partial<InspirationProcessorDeps>[] = [
    { downloadMedia: async () => undefined },
    {
      downloadMedia: async () => {
        throw new Error("Instagram answered 403");
      },
    },
    { keyFrames: undefined },
  ];
  for (const [index, override] of cases.entries()) {
    const store = new MemoryInspirationStore();
    const added = await store.addInspiration({ sourceUrl: REEL, platform: "instagram" });
    assert.ok(added);
    const { deps: resolved, calls } = deps(store, override);
    assert.deepEqual(await processInspirations(resolved), { analyzed: 0, partial: 1, failed: 0 }, `case ${index}`);
    assert.equal(calls.extracted.length, 0, `case ${index}`);
    assert.equal(calls.read.length, 0, `case ${index}`);
    assert.equal(calls.analyst[0].onScreenText, undefined, `case ${index}`);
    const analysis = await store.getAnalysis(added.id);
    assert.equal(analysis?.on_screen_text, "", `case ${index}`);
    assert.equal(analysis?.uncertain, true, `case ${index}`);
  }
});

test("a failing extraction or model, or no frame at all, leaves on_screen_text empty and the inspiration is still analysed", async () => {
  const failures: Partial<KeyFrameDeps>[] = [
    {
      extractKeyFrames: async () => {
        throw new Error("no decoder");
      },
    },
    {
      readOnScreenText: async () => {
        throw new Error("model overloaded");
      },
    },
    { extractKeyFrames: async () => [] },
  ];
  for (const [index, failure] of failures.entries()) {
    const store = new MemoryInspirationStore();
    const added = await store.addInspiration({ sourceUrl: REEL, platform: "instagram" });
    assert.ok(added);
    assert.deepEqual(await processInspirations(deps(store, {}, failure).deps), { analyzed: 0, partial: 1, failed: 0 }, `case ${index}`);
    const analysis = await store.getAnalysis(added.id);
    assert.equal(analysis?.on_screen_text, "", `case ${index}`);
    assert.equal(analysis?.uncertain, true, `case ${index}`);
  }
});

test("at most MAX_KEY_FRAMES frames are sent to the model", async () => {
  const store = new MemoryInspirationStore();
  await store.addInspiration({ sourceUrl: REEL, platform: "instagram" });
  const many = Array.from({ length: MAX_KEY_FRAMES + 3 }, (_, index) => `https://frames.example/${index}.jpg`);
  const { deps: resolved, calls } = deps(store, {}, {
    extractKeyFrames: async () => many,
    readOnScreenText: async (frames) => {
      calls.read.push(frames);
      return ON_SCREEN;
    },
  });
  await processInspirations(resolved);
  assert.deepEqual(calls.read, [many.slice(0, MAX_KEY_FRAMES)]);
});

function gatewayRecording(output: unknown) {
  const requests: { modelId: string; request: Parameters<ModelGateway["invoke"]>[1] }[] = [];
  const registry = new ModelRegistry(
    ["claude.haiku-4-5", "claude.opus-5-5"].map((id) => ({ id, label: id, provider: "anthropic" as const, model: id, family: id, capabilities: { structuredOutput: true, reasoningEffort: false, temperature: true } })),
  );
  const gateway = {
    registry,
    invoke: async (modelId: string, request: Parameters<ModelGateway["invoke"]>[1]) => {
      requests.push({ modelId, request });
      return { output, model: modelId, requestedModel: modelId };
    },
  } as unknown as Pick<ModelGateway, "invoke" | "registry">;
  return { gateway, requests };
}

test("the gateway reader sends the frames as images with a strict schema and returns the trimmed text", async () => {
  const { gateway, requests } = gatewayRecording({ on_screen_text: ` ${ON_SCREEN} ` });
  assert.equal(await createGatewayOnScreenTextReader(gateway, "claude.haiku-4-5")(FRAMES), ON_SCREEN);
  const [{ modelId, request }] = requests;
  assert.equal(modelId, "claude.haiku-4-5");
  assert.deepEqual(request.images, FRAMES);
  assert.equal(request.response?.schema, ON_SCREEN_TEXT_SCHEMA);
  assert.equal(request.response?.strict, true);
  const { gateway: broken } = gatewayRecording({ text: 1 });
  await assert.rejects(createGatewayOnScreenTextReader(broken, "claude.haiku-4-5")(FRAMES), /on_screen_text/);
});

test("the Analyst is given the on-screen text, and told it stands in for an empty transcript", async () => {
  const input: AnalystInput = { sourceUrl: REEL, caption: null, author: null, userNote: null, transcript: "" };
  assert.doesNotMatch(analystUserMessage(input), /On-screen text/);
  assert.match(analystUserMessage({ ...input, onScreenText: ON_SCREEN }), /On-screen text \(read on the video's key frames\):\n3 agents IA/);

  const { gateway, requests } = gatewayRecording(OUTPUT);
  const analyst = createGatewayAnalyst(gateway, "claude.haiku-4-5");
  await analyst(input);
  await analyst({ ...input, onScreenText: ON_SCREEN });
  assert.match(requests[0].request.system, /uncertain to true when the transcript is empty/);
  assert.doesNotMatch(requests[0].request.system, /on-screen text/i);
  assert.match(requests[1].request.system, /does not make the analysis uncertain when the on-screen text/);
  assert.match(requests[1].request.user, /On-screen text/);
});

test("key frames are read only while the idea-lab-launch flag is on", () => {
  const { gateway } = gatewayRecording(OUTPUT);
  assert.equal(keyFrameDeps(gateway, { FEATURE_FLAG_IDEA_LAB_LAUNCH: "false" }), undefined);
  const on = keyFrameDeps(gateway, { FEATURE_FLAG_IDEA_LAB: "true", FEATURE_FLAG_IDEA_LAB_LAUNCH: "true" });
  assert.ok(on);
  assert.equal(on.extractKeyFrames, coverKeyFrames);
  assert.equal(keyFrameDeps(gateway, { FEATURE_FLAG_IDEA_LAB: "true", FEATURE_FLAG_IDEA_LAB_LAUNCH: "true", IDEA_LAB_KEY_FRAMES_MODEL: "missing.model" }), undefined);
});

test("the cover key frame is the post's og:image, when it names one", async () => {
  assert.deepEqual(await coverKeyFrames(MEDIA, POST), ["https://cdn.example/cover.jpg"]);
  assert.deepEqual(await coverKeyFrames(MEDIA, { ...POST, imageUrl: null }), []);
});

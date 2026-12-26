import { providerKey } from "@/lib/ai-providers";
import type { ServiceCallRecorder } from "@/lib/control-plane/service-calls";
import type { CouncilLogger } from "@/lib/council/logger";
import type { DataMigration } from "@/lib/council/schema-migration";
import type { SqlClient } from "@/lib/council/sql";
import type { FetchLike } from "@/lib/speech/transcription";
import type { IdeaLabAnalysis } from "./analyst";
import { errorMessage } from "@/lib/error-message";

/**
 * Idea Lab's semantic search (Mission #257): each analysis carries an
 * embedding of its meaning in `idea_lab_analyses.embedding`, a JSON vector
 * (pgvector is not assumed on Kairen's Neon database). It is written with
 * new analyses, backfilled for the others by the data migration
 * `0002_fill_idea_lab_analysis_embeddings` and by the processing queue, and
 * the library's "Semantic search" toggle ranks the inspirations by cosine
 * similarity to the query: in SQL when the `vector` extension is installed,
 * else in the app.
 */

/** One vector per text, in the same order; may throw. */
export type Embedder = (texts: readonly string[]) => Promise<number[][]>;

/** Rows embedded per call to the embedding model. */
export const EMBEDDING_BATCH_SIZE = 50;

const OPENAI_EMBEDDINGS_URL = "https://api.openai.com/v1/embeddings";
const DEFAULT_EMBEDDING_MODEL = "text-embedding-3-small";
const EMBEDDING_TIMEOUT_MS = 30_000;

/** The fields an analysis's meaning is read from. */
export type EmbeddedAnalysis = Pick<IdeaLabAnalysis, "core_idea" | "summary" | "hook_reason" | "ai_tech" | "themes">;

/** The text embedded for an analysis: its core idea first, then summary, hook, technologies and themes. */
export function analysisEmbeddingText(analysis: EmbeddedAnalysis): string {
  return [analysis.core_idea, analysis.summary, analysis.hook_reason, analysis.ai_tech.join(", "), analysis.themes.join(", ")]
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n");
}

/** Cosine similarity of two vectors; 0 when their lengths differ or one is null. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index += 1) {
    dot += a[index] * b[index];
    normA += a[index] * a[index];
    normB += b[index] * b[index];
  }
  return normA && normB ? dot / Math.sqrt(normA * normB) : 0;
}

/** The ids of `candidates`, most similar to `query` first; ties keep the given order. */
export function rankBySimilarity(query: readonly number[], candidates: readonly { id: string; embedding: readonly number[] }[]): string[] {
  return candidates
    .map((candidate, index) => ({ id: candidate.id, index, score: cosineSimilarity(query, candidate.embedding) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((candidate) => candidate.id);
}

/** A stored embedding (JSONB, or its text) as numbers; undefined when it is not a vector. */
export function decodeEmbedding(value: unknown): number[] | undefined {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((item) => typeof item === "number" && Number.isFinite(item))) return undefined;
  return parsed as number[];
}

/** OpenAI's embeddings endpoint. */
export function createOpenAIEmbedder(options: { apiKey: string; model?: string; fetchImpl?: FetchLike; record?: ServiceCallRecorder }): Embedder {
  const fetchImpl = options.fetchImpl ?? fetch;
  const model = options.model ?? DEFAULT_EMBEDDING_MODEL;
  return async (texts) => {
    if (texts.length === 0) return [];
    const startedAt = Date.now();
    const response = await fetchImpl(OPENAI_EMBEDDINGS_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, input: texts.map((text) => text || " ") }),
      signal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS),
    });
    if (!response.ok) {
      await options.record?.({ provider: "openai", model, purpose: "idea_lab_embedding", outcome: "failed", errorCode: `http_${response.status}`, latencyMs: Date.now() - startedAt });
      throw new Error(`The embedding model answered ${response.status}`);
    }
    const body = (await response.json()) as { data?: { index?: number; embedding?: unknown }[]; usage?: { prompt_tokens?: number } };
    await options.record?.({ provider: "openai", model, purpose: "idea_lab_embedding", outcome: "succeeded", latencyMs: Date.now() - startedAt, inputTokens: body.usage?.prompt_tokens ?? 0, outputTokens: 0 });
    const vectors: number[][] = [];
    for (const item of body.data ?? []) {
      const vector = decodeEmbedding(item.embedding);
      if (vector && typeof item.index === "number") vectors[item.index] = vector;
    }
    if (vectors.length !== texts.length || vectors.some((vector) => !vector)) throw new Error("The embedding model returned no vector for some texts");
    return vectors;
  };
}

/** The embedding model: OpenAI's (IDEA_LAB_EMBEDDING_MODEL, else text-embedding-3-small) once OPENAI_API_KEY is set; undefined otherwise. */
export function embedderFromEnv(env: Readonly<Record<string, string | undefined>> = process.env, fetchImpl?: FetchLike, record?: ServiceCallRecorder): Embedder | undefined {
  const apiKey = providerKey(env, "openai");
  if (!apiKey) return undefined;
  return createOpenAIEmbedder({ apiKey, model: env.IDEA_LAB_EMBEDDING_MODEL?.trim() || undefined, fetchImpl, record });
}

interface PendingRow extends Record<string, unknown> {
  inspiration_id: string;
  core_idea: string;
  summary: string;
  hook_reason: string;
  ai_tech: unknown;
  themes: unknown;
}

function list(value: unknown): string[] {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  return Array.isArray(parsed) ? parsed.map(String) : [];
}

/**
 * Fills the embedding of every analysis that has none, a batch at a time, and
 * returns how many it filled. Only rows without an embedding are read or
 * written, so a second run (or one after a cut-off run) changes nothing it
 * already filled. A failing embedding call stops it with the error.
 */
export async function fillMissingEmbeddings(client: SqlClient, embed: Embedder, batchSize = EMBEDDING_BATCH_SIZE): Promise<number> {
  let filled = 0;
  for (;;) {
    const rows = await client.query<PendingRow>(
      `SELECT inspiration_id, core_idea, summary, hook_reason, ai_tech, themes FROM idea_lab_analyses
       WHERE embedding IS NULL ORDER BY inspiration_id LIMIT $1`,
      [batchSize],
    );
    if (rows.length === 0) return filled;
    const vectors = await embed(rows.map((row) => analysisEmbeddingText({ ...row, ai_tech: list(row.ai_tech), themes: list(row.themes) as EmbeddedAnalysis["themes"] })));
    const updated = await client.query(
      `UPDATE idea_lab_analyses a SET embedding = v.embedding
       FROM jsonb_to_recordset($1::jsonb) AS v(id TEXT, embedding JSONB)
       WHERE a.inspiration_id = v.id AND a.embedding IS NULL
       RETURNING a.inspiration_id`,
      [JSON.stringify(rows.map((row, index) => ({ id: row.inspiration_id, embedding: vectors[index] })))],
    );
    filled += updated.length;
    // Every row read is now filled (here or by a concurrent run): a short batch was the last.
    if (rows.length < batchSize) return filled;
  }
}

/** The longest query the semantic search embeds. */
export const MAX_SEMANTIC_QUERY_LENGTH = 500;

/** What the library's semantic search answers: inspiration ids, most similar first, or why it could not rank. */
export type SemanticSearchResult = { ids: string[] } | { error: string };

/** Ranks the inspirations by similarity to `query`, embedded with `embed`; an error when there is no model, no query or the model fails. */
export async function semanticSearch(store: { rankBySimilarity(query: readonly number[]): Promise<string[]> }, embed: Embedder | undefined, query: string): Promise<SemanticSearchResult> {
  const text = query.trim().slice(0, MAX_SEMANTIC_QUERY_LENGTH);
  if (!text) return { ids: [] };
  if (!embed) return { error: "Semantic search needs an embedding model (OPENAI_API_KEY)." };
  try {
    const [vector] = await embed([text]);
    if (!vector) return { error: "The embedding model returned nothing for this search." };
    return { ids: await store.rankBySimilarity(vector) };
  } catch {
    return { error: "Couldn’t run the semantic search, try again." };
  }
}

export const EMBEDDING_MIGRATION_ID = "0002_fill_idea_lab_analysis_embeddings";

/**
 * The data migration filling the analyses stored before embeddings existed.
 * Without an embedding model, or when the model fails, it leaves the rows for
 * the processing queue's backfill rather than failing the schema (which would
 * stop every request), and logs why.
 */
export function embeddingBackfillMigration(embedder: () => Embedder | undefined = () => embedderFromEnv(), logger?: CouncilLogger): DataMigration {
  return {
    id: EMBEDDING_MIGRATION_ID,
    async run(client) {
      const embed = embedder();
      if (!embed) {
        logger?.log("warn", "idea_lab.embeddings_skipped", { reason: "No embedding model is configured (OPENAI_API_KEY)" });
        return;
      }
      try {
        const filled = await fillMissingEmbeddings(client, embed);
        if (filled) logger?.log("info", "idea_lab.embeddings_filled", { filled });
      } catch (error) {
        logger?.log("warn", "idea_lab.embeddings_unfinished", { message: errorMessage(error) });
      }
    },
  };
}

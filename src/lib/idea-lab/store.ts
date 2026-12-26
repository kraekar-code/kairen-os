import { randomUUID } from "node:crypto";
import type { SqlClient } from "@/lib/council/sql";
import type { IdeaLabAnalysis, IdeaLabTheme } from "./analyst";
import { analysisEmbeddingText, decodeEmbedding, fillMissingEmbeddings, rankBySimilarity, type Embedder } from "./embeddings";

/**
 * Idea Lab's inspirations: one row per video the owner shared, in
 * `idea_lab_inspirations` (created with the control schema, in
 * `postgres-schema.ts`). Only this module reads or writes it.
 */

export const INSPIRATION_STATUSES = ["received", "processing", "analyzed", "partial", "failed"] as const;
export type InspirationStatus = (typeof INSPIRATION_STATUSES)[number];

export interface Inspiration {
  id: string;
  sourceUrl: string;
  platform: string;
  userNote: string | null;
  caption: string | null;
  author: string | null;
  status: InspirationStatus;
  attempts: number;
  lastError: string | null;
  receivedAt: string;
}

export interface NewInspiration {
  sourceUrl: string;
  platform: string;
  userNote?: string;
}

export interface InspirationStore {
  /** Adds the inspiration in status received; undefined when its source_url is already stored. */
  addInspiration(input: NewInspiration): Promise<Inspiration | undefined>;
  listInspirations(): Promise<Inspiration[]>;
}

/** A failed inspiration is tried again until it has failed this many times. */
export const MAX_ANALYSIS_ATTEMPTS = 3;

/** What processing learnt of the post, kept on the inspiration whatever the outcome. */
export interface PostDetails {
  caption: string | null;
  author: string | null;
}

/** The processing queue (`/api/cron/idea-lab`) and the analyses it writes in `idea_lab_analyses`. */
export interface AnalysisStore {
  /**
   * Moves the oldest inspiration due for processing (received, or failed
   * fewer than `maxAttempts` times) to processing and returns it; undefined
   * when none is due. Two runs never claim the same one; `skip` lists those
   * this run already handled, so a failure waits for the next run.
   */
  claimNextInspiration(maxAttempts: number, skip?: readonly string[]): Promise<Inspiration | undefined>;
  /** Stores the analysis (one row per inspiration) with its embedding, null when none was computed, and moves the inspiration to `status`, in one step. */
  completeInspiration(id: string, status: "analyzed" | "partial", post: PostDetails, analysis: IdeaLabAnalysis, embedding?: readonly number[] | null): Promise<void>;
  /** Embeds the analyses that have no embedding yet with `embed`; returns how many it filled (`embeddings.ts`). */
  fillMissingEmbeddings(embed: Embedder): Promise<number>;
  /** Moves the inspiration to failed, counts the attempt and keeps the error. */
  failInspiration(id: string, error: string, post: PostDetails): Promise<void>;
  getAnalysis(inspirationId: string): Promise<IdeaLabAnalysis | undefined>;
}

/** One inspiration with its analysis, null until processing wrote one: what the /idea-lab library shows. */
export interface LibraryEntry {
  inspiration: Inspiration;
  analysis: IdeaLabAnalysis | null;
}

/** The library screen's reads. */
export interface LibraryStore {
  /** Every inspiration with its analysis, newest first. */
  listLibrary(): Promise<LibraryEntry[]>;
  /** One inspiration with its analysis; undefined when no inspiration has this id. */
  getLibraryEntry(id: string): Promise<LibraryEntry | undefined>;
  /** The ids of the inspirations whose analysis has an embedding, the most similar to `query` first: the "Semantic search" toggle. */
  rankBySimilarity(query: readonly number[]): Promise<string[]>;
}

export type IdeaLabStore = InspirationStore & AnalysisStore & LibraryStore;

/** Longest last_error kept. */
const MAX_ERROR_LENGTH = 1_000;

function newInspiration(input: NewInspiration): Inspiration {
  return {
    id: randomUUID(),
    sourceUrl: input.sourceUrl,
    platform: input.platform,
    userNote: input.userNote ?? null,
    caption: null,
    author: null,
    status: "received",
    attempts: 0,
    lastError: null,
    receivedAt: new Date().toISOString(),
  };
}

interface InspirationRow extends Record<string, unknown> {
  id: string;
  source_url: string;
  platform: string;
  user_note: string | null;
  caption: string | null;
  author: string | null;
  status: InspirationStatus;
  attempts: number;
  last_error: string | null;
  received_at: string | Date;
}

function decode(row: InspirationRow): Inspiration {
  return {
    id: row.id,
    sourceUrl: row.source_url,
    platform: row.platform,
    userNote: row.user_note,
    caption: row.caption,
    author: row.author,
    status: row.status,
    attempts: Number(row.attempts),
    lastError: row.last_error,
    receivedAt: new Date(row.received_at).toISOString(),
  };
}

interface AnalysisRow extends Record<string, unknown> {
  inspiration_id: string;
  transcript: string;
  on_screen_text: string | null;
  summary: string;
  core_idea: string;
  ai_tech: unknown;
  themes: unknown;
  hook_reason: string;
  uncertain: boolean;
  model: string;
  created_at: string | Date;
}

function jsonList(value: unknown): string[] {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  return Array.isArray(parsed) ? parsed.map(String) : [];
}

function decodeAnalysis(row: AnalysisRow): IdeaLabAnalysis {
  return {
    inspiration_id: row.inspiration_id,
    transcript: row.transcript,
    on_screen_text: row.on_screen_text ?? "",
    summary: row.summary,
    core_idea: row.core_idea,
    ai_tech: jsonList(row.ai_tech),
    themes: jsonList(row.themes) as IdeaLabTheme[],
    hook_reason: row.hook_reason,
    uncertain: Boolean(row.uncertain),
    model: row.model,
    created_at: new Date(row.created_at).toISOString(),
  };
}

export class PostgresInspirationStore implements IdeaLabStore {
  /** `ready` applies the schema (the control store's `ensureSchema`) before the first query. */
  constructor(
    private readonly client: SqlClient,
    private readonly ready: () => Promise<void> = async () => {},
  ) {}

  async addInspiration(input: NewInspiration): Promise<Inspiration | undefined> {
    await this.ready();
    const inspiration = newInspiration(input);
    const rows = await this.client.query<{ id: string }>(
      `INSERT INTO idea_lab_inspirations (id, source_url, platform, user_note, status, attempts, received_at)
       VALUES ($1, $2, $3, $4, $5, 0, $6)
       ON CONFLICT (source_url) DO NOTHING
       RETURNING id`,
      [inspiration.id, inspiration.sourceUrl, inspiration.platform, inspiration.userNote, inspiration.status, inspiration.receivedAt],
    );
    return rows.length ? inspiration : undefined;
  }

  async listInspirations(): Promise<Inspiration[]> {
    await this.ready();
    const rows = await this.client.query<InspirationRow>(`SELECT * FROM idea_lab_inspirations ORDER BY received_at DESC, id`);
    return rows.map(decode);
  }

  async claimNextInspiration(maxAttempts: number, skip: readonly string[] = []): Promise<Inspiration | undefined> {
    await this.ready();
    const due = `(status = 'received' OR (status = 'failed' AND attempts < $1))`;
    const rows = await this.client.query<InspirationRow>(
      `UPDATE idea_lab_inspirations SET status = 'processing'
       WHERE ${due} AND id = (
         SELECT id FROM idea_lab_inspirations WHERE ${due} AND NOT (id = ANY($2::text[]))
         ORDER BY received_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
       )
       RETURNING *`,
      [maxAttempts, [...skip]],
    );
    return rows[0] ? decode(rows[0]) : undefined;
  }

  async completeInspiration(id: string, status: "analyzed" | "partial", post: PostDetails, analysis: IdeaLabAnalysis, embedding: readonly number[] | null = null): Promise<void> {
    await this.ready();
    // One statement, so the analysis and the status never disagree; a second analysis of the same inspiration replaces the first.
    await this.client.query(
      `WITH analysis AS (
         INSERT INTO idea_lab_analyses (inspiration_id, transcript, summary, core_idea, ai_tech, themes, hook_reason, uncertain, model, created_at, on_screen_text, embedding)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8, $9, $10, $14, $15::jsonb)
         ON CONFLICT (inspiration_id) DO UPDATE SET
           transcript = EXCLUDED.transcript, on_screen_text = EXCLUDED.on_screen_text, summary = EXCLUDED.summary, core_idea = EXCLUDED.core_idea, ai_tech = EXCLUDED.ai_tech,
           themes = EXCLUDED.themes, hook_reason = EXCLUDED.hook_reason, uncertain = EXCLUDED.uncertain, model = EXCLUDED.model, created_at = EXCLUDED.created_at,
           embedding = EXCLUDED.embedding
         RETURNING inspiration_id
       )
       UPDATE idea_lab_inspirations SET status = $11, caption = COALESCE($12, caption), author = COALESCE($13, author), last_error = NULL
       WHERE id = (SELECT inspiration_id FROM analysis)`,
      [
        id,
        analysis.transcript,
        analysis.summary,
        analysis.core_idea,
        JSON.stringify(analysis.ai_tech),
        JSON.stringify(analysis.themes),
        analysis.hook_reason,
        analysis.uncertain,
        analysis.model,
        analysis.created_at,
        status,
        post.caption,
        post.author,
        analysis.on_screen_text,
        embedding ? JSON.stringify(embedding) : null,
      ],
    );
  }

  async fillMissingEmbeddings(embed: Embedder): Promise<number> {
    await this.ready();
    return fillMissingEmbeddings(this.client, embed);
  }

  /** Whether the `vector` extension (pgvector) is installed: then Postgres ranks, else the app does. Checked once. */
  private pgvector: Promise<boolean> | undefined;

  private hasPgvector(): Promise<boolean> {
    this.pgvector ??= this.client
      .query<{ available: boolean }>(`SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') AS available`)
      .then((rows) => Boolean(rows[0]?.available))
      .catch(() => false);
    return this.pgvector;
  }

  async rankBySimilarity(query: readonly number[]): Promise<string[]> {
    await this.ready();
    if (await this.hasPgvector()) {
      try {
        const rows = await this.client.query<{ inspiration_id: string }>(
          `SELECT inspiration_id FROM idea_lab_analyses
           WHERE embedding IS NOT NULL AND jsonb_array_length(embedding) = $2
           ORDER BY (embedding::text)::vector <=> $1::vector, inspiration_id`,
          [JSON.stringify(query), query.length],
        );
        return rows.map((row) => row.inspiration_id);
      } catch {
        // pgvector refused the vectors: rank in the app below.
      }
    }
    const rows = await this.client.query<{ inspiration_id: string; embedding: unknown }>(
      `SELECT a.inspiration_id, a.embedding FROM idea_lab_analyses a JOIN idea_lab_inspirations i ON i.id = a.inspiration_id
       WHERE a.embedding IS NOT NULL ORDER BY i.received_at DESC, i.id`,
    );
    return rankBySimilarity(
      query,
      rows.flatMap((row) => {
        const embedding = decodeEmbedding(row.embedding);
        return embedding ? [{ id: row.inspiration_id, embedding }] : [];
      }),
    );
  }

  async failInspiration(id: string, error: string, post: PostDetails): Promise<void> {
    await this.ready();
    await this.client.query(
      `UPDATE idea_lab_inspirations SET status = 'failed', attempts = attempts + 1, last_error = $2, caption = COALESCE($3, caption), author = COALESCE($4, author) WHERE id = $1`,
      [id, error.slice(0, MAX_ERROR_LENGTH), post.caption, post.author],
    );
  }

  async getAnalysis(inspirationId: string): Promise<IdeaLabAnalysis | undefined> {
    await this.ready();
    const rows = await this.client.query<AnalysisRow>(`SELECT * FROM idea_lab_analyses WHERE inspiration_id = $1`, [inspirationId]);
    return rows[0] ? decodeAnalysis(rows[0]) : undefined;
  }

  async listLibrary(): Promise<LibraryEntry[]> {
    await this.ready();
    const rows = await this.client.query<LibraryRow>(`${LIBRARY_SELECT} ORDER BY i.received_at DESC, i.id`);
    return rows.map(decodeLibraryRow);
  }

  async getLibraryEntry(id: string): Promise<LibraryEntry | undefined> {
    await this.ready();
    const rows = await this.client.query<LibraryRow>(`${LIBRARY_SELECT} WHERE i.id = $1`, [id]);
    return rows[0] ? decodeLibraryRow(rows[0]) : undefined;
  }
}

/** Inspirations joined with their analysis; the analysis columns are null until processing wrote one. */
const LIBRARY_SELECT = `SELECT i.*, a.inspiration_id, a.transcript, a.on_screen_text, a.summary, a.core_idea, a.ai_tech, a.themes, a.hook_reason, a.uncertain, a.model, a.created_at
  FROM idea_lab_inspirations i LEFT JOIN idea_lab_analyses a ON a.inspiration_id = i.id`;

type LibraryRow = InspirationRow & { [K in keyof AnalysisRow]: AnalysisRow[K] | null };

function decodeLibraryRow(row: LibraryRow): LibraryEntry {
  return { inspiration: decode(row), analysis: row.inspiration_id ? decodeAnalysis(row as AnalysisRow) : null };
}

/** For development without a database: lost when the process ends. */
export class MemoryInspirationStore implements IdeaLabStore {
  private readonly inspirations: Inspiration[] = [];
  private readonly analyses = new Map<string, IdeaLabAnalysis>();
  private readonly embeddings = new Map<string, readonly number[]>();

  async fillMissingEmbeddings(embed: Embedder): Promise<number> {
    const pending = [...this.analyses.entries()].filter(([id]) => !this.embeddings.has(id));
    if (pending.length === 0) return 0;
    const vectors = await embed(pending.map(([, analysis]) => analysisEmbeddingText(analysis)));
    pending.forEach(([id], index) => this.embeddings.set(id, vectors[index]));
    return pending.length;
  }

  async rankBySimilarity(query: readonly number[]): Promise<string[]> {
    const newestFirst = (await this.listInspirations()).flatMap((inspiration) => {
      const embedding = this.embeddings.get(inspiration.id);
      return embedding ? [{ id: inspiration.id, embedding }] : [];
    });
    return rankBySimilarity(query, newestFirst);
  }

  async claimNextInspiration(maxAttempts: number, skip: readonly string[] = []): Promise<Inspiration | undefined> {
    const due = this.inspirations.find((stored) => !skip.includes(stored.id) && (stored.status === "received" || (stored.status === "failed" && stored.attempts < maxAttempts)));
    if (!due) return undefined;
    due.status = "processing";
    return { ...due };
  }

  async completeInspiration(id: string, status: "analyzed" | "partial", post: PostDetails, analysis: IdeaLabAnalysis, embedding: readonly number[] | null = null): Promise<void> {
    const stored = this.inspirations.find((candidate) => candidate.id === id);
    if (!stored) return;
    this.analyses.set(id, { ...analysis });
    if (embedding) this.embeddings.set(id, [...embedding]);
    else this.embeddings.delete(id);
    Object.assign(stored, { status, caption: post.caption ?? stored.caption, author: post.author ?? stored.author, lastError: null });
  }

  async failInspiration(id: string, error: string, post: PostDetails): Promise<void> {
    const stored = this.inspirations.find((candidate) => candidate.id === id);
    if (!stored) return;
    Object.assign(stored, { status: "failed", attempts: stored.attempts + 1, lastError: error.slice(0, MAX_ERROR_LENGTH), caption: post.caption ?? stored.caption, author: post.author ?? stored.author });
  }

  async getAnalysis(inspirationId: string): Promise<IdeaLabAnalysis | undefined> {
    const analysis = this.analyses.get(inspirationId);
    return analysis && { ...analysis };
  }

  async addInspiration(input: NewInspiration): Promise<Inspiration | undefined> {
    if (this.inspirations.some((stored) => stored.sourceUrl === input.sourceUrl)) return undefined;
    const inspiration = newInspiration(input);
    this.inspirations.push(inspiration);
    return inspiration;
  }

  async listInspirations(): Promise<Inspiration[]> {
    return [...this.inspirations].reverse();
  }

  async listLibrary(): Promise<LibraryEntry[]> {
    return (await this.listInspirations()).map((inspiration) => this.entry(inspiration));
  }

  async getLibraryEntry(id: string): Promise<LibraryEntry | undefined> {
    const stored = this.inspirations.find((candidate) => candidate.id === id);
    return stored && this.entry(stored);
  }

  private entry(inspiration: Inspiration): LibraryEntry {
    const analysis = this.analyses.get(inspiration.id);
    return { inspiration: { ...inspiration }, analysis: analysis ? { ...analysis } : null };
  }
}

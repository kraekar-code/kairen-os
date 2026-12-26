import { randomUUID } from "node:crypto";
import type { SqlClient } from "@/lib/council/sql";
import type { IdeaLabTheme } from "./analyst";
import type { LibraryStore } from "./store";
import type {
  ConceptDecision,
  ConceptStatus,
  ConceptType,
  IdeaLabPreference,
  PreferenceKind,
  StrategistConcept,
  StrategistTrend,
  SynthesisInspiration,
  SynthesisStatus,
  ThemeCount,
} from "./strategist";

/**
 * The weekly syntheses (`idea_lab_syntheses`, one row per period), the
 * concepts they propose (`idea_lab_concepts`) and the owner's preferences
 * (`idea_lab_preferences`), with the reads the Strategist needs. The tables
 * are created with the control schema, in `postgres-schema.ts`.
 */

export interface IdeaLabSynthesis {
  id: string;
  periodStart: string;
  periodEnd: string;
  trends: StrategistTrend[];
  inspirationIds: string[];
  status: SynthesisStatus;
  createdAt: string;
  /** When the Monday digest announced it on Telegram; null until then. */
  notifiedAt: string | null;
}

export interface NewSynthesis {
  periodStart: string;
  periodEnd: string;
  trends: StrategistTrend[];
  inspirationIds: string[];
  status: SynthesisStatus;
  createdAt: string;
}

export interface SynthesisStore {
  /** The synthesis of the period starting at `periodStart`; undefined when none was written. */
  getSynthesis(periodStart: string): Promise<IdeaLabSynthesis | undefined>;
  /** Inspirations received in [start, end) that have an analysis (analyzed or partial), oldest first. */
  listPeriodInspirations(start: string, end: string): Promise<SynthesisInspiration[]>;
  /** How many inspirations received in [since, until) carry each theme, most frequent first. */
  listThemeCounts(since: string, until: string): Promise<ThemeCount[]>;
  listPreferences(): Promise<IdeaLabPreference[]>;
  /** The `limit` latest decisions on concepts (go, later, rejected), newest first. */
  listLatestDecisions(limit: number): Promise<ConceptDecision[]>;
  /**
   * Writes the period's synthesis and its concepts (status new) in one step.
   * A period has one synthesis: undefined, and nothing written, when it has
   * one already, unless that one failed, which this one then replaces.
   */
  saveSynthesis(synthesis: NewSynthesis, concepts: readonly StrategistConcept[]): Promise<IdeaLabSynthesis | undefined>;
  /** How many concepts the synthesis proposed. */
  countSynthesisConcepts(synthesisId: string): Promise<number>;
  /**
   * Claims the synthesis's Monday digest: sets `notified_at` to `at` unless
   * it is set already. true for the one caller that set it, so two runs
   * never both send.
   */
  claimNotification(synthesisId: string, at: string): Promise<boolean>;
  /** Gives the claim back (`notified_at` null again), when the message could not be sent. */
  releaseNotification(synthesisId: string): Promise<void>;
  /** Every concept for the Concepts screen: status new first, then the latest decisions; newest first within each. */
  listConcepts(): Promise<StoredConcept[]>;
  /** Records the owner's decision on a concept (status, reason, when); undefined when no concept has that id. */
  decideConcept(id: string, decision: { status: DecidedStatus; reason: string; decidedAt: string }): Promise<StoredConcept | undefined>;
  /** One concept; undefined when no concept has that id. */
  getConcept(id: string): Promise<StoredConcept | undefined>;
  /** Links the concept to the project launched from it, unless it is linked already; undefined then, or when no concept has that id. */
  linkConceptProject(id: string, projectId: string): Promise<StoredConcept | undefined>;
  /**
   * The preference a decision taught: a new row, or, with `id`, that row
   * rewritten (kind, statement, the concept it now comes from, when);
   * undefined when `id` names no preference.
   */
  saveDerivedPreference(preference: { id?: string; kind: PreferenceKind; statement: string; derivedFromConceptId: string; updatedAt: string }): Promise<IdeaLabPreference | undefined>;
  /** The owner's edit of a preference (kind and statement), keeping the concept it came from; undefined when no preference has that id. */
  updatePreference(id: string, change: { kind: PreferenceKind; statement: string; updatedAt: string }): Promise<IdeaLabPreference | undefined>;
  /** false when no preference has that id. */
  deletePreference(id: string): Promise<boolean>;
}

export type DecidedStatus = Exclude<ConceptStatus, "new">;

function jsonValue(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function iso(value: string | Date): string {
  return new Date(value).toISOString();
}

interface SynthesisRow extends Record<string, unknown> {
  id: string;
  period_start: string | Date;
  period_end: string | Date;
  trends: unknown;
  inspiration_ids: string[];
  status: SynthesisStatus;
  created_at: string | Date;
  notified_at?: string | Date | null;
}

function decodeSynthesis(row: SynthesisRow): IdeaLabSynthesis {
  const trends = jsonValue(row.trends);
  return {
    id: row.id,
    periodStart: iso(row.period_start),
    periodEnd: iso(row.period_end),
    trends: Array.isArray(trends) ? (trends as StrategistTrend[]) : [],
    inspirationIds: [...(row.inspiration_ids ?? [])],
    status: row.status,
    createdAt: iso(row.created_at),
    notifiedAt: row.notified_at ? iso(row.notified_at) : null,
  };
}

interface PeriodInspirationRow extends Record<string, unknown> {
  id: string;
  source_url: string;
  received_at: string | Date;
  user_note: string | null;
  summary: string;
  core_idea: string;
  ai_tech: unknown;
  themes: unknown;
  hook_reason: string;
  uncertain: boolean;
}

function stringList(value: unknown): string[] {
  const parsed = jsonValue(value);
  return Array.isArray(parsed) ? parsed.map(String) : [];
}

function decodePeriodInspiration(row: PeriodInspirationRow): SynthesisInspiration {
  return {
    id: row.id,
    sourceUrl: row.source_url,
    receivedAt: iso(row.received_at),
    userNote: row.user_note,
    summary: row.summary,
    coreIdea: row.core_idea,
    aiTech: stringList(row.ai_tech),
    themes: stringList(row.themes) as IdeaLabTheme[],
    hookReason: row.hook_reason,
    uncertain: Boolean(row.uncertain),
  };
}

interface PreferenceRow extends Record<string, unknown> {
  id: string;
  kind: PreferenceKind;
  statement: string;
  derived_from_concept_id: string | null;
  updated_at: string | Date;
}

function decodePreference(row: PreferenceRow): IdeaLabPreference {
  return { id: row.id, kind: row.kind, statement: row.statement, derivedFromConceptId: row.derived_from_concept_id, updatedAt: iso(row.updated_at) };
}

interface DecisionRow extends Record<string, unknown> {
  id: string;
  title: string;
  one_liner: string;
  type: ConceptType;
  status: Exclude<ConceptStatus, "new">;
  decision_reason: string | null;
  decided_at: string | Date;
}

function decodeDecision(row: DecisionRow): ConceptDecision {
  return { conceptId: row.id, title: row.title, oneLiner: row.one_liner, type: row.type, status: row.status, reason: row.decision_reason ?? "", decidedAt: iso(row.decided_at) };
}

interface ConceptRow extends Record<string, unknown> {
  id: string;
  synthesis_id: string;
  title: string;
  one_liner: string;
  problem: string;
  target: string;
  value_prop: string;
  type: ConceptType;
  mvp_scope: string;
  monetization: string;
  competitors: unknown;
  scores: unknown;
  source_inspiration_ids: string[];
  status: ConceptStatus;
  decision_reason: string | null;
  decided_at: string | Date | null;
  project_id: string | null;
  created_at: string | Date;
}

function decodeConcept(row: ConceptRow): StoredConcept {
  return {
    id: row.id,
    synthesisId: row.synthesis_id,
    title: row.title,
    one_liner: row.one_liner,
    problem: row.problem,
    target: row.target,
    value_prop: row.value_prop,
    type: row.type,
    mvp_scope: row.mvp_scope,
    monetization: row.monetization,
    competitors: stringList(row.competitors),
    scores: jsonValue(row.scores) as StoredConcept["scores"],
    source_inspiration_ids: [...(row.source_inspiration_ids ?? [])],
    status: row.status,
    decisionReason: row.decision_reason,
    decidedAt: row.decided_at ? iso(row.decided_at) : null,
    projectId: row.project_id,
    createdAt: iso(row.created_at),
  };
}

/** The Concepts screen's order: new first, newest first; then decided, latest decision first. */
function conceptOrder(a: StoredConcept, b: StoredConcept): number {
  const aNew = a.status === "new" ? 0 : 1;
  const bNew = b.status === "new" ? 0 : 1;
  if (aNew !== bNew) return aNew - bNew;
  const aWhen = a.decidedAt ?? a.createdAt;
  const bWhen = b.decidedAt ?? b.createdAt;
  return bWhen.localeCompare(aWhen) || a.id.localeCompare(b.id);
}

export class PostgresSynthesisStore implements SynthesisStore {
  /** `ready` applies the schema (the control store's `ensureSchema`) before the first query. */
  constructor(
    private readonly client: SqlClient,
    private readonly ready: () => Promise<void> = async () => {},
  ) {}

  async getSynthesis(periodStart: string): Promise<IdeaLabSynthesis | undefined> {
    await this.ready();
    const rows = await this.client.query<SynthesisRow>(`SELECT * FROM idea_lab_syntheses WHERE period_start = $1`, [periodStart]);
    return rows[0] ? decodeSynthesis(rows[0]) : undefined;
  }

  async listPeriodInspirations(start: string, end: string): Promise<SynthesisInspiration[]> {
    await this.ready();
    const rows = await this.client.query<PeriodInspirationRow>(
      `SELECT i.id, i.source_url, i.received_at, i.user_note, a.summary, a.core_idea, a.ai_tech, a.themes, a.hook_reason, a.uncertain
       FROM idea_lab_inspirations i JOIN idea_lab_analyses a ON a.inspiration_id = i.id
       WHERE i.status IN ('analyzed', 'partial') AND i.received_at >= $1 AND i.received_at < $2
       ORDER BY i.received_at, i.id`,
      [start, end],
    );
    return rows.map(decodePeriodInspiration);
  }

  async listThemeCounts(since: string, until: string): Promise<ThemeCount[]> {
    await this.ready();
    const rows = await this.client.query<{ theme: string; count: number | string }>(
      `SELECT theme, COUNT(*) AS count
       FROM idea_lab_inspirations i JOIN idea_lab_analyses a ON a.inspiration_id = i.id, jsonb_array_elements_text(a.themes) AS theme
       WHERE i.received_at >= $1 AND i.received_at < $2
       GROUP BY theme ORDER BY count DESC, theme`,
      [since, until],
    );
    return rows.map((row) => ({ theme: row.theme, count: Number(row.count) }));
  }

  async listPreferences(): Promise<IdeaLabPreference[]> {
    await this.ready();
    const rows = await this.client.query<PreferenceRow>(`SELECT * FROM idea_lab_preferences ORDER BY kind, updated_at DESC, id`);
    return rows.map(decodePreference);
  }

  async listLatestDecisions(limit: number): Promise<ConceptDecision[]> {
    await this.ready();
    const rows = await this.client.query<DecisionRow>(
      `SELECT id, title, one_liner, type, status, decision_reason, decided_at FROM idea_lab_concepts
       WHERE status <> 'new' AND decided_at IS NOT NULL ORDER BY decided_at DESC, id LIMIT $1`,
      [limit],
    );
    return rows.map(decodeDecision);
  }

  async saveSynthesis(synthesis: NewSynthesis, concepts: readonly StrategistConcept[]): Promise<IdeaLabSynthesis | undefined> {
    await this.ready();
    // One statement, so a synthesis is never stored without its concepts; the unique period_start keeps one per period.
    const rows = await this.client.query<SynthesisRow>(
      `WITH synthesis AS (
         INSERT INTO idea_lab_syntheses (id, period_start, period_end, trends, inspiration_ids, status, created_at)
         VALUES ($1, $2, $3, $4::jsonb, $5::text[], $6, $7)
         ON CONFLICT (period_start) DO UPDATE SET
           period_end = EXCLUDED.period_end, trends = EXCLUDED.trends, inspiration_ids = EXCLUDED.inspiration_ids, status = EXCLUDED.status, created_at = EXCLUDED.created_at
         WHERE idea_lab_syntheses.status = 'failed'
         RETURNING *
       ), concepts AS (
         INSERT INTO idea_lab_concepts (id, synthesis_id, title, one_liner, problem, target, value_prop, type, mvp_scope, monetization, competitors, scores, source_inspiration_ids, status, created_at)
         SELECT c->>'id', synthesis.id, c->>'title', c->>'one_liner', c->>'problem', c->>'target', c->>'value_prop', c->>'type', c->>'mvp_scope', c->>'monetization',
           c->'competitors', c->'scores', ARRAY(SELECT jsonb_array_elements_text(c->'source_inspiration_ids')), 'new', synthesis.created_at
         FROM synthesis, jsonb_array_elements($8::jsonb) AS c
       )
       SELECT * FROM synthesis`,
      [
        randomUUID(),
        synthesis.periodStart,
        synthesis.periodEnd,
        JSON.stringify(synthesis.trends),
        [...synthesis.inspirationIds],
        synthesis.status,
        synthesis.createdAt,
        JSON.stringify(concepts.map((concept) => ({ id: randomUUID(), ...concept }))),
      ],
    );
    return rows[0] ? decodeSynthesis(rows[0]) : undefined;
  }

  async countSynthesisConcepts(synthesisId: string): Promise<number> {
    await this.ready();
    const rows = await this.client.query<{ count: number | string }>(`SELECT COUNT(*) AS count FROM idea_lab_concepts WHERE synthesis_id = $1`, [synthesisId]);
    return Number(rows[0]?.count ?? 0);
  }

  async claimNotification(synthesisId: string, at: string): Promise<boolean> {
    await this.ready();
    const rows = await this.client.query<{ id: string }>(`UPDATE idea_lab_syntheses SET notified_at = $2 WHERE id = $1 AND notified_at IS NULL RETURNING id`, [synthesisId, at]);
    return rows.length > 0;
  }

  async releaseNotification(synthesisId: string): Promise<void> {
    await this.ready();
    await this.client.query(`UPDATE idea_lab_syntheses SET notified_at = NULL WHERE id = $1`, [synthesisId]);
  }

  async listConcepts(): Promise<StoredConcept[]> {
    await this.ready();
    const rows = await this.client.query<ConceptRow>(
      `SELECT * FROM idea_lab_concepts ORDER BY (status = 'new') DESC, COALESCE(decided_at, created_at) DESC, id`,
    );
    return rows.map(decodeConcept);
  }

  async decideConcept(id: string, decision: { status: DecidedStatus; reason: string; decidedAt: string }): Promise<StoredConcept | undefined> {
    await this.ready();
    const rows = await this.client.query<ConceptRow>(
      `UPDATE idea_lab_concepts SET status = $2, decision_reason = $3, decided_at = $4 WHERE id = $1 RETURNING *`,
      [id, decision.status, decision.reason, decision.decidedAt],
    );
    return rows[0] ? decodeConcept(rows[0]) : undefined;
  }

  async getConcept(id: string): Promise<StoredConcept | undefined> {
    await this.ready();
    const rows = await this.client.query<ConceptRow>(`SELECT * FROM idea_lab_concepts WHERE id = $1`, [id]);
    return rows[0] ? decodeConcept(rows[0]) : undefined;
  }

  async linkConceptProject(id: string, projectId: string): Promise<StoredConcept | undefined> {
    await this.ready();
    const rows = await this.client.query<ConceptRow>(`UPDATE idea_lab_concepts SET project_id = $2 WHERE id = $1 AND project_id IS NULL RETURNING *`, [id, projectId]);
    return rows[0] ? decodeConcept(rows[0]) : undefined;
  }

  async saveDerivedPreference(preference: { id?: string; kind: PreferenceKind; statement: string; derivedFromConceptId: string; updatedAt: string }): Promise<IdeaLabPreference | undefined> {
    await this.ready();
    const rows = preference.id
      ? await this.client.query<PreferenceRow>(
          `UPDATE idea_lab_preferences SET kind = $2, statement = $3, derived_from_concept_id = $4, updated_at = $5 WHERE id = $1 RETURNING *`,
          [preference.id, preference.kind, preference.statement, preference.derivedFromConceptId, preference.updatedAt],
        )
      : await this.client.query<PreferenceRow>(
          `INSERT INTO idea_lab_preferences (id, kind, statement, derived_from_concept_id, updated_at) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
          [randomUUID(), preference.kind, preference.statement, preference.derivedFromConceptId, preference.updatedAt],
        );
    return rows[0] ? decodePreference(rows[0]) : undefined;
  }

  async updatePreference(id: string, change: { kind: PreferenceKind; statement: string; updatedAt: string }): Promise<IdeaLabPreference | undefined> {
    await this.ready();
    const rows = await this.client.query<PreferenceRow>(`UPDATE idea_lab_preferences SET kind = $2, statement = $3, updated_at = $4 WHERE id = $1 RETURNING *`, [id, change.kind, change.statement, change.updatedAt]);
    return rows[0] ? decodePreference(rows[0]) : undefined;
  }

  async deletePreference(id: string): Promise<boolean> {
    await this.ready();
    const rows = await this.client.query<{ id: string }>(`DELETE FROM idea_lab_preferences WHERE id = $1 RETURNING id`, [id]);
    return rows.length > 0;
  }
}

/** A stored concept: the Strategist's card with its decision. */
export interface StoredConcept extends StrategistConcept {
  id: string;
  synthesisId: string;
  status: ConceptStatus;
  decisionReason: string | null;
  decidedAt: string | null;
  projectId: string | null;
  createdAt: string;
}

/** For development without a database, on the memory inspiration store: lost when the process ends. */
export class MemorySynthesisStore implements SynthesisStore {
  readonly syntheses: IdeaLabSynthesis[] = [];
  readonly concepts: StoredConcept[] = [];
  readonly preferences: IdeaLabPreference[] = [];

  constructor(private readonly library: LibraryStore) {}

  async getSynthesis(periodStart: string): Promise<IdeaLabSynthesis | undefined> {
    const stored = this.syntheses.find((synthesis) => synthesis.periodStart === iso(periodStart));
    return stored && { ...stored };
  }

  async listPeriodInspirations(start: string, end: string): Promise<SynthesisInspiration[]> {
    const entries = await this.library.listLibrary();
    return entries
      .filter(({ inspiration, analysis }) => analysis && (inspiration.status === "analyzed" || inspiration.status === "partial") && inspiration.receivedAt >= iso(start) && inspiration.receivedAt < iso(end))
      .sort((a, b) => a.inspiration.receivedAt.localeCompare(b.inspiration.receivedAt) || a.inspiration.id.localeCompare(b.inspiration.id))
      .map(({ inspiration, analysis }) => ({
        id: inspiration.id,
        sourceUrl: inspiration.sourceUrl,
        receivedAt: inspiration.receivedAt,
        userNote: inspiration.userNote,
        summary: analysis!.summary,
        coreIdea: analysis!.core_idea,
        aiTech: [...analysis!.ai_tech],
        themes: [...analysis!.themes],
        hookReason: analysis!.hook_reason,
        uncertain: analysis!.uncertain,
      }));
  }

  async listThemeCounts(since: string, until: string): Promise<ThemeCount[]> {
    const counts = new Map<string, number>();
    for (const { inspiration, analysis } of await this.library.listLibrary()) {
      if (!analysis || inspiration.receivedAt < iso(since) || inspiration.receivedAt >= iso(until)) continue;
      for (const theme of analysis.themes) counts.set(theme, (counts.get(theme) ?? 0) + 1);
    }
    return [...counts].map(([theme, count]) => ({ theme, count })).sort((a, b) => b.count - a.count || a.theme.localeCompare(b.theme));
  }

  async listPreferences(): Promise<IdeaLabPreference[]> {
    return this.preferences
      .map((preference) => ({ ...preference }))
      .sort((a, b) => a.kind.localeCompare(b.kind) || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }

  async listLatestDecisions(limit: number): Promise<ConceptDecision[]> {
    return this.concepts
      .filter((concept) => concept.status !== "new" && concept.decidedAt)
      .sort((a, b) => b.decidedAt!.localeCompare(a.decidedAt!) || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map((concept) => ({
        conceptId: concept.id,
        title: concept.title,
        oneLiner: concept.one_liner,
        type: concept.type,
        status: concept.status as ConceptDecision["status"],
        reason: concept.decisionReason ?? "",
        decidedAt: concept.decidedAt!,
      }));
  }

  async saveSynthesis(synthesis: NewSynthesis, concepts: readonly StrategistConcept[]): Promise<IdeaLabSynthesis | undefined> {
    const periodStart = iso(synthesis.periodStart);
    const index = this.syntheses.findIndex((stored) => stored.periodStart === periodStart);
    if (index >= 0 && this.syntheses[index].status !== "failed") return undefined;
    const stored: IdeaLabSynthesis = { ...synthesis, id: index >= 0 ? this.syntheses[index].id : randomUUID(), periodStart, periodEnd: iso(synthesis.periodEnd), notifiedAt: index >= 0 ? this.syntheses[index].notifiedAt : null };
    if (index >= 0) this.syntheses[index] = stored;
    else this.syntheses.push(stored);
    for (const concept of concepts) {
      this.concepts.push({ ...concept, id: randomUUID(), synthesisId: stored.id, status: "new", decisionReason: null, decidedAt: null, projectId: null, createdAt: stored.createdAt });
    }
    return { ...stored };
  }

  async countSynthesisConcepts(synthesisId: string): Promise<number> {
    return this.concepts.filter((concept) => concept.synthesisId === synthesisId).length;
  }

  async claimNotification(synthesisId: string, at: string): Promise<boolean> {
    const stored = this.syntheses.find((synthesis) => synthesis.id === synthesisId);
    if (!stored || stored.notifiedAt) return false;
    stored.notifiedAt = iso(at);
    return true;
  }

  async releaseNotification(synthesisId: string): Promise<void> {
    const stored = this.syntheses.find((synthesis) => synthesis.id === synthesisId);
    if (stored) stored.notifiedAt = null;
  }

  async listConcepts(): Promise<StoredConcept[]> {
    return this.concepts.map((concept) => ({ ...concept })).sort(conceptOrder);
  }

  async decideConcept(id: string, decision: { status: DecidedStatus; reason: string; decidedAt: string }): Promise<StoredConcept | undefined> {
    const concept = this.concepts.find((stored) => stored.id === id);
    if (!concept) return undefined;
    Object.assign(concept, { status: decision.status, decisionReason: decision.reason, decidedAt: iso(decision.decidedAt) });
    return { ...concept };
  }

  async getConcept(id: string): Promise<StoredConcept | undefined> {
    const concept = this.concepts.find((stored) => stored.id === id);
    return concept && { ...concept };
  }

  async linkConceptProject(id: string, projectId: string): Promise<StoredConcept | undefined> {
    const concept = this.concepts.find((stored) => stored.id === id);
    if (!concept || concept.projectId) return undefined;
    concept.projectId = projectId;
    return { ...concept };
  }

  async saveDerivedPreference(preference: { id?: string; kind: PreferenceKind; statement: string; derivedFromConceptId: string; updatedAt: string }): Promise<IdeaLabPreference | undefined> {
    const values = { kind: preference.kind, statement: preference.statement, derivedFromConceptId: preference.derivedFromConceptId, updatedAt: iso(preference.updatedAt) };
    if (!preference.id) {
      const stored: IdeaLabPreference = { id: randomUUID(), ...values };
      this.preferences.push(stored);
      return { ...stored };
    }
    const stored = this.preferences.find((candidate) => candidate.id === preference.id);
    if (!stored) return undefined;
    Object.assign(stored, values);
    return { ...stored };
  }

  async updatePreference(id: string, change: { kind: PreferenceKind; statement: string; updatedAt: string }): Promise<IdeaLabPreference | undefined> {
    const stored = this.preferences.find((candidate) => candidate.id === id);
    if (!stored) return undefined;
    Object.assign(stored, { kind: change.kind, statement: change.statement, updatedAt: iso(change.updatedAt) });
    return { ...stored };
  }

  async deletePreference(id: string): Promise<boolean> {
    const index = this.preferences.findIndex((candidate) => candidate.id === id);
    if (index < 0) return false;
    this.preferences.splice(index, 1);
    return true;
  }
}

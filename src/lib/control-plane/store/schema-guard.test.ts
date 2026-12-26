import assert from "node:assert/strict";
import test from "node:test";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { isReplaySafeStatement } from "@/lib/council/schema-migration";
import { CONTROL_DATA_MIGRATIONS } from "./data-migrations";
import { provisioningOf, type ProjectProvisioning } from "../domain/types";
import { at, makeProject } from "../testing";
import { CONTROL_POSTGRES_SCHEMA_STATEMENTS, PostgresControlStore } from "./postgres-store";

/**
 * The schema lists are replayed whole on every schema change, so a statement
 * that transforms data (an UPDATE, a RENAME, a DROP) would run again and
 * again. Such a change belongs in a data migration (`data-migrations.ts`).
 */
const SCHEMAS = { control: CONTROL_POSTGRES_SCHEMA_STATEMENTS };

for (const [name, statements] of Object.entries(SCHEMAS)) {
  test(`every ${name} schema statement can be replayed on a database that has it`, async () => {
    const unsafe = statements.filter((statement) => !isReplaySafeStatement(statement));
    assert.deepEqual(unsafe, [], "only CREATE ... IF NOT EXISTS and ADD COLUMN IF NOT EXISTS belong here; transform data in a data migration");

    const handle = await createPgliteSqlClient();
    try {
      // The schema replays cleanly twice.
      for (let pass = 0; pass < 2; pass += 1) for (const statement of statements) await handle.client.query(statement);
    } finally {
      await handle.close();
    }
  });
}

test("the control schema creates the backlog tables, replay-safe and cascading with their project", () => {
  for (const table of ["kairen_backlog_items", "kairen_backlog_jobs"]) {
    const statement = CONTROL_POSTGRES_SCHEMA_STATEMENTS.find((candidate) => candidate.startsWith(`CREATE TABLE IF NOT EXISTS ${table} `));
    assert.ok(statement, `${table} is created with CREATE TABLE IF NOT EXISTS`);
    assert.match(statement, /\bid TEXT PRIMARY KEY/);
    assert.match(statement, /project_id TEXT NOT NULL REFERENCES kairen_projects \(id\) ON DELETE CASCADE/);
    assert.match(statement, /data JSONB NOT NULL/);
  }
  assert.ok(
    CONTROL_POSTGRES_SCHEMA_STATEMENTS.some((statement) => /^CREATE UNIQUE INDEX IF NOT EXISTS kairen_backlog_jobs_pending_idx .*WHERE data->>'status' = 'pending'$/.test(statement)),
    "one pending backlog job per project is enforced by the schema",
  );
});

test("the control schema creates the deliverables table, replay-safe and cascading with its project", () => {
  const statement = CONTROL_POSTGRES_SCHEMA_STATEMENTS.find((candidate) => candidate.startsWith("CREATE TABLE IF NOT EXISTS kairen_deliverables "));
  assert.ok(statement, "kairen_deliverables is created with CREATE TABLE IF NOT EXISTS");
  assert.match(statement, /\bid TEXT PRIMARY KEY/);
  assert.match(statement, /project_id TEXT NOT NULL REFERENCES kairen_projects \(id\) ON DELETE CASCADE/);
  assert.match(statement, /data JSONB NOT NULL/);
});

test("the control schema creates the idea sessions table, replay-safe and scoped by an owner column", () => {
  const statement = CONTROL_POSTGRES_SCHEMA_STATEMENTS.find((candidate) => candidate.startsWith("CREATE TABLE IF NOT EXISTS kairen_idea_sessions "));
  assert.ok(statement, "kairen_idea_sessions is created with CREATE TABLE IF NOT EXISTS");
  assert.match(statement, /\bid TEXT PRIMARY KEY/);
  assert.match(statement, /owner_id TEXT NOT NULL/);
  assert.match(statement, /data JSONB NOT NULL/);
  assert.ok(CONTROL_POSTGRES_SCHEMA_STATEMENTS.includes("CREATE INDEX IF NOT EXISTS kairen_idea_sessions_owner_idx ON kairen_idea_sessions (owner_id, updated_at DESC)"));
});

test("the control schema adds a nullable release_flag column to the deliverables table", () => {
  assert.ok(CONTROL_POSTGRES_SCHEMA_STATEMENTS.includes("ALTER TABLE kairen_deliverables ADD COLUMN IF NOT EXISTS release_flag TEXT"));
});

test("the control schema adds a nullable patch_release_cadence column to the projects table", () => {
  assert.ok(CONTROL_POSTGRES_SCHEMA_STATEMENTS.includes("ALTER TABLE kairen_projects ADD COLUMN IF NOT EXISTS patch_release_cadence TEXT"));
});

test("the control schema creates the usage events table, replay-safe and cascading with its project", () => {
  const statement = CONTROL_POSTGRES_SCHEMA_STATEMENTS.find((candidate) => candidate.startsWith("CREATE TABLE IF NOT EXISTS kairen_usage_events "));
  assert.ok(statement, "kairen_usage_events is created with CREATE TABLE IF NOT EXISTS");
  assert.match(statement, /owner_id TEXT NOT NULL/);
  assert.match(statement, /project_id TEXT REFERENCES kairen_projects \(id\) ON DELETE CASCADE/);
});

test("the control schema creates the idea_lab_inspirations table with one row per source_url", () => {
  const statement = CONTROL_POSTGRES_SCHEMA_STATEMENTS.find((candidate) => candidate.startsWith("CREATE TABLE IF NOT EXISTS idea_lab_inspirations "));
  assert.ok(statement, "idea_lab_inspirations is created with CREATE TABLE IF NOT EXISTS");
  for (const column of ["id", "source_url", "platform", "user_note", "caption", "author", "status", "attempts", "last_error", "received_at"]) {
    assert.match(statement, new RegExp(`\\b${column} [A-Z]`), `idea_lab_inspirations has ${column}`);
  }
  assert.ok(CONTROL_POSTGRES_SCHEMA_STATEMENTS.includes("CREATE UNIQUE INDEX IF NOT EXISTS idea_lab_inspirations_source_url_idx ON idea_lab_inspirations (source_url)"));
  const ideaLab = CONTROL_POSTGRES_SCHEMA_STATEMENTS.filter((candidate) => /\bidea_lab_/.test(candidate));
  for (const candidate of ideaLab) assert.match(candidate, /^(CREATE (UNIQUE )?(TABLE|INDEX) IF NOT EXISTS idea_lab_|ALTER TABLE idea_lab_\w+ ADD COLUMN IF NOT EXISTS )/);
});

test("the control schema creates idea_lab_analyses, one row per inspiration, with CREATE TABLE/INDEX and ADD COLUMN IF NOT EXISTS only", () => {
  const statement = CONTROL_POSTGRES_SCHEMA_STATEMENTS.find((candidate) => candidate.startsWith("CREATE TABLE IF NOT EXISTS idea_lab_analyses "));
  assert.ok(statement, "idea_lab_analyses is created with CREATE TABLE IF NOT EXISTS");
  assert.match(statement, /inspiration_id TEXT PRIMARY KEY REFERENCES idea_lab_inspirations \(id\) ON DELETE CASCADE/);
  for (const column of ["transcript", "summary", "core_idea", "ai_tech", "themes", "hook_reason", "uncertain", "model", "created_at"]) {
    assert.match(statement, new RegExp(`\\b${column} [A-Z]+ NOT NULL`), `idea_lab_analyses has ${column}`);
  }
  const analyses = CONTROL_POSTGRES_SCHEMA_STATEMENTS.filter((candidate) => /\bidea_lab_analyses\b/.test(candidate));
  assert.ok(analyses.length >= 2);
  for (const candidate of analyses) assert.match(candidate, /^(CREATE (UNIQUE )?(TABLE|INDEX) IF NOT EXISTS idea_lab_analyses|ALTER TABLE idea_lab_analyses ADD COLUMN IF NOT EXISTS )/);
  assert.ok(CONTROL_POSTGRES_SCHEMA_STATEMENTS.includes("ALTER TABLE idea_lab_analyses ADD COLUMN IF NOT EXISTS on_screen_text TEXT NOT NULL DEFAULT ''"));
});

test("the control schema creates idea_lab_syntheses (one per period), idea_lab_concepts and idea_lab_preferences", () => {
  const columns: Record<string, string[]> = {
    idea_lab_syntheses: ["id", "period_start", "period_end", "trends", "inspiration_ids", "status", "created_at"],
    idea_lab_concepts: ["id", "synthesis_id", "title", "one_liner", "problem", "target", "value_prop", "type", "mvp_scope", "monetization", "competitors", "scores", "source_inspiration_ids", "status", "decision_reason", "decided_at", "project_id"],
    idea_lab_preferences: ["id", "kind", "statement", "derived_from_concept_id", "updated_at"],
  };
  for (const [table, names] of Object.entries(columns)) {
    const statement = CONTROL_POSTGRES_SCHEMA_STATEMENTS.find((candidate) => candidate.startsWith(`CREATE TABLE IF NOT EXISTS ${table} `));
    assert.ok(statement, `${table} is created with CREATE TABLE IF NOT EXISTS`);
    for (const column of names) assert.match(statement, new RegExp(`\\b${column} [A-Z]`), `${table} has ${column}`);
  }
  assert.ok(CONTROL_POSTGRES_SCHEMA_STATEMENTS.includes("CREATE UNIQUE INDEX IF NOT EXISTS idea_lab_syntheses_period_idx ON idea_lab_syntheses (period_start)"));
  assert.ok(CONTROL_POSTGRES_SCHEMA_STATEMENTS.includes("ALTER TABLE idea_lab_syntheses ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ"));
  const ideaLab = CONTROL_POSTGRES_SCHEMA_STATEMENTS.filter((candidate) => /\bidea_lab_/.test(candidate));
  for (const candidate of ideaLab) assert.match(candidate, /^(CREATE (UNIQUE )?(TABLE|INDEX) IF NOT EXISTS idea_lab_|ALTER TABLE idea_lab_\w+ ADD COLUMN IF NOT EXISTS )/);
});

test("a project's provisioning steps and URLs round-trip through the projects table's JSON document, and a row stored before them reads as all todo", async () => {
  const handle = await createPgliteSqlClient();
  try {
    const store = new PostgresControlStore({ client: handle.client });
    await store.ensureSchema();
    // A row as stored before provisioning existed: no provisioning, previewUrl or productionUrl in its document.
    const legacy = makeProject();
    await handle.client.query(`INSERT INTO kairen_projects (id, owner_id, slug, revision, data) VALUES ($1, $2, $3, $4, $5::jsonb)`, [
      legacy.id,
      legacy.ownerId,
      legacy.slug,
      legacy.revision,
      JSON.stringify(legacy),
    ]);
    const read = (await store.getProject(legacy.id))!;
    assert.equal(read.previewUrl, undefined);
    assert.equal(read.productionUrl, undefined);
    assert.deepEqual(provisioningOf(read), { vercel_project: { status: "todo" }, database: { status: "todo" }, env_vars: { status: "todo" }, urls: { status: "todo" } });

    const provisioning: ProjectProvisioning = {
      vercel_project: { status: "done", updatedAt: at(1) },
      database: { status: "done", updatedAt: at(1) },
      env_vars: { status: "failed", message: "Vercel answered 403", updatedAt: at(2) },
    };
    await store.updateProject({ ...read, provisioning, previewUrl: "https://snapnotes-git-main.vercel.app", productionUrl: "https://snapnotes.vercel.app" });

    const reopened = new PostgresControlStore({ client: handle.client });
    const reloaded = (await reopened.getProject(legacy.id))!;
    assert.deepEqual(reloaded.provisioning, provisioning);
    assert.equal(reloaded.previewUrl, "https://snapnotes-git-main.vercel.app");
    assert.equal(reloaded.productionUrl, "https://snapnotes.vercel.app");
    assert.deepEqual(provisioningOf(reloaded).urls, { status: "todo" });

    const [row] = await handle.client.query<{ provisioning: unknown }>(`SELECT data->'provisioning' AS provisioning FROM kairen_projects WHERE id = $1`, [legacy.id]);
    assert.deepEqual(typeof row.provisioning === "string" ? JSON.parse(row.provisioning) : row.provisioning, provisioning);
  } finally {
    await handle.close();
  }
});

test("control data migrations have unique, ordered, numbered ids", () => {
  const ids = CONTROL_DATA_MIGRATIONS.map((migration) => migration.id);
  for (const id of ids) assert.match(id, /^\d{4}_[a-z0-9_]+$/);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual([...ids].sort(), ids);
});

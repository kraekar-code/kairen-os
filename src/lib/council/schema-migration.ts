import { createHash } from "node:crypto";
import type { SqlClient } from "./sql";
import { errorMessage } from "@/lib/error-message";

/**
 * Applies a store's `CREATE ... IF NOT EXISTS` statements once per schema
 * version rather than on every cold start, then its data migrations.
 *
 * Each serverless instance used to replay the whole schema before its first
 * query — a dozen statements per cold start, and each one keeps the database
 * awake. Now the statements' hash is recorded once they have all run, and an
 * instance whose hash is already recorded settles with a single read. A new
 * statement changes the hash, so the next cold start applies the schema again.
 *
 * The schema statements are replayed whole every time the hash changes, so
 * they must stay safe to run any number of times: `CREATE ... IF NOT EXISTS`
 * and `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, nothing else. Anything that
 * transforms what is already stored (a backfill, a rename, moving rows,
 * promoting a JSON field to a column) is a `DataMigration`: it runs once per
 * database, is recorded in `kairen_data_migrations`, and never runs again.
 */

/**
 * A one-time change to the data already stored, run after the schema
 * statements, in list order, once per database.
 *
 * Neon's HTTP driver has no transactions, so a migration can be cut off half
 * way (a timeout, a deploy). It is then run again once its claim expires:
 * write it so a second run after a partial one is still correct, typically a
 * single statement (Postgres runs one statement atomically) or statements
 * that only pick the rows not migrated yet.
 *
 * Instances of the previous deployment keep running while it applies, and a
 * fresh database runs it on empty tables: the code reading the data must
 * accept both shapes until the migration has run everywhere, and the
 * fallback is removed in a later change.
 */
export interface DataMigration {
  /** Never changes once released: `0001_move_recommendation_missions`. */
  id: string;
  run(client: SqlClient): Promise<void>;
}

/** How long a started migration is left to the instance running it before another may take it over. */
const CLAIM_MINUTES = 15;

const VERSIONS_TABLE = `CREATE TABLE IF NOT EXISTS kairen_schema_versions (
  name TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL
)`;

const DATA_MIGRATIONS_TABLE = `CREATE TABLE IF NOT EXISTS kairen_data_migrations (
  store TEXT NOT NULL,
  id TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ,
  error TEXT,
  PRIMARY KEY (store, id)
)`;

/** Statements that can be replayed on a database that already has them. */
const REPLAY_SAFE = /^\s*(CREATE (UNIQUE )?(TABLE|INDEX) IF NOT EXISTS|ALTER TABLE \w+ ADD COLUMN IF NOT EXISTS) /i;

export function isReplaySafeStatement(statement: string): boolean {
  return REPLAY_SAFE.test(statement) && !statement.includes(";");
}

export function schemaHash(statements: readonly string[], migrations: readonly DataMigration[] = []): string {
  // Without migrations the hash is the statements' alone, as it was before migrations existed.
  const parts = [...statements, ...migrations.map((migration) => `-- data migration ${migration.id}`)];
  return createHash("sha256").update(parts.join(";\n")).digest("hex");
}

async function recorded(client: SqlClient, name: string): Promise<string | undefined> {
  try {
    const rows = await client.query<{ hash: string }>(`SELECT hash FROM kairen_schema_versions WHERE name = $1`, [name]);
    return rows[0]?.hash;
  } catch {
    // No versions table yet: a database this code has never migrated.
    return undefined;
  }
}

async function apply(client: SqlClient, statements: readonly string[]): Promise<void> {
  for (const statement of statements) await client.query(statement);
}

/** Takes the migration unless it is done or another instance started it recently. */
async function claim(client: SqlClient, store: string, id: string): Promise<boolean> {
  const rows = await client.query(
    `INSERT INTO kairen_data_migrations (store, id, started_at) VALUES ($1, $2, now())
     ON CONFLICT (store, id) DO UPDATE SET started_at = now(), error = NULL
     WHERE kairen_data_migrations.completed_at IS NULL
       AND kairen_data_migrations.started_at < now() - make_interval(mins => $3)
     RETURNING id`,
    [store, id, CLAIM_MINUTES],
  );
  return rows.length > 0;
}

/**
 * Runs the migrations not recorded as done. Returns true when every one is
 * done; false when one is in progress on another instance, so the schema
 * version is not recorded and a later cold start checks again. A migration
 * that fails keeps its claim (no retry storm) with the error on its row, and
 * is retried once the claim expires.
 */
async function runDataMigrations(client: SqlClient, store: string, migrations: readonly DataMigration[]): Promise<boolean> {
  if (migrations.length === 0) return true;
  const ids = migrations.map((migration) => migration.id);
  if (new Set(ids).size !== ids.length) throw new Error(`Data migrations of '${store}' repeat an id: ${ids.join(", ")}`);
  const rows = await client.query<{ id: string }>(`SELECT id FROM kairen_data_migrations WHERE store = $1 AND completed_at IS NOT NULL`, [store]);
  const done = new Set(rows.map((row) => row.id));
  for (const migration of migrations) {
    if (done.has(migration.id)) continue;
    // Later migrations may depend on this one: stop here while it runs elsewhere.
    if (!(await claim(client, store, migration.id))) return false;
    try {
      await migration.run(client);
    } catch (error) {
      const message = errorMessage(error);
      await client.query(`UPDATE kairen_data_migrations SET error = $3 WHERE store = $1 AND id = $2`, [store, migration.id, message]).catch(() => undefined);
      throw new Error(`Data migration ${store}/${migration.id} failed: ${message}`, { cause: error });
    }
    await client.query(`UPDATE kairen_data_migrations SET completed_at = now(), error = NULL WHERE store = $1 AND id = $2`, [store, migration.id]);
  }
  return true;
}

export async function migrateSchema(
  client: SqlClient,
  name: string,
  statements: readonly string[],
  migrations: readonly DataMigration[] = [],
): Promise<void> {
  const hash = schemaHash(statements, migrations);
  if ((await recorded(client, name)) === hash) return;
  try {
    await apply(client, statements);
  } catch {
    // Two cold starts can race on `CREATE ... IF NOT EXISTS`; the retry sees what the other created.
    await apply(client, statements);
  }
  await client.query(VERSIONS_TABLE).catch(() => client.query(VERSIONS_TABLE));
  await client.query(DATA_MIGRATIONS_TABLE).catch(() => client.query(DATA_MIGRATIONS_TABLE));
  if (!(await runDataMigrations(client, name, migrations))) return;
  await client.query(
    `INSERT INTO kairen_schema_versions (name, hash, applied_at) VALUES ($1, $2, now())
     ON CONFLICT (name) DO UPDATE SET hash = EXCLUDED.hash, applied_at = EXCLUDED.applied_at`,
    [name, hash],
  );
}

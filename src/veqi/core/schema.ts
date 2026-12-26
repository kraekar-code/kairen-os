import { createHash } from "node:crypto";
import type { VeqiSchemaMigrator, VeqiSqlClient } from "./postgres-store";

/**
 * Veqi's schema, applied once per version on its own service: the statements'
 * hash is recorded in `veqi_schema_versions`, so a cold start whose hash is
 * recorded settles with one read, and a changed statement replays them all
 * (they are `CREATE … IF NOT EXISTS` only). Inside Kairen, Kairen's own
 * migrator does the same job (`migrateSchema`).
 */

const VERSIONS = `CREATE TABLE IF NOT EXISTS veqi_schema_versions (
  name TEXT PRIMARY KEY,
  hash TEXT NOT NULL,
  applied_at TEXT NOT NULL
)`;

export function statementsHash(statements: readonly string[]): string {
  return createHash("sha256").update(statements.join(";\n")).digest("hex");
}

async function recorded(client: VeqiSqlClient, name: string): Promise<string | undefined> {
  try {
    const rows = await client.query<{ hash: string }>(`SELECT hash FROM veqi_schema_versions WHERE name = $1`, [name]);
    return rows[0]?.hash;
  } catch {
    return undefined;
  }
}

export const versionedMigrator: VeqiSchemaMigrator = async (client, name, statements) => {
  const hash = statementsHash(statements);
  if ((await recorded(client, name)) === hash) return;
  for (const statement of statements) await client.query(statement);
  await client.query(VERSIONS);
  await client.query(
    `INSERT INTO veqi_schema_versions (name, hash, applied_at) VALUES ($1, $2, $3)
     ON CONFLICT (name) DO UPDATE SET hash = EXCLUDED.hash, applied_at = EXCLUDED.applied_at`,
    [name, hash, new Date().toISOString()],
  );
};

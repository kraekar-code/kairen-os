import { VEQI_POSTGRES_SCHEMA_STATEMENTS, VEQI_SCHEMA_NAME, type VeqiSqlClient } from "../core/postgres-store";
import { versionedMigrator } from "../core/schema";

/**
 * Moves Veqi's data to its own database: every `veqi_*` table, copied from the
 * database Kairen hosted it in to Veqi's. The target's schema is applied
 * first; rows are upserted by primary key, so a second run (after the users
 * kept talking) refreshes what changed and adds what is new. Nothing is
 * deleted on either side.
 */

/** Each table, with its primary key, in no particular order (Veqi's tables have no foreign keys). */
export const VEQI_TABLES: ReadonlyArray<{ table: string; key: readonly string[] }> = [
  { table: "veqi_accounts", key: ["id"] },
  { table: "veqi_identities", key: ["provider", "subject"] },
  { table: "veqi_profiles", key: ["account_id"] },
  { table: "veqi_connections", key: ["account_id", "connector"] },
  { table: "veqi_memory", key: ["id"] },
  { table: "veqi_conversations", key: ["account_id", "id"] },
  { table: "veqi_messages", key: ["account_id", "conversation_id", "seq"] },
  { table: "veqi_tokens", key: ["id"] },
];

const PAGE = 500;

export async function copyVeqiDatabase(source: VeqiSqlClient, target: VeqiSqlClient, log: (line: string) => void = () => undefined): Promise<Record<string, number>> {
  await versionedMigrator(target, VEQI_SCHEMA_NAME, VEQI_POSTGRES_SCHEMA_STATEMENTS);
  const copied: Record<string, number> = {};
  for (const { table, key } of VEQI_TABLES) {
    let count = 0;
    for (let offset = 0; ; offset += PAGE) {
      const rows = await source.query(`SELECT * FROM ${table} ORDER BY ${key.join(", ")} LIMIT ${PAGE} OFFSET ${offset}`);
      for (const row of rows) {
        const columns = Object.keys(row);
        const updates = columns.filter((column) => !key.includes(column));
        // JSONB comes back parsed: send it back as JSON text.
        const values = columns.map((column) => (row[column] !== null && typeof row[column] === "object" ? JSON.stringify(row[column]) : row[column]));
        await target.query(
          `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map((_, index) => `$${index + 1}`).join(", ")})
           ON CONFLICT (${key.join(", ")}) DO ${updates.length ? `UPDATE SET ${updates.map((column) => `${column} = EXCLUDED.${column}`).join(", ")}` : "NOTHING"}`,
          values,
        );
      }
      count += rows.length;
      if (rows.length < PAGE) break;
    }
    copied[table] = count;
    log(`${table}: ${count} rows`);
  }
  return copied;
}

import { neon } from "@neondatabase/serverless";
import type { VeqiSqlClient } from "../core/postgres-store";
import { copyVeqiDatabase } from "./copy-database";

/**
 * `VEQI_COPY_FROM=<Kairen's database URL> VEQI_DATABASE_URL=<Veqi's> node dist-veqi/copy-database.mjs`
 * Safe to run again: it upserts.
 */
function client(url: string): VeqiSqlClient {
  const sql = neon(url);
  return { query: async <Row extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) => (await sql.query(text, [...params])) as Row[] };
}

const from = process.env.VEQI_COPY_FROM?.trim();
const to = process.env.VEQI_DATABASE_URL?.trim();
if (!from || !to || from === to) {
  console.error("Set VEQI_COPY_FROM (where Veqi's tables are now) and VEQI_DATABASE_URL (Veqi's own database), two different databases.");
  process.exit(1);
}
copyVeqiDatabase(client(from), client(to), (line) => console.log(line)).then(
  () => console.log("Done."),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  },
);

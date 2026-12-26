import { PGlite } from "@electric-sql/pglite";
import type { SqlClient } from "./sql";

/**
 * In-process Postgres (PGlite) for the test-suite: the Postgres store runs
 * the same SQL against a real Postgres engine without any external service.
 * Only test files import this module.
 */
export interface PgliteHandle {
  client: SqlClient;
  close(): Promise<void>;
}

export async function createPgliteSqlClient(): Promise<PgliteHandle> {
  const db = new PGlite();
  await db.waitReady;
  return {
    client: {
      async query<Row extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<Row[]> {
        const result = await db.query<Row>(text, [...params]);
        return result.rows;
      },
    },
    close: () => db.close(),
  };
}

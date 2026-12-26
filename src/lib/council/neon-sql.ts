import { neon } from "@neondatabase/serverless";
import type { SqlClient } from "./sql";

/**
 * `SqlClient` over the Neon serverless driver in HTTP mode: one stateless
 * fetch per statement, which is what a Vercel function wants (no connection
 * pool to warm up or leak between invocations). Works with Neon databases,
 * including the ones provisioned through the Vercel Marketplace.
 */
export function createNeonSqlClient(connectionString: string): SqlClient {
  const sql = neon(connectionString);
  return {
    async query<Row extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<Row[]> {
      return (await sql.query(text, [...params])) as Row[];
    },
  };
}

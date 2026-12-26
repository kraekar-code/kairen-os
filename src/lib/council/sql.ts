/**
 * Minimal SQL boundary used by the Postgres council store so the store logic
 * is driver-agnostic: the Neon serverless driver in production, PGlite in
 * tests, `pg` or anything else that can run a parameterised statement.
 */
export interface SqlClient {
  /** Runs one parameterised statement (`$1`, `$2`, …) and returns its rows. */
  query<Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    params?: readonly unknown[],
  ): Promise<Row[]>;
}

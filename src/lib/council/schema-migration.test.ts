import assert from "node:assert/strict";
import test from "node:test";
import { createPgliteSqlClient } from "./pglite-support";
import { isReplaySafeStatement, migrateSchema, schemaHash, type DataMigration } from "./schema-migration";
import type { SqlClient } from "./sql";

const V1 = [`CREATE TABLE IF NOT EXISTS demo_items (id TEXT PRIMARY KEY)`];
const V2 = [...V1, `ALTER TABLE demo_items ADD COLUMN IF NOT EXISTS label TEXT`];

function counting(client: SqlClient): { client: SqlClient; statements: string[] } {
  const statements: string[] = [];
  return {
    statements,
    client: {
      query(text, params) {
        statements.push(text);
        return client.query(text, params);
      },
    },
  };
}

test("a schema already applied costs one read; a changed one is applied again", async () => {
  const handle = await createPgliteSqlClient();
  try {
    await migrateSchema(handle.client, "demo", V1);

    const again = counting(handle.client);
    await migrateSchema(again.client, "demo", V1);
    assert.equal(again.statements.length, 1);
    assert.match(again.statements[0], /^SELECT hash FROM kairen_schema_versions/);

    const upgraded = counting(handle.client);
    await migrateSchema(upgraded.client, "demo", V2);
    assert.ok(upgraded.statements.some((statement) => statement.startsWith("ALTER TABLE demo_items")));
    const columns = await handle.client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'demo_items' ORDER BY column_name`,
    );
    assert.deepEqual(columns.map((row) => row.column_name), ["id", "label"]);

    // Another store's schema is tracked on its own.
    const other = counting(handle.client);
    await migrateSchema(other.client, "other", V1);
    assert.ok(other.statements.length > 1);
  } finally {
    await handle.close();
  }
});

function tagging(id: string, runs: string[]): DataMigration {
  return {
    id,
    async run(client) {
      runs.push(id);
      await client.query(`UPDATE demo_items SET label = $1 WHERE label IS NULL`, [id]);
    },
  };
}

test("a data migration runs once per database, even when the schema changes afterwards", async () => {
  const handle = await createPgliteSqlClient();
  try {
    await migrateSchema(handle.client, "demo", V2);
    await handle.client.query(`INSERT INTO demo_items (id) VALUES ('a')`);

    const runs: string[] = [];
    await migrateSchema(handle.client, "demo", V2, [tagging("0001_label", runs)]);
    assert.deepEqual(runs, ["0001_label"]);
    assert.deepEqual(await handle.client.query(`SELECT label FROM demo_items`), [{ label: "0001_label" }]);

    // Settled: one read, the migration is not run again.
    const again = counting(handle.client);
    await migrateSchema(again.client, "demo", V2, [tagging("0001_label", runs)]);
    assert.equal(again.statements.length, 1);

    // A new schema statement replays the schema, never the migration already done.
    const V3 = [...V2, `CREATE INDEX IF NOT EXISTS demo_items_label_idx ON demo_items (label)`];
    await migrateSchema(handle.client, "demo", V3, [tagging("0001_label", runs), tagging("0002_next", runs)]);
    assert.deepEqual(runs, ["0001_label", "0002_next"]);
  } finally {
    await handle.close();
  }
});

test("a migration another instance is running is left to it, and taken over once its claim expires", async () => {
  const handle = await createPgliteSqlClient();
  try {
    await migrateSchema(handle.client, "demo", V2);
    await handle.client.query(`INSERT INTO kairen_data_migrations (store, id, started_at) VALUES ('demo', '0001_label', now())`);

    const runs: string[] = [];
    const migrations = [tagging("0001_label", runs), tagging("0002_next", runs)];
    await migrateSchema(handle.client, "demo", V2, migrations);
    assert.deepEqual(runs, [], "neither the claimed migration nor the one after it runs");
    assert.equal((await handle.client.query(`SELECT hash FROM kairen_schema_versions WHERE name = 'demo'`))[0].hash, schemaHash(V2));

    // The other instance was cut off: after the claim expires, the next cold start finishes the job.
    await handle.client.query(`UPDATE kairen_data_migrations SET started_at = now() - interval '1 hour'`);
    await migrateSchema(handle.client, "demo", V2, migrations);
    assert.deepEqual(runs, ["0001_label", "0002_next"]);
    assert.equal((await handle.client.query(`SELECT hash FROM kairen_schema_versions WHERE name = 'demo'`))[0].hash, schemaHash(V2, migrations));
  } finally {
    await handle.close();
  }
});

test("a failing migration is reported, keeps its claim and is retried once the claim expires", async () => {
  const handle = await createPgliteSqlClient();
  try {
    let attempts = 0;
    const flaky: DataMigration = {
      id: "0001_flaky",
      async run() {
        attempts += 1;
        if (attempts === 1) throw new Error("boom");
      },
    };
    await assert.rejects(migrateSchema(handle.client, "demo", V1, [flaky]), /Data migration demo\/0001_flaky failed: boom/);
    assert.deepEqual(await handle.client.query(`SELECT error, completed_at FROM kairen_data_migrations`), [{ error: "boom", completed_at: null }]);

    // No retry storm: the next cold starts leave it alone while the claim holds.
    await migrateSchema(handle.client, "demo", V1, [flaky]);
    assert.equal(attempts, 1);

    await handle.client.query(`UPDATE kairen_data_migrations SET started_at = now() - interval '1 hour'`);
    await migrateSchema(handle.client, "demo", V1, [flaky]);
    assert.equal(attempts, 2);
    const [row] = await handle.client.query<{ error: string | null; completed_at: unknown }>(`SELECT error, completed_at FROM kairen_data_migrations`);
    assert.equal(row.error, null);
    assert.ok(row.completed_at);
  } finally {
    await handle.close();
  }
});

test("migration ids must be unique", async () => {
  const handle = await createPgliteSqlClient();
  try {
    const noop: DataMigration = { id: "0001_same", run: async () => undefined };
    await assert.rejects(migrateSchema(handle.client, "demo", V1, [noop, noop]), /repeat an id/);
  } finally {
    await handle.close();
  }
});

test("only statements that can be replayed forever are replay-safe", () => {
  for (const statement of [...V2, `CREATE UNIQUE INDEX IF NOT EXISTS demo_idx ON demo_items (id)`]) assert.ok(isReplaySafeStatement(statement), statement);
  for (const statement of [
    `UPDATE demo_items SET label = 'x'`,
    `ALTER TABLE demo_items RENAME COLUMN label TO name`,
    `ALTER TABLE demo_items DROP COLUMN label`,
    `ALTER TABLE demo_items ALTER COLUMN label TYPE INTEGER USING 0`,
    `CREATE TABLE demo_other (id TEXT)`,
    `DROP TABLE demo_items`,
    `CREATE TABLE IF NOT EXISTS demo_other (id TEXT); DELETE FROM demo_items`,
  ]) {
    assert.ok(!isReplaySafeStatement(statement), statement);
  }
});

import type { VeqiStore } from "./store";
import { IdentityTakenError, type LinkedIdentity, type MemoryItem, type VeqiAccessToken, type VeqiAccount, type VeqiConnection, type VeqiConversation, type VeqiMessage, type VeqiProfile } from "./types";

/** Runs one parameterised statement; structurally the same as the host's SQL clients (Neon in production, PGlite in tests). */
export interface VeqiSqlClient {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<Row[]>;
}

/** Applies the schema; the host passes its own versioned migrator, else the statements run once per instance. */
export type VeqiSchemaMigrator = (client: VeqiSqlClient, name: string, statements: readonly string[]) => Promise<void>;

/**
 * Veqi's tables, all prefixed `veqi_` and touching no table of a host
 * application, so they can move to Veqi's own database unchanged
 * (`VEQI_DATABASE_URL`). Replayed whole whenever one changes: only
 * `CREATE … IF NOT EXISTS` and `ALTER TABLE … ADD COLUMN IF NOT EXISTS`.
 * Timestamps are ISO-8601 text, compared as text.
 */
export const VEQI_POSTGRES_SCHEMA_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS veqi_accounts (
    id TEXT PRIMARY KEY,
    data JSONB NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS veqi_identities (
    provider TEXT NOT NULL,
    subject TEXT NOT NULL,
    account_id TEXT NOT NULL,
    PRIMARY KEY (provider, subject)
  )`,
  `CREATE TABLE IF NOT EXISTS veqi_profiles (
    account_id TEXT PRIMARY KEY,
    data JSONB NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS veqi_connections (
    account_id TEXT NOT NULL,
    connector TEXT NOT NULL,
    data JSONB NOT NULL,
    PRIMARY KEY (account_id, connector)
  )`,
  `CREATE TABLE IF NOT EXISTS veqi_memory (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    data JSONB NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS veqi_memory_account ON veqi_memory (account_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS veqi_conversations (
    account_id TEXT NOT NULL,
    id TEXT NOT NULL,
    data JSONB NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (account_id, id)
  )`,
  `CREATE INDEX IF NOT EXISTS veqi_conversations_recent ON veqi_conversations (account_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS veqi_messages (
    account_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    data JSONB NOT NULL,
    PRIMARY KEY (account_id, conversation_id, seq)
  )`,
  `CREATE TABLE IF NOT EXISTS veqi_tokens (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE,
    data JSONB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS veqi_tokens_account ON veqi_tokens (account_id)`,
];

/** The name the schema is versioned under. */
export const VEQI_SCHEMA_NAME = "veqi";

const runOnce: VeqiSchemaMigrator = async (client, _name, statements) => {
  for (const statement of statements) await client.query(statement);
};

function json(value: unknown): string {
  return JSON.stringify(value);
}

function parse<T>(value: unknown): T {
  return (typeof value === "string" ? JSON.parse(value) : value) as T;
}

function isUniqueViolation(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "23505" || (error instanceof Error && /duplicate key|unique constraint/i.test(error.message));
}

export class PostgresVeqiStore implements VeqiStore {
  private readonly client: VeqiSqlClient;
  private readonly migrate: VeqiSchemaMigrator;
  private ready?: Promise<void>;

  constructor(options: { client: VeqiSqlClient; migrate?: VeqiSchemaMigrator }) {
    this.client = options.client;
    this.migrate = options.migrate ?? runOnce;
  }

  private async sql<Row extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<Row[]> {
    this.ready ??= this.migrate(this.client, VEQI_SCHEMA_NAME, VEQI_POSTGRES_SCHEMA_STATEMENTS).catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    });
    await this.ready;
    return this.client.query<Row>(text, params);
  }

  /**
   * Claims an identity for an account in one statement: a new row, the
   * account's own row again, or a row left by an account whose creation was
   * cut off before its account row was written. Any other owner keeps it.
   */
  private async claimIdentity(accountId: string, identity: LinkedIdentity): Promise<boolean> {
    const rows = await this.sql(
      `INSERT INTO veqi_identities (provider, subject, account_id) VALUES ($1, $2, $3)
       ON CONFLICT (provider, subject) DO UPDATE SET account_id = EXCLUDED.account_id
       WHERE veqi_identities.account_id = EXCLUDED.account_id
          OR NOT EXISTS (SELECT 1 FROM veqi_accounts a WHERE a.id = veqi_identities.account_id)
       RETURNING account_id`,
      [identity.provider, identity.subject, accountId],
    );
    return rows.length > 0;
  }

  async createAccount(account: VeqiAccount): Promise<void> {
    // The identities first: a second account racing for the same identity loses here, before it exists.
    const claimed: LinkedIdentity[] = [];
    for (const identity of account.identities) {
      if (!(await this.claimIdentity(account.id, identity))) {
        // Leaves nothing behind for an account that will not exist.
        for (const done of claimed) await this.sql(`DELETE FROM veqi_identities WHERE provider = $1 AND subject = $2 AND account_id = $3`, [done.provider, done.subject, account.id]);
        throw new IdentityTakenError(identity.provider, identity.subject);
      }
      claimed.push(identity);
    }
    await this.sql(`INSERT INTO veqi_accounts (id, data, created_at) VALUES ($1, $2, $3)`, [account.id, json(account), account.createdAt]);
  }

  async linkIdentity(accountId: string, identity: LinkedIdentity): Promise<void> {
    if (!(await this.claimIdentity(accountId, identity))) throw new IdentityTakenError(identity.provider, identity.subject);
    await this.sql(
      `UPDATE veqi_accounts SET data = jsonb_set(data, '{identities}', (data->'identities') || $2::jsonb)
       WHERE id = $1 AND NOT (data->'identities' @> $3::jsonb)`,
      [accountId, json([identity]), json([{ provider: identity.provider, subject: identity.subject }])],
    );
  }

  async getAccount(accountId: string): Promise<VeqiAccount | undefined> {
    const rows = await this.sql<{ data: unknown }>(`SELECT data FROM veqi_accounts WHERE id = $1`, [accountId]);
    return rows[0] ? parse<VeqiAccount>(rows[0].data) : undefined;
  }

  async findAccountByIdentity(provider: string, subject: string): Promise<VeqiAccount | undefined> {
    const rows = await this.sql<{ data: unknown }>(
      `SELECT a.data FROM veqi_identities i JOIN veqi_accounts a ON a.id = i.account_id WHERE i.provider = $1 AND i.subject = $2`,
      [provider, subject],
    );
    return rows[0] ? parse<VeqiAccount>(rows[0].data) : undefined;
  }

  async getProfile(accountId: string): Promise<VeqiProfile | undefined> {
    const rows = await this.sql<{ data: unknown }>(`SELECT data FROM veqi_profiles WHERE account_id = $1`, [accountId]);
    return rows[0] ? parse<VeqiProfile>(rows[0].data) : undefined;
  }

  async saveProfile(profile: VeqiProfile): Promise<void> {
    await this.sql(`INSERT INTO veqi_profiles (account_id, data) VALUES ($1, $2) ON CONFLICT (account_id) DO UPDATE SET data = EXCLUDED.data`, [profile.accountId, json(profile)]);
  }

  async listConnections(accountId: string): Promise<VeqiConnection[]> {
    const rows = await this.sql<{ data: unknown }>(`SELECT data FROM veqi_connections WHERE account_id = $1 ORDER BY connector`, [accountId]);
    return rows.map((row) => parse<VeqiConnection>(row.data));
  }

  async getConnection(accountId: string, connector: string): Promise<VeqiConnection | undefined> {
    const rows = await this.sql<{ data: unknown }>(`SELECT data FROM veqi_connections WHERE account_id = $1 AND connector = $2`, [accountId, connector]);
    return rows[0] ? parse<VeqiConnection>(rows[0].data) : undefined;
  }

  async saveConnection(connection: VeqiConnection): Promise<void> {
    await this.sql(
      `INSERT INTO veqi_connections (account_id, connector, data) VALUES ($1, $2, $3) ON CONFLICT (account_id, connector) DO UPDATE SET data = EXCLUDED.data`,
      [connection.accountId, connection.connector, json(connection)],
    );
  }

  async listMemory(accountId: string): Promise<MemoryItem[]> {
    const rows = await this.sql<{ data: unknown }>(`SELECT data FROM veqi_memory WHERE account_id = $1 ORDER BY created_at, id`, [accountId]);
    return rows.map((row) => parse<MemoryItem>(row.data));
  }

  async saveMemory(item: MemoryItem): Promise<void> {
    await this.sql(`INSERT INTO veqi_memory (id, account_id, data, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data WHERE veqi_memory.account_id = EXCLUDED.account_id`, [
      item.id,
      item.accountId,
      json(item),
      item.createdAt,
    ]);
  }

  async deleteMemory(accountId: string, id: string): Promise<boolean> {
    const rows = await this.sql(`DELETE FROM veqi_memory WHERE account_id = $1 AND id = $2 RETURNING id`, [accountId, id]);
    return rows.length > 0;
  }

  async getConversation(accountId: string, id: string): Promise<VeqiConversation | undefined> {
    const rows = await this.sql<{ data: unknown }>(`SELECT data FROM veqi_conversations WHERE account_id = $1 AND id = $2`, [accountId, id]);
    return rows[0] ? parse<VeqiConversation>(rows[0].data) : undefined;
  }

  async listConversations(accountId: string, limit: number): Promise<VeqiConversation[]> {
    const rows = await this.sql<{ data: unknown }>(`SELECT data FROM veqi_conversations WHERE account_id = $1 ORDER BY updated_at DESC LIMIT $2`, [accountId, limit]);
    return rows.map((row) => parse<VeqiConversation>(row.data));
  }

  async saveConversation(conversation: VeqiConversation): Promise<void> {
    await this.sql(
      `INSERT INTO veqi_conversations (account_id, id, data, updated_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
      [conversation.accountId, conversation.id, json(conversation), conversation.updatedAt],
    );
  }

  async deleteConversation(accountId: string, id: string): Promise<boolean> {
    await this.sql(`DELETE FROM veqi_messages WHERE account_id = $1 AND conversation_id = $2`, [accountId, id]);
    const rows = await this.sql(`DELETE FROM veqi_conversations WHERE account_id = $1 AND id = $2 RETURNING id`, [accountId, id]);
    return rows.length > 0;
  }

  async listMessages(accountId: string, conversationId: string, limit: number): Promise<VeqiMessage[]> {
    const rows = await this.sql<{ data: unknown }>(
      `SELECT data FROM (SELECT data, seq FROM veqi_messages WHERE account_id = $1 AND conversation_id = $2 ORDER BY seq DESC LIMIT $3) recent ORDER BY seq`,
      [accountId, conversationId, limit],
    );
    return rows.map((row) => parse<VeqiMessage>(row.data));
  }

  async appendMessage(accountId: string, message: Omit<VeqiMessage, "seq">): Promise<VeqiMessage> {
    // One statement takes the next seq; a concurrent append on the same conversation retries once on the key it lost.
    for (let attempt = 1; ; attempt += 1) {
      try {
        const rows = await this.sql<{ data: unknown }>(
          `INSERT INTO veqi_messages (account_id, conversation_id, seq, data)
           SELECT $1, $2, next.seq, jsonb_set($3::jsonb, '{seq}', to_jsonb(next.seq))
           FROM (SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM veqi_messages WHERE account_id = $1 AND conversation_id = $2) next
           RETURNING data`,
          [accountId, message.conversationId, json({ ...message, seq: 0 })],
        );
        return parse<VeqiMessage>(rows[0].data);
      } catch (error) {
        if (attempt >= 2 || !isUniqueViolation(error)) throw error;
      }
    }
  }

  async saveToken(token: VeqiAccessToken): Promise<void> {
    await this.sql(`INSERT INTO veqi_tokens (id, account_id, hash, data) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`, [
      token.id,
      token.accountId,
      token.hash,
      json(token),
    ]);
  }

  async findTokenByHash(hash: string): Promise<VeqiAccessToken | undefined> {
    const rows = await this.sql<{ data: unknown }>(`SELECT data FROM veqi_tokens WHERE hash = $1`, [hash]);
    return rows[0] ? parse<VeqiAccessToken>(rows[0].data) : undefined;
  }

  async listTokens(accountId: string): Promise<VeqiAccessToken[]> {
    const rows = await this.sql<{ data: unknown }>(`SELECT data FROM veqi_tokens WHERE account_id = $1`, [accountId]);
    return rows.map((row) => parse<VeqiAccessToken>(row.data)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

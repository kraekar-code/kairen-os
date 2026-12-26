import assert from "node:assert/strict";
import test from "node:test";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import type { SqlClient } from "@/lib/council/sql";
import { CONTROL_POSTGRES_SCHEMA_STATEMENTS } from "@/lib/control-plane/store/postgres-store";
import { findInstagramLink } from "./instagram";
import { MemoryInspirationStore, PostgresInspirationStore, type InspirationStore } from "./store";
import { TELEGRAM_API } from "./telegram";
import { handleTelegramWebhook, REPLIES, SECRET_TOKEN_HEADER } from "./webhook";

const SECRET = "webhook-secret-123";
const OWNER = 424242;
const TOKEN = "123:bot-token";
const ENV = { IDEA_LAB_TELEGRAM_WEBHOOK_SECRET: SECRET, IDEA_LAB_TELEGRAM_OWNER_ID: String(OWNER), IDEA_LAB_TELEGRAM_BOT_TOKEN: TOKEN };
const REEL = "https://www.instagram.com/reel/DAbc123_xY/";

interface SentMessage {
  url: string;
  body: { chat_id: number; text: string };
}

function telegramMock() {
  const sent: SentMessage[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return Response.json({ ok: true });
  }) as typeof fetch;
  return { sent, fetchImpl };
}

function update(text: string, from = OWNER) {
  return { update_id: 1, message: { message_id: 7, from: { id: from, is_bot: false }, chat: { id: from, type: "private" }, date: 1, text } };
}

/** `secret` null sends no secret-token header. */
function call(body: unknown, secret: string | null = SECRET) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (secret !== null) headers[SECRET_TOKEN_HEADER] = secret;
  return new Request("https://kairen.test/api/idea-lab/telegram", { method: "POST", headers, body: JSON.stringify(body) });
}

async function withDatabase(run: (store: InspirationStore, client: SqlClient) => Promise<void>) {
  const handle = await createPgliteSqlClient();
  try {
    for (const statement of CONTROL_POSTGRES_SCHEMA_STATEMENTS) await handle.client.query(statement);
    await run(new PostgresInspirationStore(handle.client), handle.client);
  } finally {
    await handle.close();
  }
}

async function rowCount(client: SqlClient): Promise<number> {
  const rows = await client.query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM idea_lab_inspirations`);
  return rows[0].count;
}

test("a wrong or missing secret-token header answers 401 and creates no row", async () => {
  await withDatabase(async (store, client) => {
    for (const secret of ["wrong-secret", null, ""]) {
      const telegram = telegramMock();
      const response = await handleTelegramWebhook(call(update(`${REEL} note`), secret), { env: ENV, store: () => store, fetchImpl: telegram.fetchImpl });
      assert.equal(response.status, 401);
      assert.equal(telegram.sent.length, 0);
    }
    assert.equal(await rowCount(client), 0);
  });
});

test("a message from someone other than the owner answers 200 and creates no row", async () => {
  await withDatabase(async (store, client) => {
    const telegram = telegramMock();
    const response = await handleTelegramWebhook(call(update(`${REEL} note`, 999)), { env: ENV, store: () => store, fetchImpl: telegram.fetchImpl });
    assert.equal(response.status, 200);
    assert.equal(await rowCount(client), 0);
    assert.equal(telegram.sent.length, 0);
  });
});

test("the owner's reel link plus text creates one received inspiration and replies received ✓ once", async () => {
  await withDatabase(async (store, client) => {
    const telegram = telegramMock();
    const response = await handleTelegramWebhook(call(update(`${REEL} Idée de SaaS pour les avocats`)), { env: ENV, store: () => store, fetchImpl: telegram.fetchImpl });
    assert.equal(response.status, 200);
    const rows = await client.query<{ status: string; source_url: string; user_note: string; platform: string; attempts: number }>(
      `SELECT status, source_url, user_note, platform, attempts FROM idea_lab_inspirations`,
    );
    assert.deepEqual(rows, [{ status: "received", source_url: REEL, user_note: "Idée de SaaS pour les avocats", platform: "instagram", attempts: 0 }]);
    assert.equal(telegram.sent.length, 1);
    assert.equal(telegram.sent[0].url, `${TELEGRAM_API}/bot${TOKEN}/sendMessage`);
    assert.deepEqual(telegram.sent[0].body, { chat_id: OWNER, text: "received ✓" });
  });
});

test("the same Instagram link sent twice leaves one row", async () => {
  await withDatabase(async (store, client) => {
    const telegram = telegramMock();
    for (const text of [`${REEL} first`, `${REEL} second`, "https://instagram.com/reel/DAbc123_xY/?igsh=abc again"]) {
      const response = await handleTelegramWebhook(call(update(text)), { env: ENV, store: () => store, fetchImpl: telegram.fetchImpl });
      assert.equal(response.status, 200);
    }
    assert.equal(await rowCount(client), 1);
    assert.deepEqual(telegram.sent.map((message) => message.body.text), [REPLIES.received, REPLIES.duplicate, REPLIES.duplicate]);
  });
});

test("a message without an Instagram link creates no row and replies once that a link is expected", async () => {
  await withDatabase(async (store, client) => {
    const telegram = telegramMock();
    const response = await handleTelegramWebhook(call(update("regarde https://youtube.com/watch?v=1")), { env: ENV, store: () => store, fetchImpl: telegram.fetchImpl });
    assert.equal(response.status, 200);
    assert.equal(await rowCount(client), 0);
    assert.equal(telegram.sent.length, 1);
    assert.equal(telegram.sent[0].body.text, REPLIES.noLink);
    assert.match(telegram.sent[0].body.text, /Instagram link/);
  });
});

test("the webhook answers 503 when any of the three IDEA_LAB_TELEGRAM_* variables is unset", async () => {
  for (const name of Object.keys(ENV) as (keyof typeof ENV)[]) {
    for (const value of [undefined, "  "]) {
      const store = new MemoryInspirationStore();
      const telegram = telegramMock();
      const response = await handleTelegramWebhook(call(update(`${REEL} note`)), { env: { ...ENV, [name]: value }, store: () => store, fetchImpl: telegram.fetchImpl });
      assert.equal(response.status, 503, `${name}=${value}`);
      assert.deepEqual(await store.listInspirations(), []);
      assert.equal(telegram.sent.length, 0);
    }
  }
});

test("a failed reply still acknowledges the update and keeps the inspiration", async () => {
  const store = new MemoryInspirationStore();
  const fetchImpl = (async () => new Response("down", { status: 502 })) as unknown as typeof fetch;
  const response = await handleTelegramWebhook(call(update(REEL)), { env: ENV, store: () => store, fetchImpl });
  assert.equal(response.status, 200);
  const [inspiration] = await store.listInspirations();
  assert.equal(inspiration.sourceUrl, REEL);
  assert.equal(inspiration.userNote, null);
});

test("a store failure answers 500 so Telegram delivers the update again", async () => {
  const telegram = telegramMock();
  const store: InspirationStore = {
    addInspiration: async () => {
      throw new Error("database down");
    },
    listInspirations: async () => [],
  };
  const response = await handleTelegramWebhook(call(update(REEL)), { env: ENV, store: () => store, fetchImpl: telegram.fetchImpl });
  assert.equal(response.status, 500);
  assert.equal(telegram.sent.length, 0);
});

test("updates without a message and invalid JSON create nothing", async () => {
  const store = new MemoryInspirationStore();
  const telegram = telegramMock();
  const ignored = await handleTelegramWebhook(call({ update_id: 2, edited_message: update(REEL).message }), { env: ENV, store: () => store, fetchImpl: telegram.fetchImpl });
  assert.equal(ignored.status, 200);
  const invalid = new Request("https://kairen.test/api/idea-lab/telegram", { method: "POST", headers: { [SECRET_TOKEN_HEADER]: SECRET }, body: "{" });
  assert.equal((await handleTelegramWebhook(invalid, { env: ENV, store: () => store, fetchImpl: telegram.fetchImpl })).status, 400);
  assert.deepEqual(await store.listInspirations(), []);
  assert.equal(telegram.sent.length, 0);
});

test("findInstagramLink finds reels and posts, canonicalises them and keeps the rest as the note", () => {
  assert.deepEqual(findInstagramLink(`${REEL} une note`), { url: REEL, note: "une note" });
  assert.deepEqual(findInstagramLink("avant instagram.com/reels/AbC-1?igsh=x après"), { url: "https://www.instagram.com/reel/AbC-1/", note: "avant après" });
  assert.deepEqual(findInstagramLink("https://m.instagram.com/p/XyZ/"), { url: "https://www.instagram.com/p/XyZ/", note: undefined });
  assert.deepEqual(findInstagramLink("https://www.instagram.com/someone/reel/Q1/"), { url: "https://www.instagram.com/reel/Q1/", note: undefined });
  assert.equal(findInstagramLink("https://www.instagram.com/someone/"), undefined);
  assert.equal(findInstagramLink("https://notinstagram.com/reel/Q1/"), undefined);
  assert.equal(findInstagramLink("rien ici"), undefined);
});

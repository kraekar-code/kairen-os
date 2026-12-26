import assert from "node:assert/strict";
import test from "node:test";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import type { SqlClient } from "@/lib/council/sql";
import { CONTROL_POSTGRES_SCHEMA_STATEMENTS } from "@/lib/control-plane/store/postgres-store";
import { ideaLabLaunchEnabled } from "@/lib/feature-flags";
import { ideaLabDigestResponse, type DigestDeps } from "./digest";
import { CONCEPT_SCORE_KEYS, type StrategistConcept, type SynthesisStatus } from "./strategist";
import { PostgresSynthesisStore } from "./synthesis-store";

const SECRET = "cron-secret-123";
const AUTHORIZATION = `Bearer ${SECRET}`;
const TOKEN = "123:bot-token";
const OWNER = "4242";
const CONCEPTS_URL = "https://kairen.example.com/idea-lab/concepts";
/** Monday 12 October 2026, 08:00 in Paris (CEST): the synthesis is the one of 4 Oct 20:00 to 11 Oct 20:00, Paris time. */
const MONDAY = new Date("2026-10-12T06:00:00.000Z");
const PERIOD_START = "2026-10-04T18:00:00.000Z";
const PERIOD_END = "2026-10-11T18:00:00.000Z";

function concept(index: number): StrategistConcept {
  return {
    title: `Concept ${index}`,
    one_liner: "Une phrase.",
    problem: "Un problème.",
    target: "Une cible.",
    value_prop: "Une valeur.",
    type: "saas",
    mvp_scope: "Un MVP.",
    monetization: "Abonnement.",
    competitors: [],
    scores: Object.fromEntries(CONCEPT_SCORE_KEYS.map((key) => [key, 3])) as StrategistConcept["scores"],
    source_inspiration_ids: ["i1"],
  };
}

async function withStore(run: (store: PostgresSynthesisStore, client: SqlClient) => Promise<void>) {
  const handle = await createPgliteSqlClient();
  try {
    for (const statement of CONTROL_POSTGRES_SCHEMA_STATEMENTS) await handle.client.query(statement);
    await run(new PostgresSynthesisStore(handle.client), handle.client);
  } finally {
    await handle.close();
  }
}

async function synthesis(store: PostgresSynthesisStore, status: SynthesisStatus, concepts: number) {
  const saved = await store.saveSynthesis(
    { periodStart: PERIOD_START, periodEnd: PERIOD_END, trends: [], inspirationIds: ["i1"], status, createdAt: PERIOD_END },
    Array.from({ length: concepts }, (_, index) => concept(index)),
  );
  assert.ok(saved);
  return saved;
}

function telegramMock(ok = true) {
  const sent: { url: string; body: { chat_id: string; text: string } }[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return new Response("{}", { status: ok ? 200 : 502 });
  }) as unknown as typeof fetch;
  return { sent, fetchImpl };
}

function deps(store: PostgresSynthesisStore, fetchImpl: typeof fetch, now = MONDAY): DigestDeps {
  return { store, botToken: TOKEN, ownerId: OWNER, conceptsUrl: CONCEPTS_URL, fetchImpl, now: () => now };
}

test("the digest route without the cron authorization answers 401 like the other cron routes and sends nothing", async () => {
  let resolved = 0;
  const factory = () => {
    resolved += 1;
    return undefined;
  };
  for (const authorization of [null, "", "Bearer wrong", SECRET]) {
    assert.equal((await ideaLabDigestResponse(factory, SECRET, authorization)).status, 401, String(authorization));
  }
  assert.equal((await ideaLabDigestResponse(factory, undefined, AUTHORIZATION)).status, 503);
  assert.equal(resolved, 0);
  assert.equal((await ideaLabDigestResponse(factory, SECRET, AUTHORIZATION)).status, 503, "no Telegram bot configured");
});

test("the idea-lab-launch flag gates the digest: while it is off the digest route sends nothing", async () => {
  assert.equal(ideaLabLaunchEnabled({ FEATURE_FLAG_IDEA_LAB_LAUNCH: "false" }), false);
  assert.equal(ideaLabLaunchEnabled({ FEATURE_FLAG_IDEA_LAB: "true", FEATURE_FLAG_IDEA_LAB_LAUNCH: "true" }), true);
  let resolved = 0;
  const factory = () => {
    resolved += 1;
    return undefined;
  };
  assert.equal((await ideaLabDigestResponse(factory, SECRET, null, undefined, false)).status, 401);
  const response = await ideaLabDigestResponse(factory, SECRET, AUTHORIZATION, undefined, false);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "disabled" });
  assert.equal(resolved, 0);
});

test("for a synthesis with 4 concepts the digest sends one message with 4 nouveaux concepts and the Concepts link, and a second call sends nothing", async () => {
  await withStore(async (store) => {
    const saved = await synthesis(store, "completed", 4);
    const telegram = telegramMock();
    const response = await ideaLabDigestResponse(() => deps(store, telegram.fetchImpl), SECRET, AUTHORIZATION);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: "sent", periodStart: PERIOD_START, synthesisId: saved.id, concepts: 4 });
    assert.equal(telegram.sent.length, 1);
    assert.equal(telegram.sent[0].url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
    assert.equal(telegram.sent[0].body.chat_id, OWNER);
    assert.match(telegram.sent[0].body.text, /4 nouveaux concepts/);
    assert.ok(telegram.sent[0].body.text.includes(CONCEPTS_URL));
    assert.ok((await store.getSynthesis(PERIOD_START))?.notifiedAt);

    const again = await ideaLabDigestResponse(() => deps(store, telegram.fetchImpl, new Date("2026-10-12T07:00:00.000Z")), SECRET, AUTHORIZATION);
    assert.equal(again.status, 200);
    assert.equal((await again.json()).status, "already_sent");
    assert.equal(telegram.sent.length, 1);
  });
});

test("for an empty synthesis the digest says the week held nothing usable, without a concept count", async () => {
  await withStore(async (store) => {
    await synthesis(store, "empty", 0);
    const telegram = telegramMock();
    const response = await ideaLabDigestResponse(() => deps(store, telegram.fetchImpl), SECRET, AUTHORIZATION);
    assert.equal(response.status, 200);
    assert.equal(telegram.sent.length, 1);
    assert.match(telegram.sent[0].body.text, /Rien d'exploitable cette semaine/);
    assert.doesNotMatch(telegram.sent[0].body.text, /nouveaux? concepts?/);
  });
});

test("before Monday 08:00 in Paris, for a failed synthesis or without one, the digest sends nothing", async () => {
  await withStore(async (store, client) => {
    const telegram = telegramMock();
    assert.equal((await (await ideaLabDigestResponse(() => deps(store, telegram.fetchImpl), SECRET, AUTHORIZATION)).json()).status, "no_synthesis");
    await synthesis(store, "failed", 0);
    assert.equal((await (await ideaLabDigestResponse(() => deps(store, telegram.fetchImpl), SECRET, AUTHORIZATION)).json()).status, "failed");
    await client.query(`UPDATE idea_lab_syntheses SET status = 'completed'`);
    // Winter time: 06:00 UTC on Monday is 07:00 in Paris, an hour early.
    const early = await ideaLabDigestResponse(() => deps(store, telegram.fetchImpl, new Date("2026-10-12T05:59:00.000Z")), SECRET, AUTHORIZATION);
    assert.equal((await early.json()).status, "too_early");
    assert.equal(telegram.sent.length, 0);
  });
});

test("when Telegram refuses the message the digest answers 500 and the next run sends it", async () => {
  await withStore(async (store) => {
    await synthesis(store, "completed", 1);
    const refused = telegramMock(false);
    assert.equal((await ideaLabDigestResponse(() => deps(store, refused.fetchImpl), SECRET, AUTHORIZATION)).status, 500);
    assert.equal((await store.getSynthesis(PERIOD_START))?.notifiedAt, null);
    const telegram = telegramMock();
    assert.equal((await (await ideaLabDigestResponse(() => deps(store, telegram.fetchImpl), SECRET, AUTHORIZATION)).json()).status, "sent");
    assert.match(telegram.sent[0].body.text, /^1 nouveau concept /);
  });
});

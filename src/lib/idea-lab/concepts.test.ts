import assert from "node:assert/strict";
import test from "node:test";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { CONTROL_POSTGRES_SCHEMA_STATEMENTS } from "@/lib/control-plane/store/postgres-store";
import { decideConcept, MISSING_REASON } from "./concepts";
import { MemoryInspirationStore } from "./store";
import { CONCEPT_SCORE_KEYS, type StrategistConcept } from "./strategist";
import { MemorySynthesisStore, PostgresSynthesisStore, type SynthesisStore } from "./synthesis-store";

function concept(title: string): StrategistConcept {
  return {
    title,
    one_liner: `${title} en une phrase.`,
    problem: "Un problème réel.",
    target: "Les boutiques de luxe.",
    value_prop: "Gagner du temps.",
    type: "service",
    mvp_scope: "Une page et un agent.",
    monetization: "Abonnement mensuel.",
    competitors: ["Concurrent A", "Concurrent B"],
    scores: Object.fromEntries(CONCEPT_SCORE_KEYS.map((key, index) => [key, (index % 5) + 1])) as StrategistConcept["scores"],
    source_inspiration_ids: ["insp-1", "insp-2"],
  };
}

const NOW = new Date("2026-10-12T09:00:00.000Z");

async function seed(store: SynthesisStore) {
  await store.saveSynthesis(
    { periodStart: "2026-10-04T18:00:00.000Z", periodEnd: "2026-10-11T18:00:00.000Z", trends: [], inspirationIds: ["insp-1", "insp-2"], status: "completed", createdAt: "2026-10-11T18:30:00.000Z" },
    ["Alpha", "Beta", "Gamma", "Delta"].map(concept),
  );
  const concepts = await store.listConcepts();
  const byTitle = (title: string) => concepts.find((item) => item.title === title)!;
  return { alpha: byTitle("Alpha"), beta: byTitle("Beta"), gamma: byTitle("Gamma"), delta: byTitle("Delta") };
}

async function checkDecisions(store: SynthesisStore) {
  const { alpha, beta, gamma, delta } = await seed(store);
  const listed = await store.listConcepts();
  assert.equal(listed.length, 4);
  assert.ok(listed.every((item) => item.status === "new" && item.decisionReason === null && item.decidedAt === null));
  assert.deepEqual(listed[0].competitors, ["Concurrent A", "Concurrent B"]);
  assert.deepEqual(listed[0].source_inspiration_ids, ["insp-1", "insp-2"]);
  assert.deepEqual(listed[0].scores, concept("x").scores);

  // Go without a reason: an error, and the concept stays new.
  assert.deepEqual(await decideConcept(store, alpha.id, "go", "   ", NOW), { ok: false, error: MISSING_REASON });
  assert.deepEqual(await decideConcept(store, alpha.id, "go", "", NOW), { ok: false, error: MISSING_REASON });
  assert.equal((await decideConcept(store, alpha.id, "new", "une raison", NOW)).ok, false);
  assert.equal((await decideConcept(store, alpha.id, "launched", "une raison", NOW)).ok, false);
  assert.equal((await decideConcept(store, "missing", "go", "une raison", NOW)).ok, false);
  assert.ok((await store.listConcepts()).every((item) => item.status === "new" && item.decisionReason === null && item.decidedAt === null));

  // Each decision with a reason: status, the reason on one line, and when.
  const go = await decideConcept(store, alpha.id, "go", "  Je connais\n le marché  ", NOW);
  assert.ok(go.ok);
  const later = await decideConcept(store, beta.id, "later", "Pas le temps ce mois-ci", new Date(NOW.getTime() + 60_000));
  assert.ok(later.ok);
  const rejected = await decideConcept(store, gamma.id, "rejected", "trop concurrentiel", new Date(NOW.getTime() + 120_000));
  assert.ok(rejected.ok);

  const after = await store.listConcepts();
  const find = (id: string) => after.find((item) => item.id === id)!;
  assert.deepEqual([find(alpha.id).status, find(alpha.id).decisionReason, find(alpha.id).decidedAt], ["go", "Je connais le marché", NOW.toISOString()]);
  assert.deepEqual([find(beta.id).status, find(beta.id).decisionReason, find(beta.id).decidedAt], ["later", "Pas le temps ce mois-ci", "2026-10-12T09:01:00.000Z"]);
  assert.deepEqual([find(gamma.id).status, find(gamma.id).decisionReason, find(gamma.id).decidedAt], ["rejected", "trop concurrentiel", "2026-10-12T09:02:00.000Z"]);
  assert.equal(find(delta.id).status, "new");

  // New first, then the latest decision first.
  assert.deepEqual(after.map((item) => item.title), ["Delta", "Gamma", "Beta", "Alpha"]);
  // The Strategist sees the decisions with their reasons.
  assert.deepEqual((await store.listLatestDecisions(20)).map((decision) => [decision.status, decision.reason]), [
    ["rejected", "trop concurrentiel"],
    ["later", "Pas le temps ce mois-ci"],
    ["go", "Je connais le marché"],
  ]);
}

test("on Postgres, a decision needs a reason, and with one stores the status, the reason and decided_at; new concepts list first", async () => {
  const handle = await createPgliteSqlClient();
  try {
    for (const statement of CONTROL_POSTGRES_SCHEMA_STATEMENTS) await handle.client.query(statement);
    const store = new PostgresSynthesisStore(handle.client);
    await checkDecisions(store);
    const rows = await handle.client.query<{ title: string; status: string; decision_reason: string | null; decided_at: Date | string | null }>(
      `SELECT title, status, decision_reason, decided_at FROM idea_lab_concepts WHERE title = 'Alpha'`,
    );
    assert.equal(rows[0].status, "go");
    assert.equal(rows[0].decision_reason, "Je connais le marché");
    assert.equal(new Date(rows[0].decided_at!).toISOString(), NOW.toISOString());
  } finally {
    await handle.close();
  }
});

test("the memory store does the same", async () => {
  await checkDecisions(new MemorySynthesisStore(new MemoryInspirationStore()));
});

test("a reason longer than one line's worth is refused", async () => {
  const store = new MemorySynthesisStore(new MemoryInspirationStore());
  const { alpha } = await seed(store);
  assert.equal((await decideConcept(store, alpha.id, "go", "x".repeat(501), NOW)).ok, false);
  assert.equal((await store.listConcepts()).find((item) => item.id === alpha.id)?.status, "new");
});

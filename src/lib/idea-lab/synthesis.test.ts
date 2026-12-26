import assert from "node:assert/strict";
import test from "node:test";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { ModelRegistry, type ModelGateway } from "@/lib/council/providers";
import type { SqlClient } from "@/lib/council/sql";
import { CONTROL_POSTGRES_SCHEMA_STATEMENTS } from "@/lib/control-plane/store/postgres-store";
import type { IdeaLabTheme } from "./analyst";
import { MemoryInspirationStore, PostgresInspirationStore } from "./store";
import {
  CONCEPT_SCORE_KEYS,
  createGatewayStrategist,
  OWNER_PROFILE,
  parseStrategistOutput,
  STRATEGIST_OUTPUT_SCHEMA,
  strategistModelId,
  type ConceptType,
  type StrategistConcept,
} from "./strategist";
import { synthesisPeriod, synthesizeIdeaLabResponse, type SynthesisDeps } from "./synthesis";
import { MemorySynthesisStore, PostgresSynthesisStore } from "./synthesis-store";

const SECRET = "cron-secret-123";
const AUTHORIZATION = `Bearer ${SECRET}`;
/** Sunday 11 October 2026, 20:30 in Paris (CEST): the period is 4 Oct 20:00 to 11 Oct 20:00, Paris time. */
const NOW = new Date("2026-10-11T18:30:00.000Z");
const PERIOD_START = "2026-10-04T18:00:00.000Z";
const PERIOD_END = "2026-10-11T18:00:00.000Z";
const MODEL_ID = "claude.opus-5-5";

function concept(index: number, sources: string[], type: ConceptType = "saas"): StrategistConcept {
  return {
    title: `Concept ${index}`,
    one_liner: `Le concept ${index} en une phrase.`,
    problem: "Un problème réel.",
    target: "Les boutiques de luxe.",
    value_prop: "Gagner du temps.",
    type,
    mvp_scope: "Une page et un agent.",
    monetization: "Abonnement mensuel.",
    competitors: ["Concurrent A"],
    scores: Object.fromEntries(CONCEPT_SCORE_KEYS.map((key) => [key, 4])) as StrategistConcept["scores"],
    source_inspiration_ids: sources,
  };
}

function strategistOutput(ids: string[], concepts = 4) {
  return {
    trends: [
      { title: "Agents", description: "Des agents qui travaillent seuls.", inspiration_ids: ids.slice(0, 3) },
      { title: "Voix", description: "La voix comme interface.", inspiration_ids: ids.slice(3) },
    ],
    raw_ideas: Array.from({ length: 8 }, (_, index) => ({ title: `Idée ${index}`, pitch: "Une idée brute." })),
    critique: Array.from({ length: 8 }, (_, index) => ({ idea: `Idée ${index}`, competition: "Peu.", feasibility: "Seul en un mois.", interest: "Fort.", kept: index < concepts })),
    concepts: Array.from({ length: concepts }, (_, index) => concept(index, [ids[index % ids.length]], index === 0 ? "service" : "saas")),
  };
}

type GatewayRequest = Parameters<ModelGateway["invoke"]>[1];

/** A gateway whose model answers `answer` without checking it, as a misbehaving provider would. */
function fakeGateway(answer: (request: GatewayRequest) => unknown) {
  const requests: { modelId: string; request: GatewayRequest }[] = [];
  const registry = new ModelRegistry([{ id: MODEL_ID, label: MODEL_ID, provider: "anthropic", model: "claude-opus-5-5", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } }]);
  const gateway = {
    registry,
    invoke: async (modelId: string, request: GatewayRequest) => {
      requests.push({ modelId, request });
      return { output: answer(request), model: "claude-opus-5-5", requestedModel: "claude-opus-5-5" };
    },
  } as unknown as Pick<ModelGateway, "invoke" | "registry">;
  return { gateway, requests };
}

interface Database {
  client: SqlClient;
  inspirations: PostgresInspirationStore;
  store: PostgresSynthesisStore;
}

async function withDatabase(run: (database: Database) => Promise<void>) {
  const handle = await createPgliteSqlClient();
  try {
    for (const statement of CONTROL_POSTGRES_SCHEMA_STATEMENTS) await handle.client.query(statement);
    await run({ client: handle.client, inspirations: new PostgresInspirationStore(handle.client), store: new PostgresSynthesisStore(handle.client) });
  } finally {
    await handle.close();
  }
}

let reel = 0;

/** An inspiration received at `receivedAt` and analysed. */
async function analyzedInspiration({ client, inspirations }: Database, receivedAt: string, themes: IdeaLabTheme[] = ["automation"]): Promise<string> {
  reel += 1;
  const inspiration = await inspirations.addInspiration({ sourceUrl: `https://www.instagram.com/reel/R${reel}/`, platform: "instagram" });
  assert.ok(inspiration);
  await client.query(`UPDATE idea_lab_inspirations SET received_at = $2 WHERE id = $1`, [inspiration.id, receivedAt]);
  await inspirations.completeInspiration(inspiration.id, "analyzed", { caption: null, author: null }, {
    inspiration_id: inspiration.id,
    transcript: "Transcription.",
    on_screen_text: "",
    summary: `Résumé ${reel}.`,
    core_idea: `Idée centrale ${reel}.`,
    ai_tech: ["GPT"],
    themes,
    hook_reason: "Une promesse forte.",
    uncertain: false,
    model: "claude-haiku-4-5",
    created_at: receivedAt,
  });
  return inspiration.id;
}

/** Six inspirations analysed within the period, one before it and one in it still waiting for its analysis. */
async function seedWeek(database: Database): Promise<string[]> {
  const ids: string[] = [];
  for (let day = 5; day <= 10; day += 1) ids.push(await analyzedInspiration(database, `2026-10-${String(day).padStart(2, "0")}T10:00:00.000Z`));
  await analyzedInspiration(database, "2026-10-01T10:00:00.000Z");
  await database.inspirations.addInspiration({ sourceUrl: "https://www.instagram.com/reel/pending/", platform: "instagram" });
  return ids;
}

function deps(store: PostgresSynthesisStore, gateway: Pick<ModelGateway, "invoke" | "registry">): SynthesisDeps {
  return { store, strategist: createGatewayStrategist(gateway, MODEL_ID), now: () => NOW };
}

async function syntheses(client: SqlClient) {
  return client.query<{ id: string; status: string; inspiration_ids: string[]; period_start: string | Date; period_end: string | Date; trends: unknown }>(`SELECT * FROM idea_lab_syntheses`);
}

async function concepts(client: SqlClient) {
  return client.query<{ id: string; synthesis_id: string; status: string; type: string; source_inspiration_ids: string[]; scores: unknown; decided_at: unknown }>(`SELECT * FROM idea_lab_concepts`);
}

test("the Strategist route without the cron authorization answers 401 and runs nothing", async () => {
  let resolved = 0;
  const factory = () => {
    resolved += 1;
    return undefined;
  };
  for (const authorization of [null, "", "Bearer wrong", SECRET]) {
    const response = await synthesizeIdeaLabResponse(factory, SECRET, authorization);
    assert.equal(response.status, 401, String(authorization));
  }
  assert.equal((await synthesizeIdeaLabResponse(factory, undefined, AUTHORIZATION)).status, 503);
  assert.equal(resolved, 0);
  assert.equal((await synthesizeIdeaLabResponse(factory, SECRET, AUTHORIZATION)).status, 503, "no model configured");
});

test("with 6 analysed inspirations and 4 valid concepts the route writes one completed synthesis and 4 new concepts citing the period", async () => {
  await withDatabase(async (database) => {
    const ids = await seedWeek(database);
    const { gateway, requests } = fakeGateway(() => strategistOutput(ids));
    const response = await synthesizeIdeaLabResponse(() => deps(database.store, gateway), SECRET, AUTHORIZATION);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "completed");
    assert.equal(body.concepts, 4);

    const [synthesis, ...others] = await syntheses(database.client);
    assert.equal(others.length, 0);
    assert.equal(synthesis.status, "completed");
    assert.equal(new Date(synthesis.period_start).toISOString(), PERIOD_START);
    assert.equal(new Date(synthesis.period_end).toISOString(), PERIOD_END);
    assert.deepEqual([...synthesis.inspiration_ids].sort(), [...ids].sort());

    const rows = await concepts(database.client);
    assert.equal(rows.length, 4);
    for (const row of rows) {
      assert.equal(row.status, "new");
      assert.equal(row.synthesis_id, synthesis.id);
      assert.equal(row.decided_at, null);
      assert.ok(row.source_inspiration_ids.length >= 1);
      for (const source of row.source_inspiration_ids) assert.ok(ids.includes(source), `${source} is from the period`);
    }
    assert.ok(rows.some((row) => row.type === "service"));

    assert.equal(requests.length, 1);
    assert.equal(requests[0].modelId, MODEL_ID);
    assert.equal(requests[0].request.response?.schema, STRATEGIST_OUTPUT_SCHEMA);
    assert.equal(requests[0].request.response?.strict, true);
    for (const id of ids) assert.ok(requests[0].request.user.includes(id));
  });
});

test("calling the Strategist route twice for the same period leaves one synthesis and calls the model once", async () => {
  await withDatabase(async (database) => {
    const ids = await seedWeek(database);
    const { gateway, requests } = fakeGateway(() => strategistOutput(ids));
    const first = await synthesizeIdeaLabResponse(() => deps(database.store, gateway), SECRET, AUTHORIZATION);
    const second = await synthesizeIdeaLabResponse(() => deps(database.store, gateway), SECRET, AUTHORIZATION);
    assert.equal((await first.json()).status, "completed");
    assert.equal((await second.json()).status, "skipped");
    assert.equal((await syntheses(database.client)).length, 1);
    assert.equal((await concepts(database.client)).length, 4);
    assert.equal(requests.length, 1);
  });
});

test("a period without inspiration gets one empty synthesis and zero concepts, without calling the model", async () => {
  await withDatabase(async (database) => {
    await analyzedInspiration(database, "2026-10-01T10:00:00.000Z");
    const { gateway, requests } = fakeGateway(() => strategistOutput([]));
    const response = await synthesizeIdeaLabResponse(() => deps(database.store, gateway), SECRET, AUTHORIZATION);
    assert.equal((await response.json()).status, "empty");
    const rows = await syntheses(database.client);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "empty");
    assert.deepEqual(rows[0].inspiration_ids, []);
    assert.equal((await concepts(database.client)).length, 0);
    assert.equal(requests.length, 0);
  });
});

test("a model answer that fails the schema leaves the synthesis failed with no concept, and a later run replaces it", async () => {
  await withDatabase(async (database) => {
    const ids = await seedWeek(database);
    const invalid = strategistOutput(ids);
    const broken = { ...invalid, concepts: invalid.concepts.map(({ scores, ...rest }, index) => (index === 1 ? rest : { ...rest, scores })) };
    const { gateway } = fakeGateway(() => broken);
    const response = await synthesizeIdeaLabResponse(() => deps(database.store, gateway), SECRET, AUTHORIZATION);
    assert.equal((await response.json()).status, "failed");
    let rows = await syntheses(database.client);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "failed");
    assert.equal((await concepts(database.client)).length, 0);

    const { gateway: valid } = fakeGateway(() => strategistOutput(ids));
    await synthesizeIdeaLabResponse(() => deps(database.store, valid), SECRET, AUTHORIZATION);
    rows = await syntheses(database.client);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "completed");
    assert.equal((await concepts(database.client)).length, 4);
  });
});

test("the Strategist prompt holds the 20 latest decisions with their reasons, every preference, the themes and the owner profile", async () => {
  await withDatabase(async (database) => {
    const ids = await seedWeek(database);
    await analyzedInspiration(database, "2026-08-01T10:00:00.000Z", ["voice"]);
    await analyzedInspiration(database, "2026-06-01T10:00:00.000Z", ["legal"]);
    await database.client.query(
      `INSERT INTO idea_lab_syntheses (id, period_start, period_end, trends, inspiration_ids, status, created_at) VALUES ('old', '2026-09-27T18:00:00Z', '2026-10-04T18:00:00Z', '[]', '{}', 'completed', '2026-10-04T18:00:00Z')`,
    );
    const statuses = ["go", "later", "rejected"];
    for (let index = 1; index <= 25; index += 1) {
      await database.client.query(
        `INSERT INTO idea_lab_concepts (id, synthesis_id, title, one_liner, problem, target, value_prop, type, mvp_scope, monetization, competitors, scores, source_inspiration_ids, status, decision_reason, decided_at, created_at)
         VALUES ($1, 'old', $2, 'Une phrase.', 'p', 't', 'v', 'saas', 'm', 'mo', '[]', '{}', '{}', $3, $4, $5, '2026-10-04T18:00:00Z')`,
        [`decided-${index}`, `Décidé ${index}`, statuses[index % 3], `Raison numéro ${index}`, new Date(Date.parse("2026-10-05T00:00:00Z") + index * 60_000).toISOString()],
      );
    }
    await database.client.query(
      `INSERT INTO idea_lab_concepts (id, synthesis_id, title, one_liner, problem, target, value_prop, type, mvp_scope, monetization, competitors, scores, source_inspiration_ids, status, created_at)
       VALUES ('undecided', 'old', 'Pas encore décidé', 'Une phrase.', 'p', 't', 'v', 'saas', 'm', 'mo', '[]', '{}', '{}', 'new', '2026-10-04T18:00:00Z')`,
    );
    const preferences = [
      ["likes", "Aime les services B2B pour le retail de luxe."],
      ["dislikes", "N'aime pas les marchés trop concurrentiels."],
      ["constraint", "Pas plus de 5 heures par semaine."],
    ];
    for (const [index, [kind, statement]] of preferences.entries()) {
      await database.client.query(`INSERT INTO idea_lab_preferences (id, kind, statement, derived_from_concept_id, updated_at) VALUES ($1, $2, $3, $4, $5)`, [
        `preference-${index}`,
        kind,
        statement,
        index === 1 ? "decided-3" : null,
        "2026-10-06T00:00:00Z",
      ]);
    }

    const { gateway, requests } = fakeGateway(() => strategistOutput(ids));
    await synthesizeIdeaLabResponse(() => deps(database.store, gateway), SECRET, AUTHORIZATION);
    assert.equal(requests.length, 1);
    const { user, system } = requests[0].request;

    for (let index = 6; index <= 25; index += 1) {
      assert.ok(user.includes(`"Décidé ${index}"`), `decision ${index} is in the prompt`);
      assert.ok(user.includes(`Reason: Raison numéro ${index}`), `reason ${index} is in the prompt`);
    }
    for (let index = 1; index <= 5; index += 1) assert.ok(!user.includes(`"Décidé ${index}"`), `decision ${index} is not among the 20 latest`);
    assert.ok(!user.includes("Pas encore décidé"));
    assert.ok(user.indexOf(`"Décidé 25"`) < user.indexOf(`"Décidé 6"`), "newest decision first");
    assert.ok(user.includes("(20)"));
    for (const [kind, statement] of preferences) assert.ok(user.includes(`[${kind}] ${statement}`), statement);
    for (const profileLine of OWNER_PROFILE.split("\n")) assert.ok(user.includes(profileLine));
    assert.match(user, /- automation: 7/);
    assert.match(user, /- voice: 1/);
    assert.doesNotMatch(user, /legal/, "themes older than 90 days are left out");
    assert.match(system, /2 to 4 trends/);
    assert.match(system, /8 to 10 raw business ideas/);
    assert.match(system, /critique/);
    assert.match(system, /3 to 5/);
    assert.match(system, /Never propose again a concept the owner rejected/);
    assert.match(system, /nothing usable/);
    assert.equal(requests[0].request.reasoningEffort, "medium");
  });
});

test("a period ends on Sunday at 20:00 in Paris, summer or winter time", () => {
  assert.deepEqual(synthesisPeriod(NOW), { start: PERIOD_START, end: PERIOD_END });
  // 19:59 in Paris: the week has not ended yet.
  assert.deepEqual(synthesisPeriod(new Date("2026-10-11T17:59:00.000Z")), { start: "2026-09-27T18:00:00.000Z", end: PERIOD_START });
  // Sunday 1 November, 19:00 UTC is 20:00 CET; the previous period ended on 25 October, the day the clocks went back.
  assert.deepEqual(synthesisPeriod(new Date("2026-11-01T19:00:00.000Z")), { start: "2026-10-25T19:00:00.000Z", end: "2026-11-01T19:00:00.000Z" });
  // 18:00 UTC that day is 19:00 CET: still the period ending on 25 October, which started in summer time.
  assert.deepEqual(synthesisPeriod(new Date("2026-11-01T18:00:00.000Z")), { start: "2026-10-18T18:00:00.000Z", end: "2026-10-25T19:00:00.000Z" });
  // A Wednesday.
  assert.deepEqual(synthesisPeriod(new Date("2026-10-14T09:00:00.000Z")), { start: PERIOD_START, end: PERIOD_END });
});

test("parseStrategistOutput enforces the rules of the prompt", () => {
  const ids = ["a", "b", "c", "d", "e", "f"];
  assert.equal(parseStrategistOutput(strategistOutput(ids), ids).concepts.length, 4);
  assert.deepEqual(parseStrategistOutput({ trends: [], raw_ideas: [], critique: [], concepts: [] }, ids).concepts, []);
  const allSaas = strategistOutput(ids);
  allSaas.concepts[0].type = "saas";
  assert.throws(() => parseStrategistOutput(allSaas, ids), /not a SaaS/);
  assert.throws(() => parseStrategistOutput(strategistOutput(ids, 2), ids), /concepts must hold 3 to 5/);
  assert.throws(() => parseStrategistOutput(strategistOutput(ids, 6), ids), /concepts must hold 3 to 5/);
  const outside = strategistOutput(ids);
  outside.concepts[1].source_inspiration_ids = ["elsewhere"];
  assert.throws(() => parseStrategistOutput(outside, ids), /outside the period/);
  const uncited = strategistOutput(ids);
  uncited.concepts[1].source_inspiration_ids = [];
  assert.throws(() => parseStrategistOutput(uncited, ids), /at least one inspiration/);
  const badScore = strategistOutput(ids);
  badScore.concepts[2].scores.market_size = 6;
  assert.throws(() => parseStrategistOutput(badScore, ids), /market_size must be an integer from 1 to 5/);
  const fewIdeas = strategistOutput(ids);
  fewIdeas.raw_ideas = fewIdeas.raw_ideas.slice(0, 7);
  assert.throws(() => parseStrategistOutput(fewIdeas, ids), /raw_ideas must hold 8 to 10/);
  assert.throws(() => parseStrategistOutput({ ...strategistOutput(ids), extra: true }, ids), /unexpected fields: extra/);
});

test("the Strategist runs on IDEA_LAB_STRATEGIST_MODEL, else the most capable configured model", () => {
  const registry = (ids: string[]) => new ModelRegistry(ids.map((id) => ({ id, label: id, provider: "anthropic" as const, model: id, family: id, capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } })));
  assert.equal(strategistModelId(registry(["claude.haiku-4-5", "claude.sonnet-5-5", "claude.opus-5-5"]), {}), "claude.opus-5-5");
  assert.equal(strategistModelId(registry(["claude.haiku-4-5", "claude.sonnet-5-5"]), {}), "claude.sonnet-5-5");
  assert.equal(strategistModelId(registry(["custom"]), {}), "custom");
  assert.equal(strategistModelId(registry(["claude.opus-5-5", "claude.haiku-4-5"]), { IDEA_LAB_STRATEGIST_MODEL: "claude.haiku-4-5" }), "claude.haiku-4-5");
  assert.equal(strategistModelId(registry(["claude.opus-5-5"]), { IDEA_LAB_STRATEGIST_MODEL: "missing" }), undefined);
  assert.equal(strategistModelId(registry([]), {}), undefined);
});

test("the memory synthesis store keeps one synthesis per period unless it failed", async () => {
  const store = new MemorySynthesisStore(new MemoryInspirationStore());
  const synthesis = { periodStart: PERIOD_START, periodEnd: PERIOD_END, trends: [], inspirationIds: ["a"], createdAt: NOW.toISOString() };
  const failed = await store.saveSynthesis({ ...synthesis, status: "failed" }, []);
  const completed = await store.saveSynthesis({ ...synthesis, status: "completed" }, [concept(1, ["a"], "service")]);
  assert.equal(completed?.id, failed?.id);
  assert.equal(await store.saveSynthesis({ ...synthesis, status: "empty" }, []), undefined);
  assert.equal(store.syntheses.length, 1);
  assert.equal(store.concepts.length, 1);
  assert.equal(store.concepts[0].status, "new");
  assert.equal((await store.getSynthesis(PERIOD_START))?.status, "completed");
});

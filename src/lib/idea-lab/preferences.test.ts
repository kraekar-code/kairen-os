import assert from "node:assert/strict";
import test from "node:test";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { ModelRegistry, type ModelGateway } from "@/lib/council/providers";
import type { SqlClient } from "@/lib/council/sql";
import { CONTROL_POSTGRES_SCHEMA_STATEMENTS } from "@/lib/control-plane/store/postgres-store";
import { ANALYST_OUTPUT_SCHEMA, createGatewayAnalyst, IDEA_LAB_THEMES } from "./analyst";
import { recordDecision } from "./concepts";
import { createGatewayPreferenceDeriver, editPreference, parseDerivedPreference, preferenceModelId, PREFERENCE_SYSTEM_PROMPT, type PreferenceDeps } from "./preferences";
import { MemoryInspirationStore, PostgresInspirationStore } from "./store";
import { CONCEPT_SCORE_KEYS, createGatewayStrategist, type StrategistConcept } from "./strategist";
import { runSynthesis } from "./synthesis";
import { MemorySynthesisStore, PostgresSynthesisStore, type SynthesisStore } from "./synthesis-store";
import { MemoryThemeStore, parseThemeList, PostgresThemeStore, saveThemeList } from "./themes";

type GatewayRequest = Parameters<ModelGateway["invoke"]>[1];

const NOW = new Date("2026-10-12T09:00:00.000Z");

function concept(title: string): StrategistConcept {
  return {
    title,
    one_liner: `${title} en une phrase.`,
    problem: "Un problème réel.",
    target: "Les boutiques de luxe.",
    value_prop: "Gagner du temps.",
    type: "saas",
    mvp_scope: "Une page et un agent.",
    monetization: "Abonnement mensuel.",
    competitors: ["Concurrent A"],
    scores: Object.fromEntries(CONCEPT_SCORE_KEYS.map((key) => [key, 3])) as StrategistConcept["scores"],
    source_inspiration_ids: ["insp-1"],
  };
}

async function seed(store: SynthesisStore) {
  await store.saveSynthesis(
    // The week before the one the Strategist test below synthesises.
    { periodStart: "2026-09-27T18:00:00.000Z", periodEnd: "2026-10-04T18:00:00.000Z", trends: [], inspirationIds: ["insp-1"], status: "completed", createdAt: "2026-10-04T18:30:00.000Z" },
    ["Alpha", "Beta", "Gamma"].map(concept),
  );
  const concepts = await store.listConcepts();
  return Object.fromEntries(concepts.map((item) => [item.title, item.id])) as Record<"Alpha" | "Beta" | "Gamma", string>;
}

/** A gateway whose model answers `answer(request)`, recording each request. */
function fakeGateway(answer: (request: GatewayRequest) => unknown) {
  const requests: GatewayRequest[] = [];
  const gateway = {
    invoke: async (_modelId: string, request: GatewayRequest) => {
      requests.push(request);
      return { output: answer(request), model: "claude-haiku-4-5", requestedModel: "claude-haiku-4-5" };
    },
  } as unknown as Pick<ModelGateway, "invoke">;
  return { gateway, requests };
}

function preferenceDeps(store: SynthesisStore, answer: (request: GatewayRequest) => unknown) {
  const { gateway, requests } = fakeGateway(answer);
  const deps: PreferenceDeps = { store, deriver: createGatewayPreferenceDeriver(gateway, "claude.haiku-4-5"), now: () => NOW };
  return { deps, requests };
}

async function withPostgres(run: (database: { client: SqlClient; store: PostgresSynthesisStore; inspirations: PostgresInspirationStore }) => Promise<void>) {
  const handle = await createPgliteSqlClient();
  try {
    for (const statement of CONTROL_POSTGRES_SCHEMA_STATEMENTS) await handle.client.query(statement);
    await run({ client: handle.client, store: new PostgresSynthesisStore(handle.client), inspirations: new PostgresInspirationStore(handle.client) });
  } finally {
    await handle.close();
  }
}

async function preferenceRows(client: SqlClient) {
  return client.query<{ id: string; kind: string; statement: string; derived_from_concept_id: string | null }>(`SELECT id, kind, statement, derived_from_concept_id FROM idea_lab_preferences ORDER BY updated_at, id`);
}

test("a Rejeté decision with reason “trop concurrentiel” stores one dislikes preference linked to the concept", async () => {
  await withPostgres(async ({ client, store }) => {
    const ids = await seed(store);
    const { deps, requests } = preferenceDeps(store, () => ({ kind: "dislikes", statement: "Les marchés déjà très concurrentiels.", updates_preference_id: "" }));
    const result = await recordDecision(store, deps, ids.Alpha, "rejected", "trop concurrentiel", NOW);
    assert.ok(result.ok);
    assert.deepEqual(
      (await preferenceRows(client)).map(({ kind, statement, derived_from_concept_id }) => ({ kind, statement, derived_from_concept_id })),
      [{ kind: "dislikes", statement: "Les marchés déjà très concurrentiels.", derived_from_concept_id: ids.Alpha }],
    );
    // One short call that reads the decision, the reason and the concept, held to the kinds a rejection may teach.
    assert.equal(requests.length, 1);
    assert.match(requests[0].user, /Decision: Rejeté/);
    assert.match(requests[0].user, /Reason: trop concurrentiel/);
    assert.match(requests[0].user, /title: Alpha/);
    assert.deepEqual((requests[0].response?.schema.properties as Record<string, { enum?: string[] }>).kind.enum, ["dislikes", "constraint"]);
    assert.equal(requests[0].response?.strict, true);
    assert.ok((requests[0].maxOutputTokens ?? Infinity) <= 500);
  });
});

test("a Go decision derives a likes preference, and a later Go updates it, linked to the latest concept, without adding a row", async () => {
  await withPostgres(async ({ client, store }) => {
    const ids = await seed(store);
    const first = preferenceDeps(store, () => ({ kind: "likes", statement: "Les services pour le retail de luxe.", updates_preference_id: "" }));
    assert.ok((await recordDecision(store, first.deps, ids.Alpha, "go", "Je connais le marché", NOW)).ok);
    const [created] = await preferenceRows(client);
    assert.deepEqual([created.kind, created.derived_from_concept_id], ["likes", ids.Alpha]);

    // The listed preferences, with their ids, reach the model, which rewrites the one it refines.
    const second = preferenceDeps(store, (request) => {
      assert.ok(request.user.includes(`id: ${created.id} [likes] Les services pour le retail de luxe.`));
      return { kind: "likes", statement: "Les services et outils pour le retail de luxe.", updates_preference_id: created.id };
    });
    assert.ok((await recordDecision(store, second.deps, ids.Beta, "go", "Encore le luxe, j'adore", new Date(NOW.getTime() + 60_000))).ok);
    assert.deepEqual(await preferenceRows(client), [{ id: created.id, kind: "likes", statement: "Les services et outils pour le retail de luxe.", derived_from_concept_id: ids.Beta }]);
  });
});

test("a reason that states a constraint derives a constraint; Plus tard may derive none; a failed call keeps the decision", async () => {
  const store = new MemorySynthesisStore(new MemoryInspirationStore());
  const ids = await seed(store);
  const constraint = preferenceDeps(store, () => ({ kind: "constraint", statement: "Pas plus de cinq heures par semaine.", updates_preference_id: "" }));
  assert.ok((await recordDecision(store, constraint.deps, ids.Alpha, "go", "ok si moins de 5 h par semaine", NOW)).ok);
  assert.deepEqual((await store.listPreferences()).map(({ kind, derivedFromConceptId }) => [kind, derivedFromConceptId]), [["constraint", ids.Alpha]]);

  const none = preferenceDeps(store, () => ({ kind: "none", statement: "", updates_preference_id: "" }));
  assert.ok((await recordDecision(store, none.deps, ids.Beta, "later", "pas maintenant", NOW)).ok);
  assert.equal((await store.listPreferences()).length, 1);

  // A dislike after Go is refused by the check: nothing stored, the decision kept.
  const wrong = preferenceDeps(store, () => ({ kind: "dislikes", statement: "x", updates_preference_id: "" }));
  const result = await recordDecision(store, wrong.deps, ids.Gamma, "go", "bien", NOW);
  assert.ok(result.ok);
  assert.equal(result.concept.status, "go");
  assert.equal((await store.listPreferences()).length, 1);

  // Without a reason, neither the decision nor a call.
  const unused = preferenceDeps(store, () => assert.fail("no call without a reason"));
  assert.equal((await recordDecision(store, unused.deps, ids.Gamma, "rejected", " ", NOW)).ok, false);
  assert.equal(unused.requests.length, 0);
});

test("parseDerivedPreference holds the answer to the decision's kinds, one line and listed ids", () => {
  const preferences = [{ id: "p1", kind: "likes" as const, statement: "Le luxe.", derivedFromConceptId: null, updatedAt: NOW.toISOString() }];
  assert.deepEqual(parseDerivedPreference({ kind: "likes", statement: "  Le  luxe\n et l'IA ", updates_preference_id: "p1" }, "go", preferences), { kind: "likes", statement: "Le luxe et l'IA", updates_preference_id: "p1" });
  assert.throws(() => parseDerivedPreference({ kind: "likes", statement: "x", updates_preference_id: "" }, "rejected", preferences), /kind/);
  assert.throws(() => parseDerivedPreference({ kind: "none", statement: "", updates_preference_id: "" }, "go", preferences), /kind/);
  assert.throws(() => parseDerivedPreference({ kind: "likes", statement: "", updates_preference_id: "" }, "go", preferences), /statement/);
  assert.throws(() => parseDerivedPreference({ kind: "likes", statement: "x", updates_preference_id: "p9" }, "go", preferences), /names no preference/);
  assert.throws(() => parseDerivedPreference({ kind: "likes", statement: "x", updates_preference_id: "", extra: 1 }, "go", preferences), /unexpected/);
  assert.match(PREFERENCE_SYSTEM_PROMPT, /constraint/);
  const registry = (ids: string[]) => new ModelRegistry(ids.map((id) => ({ id, label: id, provider: "anthropic" as const, model: id, family: id, capabilities: { structuredOutput: true, reasoningEffort: false, temperature: true } })));
  assert.equal(preferenceModelId(registry(["claude.opus-5-5", "claude.haiku-4-5"]), {}), "claude.haiku-4-5");
  assert.equal(preferenceModelId(registry(["claude.opus-5-5", "claude.haiku-4-5"]), { IDEA_LAB_PREFERENCE_MODEL: "claude.opus-5-5" }), "claude.opus-5-5");
  assert.equal(preferenceModelId(registry([]), {}), undefined);
});

test("settings: preferences list, edit (kind and statement, the link kept) and delete, on Postgres and in memory", async () => {
  const check = async (store: SynthesisStore) => {
    const ids = await seed(store);
    const a = await store.saveDerivedPreference({ kind: "likes", statement: "Le luxe.", derivedFromConceptId: ids.Alpha, updatedAt: NOW.toISOString() });
    const b = await store.saveDerivedPreference({ kind: "dislikes", statement: "La concurrence.", derivedFromConceptId: ids.Beta, updatedAt: NOW.toISOString() });
    assert.ok(a && b);
    assert.deepEqual((await store.listPreferences()).map((preference) => preference.statement).sort(), ["La concurrence.", "Le luxe."]);

    const edited = await editPreference(store, a.id, "constraint", "  Seul,\n le soir ", new Date(NOW.getTime() + 1000));
    assert.ok(edited.ok);
    assert.deepEqual([edited.preference.kind, edited.preference.statement, edited.preference.derivedFromConceptId], ["constraint", "Seul, le soir", ids.Alpha]);
    assert.equal((await editPreference(store, a.id, "loves", "x")).ok, false);
    assert.equal((await editPreference(store, a.id, "likes", "  ")).ok, false);
    assert.equal((await editPreference(store, a.id, "likes", "x".repeat(301))).ok, false);
    assert.equal((await editPreference(store, "missing", "likes", "x")).ok, false);
    assert.equal((await store.listPreferences()).find((preference) => preference.id === a.id)?.statement, "Seul, le soir");

    assert.equal(await store.deletePreference(b.id), true);
    assert.equal(await store.deletePreference(b.id), false);
    assert.deepEqual((await store.listPreferences()).map((preference) => preference.id), [a.id]);
  };
  await withPostgres(({ store }) => check(store));
  await check(new MemorySynthesisStore(new MemoryInspirationStore()));
});

test("deleting a preference removes it from the next Strategist prompt", async () => {
  await withPostgres(async ({ client, store, inspirations }) => {
    const inspiration = await inspirations.addInspiration({ sourceUrl: "https://www.instagram.com/reel/PREF1/", platform: "instagram" });
    assert.ok(inspiration);
    await client.query(`UPDATE idea_lab_inspirations SET received_at = $2 WHERE id = $1`, [inspiration.id, "2026-10-06T10:00:00.000Z"]);
    await inspirations.completeInspiration(inspiration.id, "analyzed", { caption: null, author: null }, {
      inspiration_id: inspiration.id,
      transcript: "Transcription.",
      on_screen_text: "",
      summary: "Résumé.",
      core_idea: "Idée.",
      ai_tech: [],
      themes: ["automation"],
      hook_reason: "Accroche.",
      uncertain: false,
      model: "claude-haiku-4-5",
      created_at: "2026-10-06T10:00:00.000Z",
    });
    const ids = await seed(store);
    const kept = await store.saveDerivedPreference({ kind: "likes", statement: "Les services B2B.", derivedFromConceptId: ids.Alpha, updatedAt: NOW.toISOString() });
    const removed = await store.saveDerivedPreference({ kind: "dislikes", statement: "Les applis grand public.", derivedFromConceptId: ids.Beta, updatedAt: NOW.toISOString() });
    assert.ok(kept && removed);
    assert.equal(await store.deletePreference(removed.id), true);

    const registry = new ModelRegistry([{ id: "claude.opus-5-5", label: "Opus", provider: "anthropic", model: "claude-opus-5-5", family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: false, temperature: true } }]);
    const { gateway, requests } = fakeGateway(() => ({ trends: [], raw_ideas: [], critique: [], concepts: [] }));
    await runSynthesis({ store, strategist: createGatewayStrategist({ ...gateway, registry }, "claude.opus-5-5"), now: () => new Date("2026-10-11T18:30:00.000Z") });
    assert.equal(requests.length, 1);
    assert.match(requests[0].user, /Owner's preferences \(1\):\n- \[likes\] Les services B2B\./);
    assert.ok(!requests[0].user.includes("Les applis grand public."));
  });
});

test("the theme list: defaults until saved, one per line, validated, and the Analyst holds its answer to it", async () => {
  assert.deepEqual(parseThemeList("Luxury Retail\nsalesforce, AI agents\n\nsalesforce"), { ok: true, themes: ["luxury-retail", "salesforce", "ai-agents"] });
  assert.equal(parseThemeList(" \n ").ok, false);
  assert.equal(parseThemeList("a/b").ok, false);
  assert.equal(parseThemeList("x".repeat(41)).ok, false);
  assert.equal(parseThemeList(Array.from({ length: 51 }, (_, index) => `t${index}`).join("\n")).ok, false);

  await withPostgres(async ({ client }) => {
    const themes = new PostgresThemeStore(client);
    assert.deepEqual(await themes.getThemes(), [...IDEA_LAB_THEMES]);
    assert.equal((await saveThemeList(themes, "", NOW)).ok, false);
    assert.deepEqual(await themes.getThemes(), [...IDEA_LAB_THEMES]);
    assert.deepEqual(await saveThemeList(themes, "luxury\nsalesforce", NOW), { ok: true, themes: ["luxury", "salesforce"] });
    assert.deepEqual(await saveThemeList(themes, "luxury\nai", NOW), { ok: true, themes: ["luxury", "ai"] });
    assert.deepEqual(await themes.getThemes(), ["luxury", "ai"]);
  });
  const memory = new MemoryThemeStore();
  await memory.saveThemes(["luxury", "ai"]);
  assert.deepEqual(await memory.getThemes(), ["luxury", "ai"]);

  const output = { summary: "Un. Deux. Trois.", core_idea: "Idée.", ai_tech: [], themes: ["luxury"], hook_reason: "Accroche.", uncertain: false };
  const { gateway, requests } = fakeGateway(() => output);
  const analyst = createGatewayAnalyst(gateway, "claude.haiku-4-5", () => memory.getThemes());
  assert.deepEqual((await analyst({ sourceUrl: "https://www.instagram.com/reel/X/", caption: null, author: null, userNote: null, transcript: "t" })).output.themes, ["luxury"]);
  assert.match(requests[0].system, /from this list only: luxury, ai\./);
  assert.deepEqual(((requests[0].response?.schema.properties as Record<string, { items: { enum: string[] } }>).themes).items.enum, ["luxury", "ai"]);
  assert.notEqual(requests[0].response?.schema, ANALYST_OUTPUT_SCHEMA);
  // A theme the owner removed is refused in a new answer.
  const stale = fakeGateway(() => ({ ...output, themes: ["automation"] }));
  await assert.rejects(createGatewayAnalyst(stale.gateway, "claude.haiku-4-5", () => memory.getThemes())({ sourceUrl: "https://x/", caption: null, author: null, userNote: null, transcript: "t" }), /outside the list/);
});

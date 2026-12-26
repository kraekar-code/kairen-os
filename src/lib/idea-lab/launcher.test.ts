import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createPgliteSqlClient } from "@/lib/council/pglite-support";
import { ModelRegistry, type ModelGateway } from "@/lib/council/providers";
import { CONTROL_POSTGRES_SCHEMA_STATEMENTS } from "@/lib/control-plane/store/postgres-store";
import { createHarness, OWNER } from "@/lib/control-plane/test-harness";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { conceptLaunchView, decideConcept } from "./concepts";
import { conceptLink, createGatewayLauncher, LAUNCH_TASK_COUNT, launchConcept, launcherModelId, parseLauncherOutput, type LaunchDeps, type LauncherOutput } from "./launcher";
import { MemoryInspirationStore } from "./store";
import { CONCEPT_SCORE_KEYS, type StrategistConcept } from "./strategist";
import { MemorySynthesisStore, PostgresSynthesisStore, type SynthesisStore } from "./synthesis-store";

function launcherOutput(tasks = LAUNCH_TASK_COUNT): LauncherOutput {
  return {
    objectives: ["Signer 3 boutiques pilotes en 6 semaines.", "Répondre à 80 % des questions sans vendeuse."],
    mvp: "Un agent WhatsApp branché sur le catalogue de la boutique, avec un tableau de bord des conversations.",
    tasks: Array.from({ length: tasks }, (_, index) => ({ title: `Tâche ${index + 1}`, detail: `Faire l'étape ${index + 1}.` })),
  };
}

function concept(title: string, sources: string[]): StrategistConcept {
  return {
    title,
    one_liner: `${title} répond aux clientes en dix secondes.`,
    problem: "Les vendeuses perdent du temps.",
    target: "Les boutiques de luxe.",
    value_prop: "Le ton de la maison.",
    type: "service",
    mvp_scope: "Un agent WhatsApp.",
    monetization: "Forfait mensuel.",
    competitors: ["Zendesk"],
    scores: Object.fromEntries(CONCEPT_SCORE_KEYS.map((key) => [key, 4])) as StrategistConcept["scores"],
    source_inspiration_ids: sources,
  };
}

async function setup() {
  const harness = createHarness();
  const library = new MemoryInspirationStore();
  const store = new MemorySynthesisStore(library);
  const urls = ["https://www.instagram.com/reel/AAA/", "https://www.instagram.com/reel/BBB/"];
  const ids: string[] = [];
  for (const url of urls) ids.push((await library.addInspiration({ sourceUrl: url, platform: "instagram" }))!.id);
  await store.saveSynthesis(
    { periodStart: "2026-10-04T18:00:00.000Z", periodEnd: "2026-10-11T18:00:00.000Z", trends: [], inspirationIds: ids, status: "completed", createdAt: "2026-10-11T18:30:00.000Z" },
    [concept("Concierge IA", ids), concept("Audit Salesforce", ids.slice(0, 1))],
  );
  const concepts = await store.listConcepts();
  const byTitle = (title: string) => concepts.find((item) => item.title === title)!;
  const calls: unknown[] = [];
  const deps: LaunchDeps = {
    store,
    library,
    launcher: async (input) => {
      calls.push(input);
      return launcherOutput();
    },
    createProject: (input) => harness.service.createProject(OWNER, input),
    conceptUrl: (id) => conceptLink("https://kairen.example/idea-lab/concepts", id),
  };
  return { harness, store, deps, calls, urls, concierge: byTitle("Concierge IA"), audit: byTitle("Audit Salesforce") };
}

test("'Launch as a project' on a Go concept creates one project named after it, with its one-liner, the brief and no repository, and links the concept", async () => {
  const { harness, store, deps, calls, urls, concierge } = await setup();
  await decideConcept(store, concierge.id, "go", "Je connais le marché");

  const result = await launchConcept(deps, concierge.id);
  assert.ok(result.ok);
  assert.equal(result.created, true);
  assert.equal(calls.length, 1);
  const projects = await harness.service.listProjects(OWNER);
  assert.equal(projects.length, 1);
  const [project] = projects;
  assert.equal(project.id, result.projectId);
  assert.equal(project.name, "Concierge IA");
  assert.equal(project.description, concierge.one_liner);
  assert.equal(project.repository, undefined);
  assert.equal((await store.getConcept(concierge.id))?.projectId, project.id);

  // The brief: where it comes from, the objectives, the MVP, exactly 10 tasks and every source video.
  const brief = project.brief;
  assert.match(brief, /Idea Lab/);
  assert.ok(brief.includes(`(https://kairen.example/idea-lab/concepts#concept-${concierge.id})`), brief);
  assert.match(brief, /^## Objectives\n\n- Signer 3 boutiques pilotes en 6 semaines\.$/m);
  assert.match(brief, /^## Detailed MVP$/m);
  const tasks = brief.slice(brief.indexOf("## First 10 tasks"), brief.indexOf("## Source videos")).match(/^\d+\. \*\*.+\*\* — .+$/gm);
  assert.equal(tasks?.length, 10);
  for (const url of urls) assert.ok(brief.includes(`- ${url}`), `missing ${url}`);

  // The card now shows the project rather than the button.
  assert.equal(conceptLaunchView((await store.getConcept(concierge.id))!, true), "project");
});

test("a second click on a launched concept, or two clicks at once, create no other project", async () => {
  const { harness, store, deps, calls, concierge } = await setup();
  await decideConcept(store, concierge.id, "go", "Oui");

  const [first, second] = await Promise.all([launchConcept(deps, concierge.id), launchConcept(deps, concierge.id)]);
  assert.ok(first.ok && second.ok);
  assert.equal(second.projectId, first.projectId);
  const again = await launchConcept(deps, concierge.id);
  assert.ok(again.ok);
  assert.equal(again.created, false);
  assert.equal(again.projectId, first.projectId);
  assert.equal(calls.length, 1);
  assert.equal((await harness.service.listProjects(OWNER)).length, 1);
});

test("concepts with status new, later or rejected are refused with an error, create nothing, and show no button", async () => {
  const { harness, store, deps, calls, concierge, audit } = await setup();
  assert.equal(conceptLaunchView(concierge, true), "none");
  const refused = await launchConcept(deps, concierge.id);
  assert.deepEqual(refused, { ok: false, error: "Only a concept you said Go to can be launched as a project." });
  for (const status of ["later", "rejected"] as const) {
    const decided = await decideConcept(store, audit.id, status, "Pas maintenant");
    assert.ok(decided.ok);
    assert.equal(conceptLaunchView(decided.concept, true), "none");
    const result = await launchConcept(deps, audit.id);
    assert.equal(result.ok, false);
  }
  assert.deepEqual(await launchConcept(deps, "missing"), { ok: false, error: "This concept no longer exists." });
  assert.equal(calls.length, 0);
  assert.equal((await harness.service.listProjects(OWNER)).length, 0);
  // A Go concept shows the button only with launching on.
  const go = await decideConcept(store, audit.id, "go", "Finalement oui");
  assert.ok(go.ok);
  assert.equal(conceptLaunchView(go.concept, true), "button");
  assert.equal(conceptLaunchView(go.concept, false), "none");
});

test("a project at the concept's address already: the launched one gets another address", async () => {
  const { harness, store, deps, concierge } = await setup();
  await harness.service.createProject(OWNER, { name: "Concierge IA", description: "", brief: "" });
  await decideConcept(store, concierge.id, "go", "Oui");
  const result = await launchConcept(deps, concierge.id);
  assert.ok(result.ok);
  const project = (await harness.service.listProjects(OWNER)).find((candidate) => candidate.id === result.projectId)!;
  assert.equal(project.name, "Concierge IA");
  assert.notEqual(project.slug, "concierge-ia");
});

test("a Launcher answer without exactly 10 tasks or without objectives is refused, and no project is created", async () => {
  assert.throws(() => parseLauncherOutput(launcherOutput(9)), /exactly 10 tasks/);
  assert.throws(() => parseLauncherOutput({ ...launcherOutput(), objectives: [] }), /objectives/);
  assert.deepEqual(parseLauncherOutput(launcherOutput()), launcherOutput());

  const { harness, store, deps, concierge } = await setup();
  await decideConcept(store, concierge.id, "go", "Oui");
  await assert.rejects(launchConcept({ ...deps, launcher: async () => parseLauncherOutput(launcherOutput(9)) }, concierge.id), /exactly 10 tasks/);
  assert.equal((await harness.service.listProjects(OWNER)).length, 0);
  assert.equal((await store.getConcept(concierge.id))?.projectId, null);
});

test("the Launcher runs on the most capable configured model, unless IDEA_LAB_LAUNCHER_MODEL names one", async () => {
  const model = (id: string) => ({ id, label: id, provider: "anthropic" as const, model: id, family: "anthropic" as const, capabilities: { structuredOutput: true, reasoningEffort: true, temperature: true } });
  const registry = new ModelRegistry([model("claude.haiku-4-5"), model("claude.opus-5-5")]);
  assert.equal(launcherModelId(registry, {}), "claude.opus-5-5");
  assert.equal(launcherModelId(registry, { IDEA_LAB_LAUNCHER_MODEL: "claude.haiku-4-5" }), "claude.haiku-4-5");
  assert.equal(launcherModelId(registry, { IDEA_LAB_LAUNCHER_MODEL: "unknown" }), undefined);

  const requests: Parameters<ModelGateway["invoke"]>[] = [];
  const gateway = {
    registry,
    invoke: async (...args: Parameters<ModelGateway["invoke"]>) => {
      requests.push(args);
      return { output: launcherOutput(), model: "claude-opus-5-5", requestedModel: "claude-opus-5-5" };
    },
  } as unknown as Pick<ModelGateway, "invoke" | "registry">;
  const { concierge } = await setup();
  const output = await createGatewayLauncher(gateway, "claude.opus-5-5")({ concept: concierge, sources: [{ id: "i1", url: "https://www.instagram.com/reel/AAA/", coreIdea: "Un agent" }] });
  assert.equal(output.tasks.length, 10);
  assert.equal(requests[0][0], "claude.opus-5-5");
  assert.match(requests[0][1].user, /https:\/\/www\.instagram\.com\/reel\/AAA\//);
  assert.match(requests[0][1].user, /Concierge IA/);
});

async function checkLink(store: SynthesisStore) {
  await store.saveSynthesis(
    { periodStart: "2026-10-04T18:00:00.000Z", periodEnd: "2026-10-11T18:00:00.000Z", trends: [], inspirationIds: ["i1"], status: "completed", createdAt: "2026-10-11T18:30:00.000Z" },
    [concept("A", ["i1"]), concept("B", ["i1"]), concept("C", ["i1"])],
  );
  const [first] = await store.listConcepts();
  assert.equal((await store.getConcept(first.id))?.title, first.title);
  assert.equal(await store.getConcept("00000000-0000-0000-0000-000000000000"), undefined);
  assert.equal((await store.linkConceptProject(first.id, "project-1"))?.projectId, "project-1");
  // Linked already: kept as it is.
  assert.equal(await store.linkConceptProject(first.id, "project-2"), undefined);
  assert.equal((await store.getConcept(first.id))?.projectId, "project-1");
}

test("the memory store links a concept to one project only", async () => {
  await checkLink(new MemorySynthesisStore(new MemoryInspirationStore()));
});

test("the Postgres store sets idea_lab_concepts.project_id once", async () => {
  const handle = await createPgliteSqlClient();
  try {
    for (const statement of CONTROL_POSTGRES_SCHEMA_STATEMENTS) await handle.client.query(statement);
    await checkLink(new PostgresSynthesisStore(handle.client));
  } finally {
    await handle.close();
  }
});

test("launching is behind the idea-lab-launch flag: while it is off the action refuses and the page passes no launch action", () => {
  assert.equal(isFeatureEnabled("idea-lab-launch", { FEATURE_FLAG_IDEA_LAB_LAUNCH: "false" }), false);
  assert.equal(isFeatureEnabled("idea-lab-launch", { FEATURE_FLAG_IDEA_LAB: "true", FEATURE_FLAG_IDEA_LAB_LAUNCH: "true" }), true);
  const impl = readFileSync("src/app/(app)/actions-impl/ideas.ts", "utf8");
  assert.match(impl, /export async function launchConceptAction\(conceptId: string\): Promise<ActionState> \{\n\s+const owner = await ownerId\(\);\n\s+if \(!ideaLabLaunchEnabled\(\)\) return \{ error:/);
  assert.match(readFileSync("src/app/(app)/idea-lab/concepts/page.tsx", "utf8"), /launch=\{ideaLabLaunchEnabled\(\) \? /);
});

import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse, type StreamEvent, type StreamRequest } from "@/lib/council/providers";
import type { AssistantEvent } from "@/lib/control-plane/assistant";
import type { AgentRole } from "@/lib/control-plane/domain/types";
import { FakeGitHub } from "@/lib/control-plane/github/fake";
import { createIdeaSession, editIdeaSessionBrief, validateIdeaSessionStack } from "@/lib/control-plane/idea-sessions";
import { ideaSessionRules, LAUNCHED_SESSION_TOOL_NAMES } from "@/lib/control-plane/idea-session-rules";
import { BRIEF_EMPTY_LABEL, briefSectionText, isBriefReady, STACK_DATABASE_RULE, UPDATE_BRIEF_PARAMETERS, type ProjectBrief } from "@/lib/control-plane/project-brief";
import type { ControlPlane } from "@/lib/control-plane/runtime";
import { NotFoundError } from "@/lib/control-plane/service";
import { createHarness, OWNER, type Harness } from "@/lib/control-plane/test-harness";
import { makeMission } from "@/lib/control-plane/testing";
import { FORGET_TOOL, GET_INSTRUCTIONS_TOOL, PROPOSE_INSTRUCTIONS_TOOL, REMEMBER_TOOL, VEQI_IDENTITY, WEB_SEARCH_TOOL } from "@/veqi/core/engine";
import { MemoryVeqiStore } from "@/veqi/core/store";
import { VeqiAssistant } from "./assistant-adapter";
import { KAIREN_CONTEXT_NOTE } from "./connector";
import { createVeqiRuntime, type VeqiRuntime } from "./runtime";

/** The "New idea with Veqi" conversation, answered by Veqi Core through the Kairen connector. */

const MODEL = { id: "anthropic.haiku", label: "Claude Haiku", provider: "anthropic" as const, model: "claude-haiku-4-5", effort: false };
const ENV = { KAIREN_ALLOWED_EMAILS: "owner@example.com" } as unknown as NodeJS.ProcessEnv;

type Turn = { text?: string; calls?: Array<{ name: string; arguments?: unknown }>; gate?: Promise<void> };
/** A scripted turn, or one the fake model decides from the request it reads (a gateway "following the prompt"). */
type IdeaTurn = Turn | ((request: StreamRequest) => Turn);

/** A streaming adapter: plays `turns`, holding a turn after its text until its gate opens; `invoke` is the web search. */
function ideaGateway(turns: IdeaTurn[]) {
  const requests: StreamRequest[] = [];
  const searches: string[] = [];
  const adapter: ModelAdapter = {
    provider: "anthropic",
    async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
      assert.ok(request.webSearch, "invoke is only the web search");
      searches.push(request.user);
      return { output: "Notion and Evernote do this." as T, rawText: "", provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, usage: { inputTokens: 10, outputTokens: 10, webSearches: 1 }, sources: [{ url: "https://example.com" }] };
    },
    async *stream(request): AsyncGenerator<StreamEvent> {
      requests.push(structuredClone({ ...request, signal: undefined }));
      const next = turns.shift() ?? { text: "done" };
      const turn = typeof next === "function" ? next(request) : next;
      if (turn.text) yield { type: "text_delta", text: turn.text };
      await turn.gate;
      if (turn.gate) yield { type: "text_delta", text: " (suite)" };
      for (const [index, call] of (turn.calls ?? []).entries()) yield { type: "tool_call", id: `call-${requests.length}-${index}`, name: call.name, arguments: call.arguments ?? {} };
      yield { type: "usage", usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 } };
      yield { type: "end_turn", stopReason: turn.calls?.length ? "tool_use" : "end_turn", model: request.model };
    },
  };
  const registry = new ModelRegistry([{ id: MODEL.id, label: MODEL.label, provider: "anthropic", model: MODEL.model, family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: false, temperature: true } }]);
  return { gateway: new ModelGateway(registry, [adapter]), requests, searches };
}

async function seatAssistant(harness: Harness, agentId?: string): Promise<void> {
  const current = (await harness.store.getOwnerTeam(OWNER))!;
  const team = current.team.filter((seat) => seat.role !== "assistant");
  await harness.store.saveOwnerTeam({ ...current, team: agentId ? [...team, { role: "assistant" as AgentRole, agentId }] : team });
}

function veqiAssistant(harness: Harness, gateway: ModelGateway, service: ControlPlane["service"] = harness.service): VeqiAssistant & { veqi: VeqiRuntime } {
  const control = { store: harness.store, service, agents: harness.agents, gateway, logger: { log: () => undefined } } as unknown as ControlPlane;
  const veqi = createVeqiRuntime({ control, env: ENV, store: new MemoryVeqiStore() });
  return Object.assign(new VeqiAssistant({ veqi, user: { id: OWNER, email: "owner@example.com", name: "Owner" } }), { veqi });
}

/** An owner with no project, Veqi seated on their team, and a repository whose listing is counted. */
async function ideaSetup(turns: IdeaTurn[]) {
  const scripted = ideaGateway(turns);
  const github = new FakeGitHub();
  let listPathsCalls = 0;
  const listPaths = github.listPaths.bind(github);
  github.listPaths = (...args) => {
    listPathsCalls += 1;
    return listPaths(...args);
  };
  const harness = createHarness({ models: [MODEL], providers: { anthropic: {} }, github });
  await harness.service.ownerTeam(OWNER);
  await seatAssistant(harness, "claude");
  const projectReads: string[] = [];
  // Every project read fails loudly: an idea session must reach none of them.
  const service = new Proxy(harness.service, {
    get(target, key: string) {
      if (key === "ownerTeam" || key === "listProjects") return target[key].bind(target);
      return () => {
        projectReads.push(key);
        return Promise.reject(new Error(`${key} read in an idea session`));
      };
    },
  });
  await createIdeaSession(harness.store, OWNER, { title: "Une idée" }, { newId: () => "idea-1" });
  const assistant = veqiAssistant(harness, scripted.gateway, service);
  return { ...scripted, harness, assistant, projectReads, listPathsCalls: () => listPathsCalls };
}

async function brief(harness: Harness) {
  return (await harness.store.getIdeaSession(OWNER, "idea-1"))?.brief;
}

function toolResults(request: StreamRequest) {
  return request.messages.filter((message) => message.role === "tool");
}

/** A turn as the route sends it: the session's first message, its id the conversation's. */
function discuss(assistant: VeqiAssistant, content: string) {
  return assistant.ask({ ownerId: OWNER, ideaSessionId: "idea-1", message: content, history: [] });
}

async function collect(events: AsyncGenerator<AssistantEvent>): Promise<AssistantEvent[]> {
  const all: AssistantEvent[] = [];
  for await (const event of events) all.push(event);
  return all;
}

test("a question asked in a session after its project's launch is answered with the project read tools, reading the launched project's mission", async () => {
  const { gateway, requests } = ideaGateway([{ calls: [{ name: "get_mission", arguments: { number: 1 } }] }, { text: "Login is in review." }]);
  const harness = createHarness({ models: [MODEL], providers: { anthropic: {} } });
  const project = await harness.createProject({ name: "Notes" });
  const other = await harness.createProject({ name: "Billing app" });
  await seatAssistant(harness, "claude");
  await harness.store.createMission(makeMission(1, { projectId: project.id, title: "Login with email", status: "review" }));
  await harness.store.createMission(makeMission(1, { id: "mission-other-1", projectId: other.id, title: "Invoices export", status: "in_progress" }));
  await createIdeaSession(harness.store, OWNER, { title: "Notes" }, { newId: () => "idea-1" });
  const at = new Date().toISOString();
  await harness.store.saveIdeaSessionLaunch(OWNER, "idea-1", { status: "launched", repository: "acme/notes", state: { completed: [], project: { id: project.id, slug: project.slug } }, updatedAt: at }, at);

  const events = await collect(discuss(veqiAssistant(harness, gateway), "Où en est le login ?"));
  assert.deepEqual(events.at(-1), { type: "done" });
  assert.equal(requests.length, 2);
  // The read tools are offered, not the brief's, and never an action.
  const offered = requests[0].tools?.map((tool) => tool.name) ?? [];
  assert.ok(offered.includes("get_mission"));
  assert.ok(!offered.includes("update_brief"));
  for (const name of offered.filter((name) => !name.startsWith("veqi_"))) assert.ok(LAUNCHED_SESSION_TOOL_NAMES.includes(name), name);
  assert.match(requests[0].system ?? "", /launched the project "Notes"/);
  // The mission read comes back from the launched project, not the owner's other one.
  const [result] = toolResults(requests[1]);
  assert.ok(result && result.role === "tool");
  const mission = JSON.parse(result.content) as { number: number; title: string; status: string };
  assert.deepEqual([mission.number, mission.title, mission.status], [1, "Login with email", "review"]);
  // No run is stored for a session's turn.
  assert.equal((await harness.store.listRuns(project.id)).some((run) => run.role === "assistant"), false);
});

test("an idea session streams Veqi's first text fragment before the answer ends, well under 3 seconds", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const { assistant, harness } = await ideaSetup([{ text: "Bonne idée", gate }]);
  assert.equal((await harness.store.listProjects(OWNER)).length, 0);

  const events = discuss(assistant, "Une app qui transforme mes captures d'écran en notes.");
  const sent = Date.now();
  // The model's turn is held on the gate: this first event can only come from the stream, not from a finished answer.
  const first = await events.next();
  assert.ok(Date.now() - sent < 3000);
  assert.deepEqual(first.value, { type: "text", text: "Bonne idée" });
  release();
  const rest = await collect(events);
  assert.deepEqual(rest.map((event) => event.type), ["text", "done"]);
});

test("an idea session offers the brief's tools and Veqi's own, and reads no project or repository", async () => {
  // The model tries a project tool anyway: it is not run, and comes back as an error.
  const { assistant, requests, projectReads, listPathsCalls, harness } = await ideaSetup([{ calls: [{ name: "list_missions" }] }, { text: "Qui sont tes premiers utilisateurs ?" }]);
  const events = await collect(discuss(assistant, "Je cherche une idée d'app pour les étudiants : un planning partagé."));

  assert.deepEqual(events.map((event) => event.type), ["text", "done"]);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].tools?.map((tool) => tool.name), ["update_brief", "propose_stack", REMEMBER_TOOL, FORGET_TOOL, GET_INSTRUCTIONS_TOOL, PROPOSE_INSTRUCTIONS_TOOL, WEB_SEARCH_TOOL]);
  assert.deepEqual(toolResults(requests[1]).map((message) => ("isError" in message ? message.isError : false)), [true]);
  assert.deepEqual(projectReads, []);
  assert.equal(listPathsCalls(), 0);
  const system = requests[0].system ?? "";
  assert.ok(system.startsWith(VEQI_IDENTITY));
  assert.ok(system.includes(KAIREN_CONTEXT_NOTE));
  assert.match(system, /product partner/);
  assert.match(system, /one or two questions at a time/);
  assert.match(system, /language the owner writes in/);
  // Who Veqi is is said once, by Veqi Core.
  assert.equal(system.split("You are Veqi").length, 2);
  assert.equal((await harness.store.listProjects(OWNER)).length, 0);
  // The session's thread is a Veqi conversation, under the session's id.
  const account = await assistant.veqi.accounts.resolve({ provider: "kairen", subject: OWNER });
  const conversation = await assistant.veqi.conversations.get(account.id, "idea-1");
  assert.deepEqual(conversation?.app, { connector: "kairen" });
  assert.deepEqual((await assistant.veqi.conversations.messages(account.id, "idea-1")).map((message) => message.role), ["user", "assistant"]);
});

test("Veqi searches the web in an idea session when it needs to, with Veqi Core's search", async () => {
  const { assistant, requests, searches, projectReads, listPathsCalls } = await ideaSetup([{ calls: [{ name: WEB_SEARCH_TOOL, arguments: { query: "concurrents notes captures d'écran" } }] }, { text: "Notion et Evernote." }]);
  const events = await collect(discuss(assistant, "Qui fait déjà ça ?"));

  assert.deepEqual(events.map((event) => event.type), ["text", "done"]);
  assert.deepEqual(searches, ["concurrents notes captures d'écran"]);
  const [result] = toolResults(requests[1]);
  assert.match(result && "content" in result ? result.content : "", /Notion and Evernote/);
  assert.deepEqual(projectReads, []);
  assert.equal(listPathsCalls(), 0);
});

test("after a turn where the owner describes their target, the Target section holds text with no manual action", async () => {
  const { assistant, harness, requests } = await ideaSetup([
    { calls: [{ name: "update_brief", arguments: { section: "target", content: "Artisans du bâtiment indépendants, 1 à 5 salariés" } }] },
    { text: "Noté. Comment gèrent-ils leurs devis aujourd'hui ?" },
  ]);
  assert.equal(briefSectionText(await brief(harness), "target"), BRIEF_EMPTY_LABEL);
  // The brief's gaps reach Veqi's prompt, to steer its questions.
  const events = await collect(discuss(assistant, "Ma cible : les artisans du bâtiment indépendants, de 1 à 5 salariés."));

  assert.deepEqual(events.map((event) => event.type), ["text", "done"]);
  assert.match(requests[0].system ?? "", /Sections still 'To discuss': vision, problem, target/);
  const target = briefSectionText(await brief(harness), "target");
  assert.equal(target, "Artisans du bâtiment indépendants, 1 à 5 salariés");
  assert.match(toolResults(requests[1])[0]?.content ?? "", /"outcome":"applied"/);
});

test("a section edited by hand keeps its value when Veqi calls update_brief on it: the change becomes a pending proposal", async () => {
  const { assistant, harness, requests } = await ideaSetup([{ calls: [{ name: "update_brief", arguments: { section: "target", content: "Toutes les PME" } }] }, { text: "Je te propose d'élargir la cible." }]);
  await editIdeaSessionBrief(harness.store, OWNER, "idea-1", "target", "Plombiers à Lyon");
  await collect(discuss(assistant, "Et si on visait toutes les PME ?"));

  const after = await brief(harness);
  assert.equal(briefSectionText(after, "target"), "Plombiers à Lyon");
  assert.equal(after?.proposals.length, 1);
  assert.equal(after?.proposals[0].section, "target");
  assert.equal(after?.proposals[0].text, "Toutes les PME");
  assert.match(requests[0].system ?? "", /target \(Target\) \[edited by the owner\]: Plombiers à Lyon/);
  assert.match(toolResults(requests[1])[0]?.content ?? "", /"outcome":"proposed"/);
});

test("update_brief refuses a 2- or 7-milestone plan and returns the error to the model, which retries", async () => {
  const milestones = (count: number) => Array.from({ length: count }, (_, index) => `Jalon ${index + 1}`);
  const { assistant, harness, requests } = await ideaSetup([
    { calls: [{ name: "update_brief", arguments: { section: "longTermPlan", milestones: milestones(2) } }] },
    { calls: [{ name: "update_brief", arguments: { section: "longTermPlan", milestones: milestones(7) } }] },
    { calls: [{ name: "update_brief", arguments: { section: "longTermPlan", milestones: milestones(4) } }] },
    { text: "Le plan est noté." },
  ]);
  await collect(discuss(assistant, "Voici le plan après le MVP."));

  for (const [index, count] of [[1, 2], [2, 7]] as const) {
    const [result] = toolResults(requests[index]).slice(-1);
    assert.ok(result && "isError" in result && result.isError, `${count} milestones is an error`);
    assert.match(result.content, new RegExp(`BriefValidationError: .*3 to 6 milestones.*got ${count}`));
  }
  assert.deepEqual((await brief(harness))?.sections.longTermPlan?.items, milestones(4));
  assert.equal(UPDATE_BRIEF_PARAMETERS.properties.milestones.minItems, 3);
  assert.equal(UPDATE_BRIEF_PARAMETERS.properties.milestones.maxItems, 6);
});

test("Kairen's idea-session rules embed the stack defaults, the justification rule for a departure and the database rule", () => {
  const system = ideaSessionRules();
  assert.match(system, /propose_stack/);
  assert.ok(system.includes(STACK_DATABASE_RULE));
  assert.match(STACK_DATABASE_RULE, /only if the MVP scope stores data/);
  assert.match(STACK_DATABASE_RULE, /a scope that stores no data, such as a showcase site, gets no database choice/);
  assert.match(system, /framework: Next\.js by default/);
  assert.match(system, /hosting: Vercel by default/);
  assert.match(system, /database: Postgres \(Neon\) by default/);
  assert.match(system, /authentication: Auth\.js or Neon Auth by default/);
  assert.match(system, /payment: only if the business model requires/);
  assert.match(system, /departs from these defaults must say in its justification why/);
  assert.match(system, /'Validate stack'/);
  assert.match(system, /- stack \(Stack\): not proposed yet/);
  assert.doesNotMatch(system, /You are Veqi/);
});

/**
 * A fake model that follows the prompt's stack rule: it always proposes the
 * default framework and hosting, and adds the default database unless the
 * prompt carries the database rule and the brief's MVP scope stores no data.
 */
function proposeStackFollowingPrompt(request: StreamRequest): Turn {
  const system = request.system ?? "";
  const scope = system.match(/^- mvpScope \(MVP scope\)[^:]*: (.*)$/m)?.[1] ?? "";
  const storesData = /compte|enregistr|stock|sauvegard|commande|historique/i.test(scope);
  const choices = [
    { category: "framework", name: "Next.js", justification: "Le défaut couvre toutes les pages du scope." },
    { category: "hosting", name: "Vercel", justification: "Déploie Next.js sans configuration." },
  ];
  if (!system.includes(STACK_DATABASE_RULE) || storesData) choices.push({ category: "database", name: "Postgres (Neon)", justification: "Le scope enregistre des données." });
  return { calls: [{ name: "propose_stack", arguments: { choices } }] };
}

const SHOWCASE_BRIEF: ProjectBrief = {
  sections: {
    vision: { text: "Le site vitrine d'un restaurant de quartier.", updatedAt: "2026-10-16T09:00:00.000Z" },
    target: { text: "Les habitants du quartier et les touristes.", updatedAt: "2026-10-16T09:00:00.000Z" },
    mvpScope: { items: ["Page d'accueil", "Carte du restaurant", "Horaires et plan d'accès"], updatedAt: "2026-10-16T09:00:00.000Z" },
    selectedScreens: { items: ["Accueil"], updatedAt: "2026-10-16T09:00:00.000Z" },
  },
  proposals: [],
};

test("for a showcase site that stores no data, Veqi's proposed stack holds no database choice; the owner's validation makes the brief ready", async () => {
  const { assistant, harness, requests } = await ideaSetup([proposeStackFollowingPrompt, { text: "Voici la stack que je propose : valide-la avec « Validate stack »." }]);
  await harness.store.saveIdeaSessionBrief(OWNER, "idea-1", SHOWCASE_BRIEF, "2026-10-16T09:00:00.000Z");
  await collect(discuss(assistant, "Quelle stack proposes-tu ?"));

  assert.match(toolResults(requests[1])[0]?.content ?? "", /"outcome":"applied"/);
  const stack = (await brief(harness))?.stack;
  assert.deepEqual(stack?.choices.map((choice) => choice.category), ["framework", "hosting"]);
  assert.ok(stack?.choices.every((choice) => choice.name.length > 0 && choice.justification.length > 0));
  assert.equal(stack?.validated, false);
  assert.equal(isBriefReady(await brief(harness)), false);

  await validateIdeaSessionStack(harness.store, OWNER, "idea-1");
  assert.equal((await brief(harness))?.stack?.validated, true);
  assert.equal(isBriefReady(await brief(harness)), true);
});

test("the same prompt-following model proposes the default database for a scope that stores data", async () => {
  const { assistant, harness } = await ideaSetup([proposeStackFollowingPrompt, { text: "Voici la stack." }]);
  const crm: ProjectBrief = { ...SHOWCASE_BRIEF, sections: { ...SHOWCASE_BRIEF.sections, mvpScope: { items: ["Comptes artisans", "Devis enregistrés et historique"], updatedAt: "2026-10-16T09:00:00.000Z" } } };
  await harness.store.saveIdeaSessionBrief(OWNER, "idea-1", crm, "2026-10-16T09:00:00.000Z");
  await collect(discuss(assistant, "Quelle stack proposes-tu ?"));
  assert.deepEqual((await brief(harness))?.stack?.choices.map((choice) => choice.name), ["Next.js", "Vercel", "Postgres (Neon)"]);
});

test("'Validate stack' is refused while Veqi has proposed none, and a refused propose_stack goes back to the model", async () => {
  const { assistant, harness, requests } = await ideaSetup([{ calls: [{ name: "propose_stack", arguments: { choices: [{ category: "framework", name: "Next.js", justification: "" }] } }] }, { text: "Je corrige." }]);
  await assert.rejects(validateIdeaSessionStack(harness.store, OWNER, "idea-1"), NotFoundError);
  await collect(discuss(assistant, "Quelle stack ?"));
  const [result] = toolResults(requests[1]);
  assert.ok(result && "isError" in result && result.isError);
  assert.match(result.content, /BriefValidationError: .*justification/);
  assert.equal((await brief(harness))?.stack, undefined);
});

test("an idea session with Veqi unseated fails explicitly and calls no model", async () => {
  const { assistant, requests, harness } = await ideaSetup([{ text: "should not be said" }]);
  await seatAssistant(harness);
  const events = await collect(discuss(assistant, "Une idée"));
  assert.deepEqual(events.map((event) => event.type), ["failure"]);
  assert.equal(requests.length, 0);
});

test("another owner's idea session is not reached: Veqi gets no brief tool and says it is not theirs", async () => {
  const { harness, requests } = await ideaSetup([{ text: "Not yours." }]);
  await harness.service.ownerTeam("other_owner");
  const current = (await harness.store.getOwnerTeam("other_owner"))!;
  await harness.store.saveOwnerTeam({ ...current, team: [...current.team.filter((seat) => seat.role !== "assistant"), { role: "assistant" as AgentRole, agentId: "claude" }] });
  const scripted = ideaGateway([{ text: "Not yours." }]);
  const control = { store: harness.store, service: harness.service, agents: harness.agents, gateway: scripted.gateway, logger: { log: () => undefined } } as unknown as ControlPlane;
  const veqi = createVeqiRuntime({ control, env: { KAIREN_ALLOWED_EMAILS: "other@example.com" } as unknown as NodeJS.ProcessEnv, store: new MemoryVeqiStore() });
  const intruder = new VeqiAssistant({ veqi, user: { id: "other_owner", email: "other@example.com" } });
  await collect(intruder.ask({ ownerId: "other_owner", ideaSessionId: "idea-1", message: "show me", history: [] }));
  assert.match(scripted.requests[0].system ?? "", /not one of the user's/);
  assert.ok(!scripted.requests[0].tools?.some((tool) => tool.name === "update_brief"));
  assert.equal(requests.length, 0);
  assert.equal(briefSectionText(await brief(harness), "target"), BRIEF_EMPTY_LABEL);
});

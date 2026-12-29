import assert from "node:assert/strict";
import test from "node:test";
import { ModelGateway, ModelRegistry, type ModelAdapter, type ModelRequest, type ModelResponse, type StreamEvent, type StreamRequest } from "@/lib/council/providers";
import { EXECUTE_CREATE_MISSION_TOOL, EXECUTE_MERGE_TOOL, type AssistantEvent } from "@/lib/control-plane/assistant";
import { assistantResponse } from "@/lib/control-plane/assistant-api";
import { parseAssistantSse } from "@/lib/control-plane/assistant-wire";
import type { AgentRole } from "@/lib/control-plane/domain/types";
import type { ControlPlane } from "@/lib/control-plane/runtime";
import { createHarness, OWNER, simulationTeam, type Harness } from "@/lib/control-plane/test-harness";
import { makeMission } from "@/lib/control-plane/testing";
import { BUILT_IN_PRICES, usageOfCall } from "@/lib/control-plane/usage";
import { PROPOSE_INSTRUCTIONS_TOOL, VEQI_WEB_SEARCHES, WEB_SEARCH_TOOL } from "@/veqi/core/engine";
import { MemoryVeqiStore } from "@/veqi/core/store";
import { testCore } from "@/veqi/core/test-support";
import { ChannelConversationService } from "@/lib/control-plane/channels/conversation-service";
import { NO_VEQI_ACCOUNT, projectThreadId, VeqiAssistant } from "./assistant-adapter";
import { KAIREN_CONTEXT_NOTE, kairenAdmits, kairenIdentity, kairenToolAccess, LIST_PROJECTS_TOOL, recognizeKairenUrl } from "./connector";
import { createVeqiRuntime, kairenOriginsFromEnv } from "./runtime";

const MODEL = { id: "anthropic.haiku", label: "Claude Haiku", provider: "anthropic" as const, model: "claude-haiku-4-5", effort: false };
type Turn = { text?: string; calls?: Array<{ name: string; arguments?: unknown }> };

function scriptedGateway(turns: Turn[]) {
  const requests: StreamRequest[] = [];
  const searches: ModelRequest<unknown>[] = [];
  const adapter: ModelAdapter = {
    provider: "anthropic",
    // Veqi streams its turns; the one call it invokes is a web search.
    async invoke<T>(request: ModelRequest<T>): Promise<ModelResponse<T>> {
      if (!request.webSearch) throw new Error("Veqi streams");
      searches.push(structuredClone({ ...request, signal: undefined }));
      return { output: "Acme sells widgets." as T, rawText: "Acme sells widgets.", provider: "anthropic", requestedModel: request.model, model: request.model, latencyMs: 1, usage: { inputTokens: 200, outputTokens: 40, webSearches: 2 }, sources: [{ url: "https://acme.test", title: "Acme" }] };
    },
    async *stream(request): AsyncGenerator<StreamEvent> {
      requests.push(structuredClone({ ...request, signal: undefined }));
      const turn = turns.shift() ?? { text: "done" };
      if (turn.text) yield { type: "text_delta", text: turn.text };
      for (const [index, call] of (turn.calls ?? []).entries()) yield { type: "tool_call", id: `call-${requests.length}-${index}`, name: call.name, arguments: call.arguments ?? {} };
      yield { type: "usage", usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 } };
      yield { type: "end_turn", stopReason: turn.calls?.length ? "tool_use" : "end_turn", model: request.model };
    },
  };
  const registry = new ModelRegistry([{ id: MODEL.id, label: MODEL.label, provider: "anthropic", model: MODEL.model, family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: false, temperature: true } }]);
  return { gateway: new ModelGateway(registry, [adapter]), requests, searches };
}

async function seatAssistant(harness: Harness): Promise<void> {
  const current = (await harness.store.getOwnerTeam(OWNER))!;
  await harness.store.saveOwnerTeam({ ...current, team: [...current.team.filter((seat) => seat.role !== "assistant"), { role: "assistant" as AgentRole, agentId: "claude" }] });
}

const asEnv = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;

const ALLOWED = "owner@example.com,other@example.com";

async function setup(turns: Turn[], env: NodeJS.ProcessEnv = asEnv({ KAIREN_ALLOWED_EMAILS: ALLOWED })) {
  const scripted = scriptedGateway(turns);
  const harness = createHarness({ models: [MODEL], providers: { anthropic: {} } });
  const project = await harness.createProject();
  await seatAssistant(harness);
  await harness.store.createMission(makeMission(1, { projectId: project.id, title: "Share notes", status: "in_progress" }));
  const control = { store: harness.store, service: harness.service, agents: harness.agents, gateway: scripted.gateway, logger: { log: () => undefined } } as unknown as ControlPlane;
  const veqi = createVeqiRuntime({ control, env, store: new MemoryVeqiStore() });
  const assistant = new VeqiAssistant({ veqi, user: { id: OWNER, email: "owner@example.com", name: "Owner" } });
  return { ...scripted, harness, project, veqi, assistant };
}

async function collect(events: AsyncGenerator<AssistantEvent>): Promise<AssistantEvent[]> {
  const all: AssistantEvent[] = [];
  for await (const event of events) all.push(event);
  return all;
}

test("Kairen's chat answered by Veqi: same stream, Kairen's tools on the owner's project, and the answer recorded as an assistant run with its cost", async () => {
  const { assistant, harness, project, requests, veqi } = await setup([{ text: "Checking. ", calls: [{ name: "get_mission", arguments: { number: 1 } }] }, { text: "Mission #1 is in progress." }]);
  const response = await assistantResponse(
    { service: harness.service, chat: assistant, store: harness.store },
    OWNER,
    new Request("http://localhost/api/assistant", { method: "POST", body: JSON.stringify({ project: project.slug, message: "Where is mission 1?", pageItem: { kind: "mission", number: 1 } }) }),
  );
  const { frames } = parseAssistantSse(await response.text());
  assert.deepEqual(frames, [{ type: "text", text: "Checking. " }, { type: "text", text: "Mission #1 is in progress." }, { type: "done" }]);

  const system = requests[0].system ?? "";
  assert.ok(system.includes(KAIREN_CONTEXT_NOTE));
  assert.match(system, /Current page: the owner is viewing Mission #1/);
  assert.ok(requests[0].tools?.some((tool) => tool.name === "list_attention"));
  const toolResult = requests[1].messages.at(-1);
  assert.equal(toolResult?.role, "tool");
  assert.match((toolResult as { content: string }).content, /Share notes/);
  assert.equal(requests[0].cacheStablePrefix, true);

  const runs = (await harness.store.listRuns(project.id)).filter((run) => run.role === "assistant");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "succeeded");
  assert.equal(runs[0].usage?.calls, 2);
  assert.equal(runs[0].model, MODEL.id);

  // The project's thread lives in Veqi.
  const account = await veqi.accounts.resolve({ provider: "kairen", subject: OWNER });
  assert.deepEqual((await veqi.conversations.messages(account.id, projectThreadId(project.slug))).map((message) => message.content), ["Where is mission 1?", "Checking. Mission #1 is in progress."]);
});

test("Veqi searches the web with the turn's model, and the search's cost counts in the project's assistant run", async () => {
  const { assistant, harness, project, requests, searches } = await setup([{ calls: [{ name: WEB_SEARCH_TOOL, arguments: { query: "acme pricing" } }] }, { text: "Acme sells widgets." }]);
  await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "How does Acme price?", surface: "kairen-web" }));
  assert.ok(requests[0].tools?.some((tool) => tool.name === WEB_SEARCH_TOOL));
  assert.equal(searches.length, 1);
  assert.equal(searches[0].user, "acme pricing");
  assert.deepEqual(searches[0].webSearch, { maxSearches: VEQI_WEB_SEARCHES });
  assert.match((requests[1].messages.at(-1) as { content: string }).content, /Acme sells widgets\..*https:\/\/acme\.test/);

  const [run] = (await harness.store.listRuns(project.id)).filter((candidate) => candidate.role === "assistant");
  assert.equal(run.status, "succeeded");
  assert.equal(run.usage?.calls, 3);
  const withoutSearches = usageOfCall({ provider: "anthropic", model: MODEL.model, inputTokens: 200, outputTokens: 40 }, BUILT_IN_PRICES).costUsd ?? 0;
  const withSearches = usageOfCall({ provider: "anthropic", model: MODEL.model, inputTokens: 200, outputTokens: 40, webSearches: 2 }, BUILT_IN_PRICES).costUsd ?? 0;
  assert.ok(withSearches > withoutSearches);
  const streamed = 2 * (usageOfCall({ provider: "anthropic", model: MODEL.model, inputTokens: 1000, outputTokens: 100 }, BUILT_IN_PRICES).costUsd ?? 0);
  assert.ok(Math.abs((run.usage?.costUsd ?? 0) - (streamed + withSearches)) < 0.000001);
});

test("a proposal card keeps Kairen's shape, and an execute tool the user did not grant is not offered", async () => {
  const { assistant, project, requests, veqi } = await setup([{ calls: [{ name: "prepare_mission", arguments: { title: "Dark mode", request: "Add a dark mode" } }] }, { text: "Here is a card." }, { text: "ok" }]);
  const events = await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "Suggest a mission", surface: "kairen-web" }));
  const proposal = events.find((event) => event.type === "proposal");
  assert.deepEqual(proposal, { type: "proposal", proposal: { kind: "mission", title: "Dark mode", request: "Add a dark mode" } });

  const account = await veqi.accounts.resolve({ provider: "kairen", subject: OWNER });
  await veqi.accounts.updateConnection(account.id, "kairen", { grants: { execute: false } });
  await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "hi", surface: "kairen-web" }));
  const offered = requests.at(-1)?.tools?.map((tool) => tool.name) ?? [];
  assert.ok(offered.includes(EXECUTE_CREATE_MISSION_TOOL));
  assert.ok(!offered.includes(EXECUTE_MERGE_TOOL));
});

test("another owner's project is never reached through Veqi", async () => {
  const { harness, veqi, requests, project } = await setup([{ text: "ok" }]);
  await harness.service.updateTeam("other_owner", [...simulationTeam(), { role: "assistant", agentId: "claude" }]);
  const intruder = new VeqiAssistant({ veqi, user: { id: "other_owner", email: "other@example.com" } });
  // The other owner names the first owner's project.
  await collect(intruder.ask({ ownerId: "other_owner", slug: project.slug, message: "show me", surface: "kairen-web" }));
  const system = requests.at(-1)?.system ?? "";
  assert.match(system, /is not one of the user's projects/);
  assert.deepEqual(requests.at(-1)?.tools?.map((tool) => tool.name).filter((name) => !name.startsWith("veqi_")), [LIST_PROJECTS_TOOL]);
});

test("Veqi's profile, and nothing on the Kairen seat, sets its personality and instructions in Kairen's chat", async () => {
  const { harness, assistant, project, requests, veqi } = await setup([{ text: "ok" }]);
  const team = await harness.service.ownerTeam(OWNER);
  // Instructions a seat kept from before Veqi had its own profile are never read.
  await harness.service.updateTeam(OWNER, team.team.map((seat) => (seat.role === "assistant" ? { ...seat, instructions: "Always end with a haiku." } : seat)), team.revision);
  const account = await veqi.accounts.resolve({ provider: "kairen", subject: OWNER, email: "owner@example.com" });
  await veqi.accounts.updateProfile(account.id, { personality: { preset: "polite-punk", sliders: { warmth: 45, humor: 85, criticalThinking: 70, creativity: 75, energy: 70 } }, instructions: "Answer in French." });
  await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "hi", surface: "kairen-web" }));
  assert.match(requests[0].system ?? "", /Personality: The Polite Punk/);
  assert.match(requests[0].system ?? "", /## The user's instructions for you[\s\S]*Answer in French\./);
  assert.doesNotMatch(requests[0].system ?? "", /haiku/);
});

test("Veqi's instructions card reaches Kairen's chat as an instructions proposal, and accepting it saves Veqi's profile", async () => {
  const { assistant, project, requests, veqi } = await setup([{ calls: [{ name: PROPOSE_INSTRUCTIONS_TOOL, arguments: { instructions: "Be brief." } }] }, { text: "Here is a card." }]);
  const events = await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "Veqi, be brief from now on", surface: "kairen-web" }));
  assert.ok(requests[0].tools?.some((tool) => tool.name === PROPOSE_INSTRUCTIONS_TOOL));
  const proposal = events.find((event) => event.type === "proposal");
  assert.ok(proposal?.type === "proposal" && proposal.proposal.kind === "instructions");
  const account = await veqi.accounts.resolve({ provider: "kairen", subject: OWNER });
  const before = await veqi.accounts.profile(account.id);
  assert.deepEqual(proposal.proposal.card, { instructions: "Be brief.", current: before.instructions ?? "", basedOn: before.updatedAt });
  // Nothing is saved before the owner accepts.
  assert.equal(before.instructions, undefined);
  await veqi.accounts.updateProfile(account.id, { instructions: proposal.proposal.card.instructions }, { basedOn: proposal.proposal.card.basedOn });
  assert.equal((await veqi.accounts.profile(account.id)).instructions, "Be brief.");
});

test("VEQI_MODEL makes the model Veqi's own choice, whatever the Kairen seat", async () => {
  const { assistant, project, requests } = await setup([{ text: "ok" }], asEnv({ VEQI_MODEL: MODEL.id, KAIREN_ALLOWED_EMAILS: ALLOWED }));
  const events = await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "hi", surface: "kairen-web" }));
  assert.equal(events.at(-1)?.type, "done");
  assert.equal(requests[0].model, MODEL.model);
  const missing = await setup([], asEnv({ VEQI_MODEL: "nope", KAIREN_ALLOWED_EMAILS: ALLOWED }));
  const failed = await collect(missing.assistant.ask({ ownerId: OWNER, slug: missing.project.slug, message: "hi", surface: "kairen-web" }));
  assert.deepEqual(failed.at(-1), { type: "failure", message: "Veqi cannot answer: the model 'nope' is not configured" });
});

test("Kairen's pages are recognised on Kairen's origins only, with the mission or exploration they show", () => {
  const origins = kairenOriginsFromEnv(asEnv({ KAIREN_PUBLIC_URL: "https://kairen.example.com/", VERCEL_URL: "kairen-git-x.vercel.app" }));
  assert.deepEqual([...origins], ["https://kairen.example.com", "https://kairen-git-x.vercel.app"]);
  assert.deepEqual(recognizeKairenUrl(new URL("https://kairen.example.com/projects/filmlab/missions/12"), origins), { workspace: "filmlab", item: { kind: "mission", number: 12 } });
  assert.deepEqual(recognizeKairenUrl(new URL("https://kairen.example.com/projects/filmlab/explore/3?tab=x"), origins), { workspace: "filmlab", item: { kind: "exploration", number: 3 } });
  assert.deepEqual(recognizeKairenUrl(new URL("https://kairen.example.com/projects/filmlab"), origins), { workspace: "filmlab" });
  assert.equal(recognizeKairenUrl(new URL("https://evil.example.com/projects/filmlab"), origins), undefined);
  assert.equal(recognizeKairenUrl(new URL("https://kairen.example.com/costs"), origins), undefined);
});

test("each Kairen tool has the access level of what it does", () => {
  assert.equal(kairenToolAccess("list_missions"), "read");
  assert.equal(kairenToolAccess("prepare_mission"), "propose");
  assert.equal(kairenToolAccess(EXECUTE_CREATE_MISSION_TOOL), "write");
  assert.equal(kairenToolAccess("draw_mockup"), "write");
  assert.equal(kairenToolAccess(EXECUTE_MERGE_TOOL), "execute");
  assert.equal(kairenToolAccess("execute_approve_release"), "execute");
});

test("Kairen admits an account as an owner only while that owner's email is allowed", async () => {
  const core = testCore();
  const account = await core.accounts.resolve(kairenIdentity({ id: "google_42", email: "owner@example.com" }));
  assert.equal(kairenAdmits(account, "google_42", { KAIREN_ALLOWED_EMAILS: "owner@example.com" }), true);
  assert.equal(kairenAdmits(account, "google_42", { KAIREN_ALLOWED_EMAILS: "someone@example.com" }), false);
  assert.equal(kairenAdmits(account, "google_99", { KAIREN_ALLOWED_EMAILS: "owner@example.com" }), false);
});

test("once Kairen no longer admits the email, Veqi stops reaching Kairen for that account", async () => {
  const { assistant, project, requests } = await setup([{ text: "ok" }], asEnv({ VEQI_MODEL: MODEL.id, KAIREN_ALLOWED_EMAILS: "someone-else@example.com" }));
  await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "hi", surface: "kairen-web" }));
  assert.match(requests[0].system ?? "", /Kairen no longer admits this account/);
  assert.deepEqual((requests[0].tools ?? []).map((tool) => tool.name).filter((name) => !name.startsWith("veqi_")), []);
});

test("a project has one thread: WhatsApp and the web chat continue the same Veqi conversation, which the dock reads", async () => {
  const { assistant, harness, project, requests, veqi } = await setup([{ text: "Mission #1 is in progress." }, { text: "Still in progress." }, { text: "Nothing new." }]);
  // Before its first turn the thread is empty.
  assert.deepEqual(await assistant.projectThread(OWNER, project.slug), []);

  await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "Where is mission 1?", surface: "kairen-web" }));

  // On WhatsApp (no web session: the owner's existing account), the same thread goes on.
  const channel = new ChannelConversationService({ service: harness.service, chat: new VeqiAssistant({ veqi }) });
  const reply = await channel.converse({ ownerId: OWNER, channel: "whatsapp", text: "And now?", lastProjectId: project.id });
  assert.equal(reply.text, "Still in progress.");
  assert.deepEqual(requests[1].messages.filter((message) => message.role === "user").map((message) => message.content), ["Where is mission 1?", "And now?"]);

  // Back on the web, Veqi has read what was said on WhatsApp, and the dock shows the one thread.
  await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "Anything else?", surface: "kairen-web" }));
  assert.ok(requests[2].messages.some((message) => message.role === "user" && message.content === "And now?"));
  assert.deepEqual((await assistant.projectThread(OWNER, project.slug)).map((message) => message.content), ["Where is mission 1?", "Mission #1 is in progress.", "And now?", "Still in progress.", "Anything else?", "Nothing new."]);
  const account = await veqi.accounts.resolve({ provider: "kairen", subject: OWNER });
  assert.equal((await veqi.conversations.list(account.id)).filter((conversation) => conversation.id === projectThreadId(project.slug)).length, 1);
});

test("a channel never creates a Veqi account: an owner Veqi does not know yet is told to open Kairen", async () => {
  const { project, requests, veqi } = await setup([{ text: "never said" }]);
  const channel = new VeqiAssistant({ veqi });
  const events = await collect(channel.ask({ ownerId: OWNER, slug: project.slug, message: "hi", surface: "whatsapp" }));
  assert.deepEqual(events, [{ type: "failure", message: NO_VEQI_ACCOUNT }]);
  assert.equal(requests.length, 0);
  assert.equal(await veqi.accounts.find("kairen", OWNER), undefined);
});

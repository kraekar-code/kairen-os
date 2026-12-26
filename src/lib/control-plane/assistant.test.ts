import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { ModelGateway, ModelRegistry, type ModelAdapter, type StreamEvent, type StreamRequest } from "@/lib/council/providers";
import { truncateForModel, VEQI_MAX_ITERATIONS, VEQI_MAX_OUTPUT_TOKENS, VEQI_TOOL_RESULT_CHARS } from "@/veqi/core/engine";
import { MemoryVeqiStore } from "@/veqi/core/store";
import { projectThreadId, VeqiAssistant, type KairenUser } from "@/veqi/kairen/assistant-adapter";
import { createVeqiRuntime } from "@/veqi/kairen/runtime";
import type { ControlPlane } from "./runtime";
import { type AgentRole, type Decision, type Exploration, type Mission, type Project } from "./domain/types";
import { LAUNCHED_SESSION_TOOL_NAMES } from "./idea-session-rules";
import {
  ASSISTANT_TOOL_NAMES,
  ATTENTION_TOOL_RULE,
  assistantRules,
  EXECUTE_ANSWER_DECISION_TOOL,
  EXECUTE_CREATE_EXPLORATION_TOOL,
  EXECUTE_CREATE_MISSION_TOOL,
  EXECUTE_MERGE_TOOL,
  EXECUTE_ANSWER_KNOWLEDGE_UPDATE_TOOL,
  EXECUTE_APPROVE_RELEASE_TOOL,
  EXECUTE_ANSWER_EXPLORATION_TOOL,
  EXECUTE_RELAUNCH_EXPLORATION_ANALYSIS_TOOL,
  EXECUTE_DELETE_EXPLORATION_TOOL,
  EXECUTE_DELETE_MISSION_TOOL,
  EXECUTE_PROVIDE_INSTRUCTION_TOOL,
  EXECUTE_RAISE_COST_LIMIT_TOOL,
  EXECUTE_RESUME_AUTO_MERGE_TOOL,
  EXECUTE_TOOLS,
  type ExecuteToolResult,
  pageContextSection,
  ANSWERABLE_DECISION_KINDS,
  PROPOSE_ANSWER_DECISION_TOOL,
  PROPOSE_APPROVE_RELEASE_TOOL,
  PROPOSE_CREATE_EXPLORATION_TOOL,
  PROPOSE_CREATE_MISSION_TOOL,
  runAssistantTool,
  type AnswerDecisionNotice,
  WRITE_TOOL_RULE,
  TOOL_RULES,
  type AssistantDrawingContext,
  type LaterTask,
  type AssistantEvent,
  type AssistantProposal,
  type DrawMockupToolResult,
} from "./assistant";
import type { AgentProvider, MockupInput } from "./agents/contracts";
import type { AgentRuntime } from "./agents/runtime";
import { parseAssistantSse, toAssistantFrame, toAssistantSse, type AssistantPageItem } from "./assistant-wire";
import { NotFoundError, ValidationError } from "./service";
import { createHarness, OWNER, simulationTeam, type Harness } from "./test-harness";
import { makeMission } from "./testing";

// These tests cover the manual flow; "auto-apply-doc-updates" (Mission #436) is on in production.
const AUTO_APPLY_FLAG = "FEATURE_FLAG_AUTO_APPLY_DOC_UPDATES";
let previousAutoApply: string | undefined;
before(() => {
  previousAutoApply = process.env[AUTO_APPLY_FLAG];
  process.env[AUTO_APPLY_FLAG] = "false";
});
after(() => {
  if (previousAutoApply === undefined) delete process.env[AUTO_APPLY_FLAG];
  else process.env[AUTO_APPLY_FLAG] = previousAutoApply;
});
import { WriteProposalInputError, WriteProposalTargetError } from "./write-proposal-card";
import { projectUsage } from "./usage";

// These tests expect a release's documentation changes as a knowledge_update
// decision, which only exists with "auto-apply-doc-updates" off: pin it, so
// the flag's own file (switched on by a release) does not decide.
process.env.FEATURE_FLAG_AUTO_APPLY_DOC_UPDATES = "false";

const OTHER = "other_owner";
const MODEL = { id: "anthropic.haiku", label: "Claude Haiku", provider: "anthropic" as const, model: "claude-haiku-4-5", effort: false };

type Turn = { text?: string; calls?: Array<{ name: string; arguments?: unknown }>; usage?: { inputTokens: number; outputTokens: number } };

/** A streaming adapter that plays `turns` in order and records every request. */
function scriptedGateway(turns: Turn[]) {
  const requests: StreamRequest[] = [];
  const adapter: ModelAdapter = {
    provider: "anthropic",
    async invoke() {
      throw new Error("the Assistant streams");
    },
    async *stream(request): AsyncGenerator<StreamEvent> {
      requests.push(structuredClone(request));
      const turn = turns.shift() ?? { text: "done" };
      if (turn.text) yield { type: "text_delta", text: turn.text };
      for (const [index, call] of (turn.calls ?? []).entries()) yield { type: "tool_call", id: `call-${requests.length}-${index}`, name: call.name, arguments: call.arguments ?? {} };
      yield { type: "usage", usage: { inputTokens: turn.usage?.inputTokens ?? 1000, outputTokens: turn.usage?.outputTokens ?? 100, cacheReadTokens: 0, cacheWriteTokens: 0 } };
      yield { type: "end_turn", stopReason: turn.calls?.length ? "tool_use" : "end_turn", model: request.model };
    },
  };
  const registry = new ModelRegistry([{ id: MODEL.id, label: MODEL.label, provider: "anthropic", model: MODEL.model, family: "anthropic", capabilities: { structuredOutput: true, reasoningEffort: false, temperature: true } }]);
  return { gateway: new ModelGateway(registry, [adapter]), requests };
}

async function seatAssistant(harness: Harness, agentId?: string): Promise<void> {
  const current = (await harness.store.getOwnerTeam(OWNER))!;
  const team = current.team.filter((seat) => seat.role !== "assistant");
  await harness.store.saveOwnerTeam({ ...current, team: agentId ? [...team, { role: "assistant" as AgentRole, agentId }] : team });
}

async function setup(turns: Turn[], options: { seat?: string | null } = {}) {
  const scripted = scriptedGateway(turns);
  const harness = createHarness({ models: [MODEL], providers: { anthropic: {} } });
  const project = await harness.createProject();
  if (options.seat !== null) await seatAssistant(harness, options.seat ?? "claude");
  await harness.store.createMission(makeMission(1, { projectId: project.id, title: "Share notes", status: "in_progress" }));
  const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway });
  return { ...scripted, harness, project, assistant };
}

const ALLOWED_EMAILS = { KAIREN_ALLOWED_EMAILS: "owner@example.com,other@example.com" } as unknown as NodeJS.ProcessEnv;

/** Veqi answering in Kairen's chat as the owner, on the harness's control plane and the scripted model. */
function veqiChat(options: { service: Harness["service"]; store: Harness["store"]; agents: Pick<AgentRuntime, "resolve">; gateway: Pick<ModelGateway, "registry" | "registryFor" | "stream">; later?: LaterTask }, user: KairenUser = { id: OWNER, email: "owner@example.com" }): VeqiAssistant {
  const control = { store: options.store, service: options.service, agents: options.agents, gateway: options.gateway, logger: { log: () => undefined } } as unknown as ControlPlane;
  const veqi = createVeqiRuntime({ control, env: ALLOWED_EMAILS, store: new MemoryVeqiStore(), ...(options.later ? { later: options.later } : {}) });
  return new VeqiAssistant({ veqi, user });
}

async function collect(events: AsyncGenerator<AssistantEvent>): Promise<AssistantEvent[]> {
  const all: AssistantEvent[] = [];
  for await (const event of events) all.push(event);
  return all;
}

function ask(assistant: VeqiAssistant, project: Project, ownerId = OWNER, deadlineAt?: number) {
  return collect(assistant.ask({ ownerId, slug: project.slug, message: "How is it going?", surface: "kairen-web", ...(deadlineAt !== undefined ? { deadlineAt } : {}) }));
}

/** A second owner with a project of their own. */
async function otherOwnerProject(harness: Harness): Promise<Project> {
  await harness.service.updateTeam(OTHER, simulationTeam());
  return harness.service.createProject(OTHER, { name: "Other", description: "d", brief: "Other brief", repository: "", defaultBranch: "" });
}

// ----- ownership ----------------------------------------------------------------------------

test("every read tool rejects with NotFoundError, and returns no data, for a project or mission of another owner", async () => {
  const { harness, project } = await setup([]);
  const theirs = await otherOwnerProject(harness);
  // The ren-write-access tools are covered behind their flag.
  const writeTools = [PROPOSE_CREATE_MISSION_TOOL, PROPOSE_CREATE_EXPLORATION_TOOL, ...EXECUTE_TOOLS, PROPOSE_ANSWER_DECISION_TOOL, PROPOSE_APPROVE_RELEASE_TOOL];
  const readTools = ASSISTANT_TOOL_NAMES.filter((name) => name !== "open_exploration" && name !== "prepare_mission" && name !== "show_attention_item" && name !== "draw_mockup" && !writeTools.includes(name));
  assert.equal(readTools.length, 14);

  for (const name of readTools) {
    // The second owner asks about the first owner's project (its slug), with its mission number.
    const outcome = await runAssistantTool(harness.service, OTHER, project.slug, name, { number: 1 }).then(
      (data) => ({ data }),
      (error: unknown) => ({ error }),
    );
    assert.ok("error" in outcome, `${name} returned data`);
    assert.ok(outcome.error instanceof NotFoundError, `${name}: ${String(outcome.error)}`);
  }

  // Their own project, a mission number it does not have: the tools that take one refuse too.
  for (const name of ["get_mission", "get_recommendations"]) {
    await assert.rejects(runAssistantTool(harness.service, OTHER, theirs.slug, name, { number: 1 }), NotFoundError, name);
  }
  // The owner reads their own.
  const mine = (await runAssistantTool(harness.service, OWNER, project.slug, "get_mission", { number: 1 })) as { title: string };
  assert.equal(mine.title, "Share notes");
});

test("asking about another owner's project fails with NotFound and calls no model", async () => {
  const { assistant, project, harness } = await setup([]);
  await otherOwnerProject(harness);
  const events = await ask(assistant, project, OTHER);
  assert.deepEqual(events.map((event) => event.type), ["failure"]);
});

// ----- list_attention -----------------------------------------------------------------------

function openDecision(projectId: string, id: string, extra: Partial<Decision> = {}): Decision {
  return { id, projectId, kind: "split", question: `Split ${id}?`, context: `Why ${id}.`, options: [{ id: "yes", label: "Yes" }], allowFreeText: false, status: "open", createdAt: "2026-01-01T10:00:00.000Z", ...extra };
}

test("list_attention is offered to the model and lists every attention item of the conversation's project, and none of the owner's other projects", async () => {
  const { harness, project, assistant, requests } = await setup([{ text: "hi" }]);
  await ask(assistant, project);
  assert.ok(requests[0].tools?.some((tool) => tool.name === "list_attention"));

  await harness.store.createMission(makeMission(2, { id: "mine-2", projectId: project.id, title: "Export notes", status: "blocked" }));
  await harness.store.saveDecision(openDecision(project.id, "mine-decision", { missionId: "mission-1" }));
  await harness.store.saveDecision(openDecision(project.id, "mine-unattached", { kind: "architecture" }));
  // Another project of the same owner, with items of its own.
  const second = await harness.createProject({ name: "Second" });
  await harness.store.createMission(makeMission(1, { id: "second-1", projectId: second.id, status: "blocked" }));
  await harness.store.saveDecision(openDecision(second.id, "second-decision", { missionId: "second-1" }));

  const listed = (await runAssistantTool(harness.service, OWNER, project.slug, "list_attention", {})) as { total: number; items: unknown[] };
  assert.deepEqual(listed, {
    total: 3,
    items: [
      { key: "decision:mine-decision", category: "product_decision", title: "Split mine-decision?", mission: 1, explanation: "Why mine-decision." },
      { key: "decision:mine-unattached", category: "approval", title: "Split mine-unattached?", mission: null, explanation: "Why mine-unattached." },
      { key: "blocked:mine-2", category: "blocked_mission", title: "Export notes", mission: 2, explanation: "This mission is blocked." },
    ],
  });

  const theirs = (await runAssistantTool(harness.service, OWNER, second.slug, "list_attention", {})) as { items: Array<{ key: string }> };
  assert.deepEqual(theirs.items.map((item) => item.key), ["decision:second-decision"]);
});

test("list_attention on another of the owner's projects, with mixed items of its own, never returns the first project's items", async () => {
  const { harness, project } = await setup([]);
  await harness.store.createMission(makeMission(2, { id: "first-2", projectId: project.id, status: "blocked" }));
  await harness.store.saveDecision(openDecision(project.id, "first-decision", { missionId: "mission-1" }));
  await harness.store.saveDecision(openDecision(project.id, "first-architecture", { kind: "architecture" }));
  const second = await harness.createProject({ name: "Second" });
  await harness.store.createMission(makeMission(1, { id: "second-1", projectId: second.id, title: "Sync", status: "in_progress" }));
  await harness.store.createMission(makeMission(2, { id: "second-2", projectId: second.id, title: "Search", status: "blocked" }));
  await harness.store.saveDecision(openDecision(second.id, "second-split", { missionId: "second-1" }));
  await harness.store.saveDecision(openDecision(second.id, "second-knowledge", { kind: "knowledge_update", missionId: "second-1" }));

  const listed = (await runAssistantTool(harness.service, OWNER, second.slug, "list_attention", {})) as { total: number; items: Array<{ key: string; category: string; mission: number | null }> };
  assert.deepEqual(listed.items.map((item) => item.key).sort(), ["blocked:second-2", "decision:second-knowledge", "decision:second-split"]);
  assert.equal(listed.total, 3);
  assert.ok(new Set(listed.items.map((item) => item.category)).size > 1);
  assert.ok(listed.items.every((item) => !item.key.includes("first") && !item.key.includes("mission-1")));
});

test("list_attention is in Veqi's tools by default, with no feature flag set", async () => {
  assert.ok(ASSISTANT_TOOL_NAMES.includes("list_attention"));
  const { project, assistant, requests, harness } = await setup([{ text: "hi" }]);
  await ask(assistant, project);
  assert.ok(requests[0].tools?.some((tool) => tool.name === "list_attention"));
  const listed = (await runAssistantTool(harness.service, OWNER, project.slug, "list_attention", {})) as { total: number };
  assert.equal(listed.total, 0);
});

// ----- get_exploration ----------------------------------------------------------------------

function makeExploration(projectId: string, number: number, extra: Partial<Exploration> = {}): Exploration {
  return {
    id: `exp-${projectId}-${number}`,
    projectId,
    number,
    title: "Offline notes",
    status: "open",
    messages: [
      { id: "m1", author: "human", content: "Should notes sync offline?\nExactly as typed.", at: "2026-01-01T10:00:00.000Z" },
      { id: "m2", author: "explorer", content: "Yes, with a queue.", at: "2026-01-01T10:01:00.000Z" },
    ],
    draft: { title: "Offline sync", request: "Make notes editable offline.", acceptanceCriteria: ["Edits survive a reload"], impactedAreas: ["notes"], outOfScope: [], recommendedMode: "guided", modeRationale: "Touches storage", at: "2026-01-01T10:02:00.000Z" },
    createdBy: OWNER,
    createdAt: "2026-01-01T10:00:00.000Z",
    updatedAt: "2026-01-01T10:02:00.000Z",
    revision: 3,
    ...extra,
  };
}

test("the system prompt documents the supported formatting: tables, nested lists, highlight and the color tones", async () => {
  const { assistant, project, requests } = await setup([{ text: "ok" }]);
  await ask(assistant, project);
  const system = requests[0].system ?? "";
  for (const expected of [/table/i, /nested/i, /==highlight==/, /:success\[text\]/, /:warning\[text\]/, /:danger\[text\]/, /:info\[text\]/, /:accent\[text\]/, /<details>/, /<summary>Title<\/summary>/, /never write any other HTML/]) assert.match(system, expected);
});

test("a page item adds a 'Current page' section naming the item; without it the model input has no page context", async () => {
  const question = (pageItem?: AssistantPageItem) => ({ ownerId: OWNER, slug: "", message: "help me", surface: "kairen-web" as const, ...(pageItem ? { pageItem } : {}) });
  const plain = await setup([{ text: "ok" }]);
  await collect(plain.assistant.ask({ ...question(), slug: plain.project.slug }));
  const onMission = await setup([{ text: "ok" }]);
  await collect(onMission.assistant.ask({ ...question({ kind: "mission", number: 5 }), slug: onMission.project.slug }));

  const without = plain.requests[0];
  const withPage = onMission.requests[0];
  assert.doesNotMatch(without.system ?? "", /Current page/);
  assert.equal(withPage.system, `${without.system}\n\n${pageContextSection({ kind: "mission", number: 5 })}`);
  assert.deepEqual(withPage.messages, without.messages);
  assert.deepEqual(withPage.tools, without.tools);

  const section = pageContextSection({ kind: "mission", number: 5 });
  assert.match(section, /^Current page: the owner is viewing Mission #5\./);
  assert.match(section, /names no mission, exploration or idea as being about Mission #5/);
  assert.match(section, /named in the request takes precedence/);
  assert.match(pageContextSection({ kind: "exploration", number: 3 }), /viewing Exploration #3\./);
  assert.match(pageContextSection({ kind: "idea", id: "abc" }), /viewing the idea "abc"\./);
});

test("get_exploration is offered to the model with one required integer 'number'", async () => {
  const { assistant, project, requests } = await setup([{ text: "hi" }]);
  await ask(assistant, project);
  const tool = requests[0].tools?.find((candidate) => candidate.name === "get_exploration");
  assert.deepEqual(tool?.parameters, { type: "object", properties: { number: { type: "integer", description: "The exploration number, as in Exploration #3" } }, required: ["number"], additionalProperties: false });
});

test("get_exploration returns the conversation, the draft and the derived statuses, and changes nothing", async () => {
  const { harness, project } = await setup([]);
  await harness.store.createExploration(makeExploration(project.id, 1));
  const before = structuredClone(await harness.store.listExplorations(project.id));

  const result = (await runAssistantTool(harness.service, OWNER, project.slug, "get_exploration", { number: 1 })) as {
    title: string;
    status: string;
    nextAction: string | null;
    activity: string | null;
    messages: Array<{ author: string; text: string }>;
    draft: { title: string; request: string; recommendedMode: string } | null;
  };
  assert.equal(result.title, "Offline notes");
  assert.equal(result.status, "open");
  assert.equal(result.messages[0].text, "Should notes sync offline?\nExactly as typed.");
  assert.deepEqual(result.messages.map((message) => message.author), ["human", "explorer"]);
  assert.equal(result.draft?.title, "Offline sync");
  assert.equal(result.draft?.request, "Make notes editable offline.");
  assert.equal(result.draft?.recommendedMode, "guided");
  assert.equal(result.nextAction, "Draft ready");
  assert.equal(result.activity, null);
  assert.deepEqual(await harness.store.listExplorations(project.id), before);
});

test("get_exploration on an unknown number or another project's exploration is a NotFound tool error and the loop continues", async () => {
  const { harness, project, assistant, requests } = await setup([{ calls: [{ name: "get_exploration", arguments: { number: 7 } }] }, { text: "No such exploration." }]);
  const theirs = await otherOwnerProject(harness);
  await harness.store.createExploration(makeExploration(theirs.id, 1));

  await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, "get_exploration", { number: 7 }), NotFoundError);
  // Exploration #1 exists only in the other project.
  await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, "get_exploration", { number: 1 }), NotFoundError);

  const events = await ask(assistant, project);
  assert.equal(events.at(-1)?.type, "done");
  const result = requests[1].messages.at(-1);
  assert.ok(result?.role === "tool" && result.isError === true && /NotFoundError/.test(result.content));
});

// ----- proposals ----------------------------------------------------------------------------

test("proposal tools yield a card and create no exploration or mission", async () => {
  const { assistant, project, harness } = await setup([
    { calls: [{ name: "open_exploration", arguments: { question: "Should notes sync offline?" } }, { name: "prepare_mission", arguments: { title: "Offline sync", request: "Make notes editable offline." } }] },
    { text: "I prepared two cards." },
  ]);
  const missionsBefore = (await harness.store.listMissions(project.id)).length;
  const events = await ask(assistant, project);

  assert.deepEqual(events.filter((event) => event.type === "proposal").map((event) => (event as { proposal: unknown }).proposal), [
    { kind: "exploration", question: "Should notes sync offline?" },
    { kind: "mission", title: "Offline sync", request: "Make notes editable offline." },
  ]);
  assert.equal((await harness.store.listMissions(project.id)).length, missionsBefore);
  assert.equal((await harness.store.listExplorations(project.id)).length, 0);
});

test("a card followed by an empty model turn still ends with done, not a failure", async () => {
  const { assistant, project } = await setup([
    { calls: [{ name: "open_exploration", arguments: { question: "Should notes sync offline?" } }] },
    { text: "" },
  ]);
  const events = await ask(assistant, project);

  assert.equal(events.filter((event) => event.type === "proposal").length, 1);
  assert.equal(events.some((event) => event.type === "failure"), false);
  assert.equal(events.at(-1)?.type, "done");
});

test("both proposal cards of one exchange survive the wire: SSE frames parse back to the exploration and the mission", async () => {
  const { assistant, project } = await setup([
    { calls: [{ name: "open_exploration", arguments: { question: "Should notes sync offline?" } }, { name: "prepare_mission", arguments: { title: "Offline sync", request: "Make notes editable offline." } }] },
    { text: "I prepared two cards." },
  ]);
  const events = await ask(assistant, project);
  const wire = events.map((event) => toAssistantSse(toAssistantFrame(event))).join("");
  const { frames, rest } = parseAssistantSse(wire);

  assert.equal(rest, "");
  assert.deepEqual(frames.filter((frame) => frame.type === "proposal").map((frame) => (frame as { proposal: unknown }).proposal), [
    { kind: "exploration", question: "Should notes sync offline?" },
    { kind: "mission", title: "Offline sync", request: "Make notes editable offline." },
  ]);
  assert.equal(frames.at(-1)?.type, "done");
});

test("a proposal tool without its text is an error result for the model, with no card", async () => {
  const { assistant, project, requests } = await setup([{ calls: [{ name: "prepare_mission", arguments: { title: "  " } }] }, { text: "Sorry." }]);
  const events = await ask(assistant, project);
  assert.equal(events.some((event) => event.type === "proposal"), false);
  const result = requests[1].messages.at(-1);
  assert.equal(result?.role === "tool" && result.isError, true);
});

// ----- show_attention_item ------------------------------------------------------------------

test("show_attention_item with a valid key yields the card built from the project's state, and answers nothing", async () => {
  const { assistant, project, harness, requests } = await setup([{ calls: [{ name: "show_attention_item", arguments: { key: "decision:mine-decision" } }] }, { text: "Here it is." }]);
  await harness.store.saveDecision(openDecision(project.id, "mine-decision", { missionId: "mission-1", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] }));
  const events = await ask(assistant, project);

  assert.ok(requests[0].tools?.some((tool) => tool.name === "show_attention_item"));
  assert.ok((requests[0].system ?? "").includes(ATTENTION_TOOL_RULE));
  const proposals = events.filter((event) => event.type === "proposal").map((event) => (event as { proposal: unknown }).proposal);
  assert.deepEqual(proposals, [
    {
      kind: "attention",
      card: {
        key: "decision:mine-decision",
        category: "product_decision",
        missionNumber: 1,
        title: "Split mine-decision?",
        explanation: "Why mine-decision.",
        decision: { id: "mine-decision", kind: "split", options: [{ id: "yes", label: "Yes" }, { id: "no", label: "No" }] },
        merge: null,
        kind: "mobile",
        href: `/projects/${project.slug}/missions/1`,
      },
    },
  ]);
  const result = requests[1].messages.at(-1);
  assert.ok(result?.role === "tool" && !result.isError);
  // Veqi shows the card; the decision stays open for the owner.
  assert.equal((await harness.store.getDecision("mine-decision"))?.status, "open");
});

test("show_attention_item with an unknown key or another project's key yields no card and a tool error", async () => {
  for (const key of ["decision:nope", "decision:second-decision"]) {
    const { assistant, project, harness, requests } = await setup([{ calls: [{ name: "show_attention_item", arguments: { key } }] }, { text: "Not found." }]);
    const second = await harness.createProject({ name: "Second" });
    await harness.store.saveDecision(openDecision(second.id, "second-decision"));
    // Creating a project seats the default team again.
    await seatAssistant(harness, "claude");

    await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, "show_attention_item", { key }), NotFoundError);
    const events = await ask(assistant, project);
    assert.equal(events.some((event) => event.type === "proposal"), false, key);
    assert.deepEqual(events.at(-1)?.type, "done", JSON.stringify(events.at(-1)));
    const result = requests[1].messages.at(-1);
    assert.ok(result?.role === "tool" && result.isError === true && /NotFoundError/.test(result.content), key);
  }
});

// ----- write tools: propose_create_mission, propose_create_exploration -----------------------

const WRITE_CASES = [
  {
    tool: PROPOSE_CREATE_MISSION_TOOL,
    args: { title: "Offline sync", request: "Make notes editable offline." },
    card: {
      action: "create_mission",
      title: "Offline sync",
      summary: "Make notes editable offline.",
      confirmLabel: "Create this mission",
      pendingLabel: "Creating…",
      fields: { request: "Offline sync\n\nMake notes editable offline." },
    },
    malformed: [{}, { title: "Offline sync" }, { title: "  ", request: "r" }, { title: 42, request: "r" }, { title: "x".repeat(201), request: "r" }],
  },
  {
    tool: PROPOSE_CREATE_EXPLORATION_TOOL,
    args: { question: "Should notes sync offline?" },
    card: {
      action: "create_exploration",
      title: "Should notes sync offline?",
      confirmLabel: "Open this exploration",
      pendingLabel: "Opening…",
      fields: { question: "Should notes sync offline?" },
    },
    malformed: [{}, { question: "" }, { question: ["a"] }, { question: "q".repeat(1001) }],
  },
] as const;

for (const { tool, args, card } of WRITE_CASES) {
  test(`${tool} on the conversation's project yields a server-built card and creates nothing`, async () => {
    const { project, harness } = await setup([]);
    const { gateway, requests } = scriptedGateway([{ calls: [{ name: tool, arguments: { project: project.slug, ...args } }] }, { text: "Here is the card." }]);
    const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway });
    const missionsBefore = (await harness.store.listMissions(project.id)).length;
    const events = await ask(assistant, project);

    assert.ok(requests[0].tools?.some((offered) => offered.name === tool));
    assert.ok((requests[0].system ?? "").includes(WRITE_TOOL_RULE));
    const proposals = events.filter((event) => event.type === "proposal").map((event) => (event as { proposal: AssistantProposal }).proposal);
    assert.equal(proposals.length, 1);
    const [proposal] = proposals;
    assert.ok(proposal.kind === "write");
    const { summary, ...built } = proposal.card;
    const { summary: expectedSummary = `Opens an exploration of ${project.name} on this question; the Explorer answers first.`, ...expected } = card as typeof card & { summary?: string };
    assert.deepEqual(built, { ...expected, projectSlug: project.slug, projectName: project.name });
    assert.equal(summary, expectedSummary);
    const result = requests[1].messages.at(-1);
    assert.ok(result?.role === "tool" && !result.isError);
    assert.equal((await harness.store.listMissions(project.id)).length, missionsBefore);
    assert.equal((await harness.store.listExplorations(project.id)).length, 0);
  });

  test(`${tool} without a project, or with an empty one, proposes on the conversation's project`, async () => {
    const { harness, project } = await setup([]);
    for (const extra of [{}, { project: "" }, { project: "  " }]) {
      const proposal = (await runAssistantTool(harness.service, OWNER, project.slug, tool, { ...extra, ...args })) as AssistantProposal;
      assert.ok(proposal.kind === "write" && proposal.card.projectSlug === project.slug);
    }
  });

  test(`${tool} names the project by its name too, case aside`, async () => {
    const { harness, project } = await setup([]);
    const proposal = (await runAssistantTool(harness.service, OWNER, project.slug, tool, { project: project.name.toUpperCase(), ...args })) as AssistantProposal;
    assert.ok(proposal.kind === "write" && proposal.card.projectSlug === project.slug);
  });

  test(`${tool} naming another project, the owner's or another owner's, is a tool error and shows no card`, async () => {
    const { project, harness } = await setup([]);
    const second = await harness.createProject({ name: "Second" });
    await seatAssistant(harness, "claude");
    const theirs = await otherOwnerProject(harness);
    for (const named of [second.slug, theirs.slug, "nope"]) {
      await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, tool, { project: named, ...args }), WriteProposalTargetError, named);
      const scripted = scriptedGateway([{ calls: [{ name: tool, arguments: { project: named, ...args } }] }, { text: "I can't." }]);
      const crossed = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway });
      const events = await ask(crossed, project);
      assert.equal(events.some((event) => event.type === "proposal"), false, named);
      assert.equal(events.at(-1)?.type, "done", named);
      const result = scripted.requests[1].messages.at(-1);
      assert.ok(result?.role === "tool" && result.isError === true && /WriteProposalTargetError/.test(result.content), named);
    }
    // Asked from another owner's project, the tool reads nothing of it.
    await assert.rejects(runAssistantTool(harness.service, OWNER, theirs.slug, tool, { project: theirs.slug, ...args }), NotFoundError);
    assert.equal((await harness.store.listMissions(second.id)).length, 0);
  });
}

for (const { tool, malformed } of WRITE_CASES) {
  test(`${tool} with malformed arguments is a tool error and shows no card`, async () => {
    const { harness, project } = await setup([]);
    for (const args of malformed) {
      await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, tool, { project: project.slug, ...args }), WriteProposalInputError, JSON.stringify(args));
    }
    // A project that is not text.
    await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, tool, { project: 7, ...WRITE_CASES.find((entry) => entry.tool === tool)!.args }), WriteProposalInputError);

    const scripted = scriptedGateway([{ calls: [{ name: tool, arguments: { project: project.slug, ...malformed[0] } }] }, { text: "Sorry." }]);
    const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway });
    const events = await ask(assistant, project);
    assert.equal(events.some((event) => event.type === "proposal"), false);
    const result = scripted.requests[1].messages.at(-1);
    assert.ok(result?.role === "tool" && result.isError === true && /WriteProposalInputError/.test(result.content));
  });
}

// ----- propose_answer_decision --------------------------------------------------------------

/** The decisions the mission page answers with its buttons, as Kairen raises them. */
const ANSWER_CASES: Array<Pick<Decision, "kind" | "options" | "allowFreeText">> = [
  { kind: "correction_limit", options: [{ id: "retry", label: "Allow more corrections" }, { id: "accept", label: "Accept as is" }], allowFreeText: false },
  { kind: "agent_failure", options: [{ id: "retry", label: "Retry" }, { id: "cancel", label: "Cancel the mission" }], allowFreeText: true },
  { kind: "pull_request_closed", options: [{ id: "reopen", label: "Reopen a pull request" }, { id: "cancel", label: "Cancel the mission" }], allowFreeText: false },
  { kind: "cost_limit", options: [{ id: "raise", label: "Raise the ceiling" }, { id: "stop", label: "Stop here" }], allowFreeText: false },
  { kind: "clarification", options: [], allowFreeText: true },
];

test("propose_answer_decision covers correction_limit, agent_failure, pull_request_closed, cost_limit and clarification", () => {
  assert.deepEqual([...ANSWERABLE_DECISION_KINDS].sort(), ANSWER_CASES.map((entry) => entry.kind).sort());
});

for (const answerCase of ANSWER_CASES) {
  test(`propose_answer_decision on a ${answerCase.kind} decision shows its card with the mission page's options, and answers only through answerDecision`, async () => {
    const id = `${answerCase.kind}-decision`;
    const { project, harness } = await setup([]);
    const { gateway, requests } = scriptedGateway([{ calls: [{ name: PROPOSE_ANSWER_DECISION_TOOL, arguments: { project: project.slug, decision: `decision:${id}` } }] }, { text: "Here it is." }]);
    const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway });
    await harness.store.saveDecision(openDecision(project.id, id, { missionId: "mission-1", ...answerCase }));
    const events = await ask(assistant, project);

    assert.ok(requests[0].tools?.some((tool) => tool.name === PROPOSE_ANSWER_DECISION_TOOL));
    assert.ok((requests[0].system ?? "").includes(PROPOSE_ANSWER_DECISION_TOOL));
    const proposals = events.filter((event) => event.type === "proposal").map((event) => (event as { proposal: AssistantProposal }).proposal);
    assert.equal(proposals.length, 1);
    const [proposal] = proposals;
    assert.ok(proposal.kind === "attention");
    assert.equal(proposal.card.key, `decision:${id}`);
    assert.equal(proposal.card.missionNumber, 1);
    assert.equal(proposal.card.kind, "mobile");
    assert.equal(proposal.card.href, `/projects/${project.slug}/missions/1`);
    assert.deepEqual(proposal.card.decision, { id, kind: answerCase.kind, options: answerCase.options, allowFreeText: answerCase.allowFreeText });
    const result = requests[1].messages.at(-1);
    assert.ok(result?.role === "tool" && !result.isError);
    // Veqi shows the card; the decision stays open until the owner clicks.
    assert.equal((await harness.store.getDecision(id))?.status, "open");

    // The click calls answerDecisionAction, which answers through service.answerDecision, as the mission page's buttons do.
    const answer = answerCase.options[0] ? { optionId: answerCase.options[0].id } : { text: "Use the blue theme." };
    const answered = await harness.service.answerDecision(OWNER, id, answer);
    assert.equal(answered.result.ok, true, answered.result.message);
    assert.equal((await harness.store.getDecision(id))?.status, "resolved");
    // A second click finds it decided: the open-decision recheck answers nothing ('Already handled' on the card).
    assert.deepEqual((await harness.service.answerDecision(OWNER, id, answer)).result, { ok: true, message: "Already decided" });
  });
}

test("propose_answer_decision on an answered decision returns 'Already handled' to the model, with no card", async () => {
  const { project, harness } = await setup([]);
  await harness.store.saveDecision(openDecision(project.id, "done-decision", { kind: "cost_limit", missionId: "mission-1", status: "resolved", resolvedAt: "2026-01-02T10:00:00.000Z" }));
  const notice = (await runAssistantTool(harness.service, OWNER, project.slug, PROPOSE_ANSWER_DECISION_TOOL, { project: project.slug, decision: "done-decision" })) as AnswerDecisionNotice;
  assert.equal(notice.status, "already_handled");
  assert.match(notice.message, /^Already handled/);

  const scripted = scriptedGateway([{ calls: [{ name: PROPOSE_ANSWER_DECISION_TOOL, arguments: { project: project.slug, decision: "done-decision" } }] }, { text: "Already done." }]);
  const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway });
  const events = await ask(assistant, project);
  assert.equal(events.some((event) => event.type === "proposal"), false);
  const result = scripted.requests[1].messages.at(-1);
  assert.ok(result?.role === "tool" && !result.isError && /already_handled/.test(result.content) && /Already handled/.test(result.content));
});

test("propose_answer_decision on a knowledge_update decision points to its desktop page, with no card", async () => {
  const { project, harness } = await setup([]);
  await harness.store.saveDecision(openDecision(project.id, "docs-decision", { kind: "knowledge_update", missionId: "mission-1", options: [{ id: "apply", label: "Apply" }, { id: "keep", label: "Keep" }] }));
  const notice = (await runAssistantTool(harness.service, OWNER, project.slug, PROPOSE_ANSWER_DECISION_TOOL, { project: project.slug, decision: "decision:docs-decision" })) as AnswerDecisionNotice;
  assert.deepEqual({ status: notice.status, href: notice.href }, { status: "desktop_only", href: `/projects/${project.slug}/missions/1` });
  assert.ok(notice.message.includes(`/projects/${project.slug}/missions/1`));

  const scripted = scriptedGateway([{ calls: [{ name: PROPOSE_ANSWER_DECISION_TOOL, arguments: { project: project.slug, decision: "docs-decision" } }] }, { text: "Open it on desktop." }]);
  const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway });
  const events = await ask(assistant, project);
  assert.equal(events.some((event) => event.type === "proposal"), false);
  const result = scripted.requests[1].messages.at(-1);
  assert.ok(result?.role === "tool" && !result.isError && /desktop_only/.test(result.content));
  assert.equal((await harness.store.getDecision("docs-decision"))?.status, "open");
});

test("propose_answer_decision on another project's decision, or naming another project, is a tool error and shows no card", async () => {
  const { project, harness } = await setup([]);
  const second = await harness.createProject({ name: "Second" });
  await seatAssistant(harness, "claude");
  await harness.store.createMission(makeMission(1, { id: "second-mission", projectId: second.id, title: "Theirs" }));
  await harness.store.saveDecision(openDecision(second.id, "second-decision", { kind: "cost_limit", missionId: "second-mission" }));
  await harness.store.saveDecision(openDecision(project.id, "mine-decision", { kind: "cost_limit", missionId: "mission-1" }));

  for (const decision of ["second-decision", "decision:second-decision", "nope"]) {
    await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, PROPOSE_ANSWER_DECISION_TOOL, { project: project.slug, decision }), NotFoundError, decision);
  }
  await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, PROPOSE_ANSWER_DECISION_TOOL, { project: second.slug, decision: "mine-decision" }), WriteProposalTargetError);
  // A project-level decision is not a mission's.
  await harness.store.saveDecision(openDecision(project.id, "project-decision", { kind: "cost_limit" }));
  await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, PROPOSE_ANSWER_DECISION_TOOL, { project: project.slug, decision: "project-decision" }), NotFoundError);

  const scripted = scriptedGateway([{ calls: [{ name: PROPOSE_ANSWER_DECISION_TOOL, arguments: { project: project.slug, decision: "second-decision" } }] }, { text: "Not here." }]);
  const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway });
  const events = await ask(assistant, project);
  assert.equal(events.some((event) => event.type === "proposal"), false);
  const result = scripted.requests[1].messages.at(-1);
  assert.ok(result?.role === "tool" && result.isError === true && /NotFoundError/.test(result.content));
  assert.equal((await harness.store.getDecision("second-decision"))?.status, "open");
});

test("propose_answer_decision on a kind the mission page's buttons do not answer here is a tool error pointing to show_attention_item", async () => {
  const { project, harness } = await setup([]);
  await harness.store.saveDecision(openDecision(project.id, "arch-decision", { kind: "architecture", missionId: "mission-1" }));
  await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, PROPOSE_ANSWER_DECISION_TOOL, { project: project.slug, decision: "arch-decision" }), /show_attention_item/);
});

test("TOOL_RULES says Veqi acts on attention items only through execute tools on an explicit ask, and shows them through show_attention_item otherwise", () => {
  assert.match(ATTENTION_TOOL_RULE, /only with an execute_\* tool, and only when the owner explicitly asks/);
  assert.match(ATTENTION_TOOL_RULE, /on your own initiative, or one you cannot act on, call 'show_attention_item'/);
  assert.match(ATTENTION_TOOL_RULE, /the owner clicks/);
  assert.match(ATTENTION_TOOL_RULE, /unless an execute_\* tool returned status 'done'/);
  assert.ok(TOOL_RULES.includes(ATTENTION_TOOL_RULE));
});

// ----- the loop -----------------------------------------------------------------------------

test("the loop stops after 5 iterations with a final answer: the last turn offers no tool", async () => {
  const turns = [
    ...Array.from({ length: VEQI_MAX_ITERATIONS - 1 }, () => ({ calls: [{ name: "get_project_state" }] })),
    { text: "Here is the final answer." },
  ];
  const { assistant, project, requests } = await setup(turns);
  const events = await ask(assistant, project);

  assert.equal(requests.length, VEQI_MAX_ITERATIONS);
  assert.ok(requests.slice(0, -1).every((request) => request.tools?.length), "earlier turns offer tools");
  assert.equal(requests.at(-1)?.tools, undefined);
  assert.equal(events.at(-1)?.type, "done");
  assert.equal(events.some((event) => event.type === "failure"), false);
  assert.equal(events.filter((event) => event.type === "text").map((event) => (event as { text: string }).text).join(""), "Here is the final answer.");
});

test("a last turn that still calls tools and gives no answer is a failure, not a recorded answer", async () => {
  const looping = Array.from({ length: 10 }, () => ({ calls: [{ name: "get_project_state" }] }));
  const { assistant, project, requests, harness } = await setup(looping);
  const events = await ask(assistant, project);

  assert.equal(requests.length, VEQI_MAX_ITERATIONS);
  assert.equal(events.at(-1)?.type, "failure");
  assert.equal(events.some((event) => event.type === "done"), false);
  const runs = await harness.store.listRuns(project.id);
  assert.equal(runs.at(-1)?.status, "failed");
});

test("tool results are truncated, output is capped and every turn carries the deadline and the cached prefix", async () => {
  const { assistant, project, requests, harness } = await setup([{ calls: [{ name: "get_brief_and_knowledge" }] }, { text: "ok" }]);
  const stored = await harness.service.workspace(OWNER, project.slug);
  await harness.store.updateProject({ ...stored.project, knowledge: "k".repeat(50_000), brief: "b".repeat(50_000) });
  await ask(assistant, project, OWNER, 1_900_000_000_000);

  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.deadlineAt, 1_900_000_000_000);
    assert.equal(request.maxOutputTokens, VEQI_MAX_OUTPUT_TOKENS);
    assert.equal(request.cacheStablePrefix, true);
  }
  const result = requests[1].messages.at(-1);
  assert.ok(result?.role === "tool" && result.content.length < VEQI_TOOL_RESULT_CHARS + 100 && /truncated/.test(result.content));
  assert.match(truncateForModel({ big: "x".repeat(20_000) }), /truncated/);
  assert.equal(truncateForModel({ small: 1 }), '{"small":1}');
});

test("the deadline defaults to a fixed delay from now", async () => {
  const { assistant, project, requests } = await setup([{ text: "hi" }]);
  const before = Date.now();
  await ask(assistant, project);
  assert.ok(requests[0].deadlineAt! > before && requests[0].deadlineAt! <= Date.now() + 120_000);
});

// ----- draw_mockup --------------------------------------------------------------------------

const DRAWN_HTML = "<!doctype html><html><body><h1>Home</h1></body></html>";

/** The harness's seats, with Product Design played by `provider`, or unavailable for `reason`. */
function drawingAgents(harness: Harness, seat: { provider: AgentProvider } | { reason: string }): Pick<AgentRuntime, "resolve"> {
  return {
    resolve(project, role) {
      const real = harness.agents.resolve(project, role);
      if (role !== "product_design") return real;
      if ("reason" in seat) return { ok: false, reason: seat.reason };
      assert.ok(real.ok, "the harness seats Product Design");
      return { ...real, provider: seat.provider };
    },
  };
}

/** A Product Design agent that records what it is asked and reports one model call. */
function recordingDesigner() {
  const inputs: MockupInput[] = [];
  const provider: AgentProvider = {
    async drawMockup(context, input) {
      inputs.push(input);
      context.onUsage?.({ provider: "anthropic", model: MODEL.model, inputTokens: 5000, outputTokens: 4000 });
      return { title: "Home v1", html: DRAWN_HTML, width: 390, height: 844 };
    },
  };
  return { provider, inputs };
}

test("draw_mockup has the Product Design seat draw the named screen from the conversation and returns its HTML", async () => {
  const { harness, project } = await setup([]);
  const designer = recordingDesigner();
  const messages = [
    { role: "user" as const, content: "An app for notes." },
    { role: "assistant" as const, content: "Who is it for?" },
    { role: "user" as const, content: "Show me the home screen, simpler." },
  ];
  const result = await runAssistantTool(harness.service, OWNER, project.slug, "draw_mockup", { screen: "Home", changes: "simpler", previous_version: "Home v1" }, undefined, {
    agents: drawingAgents(harness, designer),
    messages,
  });

  assert.deepEqual(result, { status: "drawn", screen: "Home", title: "Home v1", html: DRAWN_HTML, width: 390, height: 844 } satisfies DrawMockupToolResult);
  assert.equal(designer.inputs.length, 1);
  const [input] = designer.inputs;
  assert.match(input.brief, /Screen: Home/);
  assert.match(input.brief, /simpler/);
  assert.match(input.brief, /Home v1/);
  assert.equal(input.answer, "Show me the home screen, simpler.");
  assert.deepEqual(input.messages.map((message) => message.author), ["human", "explorer", "human"]);
});

test("draw_mockup returns 'unavailable', without throwing, when Product Design has no agent that can draw", async () => {
  const { harness, project } = await setup([]);
  const cases: Array<[string, AssistantDrawingContext | undefined, RegExp]> = [
    ["seat unavailable", { agents: drawingAgents(harness, { reason: "No agent is seated for Product Design" }) }, /No agent is seated for Product Design/],
    ["agent without drawMockup", { agents: drawingAgents(harness, { provider: {} }) }, /does not draw mockups/],
    ["no seats reachable", undefined, /no agent is reachable/],
  ];
  for (const [label, drawing, reason] of cases) {
    const result = (await runAssistantTool(harness.service, OWNER, project.slug, "draw_mockup", { screen: "Home" }, undefined, drawing)) as DrawMockupToolResult;
    assert.equal(result.status, "unavailable", label);
    assert.ok(result.status === "unavailable" && reason.test(result.reason), `${label}: ${JSON.stringify(result)}`);
    assert.ok(!("html" in result), label);
  }
});

test("draw_mockup rejects an empty drawing, and another owner's project with NotFoundError", async () => {
  const { harness, project } = await setup([]);
  const blank: AgentProvider = { drawMockup: async () => ({ title: "Home", html: "  ", width: 390, height: 844 }) };
  await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, "draw_mockup", { screen: "Home" }, undefined, { agents: drawingAgents(harness, { provider: blank }) }), /came back empty/);
  const designer = recordingDesigner();
  await assert.rejects(runAssistantTool(harness.service, OTHER, project.slug, "draw_mockup", { screen: "Home" }, undefined, { agents: drawingAgents(harness, designer) }), NotFoundError);
  assert.equal(designer.inputs.length, 0);
});

test("draw_mockup is offered in Veqi's tool loop with the read and proposal tools, and its drawing counts in the answer's run", async () => {
  const scripted = scriptedGateway([{ calls: [{ name: "draw_mockup", arguments: { screen: "Home" } }], usage: { inputTokens: 1000, outputTokens: 100 } }, { text: "Here is the home screen.", usage: { inputTokens: 2000, outputTokens: 200 } }]);
  const harness = createHarness({ models: [MODEL], providers: { anthropic: {} } });
  const project = await harness.createProject();
  await seatAssistant(harness, "claude");
  const designer = recordingDesigner();
  const assistant = veqiChat({ service: harness.service, store: harness.store, agents: drawingAgents(harness, designer), gateway: scripted.gateway });

  const events = await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "Show me the home screen", surface: "kairen-web" }));
  assert.equal(events.at(-1)?.type, "done");
  assert.ok(ASSISTANT_TOOL_NAMES.includes("draw_mockup"));
  const offered = scripted.requests[0].tools?.map((tool) => tool.name) ?? [];
  for (const name of ["draw_mockup", "list_missions", "prepare_mission"]) assert.ok(offered.includes(name), name);
  assert.match(TOOL_RULES, /draw_mockup/);

  assert.equal(designer.inputs.length, 1);
  assert.equal(designer.inputs[0].answer, "Show me the home screen");
  // The model reads what was drawn, not the HTML.
  const result = scripted.requests[1].messages.find((message) => message.role === "tool");
  const content = result && "content" in result ? result.content : "";
  assert.match(content, /"status":"drawn"/);
  assert.match(content, /Home v1/);
  assert.ok(!content.includes("<h1>"), content);

  const runs = (await harness.store.listRuns(project.id)).filter((run) => run.role === "assistant");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].usage?.calls, 3);
  assert.equal(runs[0].usage?.inputTokens, 8000);
});

test("draw_mockup keeps each drawing of a screen in the conversation as its next version: a second call makes v2 linked to v1, and v1 stays readable", async () => {
  const scripted = scriptedGateway([
    { calls: [{ name: "draw_mockup", arguments: { screen: "Accueil" } }] },
    { text: "Voici l'accueil." },
    { calls: [{ name: "draw_mockup", arguments: { screen: "Accueil", changes: "plus sobre", previous_version: "Accueil v1" } }] },
    { text: "Voici la v2." },
  ]);
  const harness = createHarness({ models: [MODEL], providers: { anthropic: {} } });
  const project = await harness.createProject();
  await seatAssistant(harness, "claude");
  let drawings = 0;
  const designer: AgentProvider = { drawMockup: async () => ({ title: "Accueil", html: `<main>drawing ${(drawings += 1)}</main>`, width: 390, height: 844 }) };
  const assistant = veqiChat({ service: harness.service, store: harness.store, agents: drawingAgents(harness, { provider: designer }), gateway: scripted.gateway });

  // Drawings are kept in the project's thread.
  const conversationId = projectThreadId(project.slug);
  for (const content of ["Montre-moi l'écran d'accueil", "Plus sobre"]) {
    const events = await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: content, surface: "kairen-web" }));
    assert.equal(events.at(-1)?.type, "done");
  }

  const [screen, ...others] = await harness.store.listMockupScreens(OWNER, conversationId);
  assert.equal(others.length, 0);
  assert.deepEqual(screen.versions.map((version) => [version.screen, version.version, version.html]), [["Accueil", 1, "<main>drawing 1</main>"], ["Accueil", 2, "<main>drawing 2</main>"]]);
  assert.equal(screen.versions[1].parentVersionId, screen.versions[0].id);
  assert.equal(screen.versions[1].projectId, project.id);
  assert.equal((await harness.store.getMockupVersion(OWNER, screen.versions[0].id))?.html, "<main>drawing 1</main>");
  // The model reads the version it drew, so it can name it to the owner.
  const second = scripted.requests[3].messages.filter((message) => message.role === "tool").at(-1);
  assert.match(second && "content" in second ? second.content : "", /Accueil v2/);
});

test("a turn that draws streams its text and 'drawing' before the delayed drawMockup returns, then 'drawn' with the kept version", async () => {
  const scripted = scriptedGateway([{ text: "Je dessine l'accueil.", calls: [{ name: "draw_mockup", arguments: { screen: "Accueil" } }] }, { text: "Voici l'accueil." }]);
  const harness = createHarness({ models: [MODEL], providers: { anthropic: {} } });
  const project = await harness.createProject();
  await seatAssistant(harness, "claude");
  let finish: () => void = () => {};
  const ready = new Promise<void>((resolve) => (finish = resolve));
  let drawingStarted = false;
  const designer: AgentProvider = {
    async drawMockup() {
      drawingStarted = true;
      await ready;
      return { title: "Accueil", html: "<main>accueil</main>", width: 390, height: 844 };
    },
  };
  const assistant = veqiChat({ service: harness.service, store: harness.store, agents: drawingAgents(harness, { provider: designer }), gateway: scripted.gateway });
  const events = assistant.ask({ ownerId: OWNER, slug: project.slug, message: "Montre-moi l'écran d'accueil", surface: "kairen-web" });

  assert.deepEqual((await events.next()).value, { type: "text", text: "Je dessine l'accueil." });
  assert.deepEqual((await events.next()).value, { type: "drawing", screen: "Accueil" });
  const next = events.next();
  // The drawing is under way and nothing more comes until it is ready.
  const pending = await Promise.race([next.then(() => "event"), new Promise((resolve) => setTimeout(() => resolve("waiting"), 20))]);
  assert.equal(pending, "waiting");
  assert.equal(drawingStarted, true);
  finish();
  const drawn = (await next).value as AssistantEvent;
  assert.equal(drawn.type, "drawn");
  assert.ok(drawn.type === "drawn" && drawn.mockup);
  assert.deepEqual({ ...drawn.mockup, id: "x" }, { id: "x", screen: "Accueil", title: "Accueil", width: 390, height: 844, version: 1 });
  assert.ok(!("html" in drawn.mockup), "the HTML is served on its own URL, not streamed");
  assert.equal((await harness.store.getMockupVersion(OWNER, drawn.mockup.id))?.html, "<main>accueil</main>");
  const rest: AssistantEvent[] = [];
  for await (const event of { [Symbol.asyncIterator]: () => events }) rest.push(event);
  assert.deepEqual(rest.map((event) => event.type), ["text", "done"]);
});

test("a drawing that cannot be drawn ends the indicator with no mockup", async () => {
  const scripted = scriptedGateway([{ calls: [{ name: "draw_mockup", arguments: { screen: "Accueil" } }] }, { text: "Pas de dessin." }]);
  const harness = createHarness({ models: [MODEL], providers: { anthropic: {} } });
  const project = await harness.createProject();
  await seatAssistant(harness, "claude");
  const assistant = veqiChat({ service: harness.service, store: harness.store, agents: drawingAgents(harness, { reason: "No agent is seated for Product Design" }), gateway: scripted.gateway });
  const events = await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "Montre l'accueil", surface: "kairen-web" }));
  assert.deepEqual(events.map((event) => event.type), ["drawing", "drawn", "text", "done"]);
  assert.deepEqual(events[1], { type: "drawn", screen: "Accueil" });
});

test("draw_mockup keeps nothing when the question names no conversation", async () => {
  const { harness, project } = await setup([]);
  const result = await runAssistantTool(harness.service, OWNER, project.slug, "draw_mockup", { screen: "Home" }, undefined, { agents: drawingAgents(harness, recordingDesigner()) });
  assert.equal((result as DrawMockupToolResult & { versionId?: string }).versionId, undefined);
});

// ----- usage --------------------------------------------------------------------------------

test("usage of every turn is summed into one assistant run, visible in the role's aggregated usage", async () => {
  const { assistant, project, harness } = await setup([
    { calls: [{ name: "list_missions" }], usage: { inputTokens: 1000, outputTokens: 100 } },
    { calls: [{ name: "get_costs" }], usage: { inputTokens: 2000, outputTokens: 200 } },
    { text: "Fine.", usage: { inputTokens: 3000, outputTokens: 300 } },
  ]);
  const events = await ask(assistant, project);
  assert.equal(events.at(-1)?.type, "done");

  const runs = (await harness.store.listRuns(project.id)).filter((run) => run.role === "assistant");
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "succeeded");
  assert.equal(runs[0].agentId, "claude");
  assert.equal(runs[0].usage?.calls, 3);
  assert.equal(runs[0].usage?.inputTokens, 6000);
  assert.equal(runs[0].usage?.outputTokens, 600);

  const usage = projectUsage(await harness.store.listMissions(project.id), await harness.store.listRunUsage(project.id));
  assert.equal(usage.byRole.find((entry) => entry.role === "assistant")?.usage.inputTokens, 6000);
});

test("a stream that fails stores a failed run with the usage so far and yields a failure", async () => {
  const { assistant, project, harness, gateway } = await setup([]);
  const failing = veqiChat({
    service: harness.service,
    store: harness.store,
    agents: harness.agents,
    gateway: { registry: gateway.registry, registryFor: () => gateway.registry, stream: () => (async function* (): AsyncGenerator<StreamEvent> { throw new Error("provider down"); })() },
  });
  const events = await ask(failing, project);
  assert.equal(events.at(-1)?.type, "failure");
  assert.match((events.at(-1) as { message: string }).message, /provider down/);
  const run = (await harness.store.listRuns(project.id)).find((candidate) => candidate.role === "assistant");
  assert.equal(run?.status, "failed");
  void assistant;
});

// ----- the seat -----------------------------------------------------------------------------

test("an unseated assistant fails explicitly: no run, no model call", async () => {
  const { assistant, project, requests, harness } = await setup([{ text: "should not be said" }], { seat: null });
  const events = await ask(assistant, project);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "failure");
  assert.match((events[0] as { message: string }).message, /Veqi has no seat on the team/);
  assert.equal(requests.length, 0);
  assert.equal((await harness.store.listRuns(project.id)).some((run) => run.role === "assistant"), false);
});

test("an assistant on an unavailable agent fails explicitly with its reason, and nothing else answers", async () => {
  const { assistant, project, requests } = await setup([{ text: "should not be said" }], { seat: "openai" });
  const events = await ask(assistant, project);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "failure");
  assert.match((events[0] as { message: string }).message, /cannot answer/);
  assert.equal(requests.length, 0);
});

// ----- releases and repository ---------------------------------------------------------------

test("list_releases returns past releases newest first, and one release's notes by version", async () => {
  const { harness, project } = await setup([]);
  const base = { projectId: project.id, missionIds: [], revision: 0 };
  await harness.store.createRelease({ ...base, id: "r1", version: "0.1.0", status: "released", notes: "First notes", createdAt: "2026-01-01T00:00:00.000Z", releasedAt: "2026-01-02T00:00:00.000Z" });
  await harness.store.createRelease({ ...base, id: "r2", version: "0.2.0", status: "released", notes: "Second notes", createdAt: "2026-02-01T00:00:00.000Z", releasedAt: "2026-02-02T00:00:00.000Z" });
  const all = (await runAssistantTool(harness.service, OWNER, project.slug, "list_releases", {})) as { releases: Array<{ version: string; status: string }> };
  assert.deepEqual(all.releases.filter((release) => release.status === "released").map((release) => release.version), ["0.2.0", "0.1.0"]);
  const one = (await runAssistantTool(harness.service, OWNER, project.slug, "list_releases", { version: "v0.1.0" })) as { releases: Array<{ notes: string }> };
  assert.deepEqual(one.releases.map((release) => release.notes), ["First notes"]);
  await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, "list_releases", { version: "9.9.9" }), NotFoundError);
});

// ----- propose_approve_release ---------------------------------------------------------------

/** Runs `body` with the `ren-write-access` flag set to `value` in the environment. */
async function withWriteAccess(value: "true" | "false", body: () => Promise<void>) {
  const previous = process.env.FEATURE_FLAG_REN_WRITE_ACCESS;
  process.env.FEATURE_FLAG_REN_WRITE_ACCESS = value;
  try {
    await body();
  } finally {
    if (previous === undefined) delete process.env.FEATURE_FLAG_REN_WRITE_ACCESS;
    else process.env.FEATURE_FLAG_REN_WRITE_ACCESS = previous;
  }
}

/** Puts the project's open release (v0.3.0) in `status`: a new project already has a planned one, which is replaced. */
async function createOpenRelease(harness: Harness, project: Project, status: "planned" | "ready") {
  for (const open of (await harness.store.listReleases(project.id)).filter((release) => release.status !== "released")) {
    await harness.store.updateRelease({ ...open, status: "released", releasedAt: "2026-01-01T00:00:00.000Z" });
  }
  await harness.store.createRelease({ projectId: project.id, missionIds: [], revision: 0, id: `rel-${project.id}`, version: "0.3.0", status, notes: "", createdAt: "2026-03-01T00:00:00.000Z" });
}

test("propose_approve_release on a project with a release awaiting approval yields a card naming the release and its version, and approves nothing", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    await createOpenRelease(harness, project, "ready");
    const scripted = scriptedGateway([{ calls: [{ name: PROPOSE_APPROVE_RELEASE_TOOL, arguments: { project: project.slug } }] }, { text: "Here is the card." }]);
    const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway });
    const events = await ask(assistant, project);
    assert.ok(scripted.requests[0].tools?.some((offered) => offered.name === PROPOSE_APPROVE_RELEASE_TOOL));
    const proposals = events.filter((event) => event.type === "proposal").map((event) => (event as { proposal: AssistantProposal }).proposal);
    assert.equal(proposals.length, 1, JSON.stringify(scripted.requests[1]?.messages.at(-1)));
    const [proposal] = proposals;
    assert.ok(proposal.kind === "write");
    assert.equal(proposal.card.action, "approve_release");
    assert.equal(proposal.card.releaseId, `rel-${project.id}`);
    assert.equal(proposal.card.projectSlug, project.slug);
    assert.ok(proposal.card.title.includes("0.3.0") && proposal.card.confirmLabel.includes("0.3.0"));
    assert.equal((await harness.store.listReleases(project.id)).find((release) => release.id === `rel-${project.id}`)?.status, "ready");
  });
});

test("propose_approve_release with no release awaiting approval is a tool error and shows no card", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    await createOpenRelease(harness, project, "planned");
    await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, PROPOSE_APPROVE_RELEASE_TOOL, { project: project.slug }), WriteProposalInputError);
    const scripted = scriptedGateway([{ calls: [{ name: PROPOSE_APPROVE_RELEASE_TOOL, arguments: { project: project.slug } }] }, { text: "Nothing to approve." }]);
    const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway });
    const events = await ask(assistant, project);
    assert.equal(events.some((event) => event.type === "proposal"), false);
    const result = scripted.requests[1].messages.at(-1);
    assert.ok(result?.role === "tool" && result.isError === true && /WriteProposalInputError/.test(result.content));
  });
});

test("propose_approve_release naming another project, or run on another owner's, is a tool error and shows no card", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    await createOpenRelease(harness, project, "ready");
    const second = await harness.createProject({ name: "Second" });
    await createOpenRelease(harness, second, "ready");
    const theirs = await otherOwnerProject(harness);
    await createOpenRelease(harness, theirs, "ready");
    for (const named of [second.slug, theirs.slug, "nope"]) {
      await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, PROPOSE_APPROVE_RELEASE_TOOL, { project: named }), WriteProposalTargetError, named);
    }
    await assert.rejects(runAssistantTool(harness.service, OWNER, theirs.slug, PROPOSE_APPROVE_RELEASE_TOOL, { project: theirs.slug }), NotFoundError);
  });
});

test("propose_approve_release is neither offered nor run while the ren-write-access flag is off", async () => {
  await withWriteAccess("false", async () => {
    const { harness, project } = await setup([]);
    await createOpenRelease(harness, project, "ready");
    const scripted = scriptedGateway([{ text: "Hi." }]);
    const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway });
    await ask(assistant, project);
    assert.ok(!scripted.requests[0].tools?.some((offered) => offered.name === PROPOSE_APPROVE_RELEASE_TOOL));
    await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, PROPOSE_APPROVE_RELEASE_TOOL, { project: project.slug }), /Unknown tool/);
  });
});

// ----- execute tools -------------------------------------------------------------------------

/** What the model read back from the tool call of `request`'s turn. */
function toolResultOf(request: StreamRequest | undefined): ExecuteToolResult {
  const message = request?.messages.at(-1);
  assert.ok(message?.role === "tool", JSON.stringify(message));
  return JSON.parse(message.content) as ExecuteToolResult;
}

test("'create a mission: …' runs execute_create_mission: the mission exists when the reply ends, with no card, and the model reads its number", async () => {
  await withWriteAccess("true", async () => {
    const { harness } = await setup([]);
    // A project of its own: setup's mission is stored directly, past the numbering the service uses.
    const project = await harness.createProject({ name: "Fresh" });
    await seatAssistant(harness, "claude");
    const before = (await harness.store.listMissions(project.id)).length;
    const scripted = scriptedGateway([
      { calls: [{ name: EXECUTE_CREATE_MISSION_TOOL, arguments: { project: project.slug, title: "PDF export", request: "Export notes to PDF" } }] },
      { text: "Mission #2 created." },
    ]);
    const later: Array<() => Promise<void>> = [];
    const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway, later: (task) => later.push(task) });
    const events = await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "create a mission: export notes to PDF", surface: "kairen-web" }));

    assert.ok(scripted.requests[0]?.tools?.some((offered) => offered.name === EXECUTE_CREATE_MISSION_TOOL), JSON.stringify(events));
    assert.equal(events.some((event) => event.type === "proposal"), false);
    assert.ok(events.some((event) => event.type === "done"));
    const missions = await harness.store.listMissions(project.id);
    assert.equal(missions.length, before + 1);
    const created = missions.find((mission) => mission.request === "PDF export\n\nExport notes to PDF");
    assert.ok(created, "the mission is stored with the composer's request text");
    const result = toolResultOf(scripted.requests[1]);
    assert.equal(result.status, "done");
    assert.ok(result.status === "done" && result.number === created.number && result.message.includes(`#${created.number}`));
    // The mission's advance runs after the call, as the UI's action schedules it.
    assert.equal(later.length, 1);
  });
});

test("'open an exploration: …' runs execute_create_exploration: the exploration exists when the reply ends, with no card", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const scripted = scriptedGateway([{ calls: [{ name: EXECUTE_CREATE_EXPLORATION_TOOL, arguments: { project: project.slug, question: "Could we export to PDF?" } }] }, { text: "Exploration #1 opened." }]);
    const later: Array<() => Promise<void>> = [];
    const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway, later: (task) => later.push(task) });
    const events = await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "open an exploration: could we export to PDF?", surface: "kairen-web" }));

    assert.equal(events.some((event) => event.type === "proposal"), false);
    const explorations = await harness.store.listExplorations(project.id);
    assert.equal(explorations.length, 1);
    assert.equal(explorations[0].messages[0]?.content, "Could we export to PDF?");
    const result = toolResultOf(scripted.requests[1]);
    assert.ok(result.status === "done" && result.number === explorations[0].number);
    // The Explorer's answer runs after the call, as the UI's action schedules it.
    assert.equal(later.length, 1);
  });
});

test("an execute tool called on an already-handled target returns 'already_handled' and changes nothing", async () => {
  await withWriteAccess("true", async () => {
    const { harness } = await setup([]);
    const project = await harness.createProject({ name: "Fresh" });
    const later = () => undefined;
    const mission = { project: project.slug, title: "PDF export", request: "Export notes to PDF" };
    const first = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_CREATE_MISSION_TOOL, mission, undefined, undefined, later)) as ExecuteToolResult;
    assert.equal(first.status, "done");
    const missions = await harness.store.listMissions(project.id);
    const again = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_CREATE_MISSION_TOOL, mission, undefined, undefined, later)) as ExecuteToolResult;
    assert.equal(again.status, "already_handled");
    assert.ok(again.status === "already_handled" && first.status === "done" && again.number === first.number);
    assert.deepEqual(await harness.store.listMissions(project.id), missions);

    const exploration = { project: project.slug, question: "Could we export to PDF?" };
    assert.equal(((await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_CREATE_EXPLORATION_TOOL, exploration, undefined, undefined, later)) as ExecuteToolResult).status, "done");
    const explorations = await harness.store.listExplorations(project.id);
    const reopened = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_CREATE_EXPLORATION_TOOL, exploration, undefined, undefined, later)) as ExecuteToolResult;
    assert.equal(reopened.status, "already_handled");
    assert.deepEqual(await harness.store.listExplorations(project.id), explorations);
  });
});

test("a failing service call makes an execute tool return an error result, never a success", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const before = await harness.store.listMissions(project.id);
    const failing = Object.assign(Object.create(harness.service) as typeof harness.service, {
      async submitRequest(): Promise<never> {
        throw new Error("the store is down");
      },
      async startExploration(): Promise<never> {
        throw new Error("the store is down");
      },
    });
    const mission = (await runAssistantTool(failing, OWNER, project.slug, EXECUTE_CREATE_MISSION_TOOL, { project: project.slug, title: "PDF export", request: "Export notes to PDF" })) as ExecuteToolResult;
    assert.equal(mission.status, "error");
    assert.match(mission.message, /the store is down/);
    const exploration = (await runAssistantTool(failing, OWNER, project.slug, EXECUTE_CREATE_EXPLORATION_TOOL, { project: project.slug, question: "PDF?" })) as ExecuteToolResult;
    assert.equal(exploration.status, "error");
    assert.deepEqual(await harness.store.listMissions(project.id), before);
    assert.equal((await harness.store.listExplorations(project.id)).length, 0);

    // The service's own checks fail the same way: a paused project creates nothing.
    await harness.store.updateProject({ ...project, status: "paused" });
    const paused = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_CREATE_MISSION_TOOL, { project: project.slug, title: "PDF export", request: "Export notes to PDF" })) as ExecuteToolResult;
    assert.equal(paused.status, "error");
    assert.match(paused.message, /ValidationError/);
    assert.deepEqual(await harness.store.listMissions(project.id), before);
  });
});

test("an execute tool naming another project, run on another owner's project or with missing arguments is an error result and creates nothing", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const second = await harness.createProject({ name: "Second" });
    const theirs = await otherOwnerProject(harness);
    const run = (slug: string, args: Record<string, unknown>) => runAssistantTool(harness.service, OWNER, slug, EXECUTE_CREATE_MISSION_TOOL, args) as Promise<ExecuteToolResult>;
    assert.match((await run(project.slug, { project: second.slug, title: "T", request: "R" })).message, /WriteProposalTargetError/);
    assert.match((await run(theirs.slug, { project: theirs.slug, title: "T", request: "R" })).message, /NotFoundError/);
    assert.match((await run(project.slug, { project: project.slug, title: "T" })).message, /WriteProposalInputError/);
    for (const target of [project, second, theirs]) assert.equal((await harness.store.listMissions(target.id)).filter((mission) => mission.title === "T").length, 0);
  });
});

test("execute_create_mission from a project's conversation needs no project argument: it creates the mission on that project", async () => {
  await withWriteAccess("true", async () => {
    const { harness } = await setup([]);
    const project = await harness.createProject({ name: "Fresh" });
    const later = () => undefined;
    const run = (args: Record<string, unknown>) => runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_CREATE_MISSION_TOOL, args, undefined, undefined, later) as Promise<ExecuteToolResult>;
    assert.equal((await run({ title: "PDF export", request: "Export notes to PDF" })).status, "done");
    assert.equal((await run({ project: "  ", title: "CSV export", request: "Export notes to CSV" })).status, "done");
    assert.equal((await harness.store.listMissions(project.id)).length, 2);
  });
});

test("the execute tools are neither offered nor run while the ren-write-access flag is off, and never in a launched idea session", async () => {
  for (const name of EXECUTE_TOOLS) assert.ok(!LAUNCHED_SESSION_TOOL_NAMES.includes(name), name);
  await withWriteAccess("false", async () => {
    const { harness, project } = await setup([]);
    const scripted = scriptedGateway([{ text: "Hi." }]);
    const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway });
    await ask(assistant, project);
    for (const name of EXECUTE_TOOLS) {
      assert.ok(!scripted.requests[0].tools?.some((offered) => offered.name === name), name);
      await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, name, { project: project.slug, title: "T", request: "R", question: "Q" }), /Unknown tool/);
    }
  });
});

test("the system prompt holds the rewritten WRITE_TOOL_RULE and ATTENTION_TOOL_RULE: execute tools on an explicit ask only, propose_* for Veqi's own suggestions", () => {
  const prompt = assistantRules();
  assert.ok(prompt.includes(WRITE_TOOL_RULE));
  assert.ok(prompt.includes(ATTENTION_TOOL_RULE));
  assert.match(WRITE_TOOL_RULE, /call one only when the owner explicitly asks for that action/);
  assert.match(WRITE_TOOL_RULE, /never on your own initiative/);
  assert.match(WRITE_TOOL_RULE, /Propose tools \(propose_\*\) show a card the owner clicks: use them for an action you suggest on your own initiative/);
  assert.ok(WRITE_TOOL_RULE.includes(`'${EXECUTE_CREATE_MISSION_TOOL}'`) && WRITE_TOOL_RULE.includes(`'${EXECUTE_CREATE_EXPLORATION_TOOL}'`));
  assert.match(WRITE_TOOL_RULE, /never say an action was done unless its tool returned 'done'/);
  assert.match(ATTENTION_TOOL_RULE, /only when the owner explicitly asks you to/);
  assert.match(ATTENTION_TOOL_RULE, /on your own initiative.*'show_attention_item'/);
});

// ----- execute tools on mission decisions, budget and merges ---------------------------------

/** Mission `number` of `project`, blocked on the open decision `decision` it saves. */
async function blockedOn(harness: Harness, project: Project, number: number, decision: Partial<Decision> & Pick<Decision, "id" | "kind" | "options">): Promise<Mission> {
  const mission = makeMission(number, {
    id: `mission-${number}`,
    projectId: project.id,
    title: `Mission ${number}`,
    status: "blocked",
    blocker: { kind: "decision", message: "Waiting for you", since: "2026-01-01T10:00:00.000Z", resumeStatus: "in_progress", decisionId: decision.id },
  });
  await harness.store.createMission(mission);
  await harness.store.saveDecision(openDecision(project.id, decision.id, { missionId: mission.id, ...decision }));
  return mission;
}

async function attentionKeys(harness: Harness, project: Project): Promise<string[]> {
  const listed = (await runAssistantTool(harness.service, OWNER, project.slug, "list_attention", {})) as { items: Array<{ key: string }> };
  return listed.items.map((item) => item.key);
}

/** What the UI's answer leaves in the store, timestamps aside. */
async function answeredState(harness: Harness, decisionId: string, missionId: string) {
  const decision = (await harness.store.getDecision(decisionId))!;
  const mission = (await harness.store.getMission(missionId))!;
  return {
    decision: { status: decision.status, answer: decision.answer },
    mission: { status: mission.status, blocker: mission.blocker, costAllowanceUsd: mission.costAllowanceUsd, correctionAllowance: mission.correctionAllowance, corrections: mission.corrections, feedback: mission.feedback, spec: mission.spec },
  };
}

const EXECUTE_CASES: Array<{
  kind: Decision["kind"];
  options: Decision["options"];
  allowFreeText?: boolean;
  tool: string;
  args: Record<string, unknown>;
  /** What the UI's button calls with the same answer. */
  ui: (harness: Harness, decision: Decision, mission: Mission) => Promise<unknown>;
}> = [
  {
    kind: "correction_limit",
    options: [{ id: "more", label: "Allow another round" }, { id: "cancel", label: "Cancel the mission" }],
    tool: EXECUTE_ANSWER_DECISION_TOOL,
    args: { option: "more", text: "" },
    ui: (harness, decision) => harness.service.answerDecision(OWNER, decision.id, { optionId: "more" }),
  },
  {
    kind: "cost_limit",
    options: [{ id: "more", label: "Allow another $10.00" }, { id: "cancel", label: "Cancel the mission" }],
    tool: EXECUTE_ANSWER_DECISION_TOOL,
    args: { option: "more", text: "" },
    ui: (harness, decision) => harness.service.answerDecision(OWNER, decision.id, { optionId: "more" }),
  },
  {
    kind: "agent_failure",
    options: [{ id: "retry", label: "Retry" }, { id: "cancel", label: "Cancel the mission" }],
    tool: EXECUTE_PROVIDE_INSTRUCTION_TOOL,
    args: { instruction: "Use the staging database." },
    // The mission page's "Provide instruction" panel.
    ui: (harness, decision, mission) => harness.service.provideInstruction(OWNER, mission.id, { decisionId: decision.id, text: "Use the staging database." }),
  },
  {
    kind: "pull_request_closed",
    options: [{ id: "retry", label: "Ask the developer again" }, { id: "cancel", label: "Cancel the mission" }],
    tool: EXECUTE_ANSWER_DECISION_TOOL,
    args: { option: "retry", text: "" },
    ui: (harness, decision) => harness.service.answerDecision(OWNER, decision.id, { optionId: "retry" }),
  },
  {
    kind: "clarification",
    options: [],
    allowFreeText: true,
    tool: EXECUTE_PROVIDE_INSTRUCTION_TOOL,
    args: { instruction: "Use the blue theme." },
    ui: (harness, decision) => harness.service.answerDecision(OWNER, decision.id, { text: "Use the blue theme." }),
  },
];

for (const executeCase of EXECUTE_CASES) {
  test(`${executeCase.tool} on an open ${executeCase.kind} item leaves the store as the UI's button does, and the item leaves list_attention`, async () => {
    await withWriteAccess("true", async () => {
      const { harness, project } = await setup([]);
      await harness.store.updateProject({ ...project, settings: { ...project.settings, missionCostLimitUsd: 10 } });
      const decision = (id: string) => ({ id, kind: executeCase.kind, options: executeCase.options, allowFreeText: executeCase.allowFreeText ?? false });
      const viaTool = await blockedOn(harness, project, 2, decision("tool-decision"));
      const viaUi = await blockedOn(harness, project, 3, decision("ui-decision"));
      assert.ok((await attentionKeys(harness, project)).includes("decision:tool-decision"));

      const later: Array<() => Promise<void>> = [];
      const result = (await runAssistantTool(harness.service, OWNER, project.slug, executeCase.tool, { project: project.slug, decision: "decision:tool-decision", ...executeCase.args }, undefined, undefined, (task) => later.push(task))) as ExecuteToolResult;
      assert.equal(result.status, "done", JSON.stringify(result));
      assert.ok(result.status === "done" && result.number === 2);
      // The mission's advance runs after the call, as the UI's action schedules it.
      assert.equal(later.length, 1);

      await executeCase.ui(harness, (await harness.store.getDecision("ui-decision"))!, viaUi);
      const tool = await answeredState(harness, "tool-decision", viaTool.id);
      assert.equal(tool.decision.status, "resolved");
      assert.notEqual(tool.mission.status, "blocked");
      assert.deepEqual(tool, await answeredState(harness, "ui-decision", viaUi.id));
      const keys = await attentionKeys(harness, project);
      assert.ok(!keys.includes("decision:tool-decision") && !keys.includes(`blocked:${viaTool.id}`), JSON.stringify(keys));
    });
  });
}

test("'give mission #N 5 more dollars' runs execute_raise_cost_limit: the stored ceiling grows by $5 and the mission resumes", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    await harness.store.updateProject({ ...project, settings: { ...project.settings, missionCostLimitUsd: 10 } });
    const mission = await blockedOn(harness, project, 2, { id: "ceiling", kind: "cost_limit", options: [{ id: "more", label: "Allow another $10.00" }, { id: "cancel", label: "Cancel the mission" }] });
    await harness.store.updateMission({ ...mission, costAllowanceUsd: 3 });
    const before = (await harness.store.getMission(mission.id))!.costAllowanceUsd ?? 0;
    const scripted = scriptedGateway([{ calls: [{ name: EXECUTE_RAISE_COST_LIMIT_TOOL, arguments: { project: project.slug, mission: "#2", amount_usd: "$5" } }] }, { text: "Done." }]);
    const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway, later: () => undefined });
    await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "give mission #2 5 more dollars", surface: "kairen-web" }));

    const result = toolResultOf(scripted.requests[1]);
    assert.equal(result.status, "done", JSON.stringify(result));
    const stored = (await harness.store.getMission(mission.id))!;
    assert.equal(stored.costAllowanceUsd, before + 5);
    assert.equal(stored.status, "in_progress");
    assert.equal((await harness.store.getDecision("ceiling"))?.status, "resolved");
    assert.ok(!(await attentionKeys(harness, project)).includes("decision:ceiling"));
  });
});

test("the cost ceiling's amount is checked by the service: an amount past its bound is an error and grants nothing", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const mission = await blockedOn(harness, project, 2, { id: "ceiling", kind: "cost_limit", options: [{ id: "more", label: "Allow another" }, { id: "cancel", label: "Cancel" }] });
    for (const amount of [1_000_000, "five", -5]) {
      const result = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_RAISE_COST_LIMIT_TOOL, { project: project.slug, mission: 2, amount_usd: amount })) as ExecuteToolResult;
      assert.equal(result.status, "error", String(amount));
    }
    assert.equal((await harness.store.getMission(mission.id))?.costAllowanceUsd, undefined);
    assert.equal((await harness.store.getDecision("ceiling"))?.status, "open");
  });
});

/** A project whose automatic merges Kairen paused, with mission #2 next in the merge queue. */
async function pausedMerges(harness: Harness, project: Project) {
  await harness.store.updateProject({ ...project, settings: { ...project.settings, mergePolicy: "auto" }, autopilot: { suspended: { reason: "CI failed on main", since: "2026-01-01T10:00:00.000Z", decisionId: "paused" } } });
  await harness.store.saveDecision(openDecision(project.id, "paused", { kind: "autopilot_suspended", options: [{ id: "resume", label: "Resume automatic merges" }, { id: "keep", label: "Keep them paused" }] }));
  const mission = makeMission(2, {
    id: "mission-2",
    projectId: project.id,
    title: "Export notes",
    status: "ready_to_merge",
    branch: "kairen/export",
    pullRequest: { number: 12, url: "https://github.com/o/r/pull/12", branch: "kairen/export", title: "Export notes", headSha: "abc", validatedSha: "abc", state: "open", draft: false, mergeable: true, behind: false, checks: "passing", files: [], simulated: true },
  });
  await harness.store.createMission(mission);
  return mission;
}

test("'re-enable auto-merge on mission #N' runs execute_resume_auto_merge: the merge item leaves list_attention and the merge is re-queued", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const mission = await pausedMerges(harness, project);
    const keys = await attentionKeys(harness, project);
    assert.ok(keys.includes(`merge:${mission.id}`) && keys.includes("decision:paused"), JSON.stringify(keys));

    const later: Array<() => Promise<void>> = [];
    const scripted = scriptedGateway([{ calls: [{ name: EXECUTE_RESUME_AUTO_MERGE_TOOL, arguments: { project: project.slug, mission: 2 } }] }, { text: "Done." }]);
    const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway, later: (task) => later.push(task) });
    await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "re-enable auto-merge on mission #2", surface: "kairen-web" }));

    assert.equal(toolResultOf(scripted.requests[1]).status, "done");
    // As the decision's Resume button: answered, and Kairen merges on its own again.
    assert.equal((await harness.store.getDecision("paused"))?.status, "resolved");
    assert.equal((await harness.store.getProject(project.id))?.autopilot, undefined);
    const after = await attentionKeys(harness, project);
    assert.ok(!after.includes(`merge:${mission.id}`) && !after.includes("decision:paused"), JSON.stringify(after));
    // Re-queued: the next pass, scheduled as after the button, belongs to the merge queue again.
    assert.equal(later.length, 1);
    assert.equal((await harness.service.workspace(OWNER, project.slug)).mergePlan?.steps[0]?.missionId, mission.id);
  });
});

test("execute_merge merges the merge queue's head as its Merge button does, and the merge item leaves list_attention", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const mission = await pausedMerges(harness, project);
    const result = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_MERGE_TOOL, { project: project.slug, mission: 2 }, undefined, undefined, () => undefined)) as ExecuteToolResult;
    assert.equal(result.status, "done", JSON.stringify(result));
    assert.notEqual((await harness.store.getMission(mission.id))?.status, "ready_to_merge");
    assert.ok(!(await attentionKeys(harness, project)).includes(`merge:${mission.id}`));
    // Merged: a second call changes nothing.
    const stored = await harness.store.getMission(mission.id);
    const again = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_MERGE_TOOL, { project: project.slug, mission: 2 })) as ExecuteToolResult;
    assert.equal(again.status, "already_handled", JSON.stringify(again));
    assert.deepEqual(await harness.store.getMission(mission.id), stored);
  });
});

/** A project with an open documentation update that rewrites its brief from "Old brief" to "New brief". */
async function withKnowledgeUpdate(harness: Harness, project: Project): Promise<Project> {
  await harness.store.updateProject({ ...project, brief: "Old brief" });
  const current = (await harness.store.getProject(project.id))!;
  await harness.store.saveDecision(
    openDecision(project.id, "docs-update", {
      kind: "knowledge_update",
      missionId: undefined,
      options: [{ id: "apply", label: "Apply the update" }, { id: "dismiss", label: "Keep the brief" }],
      documentationUpdate: { summary: "Brief after v1", brief: { before: "Old brief", after: "New brief" }, projectRevision: current.revision },
    }),
  );
  return current;
}

test("execute_answer_knowledge_update approves as the desktop Apply button does: the brief is rewritten and the item leaves list_attention", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    await withKnowledgeUpdate(harness, project);
    assert.ok((await attentionKeys(harness, project)).includes("decision:docs-update"));
    const result = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_ANSWER_KNOWLEDGE_UPDATE_TOOL, { project: project.slug, decision: "decision:docs-update", approve: "approve" })) as ExecuteToolResult;
    assert.equal(result.status, "done", JSON.stringify(result));
    assert.equal((await harness.store.getProject(project.id))?.brief, "New brief");
    assert.equal((await harness.store.getDecision("docs-update"))?.answer?.optionId, "apply");
    assert.ok(!(await attentionKeys(harness, project)).includes("decision:docs-update"));

    const again = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_ANSWER_KNOWLEDGE_UPDATE_TOOL, { project: project.slug, decision: "docs-update", approve: "reject" })) as ExecuteToolResult;
    assert.equal(again.status, "already_handled", JSON.stringify(again));
    assert.equal((await harness.store.getProject(project.id))?.brief, "New brief");
    assert.equal((await harness.store.getDecision("docs-update"))?.answer?.optionId, "apply");
  });
});

test("execute_answer_knowledge_update rejects: the brief stays and the item leaves list_attention", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    await withKnowledgeUpdate(harness, project);
    const result = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_ANSWER_KNOWLEDGE_UPDATE_TOOL, { project: project.slug, decision: "docs-update", approve: "reject" })) as ExecuteToolResult;
    assert.equal(result.status, "done", JSON.stringify(result));
    assert.equal((await harness.store.getProject(project.id))?.brief, "Old brief");
    assert.equal((await harness.store.getDecision("docs-update"))?.status, "resolved");
    assert.ok(!(await attentionKeys(harness, project)).includes("decision:docs-update"));
  });
});

test("execute_answer_knowledge_update on a brief edited since the proposal is an error: nothing is applied and the item stays open", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const current = await withKnowledgeUpdate(harness, project);
    await harness.store.updateProject({ ...current, brief: "Edited by hand" });
    const result = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_ANSWER_KNOWLEDGE_UPDATE_TOOL, { project: project.slug, decision: "docs-update", approve: "approve" })) as ExecuteToolResult;
    assert.equal(result.status, "error", JSON.stringify(result));
    assert.equal((await harness.store.getProject(project.id))?.brief, "Edited by hand");
    assert.equal((await harness.store.getDecision("docs-update"))?.status, "open");
    assert.ok((await attentionKeys(harness, project)).includes("decision:docs-update"));
  });
});

/** A ready release (v0.3.0) holding one merged mission, with the open release_approval decision the orchestrator raises for it. */
async function readyReleaseWithApproval(harness: Harness, project: Project) {
  await createOpenRelease(harness, project, "ready");
  const releaseId = `rel-${project.id}`;
  await harness.store.createMission(makeMission(7, { id: "mission-7", projectId: project.id, title: "Shipped", status: "merged" }));
  await harness.store.updateRelease({ ...(await harness.store.getRelease(releaseId))!, missionIds: ["mission-7"] });
  await harness.store.saveDecision(openDecision(project.id, "release-approval", { kind: "release_approval", missionId: undefined, releaseId, options: [{ id: "approve", label: "Approve" }] }));
  return releaseId;
}

test("execute_approve_release approves the release as the Releases page button does, and the item leaves list_attention", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const releaseId = await readyReleaseWithApproval(harness, project);
    assert.ok((await attentionKeys(harness, project)).includes("decision:release-approval"));
    const later: Array<() => Promise<void>> = [];
    const scripted = scriptedGateway([{ calls: [{ name: EXECUTE_APPROVE_RELEASE_TOOL, arguments: { project: project.slug } }] }, { text: "Approved." }]);
    const assistant = veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway, later: (task) => later.push(task) });
    await collect(assistant.ask({ ownerId: OWNER, slug: project.slug, message: "approve the release", surface: "kairen-web" }));
    assert.equal(toolResultOf(scripted.requests[1]).status, "done", JSON.stringify(toolResultOf(scripted.requests[1])));
    assert.equal(later.length, 1);

    // The UI path (approveReleaseAction → service.approveRelease) on a twin project leaves the same state.
    const twin = await createHarness({ models: [MODEL], providers: { anthropic: {} } });
    const twinProject = await twin.createProject();
    const twinReleaseId = await readyReleaseWithApproval(twin, twinProject);
    await twin.service.approveRelease(OWNER, twinProject.slug, twinReleaseId);
    const state = async (h: Harness, id: string, decisionId: string) => {
      const release = (await h.store.getRelease(id))!;
      return { release: { status: release.status, version: release.version, missionIds: release.missionIds }, decision: (await h.store.getDecision(decisionId))?.status };
    };
    assert.deepEqual(await state(harness, releaseId, "release-approval"), await state(twin, twinReleaseId, "release-approval"));
    assert.equal((await harness.store.getRelease(releaseId))?.status, "released");
    assert.ok(!(await attentionKeys(harness, project)).includes("decision:release-approval"));
  });
});

test("execute_approve_release on an approved release returns 'already_handled' and changes nothing", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const releaseId = await readyReleaseWithApproval(harness, project);
    const first = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_APPROVE_RELEASE_TOOL, { project: project.slug }, undefined, undefined, () => undefined)) as ExecuteToolResult;
    assert.equal(first.status, "done", JSON.stringify(first));
    const releases = await harness.store.listReleases(project.id);
    const decision = await harness.store.getDecision("release-approval");
    const again = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_APPROVE_RELEASE_TOOL, { project: project.slug })) as ExecuteToolResult;
    assert.equal(again.status, "already_handled", JSON.stringify(again));
    assert.deepEqual(await harness.store.listReleases(project.id), releases);
    assert.deepEqual(await harness.store.getDecision("release-approval"), decision);
    assert.equal((await harness.store.getRelease(releaseId))?.status, "released");
  });
});

test("execute_answer_exploration posts the owner's message into an open exploration and schedules the Explorer's answer", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const { exploration } = await harness.service.startExploration(OWNER, project.slug, "Could we export to PDF?");
    await harness.store.updateExploration({ ...exploration, messages: [...exploration.messages, { ...exploration.messages[0], id: "explorer-1", author: "explorer", content: "Which format?" }] });
    const later: Array<() => Promise<void>> = [];
    const result = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_ANSWER_EXPLORATION_TOOL, { project: project.slug, exploration: exploration.number, message: "A4 PDF, please" }, undefined, undefined, (task) => later.push(task))) as ExecuteToolResult;
    assert.equal(result.status, "done", JSON.stringify(result));
    const stored = (await harness.store.listExplorations(project.id)).find((candidate) => candidate.number === exploration.number)!;
    assert.deepEqual(
      stored.messages.slice(-1).map((message) => [message.author, message.content]),
      [["human", "A4 PDF, please"]],
    );
    assert.equal(later.length, 1);
  });
});

test("execute_answer_exploration on an unknown or set-aside exploration is an error and posts nothing", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const { exploration } = await harness.service.startExploration(OWNER, project.slug, "Could we export to PDF?");
    const unknown = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_ANSWER_EXPLORATION_TOOL, { project: project.slug, exploration: 99, message: "Hello" }, undefined, undefined, () => undefined)) as ExecuteToolResult;
    assert.equal(unknown.status, "error");
    await harness.store.updateExploration({ ...exploration, status: "archived" });
    const before = await harness.store.listExplorations(project.id);
    const closed = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_ANSWER_EXPLORATION_TOOL, { project: project.slug, exploration: exploration.number, message: "Hello" }, undefined, undefined, () => undefined)) as ExecuteToolResult;
    assert.equal(closed.status, "error");
    assert.deepEqual(await harness.store.listExplorations(project.id), before);
  });
});

test("execute_answer_exploration cannot reach another project's exploration", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const other = await harness.createProject({ name: "Other" });
    const { exploration } = await harness.service.startExploration(OWNER, other.slug, "Elsewhere?");
    const result = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_ANSWER_EXPLORATION_TOOL, { project: project.slug, exploration: exploration.number, message: "Hello" }, undefined, undefined, () => undefined)) as ExecuteToolResult;
    assert.equal(result.status, "error");
    const stored = (await harness.store.listExplorations(other.id)).find((candidate) => candidate.number === exploration.number)!;
    assert.equal(stored.messages.length, exploration.messages.length);
  });
});

test("execute_relaunch_exploration_analysis relaunches with the latest analysis' settings, and refuses a closed or analysis-less exploration", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const { exploration } = await harness.service.startExploration(OWNER, project.slug, "Could we export to PDF?");
    const calls: Array<{ number: number; question: string; model?: string }> = [];
    const stub = Object.assign(Object.create(harness.service) as typeof harness.service, {
      async launchExplorationAnalysis(_owner: string, _slug: string, number: number, request: { question: string; model?: string }) {
        calls.push({ number, question: request.question, model: request.model });
        return { project, exploration };
      },
    });
    const none = (await runAssistantTool(stub, OWNER, project.slug, EXECUTE_RELAUNCH_EXPLORATION_ANALYSIS_TOOL, { project: project.slug, exploration: exploration.number })) as ExecuteToolResult;
    assert.equal(none.status, "error");
    assert.equal(calls.length, 0);

    const analysis = { id: "a1", question: "How does export work?", angles: ["PDF"], model: "claude-opus-5-5", maxTurns: 10, maxBudgetUsd: 5, status: "failed" as const, dispatchId: "d1", tokenHash: "h", requestedBy: OWNER, startedAt: new Date().toISOString() };
    await harness.store.updateExploration({ ...exploration, analysis });
    const done = (await runAssistantTool(stub, OWNER, project.slug, EXECUTE_RELAUNCH_EXPLORATION_ANALYSIS_TOOL, { project: project.slug, exploration: exploration.number })) as ExecuteToolResult;
    assert.equal(done.status, "done", JSON.stringify(done));
    assert.deepEqual(calls, [{ number: exploration.number, question: "How does export work?", model: "claude-opus-5-5" }]);

    const current = (await harness.store.listExplorations(project.id))[0];
    await harness.store.updateExploration({ ...current, status: "archived" });
    const closed = (await runAssistantTool(stub, OWNER, project.slug, EXECUTE_RELAUNCH_EXPLORATION_ANALYSIS_TOOL, { project: project.slug, exploration: exploration.number })) as ExecuteToolResult;
    assert.equal(closed.status, "error");
    const unknown = (await runAssistantTool(stub, OWNER, project.slug, EXECUTE_RELAUNCH_EXPLORATION_ANALYSIS_TOOL, { project: project.slug, exploration: 42 })) as ExecuteToolResult;
    assert.equal(unknown.status, "error");
    assert.equal(calls.length, 1);
  });
});

test("execute_approve_release with a failing approval service call is an error result and approves nothing", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const releaseId = await readyReleaseWithApproval(harness, project);
    const failing = Object.create(harness.service) as typeof harness.service;
    failing.approveRelease = async () => {
      throw new Error("GitHub is unreachable");
    };
    const result = (await runAssistantTool(failing, OWNER, project.slug, EXECUTE_APPROVE_RELEASE_TOOL, { project: project.slug })) as ExecuteToolResult;
    assert.equal(result.status, "error", JSON.stringify(result));
    assert.match((result as { message: string }).message, /GitHub is unreachable/);
    assert.equal((await harness.store.getRelease(releaseId))?.status, "ready");
    assert.ok((await attentionKeys(harness, project)).includes("decision:release-approval"));
  });
});

test("the decision, budget and merge execute tools return 'already_handled' on a handled item and change nothing", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    const handled = { status: "resolved" as const, resolvedAt: "2026-01-02T10:00:00.000Z", answer: { optionId: "cancel" } };
    for (const [number, kind] of [[2, "correction_limit"], [3, "cost_limit"], [4, "agent_failure"], [5, "pull_request_closed"], [6, "clarification"]] as const) {
      await blockedOn(harness, project, number, { id: `${kind}-done`, kind, options: [{ id: "more", label: "More" }, { id: "retry", label: "Retry" }, { id: "cancel", label: "Cancel" }], ...handled });
    }
    const missions = await harness.store.listMissions(project.id);
    const calls: Array<[string, Record<string, unknown>]> = [
      [EXECUTE_ANSWER_DECISION_TOOL, { decision: "correction_limit-done", option: "more", text: "" }],
      [EXECUTE_ANSWER_DECISION_TOOL, { decision: "decision:pull_request_closed-done", option: "retry", text: "" }],
      [EXECUTE_ANSWER_DECISION_TOOL, { decision: "cost_limit-done", option: "more", text: "" }],
      [EXECUTE_PROVIDE_INSTRUCTION_TOOL, { decision: "agent_failure-done", instruction: "Retry" }],
      [EXECUTE_PROVIDE_INSTRUCTION_TOOL, { decision: "clarification-done", instruction: "Blue" }],
      [EXECUTE_RAISE_COST_LIMIT_TOOL, { mission: 3, amount_usd: 5 }],
      // Automatic merges are not paused on this project.
      [EXECUTE_RESUME_AUTO_MERGE_TOOL, { mission: 2 }],
    ];
    for (const [name, args] of calls) {
      const result = (await runAssistantTool(harness.service, OWNER, project.slug, name, { project: project.slug, ...args })) as ExecuteToolResult;
      assert.equal(result.status, "already_handled", `${name} ${JSON.stringify(result)}`);
      assert.match(result.message, /^Already handled/);
    }
    assert.deepEqual(await harness.store.listMissions(project.id), missions);
    for (const kind of ["correction_limit", "cost_limit", "agent_failure", "pull_request_closed", "clarification"]) assert.deepEqual((await harness.store.getDecision(`${kind}-done`))?.answer, { optionId: "cancel" });
  });
});

test("a failing or refusing service call makes the decision, budget and merge execute tools return an error result, never a success", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await setup([]);
    await blockedOn(harness, project, 2, { id: "ceiling", kind: "cost_limit", options: [{ id: "more", label: "More" }, { id: "cancel", label: "Cancel" }] });
    await blockedOn(harness, project, 3, { id: "failure", kind: "agent_failure", options: [{ id: "retry", label: "Retry" }, { id: "cancel", label: "Cancel" }] });
    const down = async (): Promise<never> => {
      throw new Error("the store is down");
    };
    const failing = Object.assign(Object.create(harness.service) as typeof harness.service, { answerDecision: down, provideInstruction: down, executeMerge: down });
    const calls: Array<[string, Record<string, unknown>]> = [
      [EXECUTE_ANSWER_DECISION_TOOL, { decision: "ceiling", option: "more", text: "" }],
      [EXECUTE_PROVIDE_INSTRUCTION_TOOL, { decision: "failure", instruction: "Retry" }],
      [EXECUTE_RAISE_COST_LIMIT_TOOL, { mission: 2, amount_usd: 5 }],
      [EXECUTE_MERGE_TOOL, { mission: 2 }],
    ];
    for (const [name, args] of calls) {
      const result = (await runAssistantTool(failing, OWNER, project.slug, name, { project: project.slug, ...args })) as ExecuteToolResult;
      assert.equal(result.status, "error", name);
      assert.match(result.message, /the store is down/);
    }
    await pausedMerges(harness, project).catch(() => undefined);
    const resumed = (await runAssistantTool(failing, OWNER, project.slug, EXECUTE_RESUME_AUTO_MERGE_TOOL, { project: project.slug, mission: 2 })) as ExecuteToolResult;
    assert.equal(resumed.status, "error");
    assert.equal((await harness.store.getDecision("ceiling"))?.status, "open");
    assert.equal((await harness.store.getDecision("failure"))?.status, "open");

    // The service's own refusal (an option the decision has not, a merge not next in the queue) is an error too.
    const refused = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_ANSWER_DECISION_TOOL, { project: project.slug, decision: "ceiling", option: "nope", text: "" })) as ExecuteToolResult;
    assert.equal(refused.status, "error");
    const notQueued = (await runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_MERGE_TOOL, { project: project.slug, mission: 3 })) as ExecuteToolResult;
    assert.equal(notQueued.status, "error");
    assert.equal((await harness.store.getDecision("ceiling"))?.status, "open");
  });
});

test("the WRITE_TOOL_RULE names every decision, budget and merge execute tool, and propose_answer_decision for Veqi's own suggestions", () => {
  for (const name of [EXECUTE_ANSWER_DECISION_TOOL, EXECUTE_PROVIDE_INSTRUCTION_TOOL, EXECUTE_RAISE_COST_LIMIT_TOOL, EXECUTE_RESUME_AUTO_MERGE_TOOL, EXECUTE_MERGE_TOOL]) {
    assert.ok(EXECUTE_TOOLS.has(name), name);
    assert.ok(WRITE_TOOL_RULE.includes(`'${name}'`), name);
  }
  assert.match(WRITE_TOOL_RULE, /When you suggest answering a mission's decision yourself, or have no execute tool, call 'propose_answer_decision'/);
});

// ----- execute_delete_mission / execute_delete_exploration -----------------------------------

const PICTURE = { url: "https://blob.example/pic.png", name: "pic.png", contentType: "image/png", size: 10 };

/** A project with Mission #1 (in progress, with an image and a decision) and Exploration #1, whose deleted blob URLs are recorded. */
async function deletionSetup() {
  const deleted: string[] = [];
  const harness = createHarness({ models: [MODEL], providers: { anthropic: {} }, deleteAttachments: async (urls) => void deleted.push(...urls) });
  const project = await harness.createProject();
  await seatAssistant(harness, "claude");
  await harness.store.createMission(makeMission(1, { projectId: project.id, title: "Share notes", status: "in_progress", attachments: [PICTURE] }));
  await harness.store.saveDecision(openDecision(project.id, "split-1", { missionId: "mission-1" }));
  await harness.store.createExploration(makeExploration(project.id, 1, { title: "Inventory for Loomarks", messages: [{ id: "m1", author: "human", content: "Inventory?", at: "2026-01-01T10:00:00.000Z", attachments: [{ ...PICTURE, url: "https://blob.example/inventory.png" }] }] }));
  return { harness, project, deleted };
}

function proposalsOf(events: AssistantEvent[]): AssistantProposal[] {
  return events.filter((event) => event.type === "proposal").map((event) => (event as { proposal: AssistantProposal }).proposal);
}

test("execute_delete_mission and execute_delete_exploration are execute tools, offered with the other execute tools behind ren-write-access", async () => {
  for (const name of [EXECUTE_DELETE_MISSION_TOOL, EXECUTE_DELETE_EXPLORATION_TOOL]) {
    assert.ok(EXECUTE_TOOLS.has(name), name);
    assert.ok(!LAUNCHED_SESSION_TOOL_NAMES.includes(name), name);
    assert.ok(WRITE_TOOL_RULE.includes(`'${name}'`), name);
  }
  for (const flag of ["true", "false"] as const) {
    await withWriteAccess(flag, async () => {
      const { harness, project } = await deletionSetup();
      const scripted = scriptedGateway([{ text: "Hi." }]);
      await ask(veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway }), project);
      const offered = scripted.requests[0].tools?.map((tool) => tool.name) ?? [];
      for (const name of [EXECUTE_DELETE_MISSION_TOOL, EXECUTE_DELETE_EXPLORATION_TOOL, EXECUTE_MERGE_TOOL]) assert.equal(offered.includes(name), flag === "true", `${name} with the flag ${flag}`);
    });
  }
});

test("execute_delete_mission shows a card naming the mission and deletes nothing; the confirm deletes it, its attachments and its decisions", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project, deleted } = await deletionSetup();
    const scripted = scriptedGateway([{ calls: [{ name: EXECUTE_DELETE_MISSION_TOOL, arguments: { project: project.slug, mission: "#1" } }] }, { text: "Confirm on the card." }]);
    const events = await ask(veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway }), project);
    const [proposal] = proposalsOf(events);
    assert.ok(proposal?.kind === "write");
    assert.equal(proposal.card.action, "delete_mission");
    assert.equal(proposal.card.number, 1);
    assert.equal(proposal.card.projectSlug, project.slug);
    assert.match(proposal.card.title, /Mission #1: Share notes/);
    assert.equal(proposal.card.confirmLabel, "Delete Mission #1");
    // The card deleted nothing.
    assert.ok(await harness.store.getMission("mission-1"));
    assert.deepEqual(deleted, []);

    // The card's confirm: confirmDeleteMissionAction's service call.
    await harness.service.deleteMission(OWNER, project.slug, 1);
    assert.equal(await harness.store.getMission("mission-1"), undefined);
    assert.equal((await harness.service.workspace(OWNER, project.slug)).missions.some((mission) => mission.number === 1), false);
    assert.equal(await harness.store.getDecision("split-1"), undefined);
    assert.deepEqual(deleted, [PICTURE.url]);
  });
});

test("execute_delete_mission on an unknown mission, another project's or another owner's is a tool error, with no card and no deletion", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await deletionSetup();
    const second = await harness.createProject({ name: "Second" });
    await harness.store.createMission(makeMission(2, { id: "second-2", projectId: second.id }));
    const theirs = await otherOwnerProject(harness);
    await harness.store.createMission(makeMission(3, { id: "theirs-3", projectId: theirs.id }));

    await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_DELETE_MISSION_TOOL, { project: project.slug, mission: 2 }), NotFoundError);
    await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_DELETE_MISSION_TOOL, { project: second.slug, mission: 2 }), WriteProposalTargetError);
    await assert.rejects(runAssistantTool(harness.service, OWNER, theirs.slug, EXECUTE_DELETE_MISSION_TOOL, { project: theirs.slug, mission: 3 }), NotFoundError);
    await assert.rejects(harness.service.deleteMission(OWNER, project.slug, 2), NotFoundError);
    await assert.rejects(harness.service.deleteMission(OWNER, theirs.slug, 3), NotFoundError);
    for (const id of ["mission-1", "second-2", "theirs-3"]) assert.ok(await harness.store.getMission(id), id);

    // Creating the second project set the owner's team afresh.
    await seatAssistant(harness, "claude");
    const scripted = scriptedGateway([{ calls: [{ name: EXECUTE_DELETE_MISSION_TOOL, arguments: { project: project.slug, mission: 42 } }] }, { text: "No such mission." }]);
    const events = await ask(veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway }), project);
    assert.deepEqual(proposalsOf(events), []);
    const result = scripted.requests[1]?.messages.at(-1);
    assert.ok(result, JSON.stringify(events));
    assert.ok(result?.role === "tool" && result.isError === true && /No Mission #42/.test(result.content));
  });
});

test("execute_delete_mission refuses a mission with merged code or in a release, with no card, and the service deletes nothing", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await deletionSetup();
    const mergedPullRequest = { number: 7, url: "https://github.com/o/r/pull/7", branch: "b", title: "t", state: "merged", draft: false } as Mission["pullRequest"];
    await harness.store.createMission(makeMission(2, { projectId: project.id, status: "merged" }));
    await harness.store.createMission(makeMission(3, { projectId: project.id, status: "review", pullRequest: mergedPullRequest }));
    await harness.store.createMission(makeMission(4, { projectId: project.id, status: "review" }));
    await harness.store.createRelease({ projectId: project.id, missionIds: ["mission-4"], revision: 0, id: "rel-4", version: "0.4.0", status: "planned", notes: "", createdAt: "2026-03-01T00:00:00.000Z" });

    for (const [number, reason] of [[2, /merged code/], [3, /merged code/], [4, /belongs to release v0\.4\.0/]] as const) {
      await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_DELETE_MISSION_TOOL, { project: project.slug, mission: number }), (error: unknown) => error instanceof WriteProposalInputError && reason.test(error.message), `#${number}`);
      await assert.rejects(harness.service.deleteMission(OWNER, project.slug, number), (error: unknown) => error instanceof ValidationError && reason.test(error.message), `#${number}`);
      assert.ok(await harness.store.getMission(`mission-${number}`), `#${number}`);
    }
  });
});

test("execute_delete_exploration shows a card naming the exploration; the confirm deletes it and its images through deleteExploration", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project, deleted } = await deletionSetup();
    const scripted = scriptedGateway([{ calls: [{ name: EXECUTE_DELETE_EXPLORATION_TOOL, arguments: { project: project.slug, exploration: 1 } }] }, { text: "Confirm on the card." }]);
    const events = await ask(veqiChat({ service: harness.service, store: harness.store, agents: harness.agents, gateway: scripted.gateway }), project);
    const [proposal] = proposalsOf(events);
    assert.ok(proposal?.kind === "write");
    assert.equal(proposal.card.action, "delete_exploration");
    assert.equal(proposal.card.number, 1);
    assert.match(proposal.card.title, /Exploration #1: Inventory for Loomarks/);
    assert.equal((await harness.service.explorations(OWNER, project.slug)).explorations.length, 1);

    // The card's confirm: confirmDeleteExplorationAction's service call.
    await harness.service.deleteExploration(OWNER, project.slug, 1);
    assert.equal((await harness.service.explorations(OWNER, project.slug)).explorations.length, 0);
    assert.deepEqual(deleted, ["https://blob.example/inventory.png"]);
  });
});

test("execute_delete_exploration on an unknown exploration, another project's or one that became a mission is a tool error, with no card and no deletion", async () => {
  await withWriteAccess("true", async () => {
    const { harness, project } = await deletionSetup();
    const second = await harness.createProject({ name: "Second" });
    await harness.store.createExploration(makeExploration(second.id, 2));
    await harness.store.createExploration(makeExploration(project.id, 3, { status: "converted", mission: { id: "mission-1", number: 1 } as Exploration["mission"] }));

    await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_DELETE_EXPLORATION_TOOL, { project: project.slug, exploration: 2 }), NotFoundError);
    await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_DELETE_EXPLORATION_TOOL, { project: second.slug, exploration: 2 }), WriteProposalTargetError);
    await assert.rejects(runAssistantTool(harness.service, OWNER, project.slug, EXECUTE_DELETE_EXPLORATION_TOOL, { project: project.slug, exploration: 3 }), /became Mission #1/);
    assert.equal((await harness.service.explorations(OWNER, project.slug)).explorations.length, 2);
    assert.equal((await harness.service.explorations(OWNER, second.slug)).explorations.length, 1);
  });
});

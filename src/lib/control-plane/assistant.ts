import type { StreamToolDefinition } from "@/lib/council/providers";
import { FORMATTING_RULES } from "./agents/answer-format";
import type { AgentCallContext } from "./agents/contracts";
import { drawWithProductDesign } from "./agents/draw-mockup";
import { rolePrompts } from "./agents/language-model";
import { runSummaryText } from "./domain/run-diagnostics";
import type { AgentRuntime } from "./agents/runtime";
import { ALREADY_HANDLED, PROPOSAL_LIMITS, type AssistantPageItem } from "./assistant-wire";
import { buildAttentionCard, projectAttentionItems, type AttentionCard } from "./attention-card";
import { designSystemOf } from "./design-system";
import { INSTRUCTION_DECISION_KINDS } from "./domain/instruction-thread";
import { isIntegrated } from "./domain/mission-machine";
import { type Decision, type DecisionKind, type Exploration, type Mission, type Project, type Release, type TokenUsage } from "./domain/types";
import { MAX_EXPLORATION_MESSAGE } from "./explorations";
import { missionDeleteRefusal, NotFoundError, type ControlService } from "./service";
import type { ControlStore } from "./store/store";
import { veqiWriteAccessEnabled } from "@/lib/feature-flags";
import type { InstructionsProposal } from "@/veqi/core/engine";
import {
  buildApproveReleaseCard,
  buildDeleteCard,
  buildWriteProposalCard,
  checkWriteTarget,
  WRITE_PROPOSAL_REQUEST_CHARS,
  WriteProposalInputError,
  writeProposalText,
  type WriteProposalAction,
  type WriteProposalCard,
} from "./write-proposal-card";
import { readFileRange, REPOSITORY_FILE_LIMITS, searchFile, type RepositoryFileCache } from "./repository-file";
import { errorMessage } from "@/lib/error-message";

/**
 * Kairen's tools for Veqi on a project, served by the Kairen connector
 * (`src/veqi/kairen/connector.ts`): read tools backed by `ControlService`
 * reads that guard ownership (a project or mission of another owner is a
 * `NotFoundError`), proposal tools, which only return a card for the owner to
 * act on and create nothing, the execute tools behind `ren-write-access`, and
 * `draw_mockup`, which has the project's Product Design seat draw a screen,
 * or says why no agent can. The owner and the project always come from the
 * caller, never from the model's arguments. Also Kairen's rules for Veqi on a
 * project (`assistantRules`), and the events Kairen's chat streams.
 */

const TEXT_CHARS = { brief: 4000, knowledge: 4000, question: 1000, title: 200, request: 4000, notes: 1500, path: 300, file: 5000 };
const LIST_LIMIT = 40;

export type AssistantProposal =
  | { kind: "exploration"; question: string }
  | { kind: "mission"; title: string; request: string }
  /** An attention item, built from its key by buildAttentionCard; the model gives the key only. */
  | { kind: "attention"; card: AttentionCard }
  /** A write the owner confirms, built by buildWriteProposalCard; its confirm calls the UI's own Server Action. */
  | { kind: "write"; card: WriteProposalCard }
  /** New instructions for Veqi (Veqi Core's `veqi_propose_instructions`); accepting saves them on Veqi's profile. */
  | { kind: "instructions"; card: InstructionsProposal };

/**
 * A screen `draw_mockup` drew and kept, as the thread shows it: the HTML is
 * not in it, the frame loads the stored version (`mockupVersionHref(id)`).
 */
export interface AssistantMockup {
  /** The stored version's id. */
  id: string;
  screen: string;
  title: string;
  width: number;
  height: number;
  /** 1, 2…: "Accueil v2". */
  version: number;
}

export type AssistantEvent =
  | { type: "text"; text: string }
  | { type: "proposal"; proposal: AssistantProposal }
  /** A `draw_mockup` call started: the thread says "Veqi dessine…" until its `drawn`. */
  | { type: "drawing"; screen: string }
  /** The `draw_mockup` call ended, with the mockup it drew; none when it could not draw. */
  | { type: "drawn"; screen: string; mockup?: AssistantMockup }
  | { type: "failure"; message: string }
  | { type: "done" };

/** Reads, and the service functions the execute tools call, the ones the UI's buttons call. */
export type AssistantToolService = Pick<ControlService, "live" | "workspace" | "missionView" | "explorations" | "recommendations" | "ownerTeam" | "repositoryReader" | "submitRequest" | "startExploration" | "askExploration" | "launchExplorationAnalysis" | "answerExploration" | "advance" | "answerDecision" | "provideInstruction" | "executeMerge" | "approveRelease">;

/** Runs an execute tool's follow-up work (the Explorer's answer, the mission's advance); absent, it runs unawaited. */
export type LaterTask = (task: () => Promise<void>) => void;

/** What `draw_mockup` needs beyond the reads: the seats, the conversation it draws from, and where the drawing's usage goes. */
export interface AssistantDrawingContext {
  agents: Pick<AgentRuntime, "resolve">;
  /** The conversation so far, which Product Design reads to draw. */
  messages?: ReadonlyArray<{ role: "user" | "assistant"; content: string }>;
  signal?: AbortSignal;
  onUsage?: AgentCallContext["onUsage"];
  /** Where each drawing is kept as the next version of its screen; absent, it is returned only. */
  versions?: {
    store: Pick<ControlStore, "saveMockupVersion">;
    conversationId: string;
    newId: () => string;
    now: () => string;
  };
}

interface ToolContext {
  service: AssistantToolService;
  ownerId: string;
  slug: string;
  /** The answer's clock, for what depends on time (the attention items). */
  now: string;
  /** Absent: no seat can be reached, and `draw_mockup` answers `unavailable`. */
  drawing?: AssistantDrawingContext;
  /** Where an execute tool's follow-up work runs. */
  later?: LaterTask;
  /** The repository files this conversation turn already fetched; absent: each read fetches. */
  files?: RepositoryFileCache;
}

interface AssistantTool {
  definition: StreamToolDefinition;
  /** Reads (throws `NotFoundError` on what the owner does not own) or, for a proposal, returns its card. */
  run(context: ToolContext, args: Record<string, unknown>): Promise<unknown>;
  /** What the model reads of the result, when not the result itself. */
  forModel?(result: unknown): unknown;
}

/** The result of `draw_mockup`: the drawn screen's HTML (with its stored version when the conversation keeps drawings), or why no agent could draw it. */
export type DrawMockupToolResult =
  | { status: "drawn"; screen: string; title: string; html: string; width: number; height: number; versionId?: string; version?: number; parentVersionId?: string }
  | { status: "unavailable"; screen: string; reason: string };

export const DRAW_MOCKUP_TOOL = "draw_mockup";
/** Messages of the conversation Product Design reads to draw. */
const DRAWING_MESSAGES = 20;

/** Product Design draws one screen of the project from the conversation; a seat that cannot draw is an `unavailable` result. */
async function drawMockupTool({ service, ownerId, slug, drawing }: ToolContext, args: Record<string, unknown>): Promise<DrawMockupToolResult> {
  // Ownership first: another owner's project is a NotFoundError, whatever the arguments.
  const { project } = await service.workspace(ownerId, slug);
  const screen = requiredText(args, "screen", TEXT_CHARS.title);
  const changes = optionalText(args, "changes", TEXT_CHARS.request);
  const previous = optionalText(args, "previous_version", TEXT_CHARS.title);
  if (!drawing) return { status: "unavailable", screen, reason: "Product Design cannot draw: no agent is reachable from here" };
  const messages = (drawing.messages ?? []).slice(-DRAWING_MESSAGES);
  const request = messages.filter((message) => message.role === "user").at(-1)?.content ?? "";
  const brief = [`Screen: ${screen}`, previous ? `Start from the previous version “${previous}” and keep what the owner did not ask to change.` : "", changes ? `Changes asked: ${changes}` : ""].filter(Boolean).join("\n");
  const designSystem = designSystemOf(project);
  const draw = () => drawWithProductDesign(
    drawing.agents.resolve(project, "product_design", { live: true }),
    { project, signal: drawing.signal, onUsage: drawing.onUsage },
    {
      exploration: { number: 0, title: `${project.name}: ${screen}` },
      messages: messages.map((message) => ({ author: message.role === "user" ? "human" : "explorer", content: message.content })),
      brief,
      answer: clip(request, TEXT_CHARS.request) ?? "",
      files: [],
      ...(designSystem ? { designSystem } : {}),
    },
  );
  const result = await service.live(draw);
  if (result.status === "unavailable") return { status: "unavailable", screen, reason: result.reason };
  const { versions } = drawing;
  if (!versions) return { status: "drawn", screen, ...result.mockup };
  // Kept as the next version of the screen (Home v1, v2…), linked to the one before.
  const saved = await versions.store.saveMockupVersion({ id: versions.newId(), ownerId, conversationId: versions.conversationId, projectId: project.id, screen, ...result.mockup, createdAt: versions.now() });
  return { status: "drawn", screen, ...result.mockup, versionId: saved.id, version: saved.version, ...(saved.parentVersionId ? { parentVersionId: saved.parentVersionId } : {}) };
}

const NO_ARGUMENTS = { type: "object", properties: {}, additionalProperties: false } as const;

function clip(value: string | undefined, max: number): string | undefined {
  if (value === undefined) return undefined;
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function requiredText(args: Record<string, unknown>, key: string, max: number): string {
  const value = typeof args[key] === "string" ? args[key].trim() : "";
  if (!value) throw new Error(`'${key}' is required`);
  return value.slice(0, max);
}

function optionalText(args: Record<string, unknown>, key: string, max: number): string | undefined {
  const value = typeof args[key] === "string" ? args[key].trim() : "";
  return value ? value.slice(0, max) : undefined;
}

function optionalLine(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value)) throw new Error(`'${key}' must be a line number, an integer`);
  return value;
}

function missionNumber(args: Record<string, unknown>, what = "mission"): number {
  const value = args.number;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new Error(`'number' must be a ${what} number, a positive integer`);
  return value;
}

function usageLine(usage: TokenUsage) {
  return { calls: usage.calls, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, costUsd: usage.costUsd, unpricedCalls: usage.unpricedCalls };
}

export const PROPOSE_CREATE_MISSION_TOOL = "propose_create_mission";
export const PROPOSE_CREATE_EXPLORATION_TOOL = "propose_create_exploration";

/**
 * A write tool: the model names the target project and the content, and gets
 * back a card built on the server (write-proposal-card.ts). The project must be
 * the owner's (`NotFoundError`) and the conversation's; a mismatch or malformed
 * arguments throw, so the model reads a tool error and no card shows.
 */
function writeProposalTool(name: string, action: Extract<WriteProposalAction, "create_mission" | "create_exploration">, spec: { description: string; properties: Record<string, { type: "string"; description: string }> }): AssistantTool {
  return {
    definition: {
      name,
      description: spec.description,
      parameters: {
        type: "object",
        properties: { project: { type: "string", description: "The conversation's project, by slug or name; omit it for the conversation's" }, ...spec.properties },
        required: Object.keys(spec.properties),
        additionalProperties: false,
      },
    },
    async run({ service, ownerId, slug }, args): Promise<AssistantProposal> {
      const { project } = await service.workspace(ownerId, slug);
      return { kind: "write", card: buildWriteProposalCard(project, action, args) };
    },
  };
}

export const PROPOSE_ANSWER_DECISION_TOOL = "propose_answer_decision";

/** The decisions propose_answer_decision shows a card for: those the mission page answers with its own buttons. */
export const ANSWERABLE_DECISION_KINDS: readonly DecisionKind[] = ["correction_limit", "agent_failure", "pull_request_closed", "cost_limit", "clarification"];

/**
 * What propose_answer_decision returns instead of a card: a decision answered
 * already ('Already handled', as an attention card says it), or a
 * documentation update, whose diff only the desktop page shows.
 */
export interface AnswerDecisionNotice {
  status: "already_handled" | "desktop_only";
  message: string;
  href: string;
}

function isAnswerDecisionNotice(result: unknown): result is AnswerDecisionNotice {
  return typeof result === "object" && result !== null && "status" in result && !("kind" in result);
}

/**
 * propose_answer_decision: the card of one of the project's open mission
 * decisions, built from the stored decision like show_attention_item's. Its
 * buttons call answerDecisionAction, as the mission page's do, which answers
 * nothing on a decision no longer open ('Already handled' on the card).
 */
async function proposeAnswerDecision({ service, ownerId, slug, now }: ToolContext, args: Record<string, unknown>): Promise<AssistantProposal | AnswerDecisionNotice> {
  const view = await service.workspace(ownerId, slug);
  checkWriteTarget(view.project, args);
  const id = writeProposalText(args, "decision", TEXT_CHARS.title).replace(/^decision:/, "");
  const owned = (decision: Decision) => decision.id === id && decision.projectId === view.project.id;
  const decision = view.openDecisions.find(owned) ?? view.resolvedDecisions.find(owned);
  const mission = decision?.missionId ? view.missions.find((candidate) => candidate.id === decision.missionId && candidate.projectId === view.project.id) : undefined;
  if (!decision || !mission) throw new NotFoundError(`No decision '${id}' on this project's missions; call list_attention for the current keys`);
  const href = `/projects/${view.project.slug}/missions/${mission.number}`;
  if (decision.status !== "open") return { status: "already_handled", message: `${ALREADY_HANDLED}: this decision was answered already.`, href };
  if (decision.kind === "knowledge_update") {
    return { status: "desktop_only", message: `A documentation update is reviewed on its desktop page, with the proposed brief and knowledge as a diff: tell the owner to open ${href}.`, href };
  }
  if (!ANSWERABLE_DECISION_KINDS.includes(decision.kind)) {
    throw new WriteProposalInputError(`A '${decision.kind}' decision is not answered with this tool; call show_attention_item with 'decision:${id}' instead`);
  }
  const built = buildAttentionCard(view, `decision:${id}`, now);
  if (!built.found || !built.card.decision) throw new NotFoundError(`No decision '${id}' waiting on this project; call list_attention for the current keys`);
  return { kind: "attention", card: { ...built.card, decision: { ...built.card.decision, allowFreeText: decision.allowFreeText } } };
}

export const PROPOSE_APPROVE_RELEASE_TOOL = "propose_approve_release";

export const EXECUTE_CREATE_MISSION_TOOL = "execute_create_mission";
export const EXECUTE_CREATE_EXPLORATION_TOOL = "execute_create_exploration";
export const EXECUTE_ANSWER_DECISION_TOOL = "execute_answer_decision";
export const EXECUTE_PROVIDE_INSTRUCTION_TOOL = "execute_provide_instruction";
export const EXECUTE_RAISE_COST_LIMIT_TOOL = "execute_raise_cost_limit";
export const EXECUTE_RESUME_AUTO_MERGE_TOOL = "execute_resume_auto_merge";
export const EXECUTE_MERGE_TOOL = "execute_merge";
export const EXECUTE_ANSWER_KNOWLEDGE_UPDATE_TOOL = "execute_answer_knowledge_update";
export const EXECUTE_APPROVE_RELEASE_TOOL = "execute_approve_release";
export const EXECUTE_ANSWER_EXPLORATION_TOOL = "execute_answer_exploration";
export const EXECUTE_RELAUNCH_EXPLORATION_ANALYSIS_TOOL = "execute_relaunch_exploration_analysis";
export const EXECUTE_DELETE_MISSION_TOOL = "execute_delete_mission";
export const EXECUTE_DELETE_EXPLORATION_TOOL = "execute_delete_exploration";

/** The delete tools: on the owner's explicit ask too, but irreversible, so they show a card the owner confirms instead of acting at once. */
export const DELETE_TOOLS: ReadonlySet<string> = new Set([EXECUTE_DELETE_MISSION_TOOL, EXECUTE_DELETE_EXPLORATION_TOOL]);

/** The execute tools: they act at once, on the owner's explicit ask; the delete tools, after the owner's confirmation. */
export const EXECUTE_TOOLS: ReadonlySet<string> = new Set([
  EXECUTE_CREATE_MISSION_TOOL,
  EXECUTE_CREATE_EXPLORATION_TOOL,
  EXECUTE_ANSWER_DECISION_TOOL,
  EXECUTE_PROVIDE_INSTRUCTION_TOOL,
  EXECUTE_RAISE_COST_LIMIT_TOOL,
  EXECUTE_RESUME_AUTO_MERGE_TOOL,
  EXECUTE_MERGE_TOOL,
  EXECUTE_ANSWER_KNOWLEDGE_UPDATE_TOOL,
  EXECUTE_APPROVE_RELEASE_TOOL,
  EXECUTE_ANSWER_EXPLORATION_TOOL,
  EXECUTE_RELAUNCH_EXPLORATION_ANALYSIS_TOOL,
  ...DELETE_TOOLS,
]);

/** propose_approve_release and the execute tools: offered only behind the `ren-write-access` flag. */
const WRITE_ACCESS_TOOLS: ReadonlySet<string> = new Set([PROPOSE_APPROVE_RELEASE_TOOL, ...EXECUTE_TOOLS]);

/**
 * propose_approve_release: the card of the project's open release awaiting
 * approval. Its button calls approveReleaseAction, as the Releases page's
 * Publish button does, which makes its own checks. With no such release the
 * tool fails and no card shows.
 */
async function proposeApproveRelease({ service, ownerId, slug }: ToolContext, args: Record<string, unknown>): Promise<AssistantProposal> {
  const view = await service.workspace(ownerId, slug);
  checkWriteTarget(view.project, args);
  const release = view.nextRelease;
  if (!release || release.projectId !== view.project.id || release.status !== "ready") {
    throw new WriteProposalInputError("This project has no release awaiting approval; call list_releases for the next release's state");
  }
  return { kind: "write", card: buildApproveReleaseCard(view.project, release) };
}

/**
 * What every execute tool returns, as the model reads it: `done` only once the
 * service call succeeded; `already_handled` when the target was handled
 * already, and nothing was called; `error` when the call failed, with its
 * message, so Veqi never reports a failed action as done.
 */
export type ExecuteToolResult =
  | { status: "done"; message: string; href?: string; number?: number }
  | { status: "already_handled"; message: string; href?: string; number?: number }
  | { status: "error"; message: string };

type ExecuteOutcome = { message: string; href?: string; number?: number };

interface ExecuteToolSpec<Target> {
  description: string;
  properties: Record<string, { type: "string" | "number"; description: string }>;
  /** Reads and validates the target from the arguments; throwing is an `error` result. */
  target(context: ToolContext, project: Project, args: Record<string, unknown>): Target;
  /** What makes the call a no-op: the target handled already. Nothing is executed then. */
  alreadyHandled(context: ToolContext, project: Project, target: Target): Promise<ExecuteOutcome | undefined>;
  /** Calls the same service function as the UI's button, with its own checks. */
  execute(context: ToolContext, project: Project, target: Target): Promise<ExecuteOutcome>;
}

/**
 * An execute tool: acts at once, on an explicit owner ask, through the
 * service function the UI's button calls; no card, no confirmation. The
 * project must be the owner's and the conversation's. Every way it can fail
 * (ownership, target, arguments, the service call) is an `error` result, and a
 * handled target an `already_handled` one that changes nothing.
 */
function executeTool<Target>(name: string, spec: ExecuteToolSpec<Target>): AssistantTool {
  return {
    definition: {
      name,
      description: spec.description,
      parameters: {
        type: "object",
        properties: { project: { type: "string", description: "The conversation's project, by slug or name; omit it for the conversation's" }, ...spec.properties },
        required: Object.keys(spec.properties),
        additionalProperties: false,
      },
    },
    async run(context, args): Promise<ExecuteToolResult> {
      try {
        const { project } = await context.service.workspace(context.ownerId, context.slug);
        // The conversation's project is the default: a call that names none acts on it, one that names another is refused.
        const named = typeof args.project === "string" && args.project.trim() !== "";
        checkWriteTarget(project, named ? args : { ...args, project: project.slug });
        const target = spec.target(context, project, args);
        const handled = await spec.alreadyHandled(context, project, target);
        if (handled) return { status: "already_handled", ...handled };
        return { status: "done", ...(await spec.execute(context, project, target)) };
      } catch (error) {
        return { status: "error", message: `${error instanceof Error ? error.name : "Error"}: ${errorMessage(error)}` };
      }
    },
  };
}

/** Runs what the UI's action runs after the response (the Explorer's answer, the mission's advance); a failure there does not undo the action. */
function runLater(context: ToolContext, task: () => Promise<unknown>): void {
  const run = () => task().then(
    () => undefined,
    () => undefined,
  );
  if (context.later) context.later(run);
  else void run();
}

const executeCreateMission = executeTool<{ text: string }>(EXECUTE_CREATE_MISSION_TOOL, {
  description: "Create a mission on the conversation's project now, exactly as the '+ New mission' composer does. Only when the owner explicitly asks for it. Returns status 'done' with the mission's number, 'already_handled' when this request is a mission already, or 'error': then say it failed.",
  properties: { title: { type: "string", description: "A short mission title" }, request: { type: "string", description: "What to build, in the owner's terms" } },
  target(_context, _project, args) {
    const title = writeProposalText(args, "title", PROPOSAL_LIMITS.title);
    const request = writeProposalText(args, "request", WRITE_PROPOSAL_REQUEST_CHARS);
    // The New mission composer sends one request text: the title leads it, as the card's confirm does.
    return { text: `${title}\n\n${request}` };
  },
  async alreadyHandled({ service, ownerId, slug }, project, { text }) {
    const { missions } = await service.workspace(ownerId, slug);
    const existing = missions.find((mission) => mission.projectId === project.id && mission.request.trim() === text);
    if (!existing) return undefined;
    return { message: `${ALREADY_HANDLED}: this request is Mission #${existing.number} already.`, href: `/projects/${project.slug}/missions/${existing.number}`, number: existing.number };
  },
  async execute(context, project, { text }) {
    const { result } = await context.service.submitRequest(context.ownerId, context.slug, text);
    runLater(context, () => context.service.advance(project.id));
    if (result.kind === "release") return { message: result.message, href: `/projects/${project.slug}/releases` };
    const { number } = result.mission;
    // Read back before saying it is done: a mission the store does not return is a failure, never a number to announce.
    const { missions } = await context.service.workspace(context.ownerId, context.slug);
    if (!missions.some((mission) => mission.projectId === project.id && mission.number === number)) {
      throw new Error(`Mission #${number} was not found after its creation: nothing was saved, try again`);
    }
    return { message: `Mission #${number} created — the Product Owner is refining it.`, href: `/projects/${project.slug}/missions/${number}`, number };
  },
});

const executeCreateExploration = executeTool<{ question: string }>(EXECUTE_CREATE_EXPLORATION_TOOL, {
  description: "Open an exploration on the conversation's project now, exactly as the Exploration button does. Only when the owner explicitly asks for it. Returns status 'done' with the exploration's number, 'already_handled' when an open exploration asks this question already, or 'error': then say it failed.",
  properties: { question: { type: "string", description: "The question to explore" } },
  target(_context, _project, args) {
    return { question: writeProposalText(args, "question", PROPOSAL_LIMITS.question) };
  },
  async alreadyHandled({ service, ownerId, slug }, project, { question }) {
    const { explorations } = await service.explorations(ownerId, slug);
    const existing = explorations.find((exploration) => exploration.projectId === project.id && exploration.status === "open" && exploration.messages[0]?.author === "human" && exploration.messages[0].content.trim() === question);
    if (!existing) return undefined;
    return { message: `${ALREADY_HANDLED}: Exploration #${existing.number} asks this question already.`, href: `/projects/${project.slug}/explore/${existing.number}`, number: existing.number };
  },
  async execute(context, project, { question }) {
    const { exploration } = await context.service.startExploration(context.ownerId, context.slug, question);
    const { number } = exploration;
    runLater(context, () => context.service.answerExploration(context.ownerId, context.slug, number));
    return { message: `Exploration #${number} opened — the Explorer is answering.`, href: `/projects/${project.slug}/explore/${number}`, number };
  },
});

type ProjectView = Awaited<ReturnType<ControlService["workspace"]>>;

/** An optional text argument of an execute tool: absent or blank is undefined; too long fails, never truncated. */
function optionalWriteText(args: Record<string, unknown>, key: string, max: number): string | undefined {
  const raw = args[key];
  if (raw === undefined || raw === null || (typeof raw === "string" && !raw.trim())) return undefined;
  return writeProposalText(args, key, max);
}

/** A mission number as the model gives it: 12, "12" or "#12". */
function missionNumberArg(args: Record<string, unknown>): number {
  const raw = args.mission;
  const value = typeof raw === "number" ? raw : typeof raw === "string" && /^\s*#?\d+\s*$/.test(raw) ? Number(raw.trim().replace(/^#/, "")) : NaN;
  if (!Number.isSafeInteger(value) || value < 1) throw new WriteProposalInputError("'mission' is required, as the mission's number");
  return value;
}

/** An amount in dollars as the model gives it: 5, "5", "$5" or "5.50 dollars". */
function dollarsArg(args: Record<string, unknown>, key: string): number {
  const raw = args[key];
  const match = typeof raw === "string" ? /^\s*\$?\s*(\d+(?:\.\d+)?)\s*(?:\$|usd|dollars?)?\s*$/i.exec(raw) : null;
  const value = typeof raw === "number" ? raw : match ? Number(match[1]) : NaN;
  if (!Number.isFinite(value) || value <= 0) throw new WriteProposalInputError(`'${key}' is required, as a positive amount in dollars`);
  return value;
}

/** The project's mission `number`; not found otherwise. */
function missionOf(view: ProjectView, number: number): Mission {
  const mission = view.missions.find((candidate) => candidate.number === number && candidate.projectId === view.project.id);
  if (!mission) throw new NotFoundError(`No Mission #${number} on this project`);
  return mission;
}

/**
 * One of the project's mission decisions, open or answered, by its id or its
 * list_attention key, of a kind `kinds` covers: what the decision execute
 * tools act on. Anything else (unknown, another project's, another kind) fails.
 */
function missionDecisionOf(view: ProjectView, key: string, kinds: readonly DecisionKind[], tool: string): { decision: Decision; mission: Mission } {
  const id = key.replace(/^decision:/, "");
  const owned = (decision: Decision) => decision.id === id && decision.projectId === view.project.id;
  const decision = view.openDecisions.find(owned) ?? view.resolvedDecisions.find(owned);
  const mission = decision?.missionId ? view.missions.find((candidate) => candidate.id === decision.missionId && candidate.projectId === view.project.id) : undefined;
  if (!decision || !mission) throw new NotFoundError(`No decision '${id}' on this project's missions; call list_attention for the current keys`);
  if (!kinds.includes(decision.kind)) throw new WriteProposalInputError(`A '${decision.kind}' decision is not answered with ${tool}`);
  return { decision, mission };
}

function missionHref(project: Project, mission: Pick<Mission, "number">): string {
  return `/projects/${project.slug}/missions/${mission.number}`;
}

/** A decision answered already: 'already_handled', nothing called. */
function decisionHandled(project: Project, decision: Decision, mission: Mission): ExecuteOutcome | undefined {
  if (decision.status === "open") return undefined;
  return { message: `${ALREADY_HANDLED}: this decision on Mission #${mission.number} was answered already.`, href: missionHref(project, mission), number: mission.number };
}

/** The service's refusal (`result.ok` false) is a failure of the tool, never a success. */
function commandOutcome(result: { ok: boolean; message: string }, project: Project, mission: Pick<Mission, "number">, message = result.message): ExecuteOutcome {
  if (!result.ok) throw new Error(result.message);
  return { message, href: missionHref(project, mission), number: mission.number };
}

/** The kinds execute_provide_instruction answers: the "Provide instruction" panel's, and a clarification's written answer. */
const INSTRUCTION_KINDS: readonly DecisionKind[] = ["clarification", ...INSTRUCTION_DECISION_KINDS];

const executeAnswerDecision = executeTool<{ key: string; optionId?: string; text?: string }>(EXECUTE_ANSWER_DECISION_TOOL, {
  description: `Answer one of the conversation's project's mission decisions (${ANSWERABLE_DECISION_KINDS.join(", ")}) now, exactly as the mission page's buttons do: one of its options (list_decisions gives their ids), with an optional written answer. Only when the owner explicitly asks for that answer. Returns status 'done', 'already_handled' when the decision was answered already, or 'error': then say it failed.`,
  properties: {
    decision: { type: "string", description: "The decision's id, or its list_attention key (decision:…)" },
    option: { type: "string", description: "The id of the option the owner chose; empty for a written answer only" },
    text: { type: "string", description: "The owner's written answer, when the decision takes one; else empty" },
  },
  target(_context, _project, args) {
    const key = writeProposalText(args, "decision", TEXT_CHARS.title);
    const optionId = optionalWriteText(args, "option", TEXT_CHARS.title);
    const text = optionalWriteText(args, "text", TEXT_CHARS.request);
    if (!optionId && !text) throw new WriteProposalInputError("Give the owner's 'option', or a written 'text' answer");
    return { key, optionId, text };
  },
  async alreadyHandled({ service, ownerId, slug }, project, { key }) {
    const { decision, mission } = missionDecisionOf(await service.workspace(ownerId, slug), key, ANSWERABLE_DECISION_KINDS, EXECUTE_ANSWER_DECISION_TOOL);
    return decisionHandled(project, decision, mission);
  },
  async execute(context, project, { key, optionId, text }) {
    const { decision, mission } = missionDecisionOf(await context.service.workspace(context.ownerId, context.slug), key, ANSWERABLE_DECISION_KINDS, EXECUTE_ANSWER_DECISION_TOOL);
    // The mission page's answer buttons: answerDecisionAction.
    const { result } = await context.service.answerDecision(context.ownerId, decision.id, { ...(optionId ? { optionId } : {}), ...(text ? { text } : {}) });
    runLater(context, () => context.service.advance(project.id));
    return commandOutcome(result, project, mission);
  },
});

const executeProvideInstruction = executeTool<{ key: string; instruction: string }>(EXECUTE_PROVIDE_INSTRUCTION_TOOL, {
  description: `Send the owner's instruction on one of the conversation's project's mission decisions now: on a ${INSTRUCTION_DECISION_KINDS.join(" or ")} decision, exactly as the mission page's 'Provide instruction' panel does (the agent retries with it); on a clarification, as its written answer. Only when the owner explicitly asks for it. Returns status 'done', 'already_handled' when the decision was answered already, or 'error': then say it failed.`,
  properties: {
    decision: { type: "string", description: "The decision's id, or its list_attention key (decision:…)" },
    instruction: { type: "string", description: "The owner's instruction, in their terms" },
  },
  target(_context, _project, args) {
    return { key: writeProposalText(args, "decision", TEXT_CHARS.title), instruction: writeProposalText(args, "instruction", TEXT_CHARS.request) };
  },
  async alreadyHandled({ service, ownerId, slug }, project, { key }) {
    const { decision, mission } = missionDecisionOf(await service.workspace(ownerId, slug), key, INSTRUCTION_KINDS, EXECUTE_PROVIDE_INSTRUCTION_TOOL);
    return decisionHandled(project, decision, mission);
  },
  async execute(context, project, { key, instruction }) {
    const { decision, mission } = missionDecisionOf(await context.service.workspace(context.ownerId, context.slug), key, INSTRUCTION_KINDS, EXECUTE_PROVIDE_INSTRUCTION_TOOL);
    // A clarification is answered by its written answer (answerDecisionAction); the others by the panel (POST …/provide-instruction).
    const { result } =
      decision.kind === "clarification"
        ? await context.service.answerDecision(context.ownerId, decision.id, { text: instruction })
        : await context.service.provideInstruction(context.ownerId, mission.id, { decisionId: decision.id, text: instruction });
    runLater(context, () => context.service.advance(project.id));
    return commandOutcome(result, project, mission);
  },
});

/** The cost ceiling decision mission `mission` is stopped on, or the last one it had. */
function costLimitDecisionOf(view: ProjectView, mission: Mission): Decision | undefined {
  const ofMission = (decision: Decision) => decision.kind === "cost_limit" && decision.missionId === mission.id && decision.projectId === view.project.id;
  return view.openDecisions.find((decision) => ofMission(decision) && decision.status === "open") ?? view.resolvedDecisions.find(ofMission);
}

const executeRaiseCostLimit = executeTool<{ number: number; amountUsd: number }>(EXECUTE_RAISE_COST_LIMIT_TOOL, {
  description: "Give a mission stopped at its cost ceiling more budget now ('give mission #12 5 more dollars'): raises its ceiling by the amount the owner states and resumes it, as the cost ceiling decision's 'Allow another' button does. Only when the owner explicitly asks for it. Returns status 'done', 'already_handled' when the mission's ceiling decision was answered already, or 'error': then say it failed.",
  properties: {
    mission: { type: "number", description: "The mission's number" },
    amount_usd: { type: "number", description: "The amount the owner grants, in dollars" },
  },
  target(_context, _project, args) {
    return { number: missionNumberArg(args), amountUsd: dollarsArg(args, "amount_usd") };
  },
  async alreadyHandled({ service, ownerId, slug }, project, { number }) {
    const view = await service.workspace(ownerId, slug);
    const mission = missionOf(view, number);
    const decision = costLimitDecisionOf(view, mission);
    if (!decision) throw new WriteProposalInputError(`Mission #${number} is not stopped at its cost ceiling`);
    return decisionHandled(project, decision, mission);
  },
  async execute(context, project, { number, amountUsd }) {
    const view = await context.service.workspace(context.ownerId, context.slug);
    const mission = missionOf(view, number);
    const decision = costLimitDecisionOf(view, mission);
    if (!decision) throw new WriteProposalInputError(`Mission #${number} is not stopped at its cost ceiling`);
    const { result } = await context.service.answerDecision(context.ownerId, decision.id, { optionId: "more", allowanceUsd: amountUsd });
    runLater(context, () => context.service.advance(project.id));
    return commandOutcome(result, project, mission, `Mission #${number}'s cost ceiling raised by $${amountUsd.toFixed(2)}: ${result.message}.`);
  },
});

const executeResumeAutoMerge = executeTool<{ number: number }>(EXECUTE_RESUME_AUTO_MERGE_TOOL, {
  description: "Re-enable automatic merges that Kairen paused after a red CI on the base branch ('re-enable auto-merge on mission #12'), exactly as the paused-merges decision's 'Resume automatic merges' button does: the mission's pull request goes back to Kairen's merge queue. Only when the owner explicitly asks for it. Returns status 'done', 'already_handled' when automatic merges are not paused, or 'error': then say it failed.",
  properties: { mission: { type: "number", description: "The number of the mission whose merge the owner wants re-queued" } },
  target(_context, _project, args) {
    return { number: missionNumberArg(args) };
  },
  async alreadyHandled({ service, ownerId, slug }, project, { number }) {
    const view = await service.workspace(ownerId, slug);
    const mission = missionOf(view, number);
    const suspended = view.project.autopilot?.suspended;
    const open = suspended && view.openDecisions.some((decision) => decision.id === suspended.decisionId && decision.status === "open");
    if (open) return undefined;
    return { message: `${ALREADY_HANDLED}: automatic merges are not paused.`, href: missionHref(project, mission), number };
  },
  async execute(context, project, { number }) {
    const view = await context.service.workspace(context.ownerId, context.slug);
    const mission = missionOf(view, number);
    const decisionId = view.project.autopilot?.suspended?.decisionId;
    if (!decisionId) throw new WriteProposalInputError("Automatic merges are not paused");
    const { result } = await context.service.answerDecision(context.ownerId, decisionId, { optionId: "resume" });
    // The merge queue moves on the next pass, as after the button.
    runLater(context, () => context.service.advance(project.id));
    return commandOutcome(result, project, mission, `${result.message}: Mission #${number}'s pull request is back in Kairen's merge queue.`);
  },
});

const executeMerge = executeTool<{ number: number }>(EXECUTE_MERGE_TOOL, {
  description: "Merge (or update, then merge) a mission's pull request at the head of the merge queue now, exactly as the merge queue's Merge button does; also retries a merge that failed. Only when the owner explicitly asks for it. Returns status 'done', 'already_handled' when the mission is merged already, or 'error' (not next in the queue, GitHub unreachable…): then say it failed.",
  properties: { mission: { type: "number", description: "The mission's number" } },
  target(_context, _project, args) {
    return { number: missionNumberArg(args) };
  },
  async alreadyHandled({ service, ownerId, slug }, project, { number }) {
    const mission = missionOf(await service.workspace(ownerId, slug), number);
    if (!isIntegrated(mission.status)) return undefined;
    return { message: `${ALREADY_HANDLED}: Mission #${number} is merged already.`, href: missionHref(project, mission), number };
  },
  async execute(context, project, { number }) {
    const mission = missionOf(await context.service.workspace(context.ownerId, context.slug), number);
    // executeMergeAction.
    const { result } = await context.service.executeMerge(context.ownerId, context.slug, mission.id);
    runLater(context, () => context.service.advance(project.id));
    return commandOutcome(result, project, mission);
  },
});

const executeAnswerKnowledgeUpdate = executeTool<{ key: string; approve: boolean }>(EXECUTE_ANSWER_KNOWLEDGE_UPDATE_TOOL, {
  description: "Approve or reject one of the conversation's project's documentation updates (a knowledge_update item of list_attention) now, exactly as the Apply / Keep buttons of its desktop page do, including the check that the brief and knowledge were not edited since the proposal. Only when the owner explicitly asks for it. Returns status 'done', 'already_handled' when the update was answered already, or 'error' (the brief or knowledge changed since the proposal…): then say nothing was applied.",
  properties: {
    decision: { type: "string", description: "The decision's id, or its list_attention key (decision:…)" },
    approve: { type: "string", description: "'approve' to apply the update to the brief and knowledge, 'reject' to keep them as they are" },
  },
  target(_context, _project, args) {
    const key = writeProposalText(args, "decision", TEXT_CHARS.title);
    const verdict = String(args.approve ?? "").trim().toLowerCase();
    if (!["approve", "reject", "true", "false"].includes(verdict)) throw new WriteProposalInputError("'approve' is required: 'approve' or 'reject'");
    return { key, approve: verdict === "approve" || verdict === "true" };
  },
  async alreadyHandled({ service, ownerId, slug }, project, { key }) {
    const { decision } = knowledgeUpdateOf(await service.workspace(ownerId, slug), key);
    if (decision.status === "open") return undefined;
    return { message: `${ALREADY_HANDLED}: this documentation update was answered already.`, href: `/projects/${project.slug}` };
  },
  async execute(context, project, { key, approve }) {
    const { decision } = knowledgeUpdateOf(await context.service.workspace(context.ownerId, context.slug), key);
    // The desktop page's Apply / Keep buttons: answerDecision, whose apply path refuses a brief or knowledge edited since the proposal.
    const { result } = await context.service.answerDecision(context.ownerId, decision.id, { optionId: approve ? "apply" : "dismiss" });
    if (!result.ok) throw new Error(result.message);
    return { message: result.message, href: `/projects/${project.slug}` };
  },
});

/** The release execute_approve_release acts on: the project's open one awaiting approval, else its latest when that one shipped already. */
function releaseToApprove(view: ProjectView): { release: Release; handled: boolean } {
  const open = view.nextRelease;
  if (open && open.projectId === view.project.id && open.status === "ready") return { release: open, handled: false };
  // Approving opens the next release, so a project with nothing awaiting approval has its latest release approved already.
  const latest = view.releases.filter((release) => release.projectId === view.project.id && release.status === "released").sort((a, b) => (b.releasedAt ?? b.createdAt).localeCompare(a.releasedAt ?? a.createdAt))[0];
  if (latest) return { release: latest, handled: true };
  throw new WriteProposalInputError("This project has no release awaiting approval; call list_releases for the next release's state");
}

const executeApproveRelease = executeTool<Record<string, never>>(EXECUTE_APPROVE_RELEASE_TOOL, {
  description: "Approve the conversation's project's open release, the one awaiting approval, now, exactly as the Releases page's Publish button does (same checks, same publication). Only when the owner explicitly asks for it. Returns status 'done', 'already_handled' when the release shipped already, or 'error' (no release awaits approval, it is not ready…): then say it failed.",
  properties: {},
  target() {
    return {};
  },
  async alreadyHandled({ service, ownerId, slug }, project) {
    const { release, handled } = releaseToApprove(await service.workspace(ownerId, slug));
    if (!handled) return undefined;
    return { message: `${ALREADY_HANDLED}: no release awaits approval, and the latest, v${release.version}, is approved already.`, href: `/projects/${project.slug}/releases` };
  },
  async execute(context, project) {
    const { release } = releaseToApprove(await context.service.workspace(context.ownerId, context.slug));
    // approveReleaseAction: the Releases page's Publish button.
    const approved = await context.service.approveRelease(context.ownerId, context.slug, release.id);
    runLater(context, () => context.service.advance(project.id));
    return { message: `Release v${approved.release.version} approved${approved.release.githubUrl ? " and published on GitHub" : ""}`, href: `/projects/${project.slug}/releases` };
  },
});

function explorationNumberArg(args: Record<string, unknown>): number {
  const raw = args.exploration;
  const value = typeof raw === "number" ? raw : typeof raw === "string" && /^\s*#?\d+\s*$/.test(raw) ? Number(raw.trim().replace(/^#/, "")) : NaN;
  if (!Number.isSafeInteger(value) || value < 1) throw new WriteProposalInputError("'exploration' is required, as the exploration's number");
  return value;
}

/** The conversation's project's open exploration `number`; unknown, another project's, converted or set aside is an error, and nothing is done. */
async function openExplorationOf({ service, ownerId, slug }: ToolContext, number: number): Promise<Exploration> {
  const { project, explorations } = await service.explorations(ownerId, slug);
  const exploration = explorations.find((candidate) => candidate.number === number && candidate.projectId === project.id);
  if (!exploration) throw new NotFoundError(`No exploration #${number} on this project`);
  if (exploration.status !== "open") throw new WriteProposalInputError(`Exploration #${number} is ${exploration.status}: only an open exploration takes a message or an analysis`);
  return exploration;
}

const executeAnswerExploration = executeTool<{ number: number; text: string }>(EXECUTE_ANSWER_EXPLORATION_TOOL, {
  description: "Post a message into an open exploration's conversation of the conversation's project now, exactly as the owner's message box does (an answer to the Explorer's clarification question, a follow-up…): the Explorer then answers it. Only when the owner explicitly asks for it. Returns status 'done', or 'error' (unknown exploration, converted or set aside, the Explorer is still answering…): then say nothing was posted.",
  properties: {
    exploration: { type: "number", description: "The exploration's number" },
    message: { type: "string", description: "The message to post, in the owner's words" },
  },
  target(_context, _project, args) {
    return { number: explorationNumberArg(args), text: writeProposalText(args, "message", MAX_EXPLORATION_MESSAGE) };
  },
  async alreadyHandled(context, _project, { number }) {
    await openExplorationOf(context, number);
    return undefined;
  },
  async execute(context, project, { number, text }) {
    // askExplorationAction: the owner's message, then the Explorer's reply.
    await context.service.askExploration(context.ownerId, context.slug, number, text);
    runLater(context, () => context.service.answerExploration(context.ownerId, context.slug, number));
    return { message: `Message posted in Exploration #${number} — the Explorer is answering.`, href: `/projects/${project.slug}/explore/${number}`, number };
  },
});

const executeRelaunchExplorationAnalysis = executeTool<{ number: number }>(EXECUTE_RELAUNCH_EXPLORATION_ANALYSIS_TOOL, {
  description: "Relaunch an open exploration's deep analysis now, with the question, angles, model and ceiling of its latest analysis, exactly as the owner's launch form does. Only when the owner explicitly asks for it. Returns status 'done', or 'error' (unknown exploration, converted or set aside, no earlier analysis, one is running already, no runner…): then say it failed.",
  properties: { exploration: { type: "number", description: "The exploration's number" } },
  target(_context, _project, args) {
    return { number: explorationNumberArg(args) };
  },
  async alreadyHandled(context, _project, { number }) {
    const { analysis } = await openExplorationOf(context, number);
    if (!analysis) throw new WriteProposalInputError(`Exploration #${number} has no analysis to relaunch`);
    return undefined;
  },
  async execute(context, project, { number }) {
    const { analysis } = await openExplorationOf(context, number);
    if (!analysis) throw new WriteProposalInputError(`Exploration #${number} has no analysis to relaunch`);
    // launchAnalysisAction: the launch form, prefilled with the analysis being repeated.
    await context.service.launchExplorationAnalysis(context.ownerId, context.slug, number, {
      question: analysis.question,
      angles: analysis.angles,
      model: analysis.model,
      maxBudgetUsd: analysis.maxBudgetUsd,
      ...(analysis.kind ? { kind: analysis.kind } : {}),
    });
    return { message: `Exploration #${number}'s analysis relaunched — its report lands in the conversation.`, href: `/projects/${project.slug}/explore/${number}`, number };
  },
});

/**
 * A delete tool: never deletes. It checks the target on the conversation's
 * project (unknown, another project's or one that cannot be deleted is a tool
 * error, and no card shows), then returns the card naming it; only the
 * owner's click on its confirm calls the delete Server Action.
 */
function deleteTool(name: string, spec: { description: string; property: "mission" | "exploration"; card(context: ToolContext, project: Project, args: Record<string, unknown>): Promise<WriteProposalCard> }): AssistantTool {
  return {
    definition: {
      name,
      description: spec.description,
      parameters: {
        type: "object",
        properties: {
          project: { type: "string", description: "The conversation's project, by slug or name; omit it for the conversation's" },
          [spec.property]: { type: "number", description: `The ${spec.property}'s number` },
        },
        required: [spec.property],
        additionalProperties: false,
      },
    },
    async run(context, args): Promise<AssistantProposal> {
      const { project } = await context.service.workspace(context.ownerId, context.slug);
      checkWriteTarget(project, args);
      return { kind: "write", card: await spec.card(context, project, args) };
    },
  };
}

const executeDeleteMission = deleteTool(EXECUTE_DELETE_MISSION_TOOL, {
  description: "Delete one of the conversation's project's missions permanently, with its attachments, when the owner explicitly asks for it. Shows a card naming the mission; nothing is deleted until the owner confirms it. A mission with merged code or in a release cannot be deleted: the tool then returns an error saying why, and no card shows.",
  property: "mission",
  async card({ service, ownerId, slug }, project, args) {
    const view = await service.workspace(ownerId, slug);
    const mission = missionOf(view, missionNumberArg(args));
    const refusal = missionDeleteRefusal(mission, view.releases.filter((release) => release.projectId === project.id));
    if (refusal) throw new WriteProposalInputError(refusal);
    return buildDeleteCard(project, "delete_mission", { number: mission.number, title: mission.title });
  },
});

const executeDeleteExploration = deleteTool(EXECUTE_DELETE_EXPLORATION_TOOL, {
  description: "Delete one of the conversation's project's explorations permanently, with its images, when the owner explicitly asks for it. Shows a card naming the exploration; nothing is deleted until the owner confirms it. An exploration that became a mission cannot be deleted: the tool then returns an error saying why, and no card shows.",
  property: "exploration",
  async card({ service, ownerId, slug }, project, args) {
    const number = explorationNumberArg(args);
    const { explorations } = await service.explorations(ownerId, slug);
    const exploration = explorations.find((candidate) => candidate.number === number && candidate.projectId === project.id);
    if (!exploration) throw new NotFoundError(`No exploration #${number} on this project`);
    if (exploration.status === "converted" || exploration.mission) throw new WriteProposalInputError(`Exploration #${number} already became Mission #${exploration.mission?.number ?? "?"}; it cannot be deleted`);
    return buildDeleteCard(project, "delete_exploration", { number, title: exploration.title });
  },
});

/** The project's knowledge_update decision `key` (id or list_attention key), open or answered; it belongs to a release, not a mission. */
function knowledgeUpdateOf(view: ProjectView, key: string): { decision: Decision } {
  const id = key.replace(/^decision:/, "");
  const decision = [...view.openDecisions, ...view.resolvedDecisions].find((candidate) => candidate.id === id && candidate.projectId === view.project.id);
  if (!decision) throw new NotFoundError(`No decision '${id}' on this project; call list_attention for the current keys`);
  if (decision.kind !== "knowledge_update") throw new WriteProposalInputError(`A '${decision.kind}' decision is not answered with ${EXECUTE_ANSWER_KNOWLEDGE_UPDATE_TOOL}`);
  return { decision };
}

const TOOLS: AssistantTool[] = [
  {
    definition: { name: "get_project_state", description: "The project's state: name, health, missions per status, decisions waiting, next release.", parameters: NO_ARGUMENTS },
    async run({ service, ownerId, slug }) {
      const view = await service.workspace(ownerId, slug);
      const byStatus: Record<string, number> = {};
      for (const mission of view.missions) byStatus[mission.status] = (byStatus[mission.status] ?? 0) + 1;
      return {
        name: view.project.name,
        description: view.project.description,
        status: view.project.status,
        summary: view.summary,
        missionsByStatus: byStatus,
        openDecisions: view.openDecisions.length,
        nextRelease: view.nextRelease ? { version: view.nextRelease.version, status: view.nextRelease.status, missions: view.nextRelease.missionIds.length } : null,
      };
    },
  },
  {
    definition: { name: "get_brief_and_knowledge", description: "The project's brief and its knowledge document.", parameters: NO_ARGUMENTS },
    async run({ service, ownerId, slug }) {
      const { project } = await service.workspace(ownerId, slug);
      return { brief: clip(project.brief, TEXT_CHARS.brief) ?? "", knowledge: clip(project.knowledge, TEXT_CHARS.knowledge) ?? "" };
    },
  },
  {
    definition: { name: "list_missions", description: "The project's missions, newest first: number, title, type, status, priority.", parameters: NO_ARGUMENTS },
    async run({ service, ownerId, slug }) {
      const { missions } = await service.workspace(ownerId, slug);
      const sorted = [...missions].sort((a, b) => b.number - a.number);
      return {
        total: sorted.length,
        missions: sorted.slice(0, LIST_LIMIT).map((mission) => ({ number: mission.number, title: mission.title, type: mission.type, status: mission.status, priority: mission.priority })),
      };
    },
  },
  {
    definition: {
      name: "get_mission",
      description: "One mission of the project: its request, spec, status, open questions, recent runs and cost.",
      parameters: { type: "object", properties: { number: { type: "integer", description: "The mission number, as in Mission #12" } }, required: ["number"], additionalProperties: false },
    },
    async run({ service, ownerId, slug }, args) {
      const view = await service.missionView(ownerId, slug, missionNumber(args));
      const { mission } = view;
      return {
        number: mission.number,
        title: mission.title,
        type: mission.type,
        status: mission.status,
        priority: mission.priority,
        request: clip(mission.request, TEXT_CHARS.request),
        spec: mission.spec ? { summary: mission.spec.summary, acceptanceCriteria: mission.spec.acceptanceCriteria, impactedAreas: mission.spec.impactedAreas } : null,
        waiting: mission.waiting ?? null,
        decisions: view.decisions.map((decision) => ({ question: decision.question, status: decision.status, answer: decision.answer ?? null })),
        runs: view.runs.slice(0, 10).map((run) => ({ role: run.role, status: run.status, summary: runSummaryText(run.summary), error: run.error, startedAt: run.startedAt })),
        usage: usageLine(view.usage.total),
      };
    },
  },
  {
    definition: {
      name: "get_exploration",
      description: "One exploration of the project: its opening question, status, activity, what is expected next, the conversation, the Explorer's proposals and any drafted mission.",
      parameters: { type: "object", properties: { number: { type: "integer", description: "The exploration number, as in Exploration #3" } }, required: ["number"], additionalProperties: false },
    },
    async run({ service, ownerId, slug }, args) {
      const number = missionNumber(args, "exploration");
      // Read through the listing: opening one for display may settle a stuck analysis, which writes.
      const { explorations } = await service.explorations(ownerId, slug);
      const exploration = explorations.find((candidate) => candidate.number === number);
      if (!exploration) throw new NotFoundError(`Exploration #${number} not found`);
      const { draft } = exploration;
      return {
        number: exploration.number,
        title: exploration.title,
        status: exploration.status,
        activity: exploration.activity ?? null,
        nextAction: exploration.nextAction ?? null,
        mission: exploration.mission?.number ?? null,
        failure: exploration.failure ?? null,
        createdAt: exploration.createdAt,
        updatedAt: exploration.updatedAt,
        messages: exploration.messages.map((message) => ({
          author: message.author,
          at: message.at,
          text: message.content,
          ...(message.proposal ? { proposal: { question: message.proposal.question, angles: message.proposal.angles, outcome: message.proposal.outcome ?? null } } : {}),
        })),
        draft: draft ? { title: draft.title, request: draft.request, acceptanceCriteria: draft.acceptanceCriteria, impactedAreas: draft.impactedAreas, outOfScope: draft.outOfScope, recommendedMode: draft.recommendedMode ?? null, modeRationale: draft.modeRationale ?? null } : null,
      };
    },
  },
  {
    definition: { name: "list_open_decisions", description: "The decisions waiting for the owner on this project.", parameters: NO_ARGUMENTS },
    async run({ service, ownerId, slug }) {
      const { openDecisions, missions } = await service.workspace(ownerId, slug);
      const numbers = new Map(missions.map((mission) => [mission.id, mission.number]));
      return openDecisions.slice(0, LIST_LIMIT).map((decision) => ({
        kind: decision.kind,
        question: decision.question,
        mission: decision.missionId ? (numbers.get(decision.missionId) ?? null) : null,
        options: decision.options.map((option) => option.label),
        createdAt: decision.createdAt,
      }));
    },
  },
  {
    definition: { name: "list_attention", description: "What waits for the owner on this project (the Overview's Needs your attention): each item's key, category, title, mission number and explanation.", parameters: NO_ARGUMENTS },
    async run({ service, ownerId, slug, now }) {
      const items = projectAttentionItems(await service.workspace(ownerId, slug), now);
      return {
        total: items.length,
        items: items.slice(0, LIST_LIMIT).map((item) => ({ key: item.key, category: item.category, title: item.title, mission: item.mission?.number ?? null, explanation: item.explanation })),
      };
    },
  },
  {
    definition: { name: "list_open_explorations", description: "The explorations still in conversation: number, title, questions asked, what is expected next.", parameters: NO_ARGUMENTS },
    async run({ service, ownerId, slug }) {
      const { openExplorations } = await service.workspace(ownerId, slug);
      return openExplorations.slice(0, LIST_LIMIT).map((row) => ({ number: row.number, title: row.title, questions: row.questions, updatedAt: row.updatedAt, nextAction: row.nextAction ?? null }));
    },
  },
  {
    definition: { name: "get_costs", description: "What the project's agents spent, in total and by role.", parameters: NO_ARGUMENTS },
    async run({ service, ownerId, slug }) {
      const { usage } = await service.workspace(ownerId, slug);
      return { total: usageLine(usage.total), byRole: usage.byRole.map((entry) => ({ role: entry.role, ...usageLine(entry.usage) })) };
    },
  },
  {
    definition: {
      name: "get_recommendations",
      description: "The cost recommendations made on the project's merged missions, optionally for one mission.",
      parameters: { type: "object", properties: { number: { type: "integer", description: "Only this mission's recommendations" } }, additionalProperties: false },
    },
    async run({ service, ownerId, slug }, args) {
      const mission = args.number === undefined ? undefined : missionNumber(args);
      const listed = await service.recommendations(ownerId, { project: slug, ...(mission !== undefined ? { mission } : {}) });
      return listed.slice(0, LIST_LIMIT).map((item) => ({ mission: item.missionNumber, category: item.category, role: item.role ?? null, title: item.title, rationale: item.rationale, estimatedSavingsUsd: item.estimatedSavingsUsd ?? null }));
    },
  },
  {
    definition: {
      name: "list_releases",
      description: "The project's releases, newest first, past ones included: version, status, dates, the missions they shipped, their notes and GitHub link.",
      parameters: { type: "object", properties: { version: { type: "string", description: "Only this release (e.g. 0.8.0), with its full notes" } }, additionalProperties: false },
    },
    async run({ service, ownerId, slug }, args) {
      const { releases, missions } = await service.workspace(ownerId, slug);
      const numbers = new Map(missions.map((mission) => [mission.id, { number: mission.number, title: mission.title }]));
      const version = optionalText(args, "version", TEXT_CHARS.title)?.replace(/^v/i, "");
      const sorted = [...releases].sort((a, b) => (b.releasedAt ?? b.createdAt).localeCompare(a.releasedAt ?? a.createdAt));
      const selected = version ? sorted.filter((release) => release.version.replace(/^v/i, "") === version) : sorted;
      if (version && selected.length === 0) throw new NotFoundError(`No release ${version} on this project; call list_releases for the versions`);
      return {
        total: releases.length,
        releases: selected.slice(0, LIST_LIMIT).map((release) => ({
          version: release.version,
          status: release.status,
          createdAt: release.createdAt,
          releasedAt: release.releasedAt ?? null,
          missions: release.missionIds.map((id) => numbers.get(id) ?? null).filter(Boolean),
          notes: (version ? clip(release.notes, TEXT_CHARS.file) : clip(release.notes, TEXT_CHARS.notes)) ?? null,
          githubUrl: release.githubUrl ?? null,
        })),
      };
    },
  },
  {
    definition: {
      name: "list_repository_files",
      description: "The files of the project's GitHub repository on its default branch (noise such as images and lockfiles left out), optionally under one directory. Returns status 'no_repository' when Kairen cannot read it.",
      parameters: { type: "object", properties: { directory: { type: "string", description: "Only the files under this directory, e.g. src/app" } }, additionalProperties: false },
    },
    async run({ service, ownerId, slug }, args) {
      const reader = await service.repositoryReader(ownerId, slug);
      if (!reader) return { status: "no_repository" };
      const directory = optionalText(args, "directory", TEXT_CHARS.path)?.replace(/^\/+|\/+$/g, "");
      const listed = await reader.github.listPaths(reader.branch, 8, 2000);
      const paths = directory ? listed.paths.filter((path) => path.startsWith(`${directory}/`)) : listed.paths;
      return { repository: reader.repository, branch: reader.branch, total: paths.length, paths: paths.slice(0, 300), truncated: listed.truncated || paths.length > 300 };
    },
  },
  {
    definition: {
      name: "read_repository_file",
      description: `One file of the project's GitHub repository, on its default branch unless a ref (branch, tag such as v0.8.0, or commit) is given. A file that fits in one answer comes back whole with its totalLines. A longer one comes back in parts of at most ${REPOSITORY_FILE_LIMITS.lines} lines (fewer when lines are long), with truncated: true, totalLines, returnedRange and nextRange: to read on, call again with start_line and end_line set to nextRange, until no nextRange is returned. Give 'pattern' instead to find the lines holding a text (a CSS class, a rule, a function name; case ignored) with ${REPOSITORY_FILE_LIMITS.context} lines around each, then read the range around the match you need. Returns status 'no_repository' when Kairen cannot read it, 'not_found' when the file does not exist, 'out_of_range' when the lines asked for are not in the file.`,
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "The file's path, as list_repository_files gives it" },
          ref: { type: "string", description: "A branch, tag or commit; absent: the default branch" },
          start_line: { type: "integer", description: "The first line to return, counting from 1; absent: the beginning of the file" },
          end_line: { type: "integer", description: "The last line to return, included; absent or past the end: as far as one answer holds" },
          pattern: { type: "string", description: "A text to find in the file instead of reading it: the matching lines with a few lines around each" },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
    async run({ service, ownerId, slug, files }, args) {
      const reader = await service.repositoryReader(ownerId, slug);
      const path = requiredText(args, "path", TEXT_CHARS.path).replace(/^\/+/, "");
      if (!reader) return { status: "no_repository" };
      const ref = optionalText(args, "ref", TEXT_CHARS.title) ?? reader.branch;
      const startLine = optionalLine(args, "start_line");
      const endLine = optionalLine(args, "end_line");
      const pattern = optionalText(args, "pattern", REPOSITORY_FILE_LIMITS.patternChars);
      const fetch = () => reader.github.getFile(path, ref);
      const file = await (files ? files.file({ repository: reader.repository, ref, path }, fetch) : fetch());
      if (!file) return { status: "not_found", path, ref };
      if (pattern) return { path, ref, ...searchFile(file.content, pattern) };
      return { path, ref, ...readFileRange(file.content, { startLine, endLine }) };
    },
  },
  {
    definition: { name: "list_recent_commits", description: "The latest commits on the project repository's default branch: message, date, link. Returns status 'no_repository' when Kairen cannot read it.", parameters: NO_ARGUMENTS },
    async run({ service, ownerId, slug }) {
      const reader = await service.repositoryReader(ownerId, slug);
      if (!reader) return { status: "no_repository" };
      const commits = await reader.github.listCommits(reader.branch, undefined, 30);
      return { branch: reader.branch, commits: commits.map((commit) => ({ message: commit.message, at: commit.at, url: commit.url })) };
    },
  },
  {
    definition: {
      name: "open_exploration",
      description: "Propose that the owner opens an exploration on a question. Shows a card the owner may accept; nothing is created by this call.",
      parameters: { type: "object", properties: { question: { type: "string", description: "The question to explore" } }, required: ["question"], additionalProperties: false },
    },
    async run(_context, args): Promise<AssistantProposal> {
      return { kind: "exploration", question: requiredText(args, "question", TEXT_CHARS.question) };
    },
  },
  {
    definition: {
      name: "prepare_mission",
      description: "Propose a mission for the owner to review. Shows a card the owner may accept; nothing is created by this call.",
      parameters: {
        type: "object",
        properties: { title: { type: "string", description: "A short mission title" }, request: { type: "string", description: "What to build, in the owner's terms" } },
        required: ["title", "request"],
        additionalProperties: false,
      },
    },
    async run(_context, args): Promise<AssistantProposal> {
      return { kind: "mission", title: requiredText(args, "title", TEXT_CHARS.title), request: requiredText(args, "request", TEXT_CHARS.request) };
    },
  },
  {
    definition: {
      name: "show_attention_item",
      description: "Show the owner one item of list_attention as a card they can act on (answer, merge, or open its page). You do not act: the owner clicks.",
      parameters: { type: "object", properties: { key: { type: "string", description: "The item's key, as list_attention gives it" } }, required: ["key"], additionalProperties: false },
    },
    // Recomputed from the project's state: nothing of the card comes from the model but the key.
    async run({ service, ownerId, slug, now }, args): Promise<AssistantProposal> {
      const key = requiredText(args, "key", TEXT_CHARS.title);
      const built = buildAttentionCard(await service.workspace(ownerId, slug), key, now);
      if (!built.found) throw new NotFoundError(`No attention item '${key}' on this project; call list_attention for the current keys`);
      return { kind: "attention", card: built.card };
    },
  },
  writeProposalTool(PROPOSE_CREATE_MISSION_TOOL, "create_mission", {
    description: "Propose creating a mission on the conversation's project. Shows a card whose button creates it, exactly as the '+ New mission' composer does, once the owner clicks; nothing is created by this call.",
    properties: { title: { type: "string", description: "A short mission title" }, request: { type: "string", description: "What to build, in the owner's terms" } },
  }),
  writeProposalTool(PROPOSE_CREATE_EXPLORATION_TOOL, "create_exploration", {
    description: "Propose opening an exploration on the conversation's project. Shows a card whose button opens it, exactly as the Exploration button does, once the owner clicks; nothing is created by this call.",
    properties: { question: { type: "string", description: "The question to explore" } },
  }),
  executeCreateMission,
  executeCreateExploration,
  executeAnswerDecision,
  executeProvideInstruction,
  executeRaiseCostLimit,
  executeResumeAutoMerge,
  executeMerge,
  executeAnswerKnowledgeUpdate,
  executeApproveRelease,
  executeAnswerExploration,
  executeRelaunchExplorationAnalysis,
  executeDeleteMission,
  executeDeleteExploration,
  {
    definition: {
      name: PROPOSE_ANSWER_DECISION_TOOL,
      description: `Propose answering one of the conversation's project's mission decisions (${ANSWERABLE_DECISION_KINDS.join(", ")}). Shows a card with the mission page's own answer buttons; nothing is answered until the owner clicks. Returns status 'already_handled' for a decision answered already, and 'desktop_only' for a knowledge_update, which the owner reviews on its desktop page: then say so.`,
      parameters: {
        type: "object",
        properties: {
          project: { type: "string", description: "The conversation's project, by slug or name; omit it for the conversation's" },
          decision: { type: "string", description: "The decision's id, or its list_attention key (decision:…)" },
        },
        required: ["decision"],
        additionalProperties: false,
      },
    },
    run: proposeAnswerDecision,
  },
  {
    definition: {
      name: PROPOSE_APPROVE_RELEASE_TOOL,
      description: "Propose approving the conversation's project's open release, the one awaiting approval. Shows a card whose button approves it, exactly as the Releases page's Publish button does, once the owner clicks; nothing is approved by this call. It fails when no release awaits approval.",
      parameters: {
        type: "object",
        properties: { project: { type: "string", description: "The conversation's project, by slug or name; omit it for the conversation's" } },
        required: [],
        additionalProperties: false,
      },
    },
    run: proposeApproveRelease,
  },
  {
    definition: {
      name: DRAW_MOCKUP_TOOL,
      description:
        "Ask Product Design to draw one screen of the project as an HTML mockup, from the conversation. Drawing a screen again under the same name makes its next version (Home v2). Returns the drawn mockup, or status 'unavailable' with the reason when no agent can draw: then say so to the owner.",
      parameters: {
        type: "object",
        properties: {
          screen: { type: "string", description: "The screen's name, as the owner would call it (Home, Settings)" },
          changes: { type: "string", description: "What the owner asked to change, for a new version of a screen" },
          previous_version: { type: "string", description: "The title of the earlier version to start from, if any" },
        },
        required: ["screen"],
        additionalProperties: false,
      },
    },
    run: drawMockupTool,
    // The model reads what was drawn, not its HTML.
    forModel(result) {
      const drawn = result as DrawMockupToolResult;
      if (drawn.status !== "drawn") return drawn;
      return { status: drawn.status, screen: drawn.screen, title: drawn.title, width: drawn.width, height: drawn.height, ...(drawn.version ? { version: `${drawn.screen} v${drawn.version}` } : {}) };
    },
  },
];

const PROPOSAL_TOOLS = new Set(["open_exploration", "prepare_mission", "show_attention_item", PROPOSE_CREATE_MISSION_TOOL, PROPOSE_CREATE_EXPLORATION_TOOL, PROPOSE_ANSWER_DECISION_TOOL, PROPOSE_APPROVE_RELEASE_TOOL, ...DELETE_TOOLS]);

/** The tools Veqi is offered. */
export const ASSISTANT_TOOL_NAMES: readonly string[] = TOOLS.map((tool) => tool.definition.name);

/** Runs one tool for the owner on the route's project; rejects with `NotFoundError` for what the owner does not own. */
export async function runAssistantTool(
  service: AssistantToolService,
  ownerId: string,
  slug: string,
  name: string,
  args: unknown,
  now = new Date().toISOString(),
  drawing?: AssistantDrawingContext,
  later?: LaterTask,
  files?: RepositoryFileCache,
): Promise<unknown> {
  const tool = TOOLS.find((candidate) => candidate.definition.name === name);
  if (!tool || (WRITE_ACCESS_TOOLS.has(name) && !veqiWriteAccessEnabled())) throw new Error(`Unknown tool '${name}'`);
  const record = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  return tool.run({ service, ownerId, slug, now, drawing, later, files }, record);
}

/**
 * Runs one execute tool on the owner's own press of an action button (a
 * Telegram attention card's), as the web's attention buttons act: the
 * `ren-write-access` flag decides what Veqi is offered, not what the owner
 * clicks. The delete tools are left out: they only show a card to confirm.
 * Every failure is an `error` result, as when Veqi calls the tool.
 */
export async function runOwnerExecuteTool(service: AssistantToolService, ownerId: string, slug: string, name: string, args: Record<string, unknown>, now = new Date().toISOString(), later?: LaterTask): Promise<ExecuteToolResult> {
  const tool = TOOLS.find((candidate) => candidate.definition.name === name);
  if (!tool || !EXECUTE_TOOLS.has(name) || DELETE_TOOLS.has(name)) throw new Error(`Unknown execute tool '${name}'`);
  return (await tool.run({ service, ownerId, slug, now, later }, { project: slug, ...args })) as ExecuteToolResult;
}

/** The project tools the Assistant is offered: the write-access ones only behind `ren-write-access`. */
export function assistantToolDefinitions(): StreamToolDefinition[] {
  return TOOLS.filter((tool) => !WRITE_ACCESS_TOOLS.has(tool.definition.name) || veqiWriteAccessEnabled()).map((tool) => tool.definition);
}

/** Whether a tool's result is a card for the owner (a proposal) rather than data for the model. */
export function isProposalTool(name: string): boolean {
  return PROPOSAL_TOOLS.has(name);
}

/**
 * One tool call of a project answer, as the conversation uses it: a proposal
 * comes back as `proposal` (a card), anything else as what the model reads,
 * with the mockup a `draw_mockup` call drew and kept.
 */
export async function runAssistantToolCall(
  service: AssistantToolService,
  ownerId: string,
  slug: string,
  name: string,
  args: unknown,
  now: string,
  drawing?: AssistantDrawingContext,
  later?: LaterTask,
  files?: RepositoryFileCache,
): Promise<{ proposal: AssistantProposal } | { result: unknown; mockup?: AssistantMockup }> {
  const result = await runAssistantTool(service, ownerId, slug, name, args, now, drawing, later, files);
  // propose_answer_decision's notices (already handled, desktop only) are read by the model, with no card.
  if (PROPOSAL_TOOLS.has(name) && !isAnswerDecisionNotice(result)) return { proposal: result as AssistantProposal };
  const mockup = name === DRAW_MOCKUP_TOOL ? mockupOf(result as DrawMockupToolResult) : undefined;
  return { result: resultForModel(name, result), ...(mockup ? { mockup } : {}) };
}

/** The screen a `draw_mockup` call names, or undefined for any other tool. */
export function drawingScreen(name: string, args: unknown): string | undefined {
  return name === DRAW_MOCKUP_TOOL ? screenOf(args) : undefined;
}

/** What the model reads of a tool's result. */
function resultForModel(name: string, result: unknown): unknown {
  const tool = TOOLS.find((candidate) => candidate.definition.name === name);
  return tool?.forModel ? tool.forModel(result) : result;
}

/** The screen a `draw_mockup` call names, as the thread says it ("" when it names none). */
function screenOf(args: unknown): string {
  const screen = args && typeof args === "object" ? (args as Record<string, unknown>).screen : undefined;
  return typeof screen === "string" ? screen.trim().slice(0, TEXT_CHARS.title) : "";
}

/** What the thread shows of a drawing: nothing when no agent could draw it, nor when it was not kept (no conversation), having no URL. */
function mockupOf(result: DrawMockupToolResult): AssistantMockup | undefined {
  if (result.status !== "drawn" || !result.versionId || !result.version) return undefined;
  const { versionId, screen, title, width, height, version } = result;
  return { id: versionId, screen, title, width, height, version };
}

/** The rule of show_attention_item, part of TOOL_RULES. */
export const ATTENTION_TOOL_RULE = `You act on an item of 'list_attention' only with an execute_* tool, and only when the owner explicitly asks you to; an item no execute_* tool of yours covers, you do not act on. To bring an item to the owner on your own initiative, or one you cannot act on, call 'show_attention_item' with its key: it shows a card the owner clicks to act. Never say that an item was answered, merged or handled unless an execute_* tool returned status 'done' for it.`;

/** The rule of the write tools, part of TOOL_RULES: execute_* on an explicit owner ask, propose_* for Veqi's own suggestions. */
export const WRITE_TOOL_RULE = `Execute tools (execute_*) act at once, with no confirmation: call one only when the owner explicitly asks for that action in this conversation ("create a mission: …", "open an exploration: …"), never on your own initiative. Propose tools (propose_*) show a card the owner clicks: use them for an action you suggest on your own initiative, or that the owner did not explicitly ask for. When the owner explicitly asks you to create a mission or open an exploration, call '${EXECUTE_CREATE_MISSION_TOOL}' or '${EXECUTE_CREATE_EXPLORATION_TOOL}' with this conversation's project if you have it, else '${PROPOSE_CREATE_MISSION_TOOL}' or '${PROPOSE_CREATE_EXPLORATION_TOOL}'. Never name another project. An execute tool returns status 'done' (give the owner the number it returns), 'already_handled' (tell the owner its message: nothing was changed) or 'error' (tell the owner it failed and why): never say an action was done unless its tool returned 'done'; after a propose_* card, nothing is done until the owner clicks. When the owner explicitly asks you to act on a mission's decision or merge, use the execute tool you have for it, with this conversation's project: '${EXECUTE_ANSWER_DECISION_TOOL}' to answer a decision with one of its options; '${EXECUTE_PROVIDE_INSTRUCTION_TOOL}' to send an instruction or a clarification's answer; '${EXECUTE_RAISE_COST_LIMIT_TOOL}' to give a mission more budget, with the amount the owner states ("give mission #12 5 more dollars"); '${EXECUTE_RESUME_AUTO_MERGE_TOOL}' to re-enable automatic merges; '${EXECUTE_MERGE_TOOL}' to merge or retry a merge. Never guess an option, an amount or a mission the owner did not give. When you suggest answering a mission's decision yourself, or have no execute tool, call '${PROPOSE_ANSWER_DECISION_TOOL}' with this conversation's project and the decision: it shows a card with the decision's own buttons, and nothing is answered until the owner clicks. If it returns 'already_handled' or 'desktop_only', tell the owner its message instead. When the owner asks you to approve the release, call '${PROPOSE_APPROVE_RELEASE_TOOL}' if you have it: it shows a card whose button approves the release once the owner clicks. When the owner explicitly asks you to delete a mission or an exploration, call '${EXECUTE_DELETE_MISSION_TOOL}' or '${EXECUTE_DELETE_EXPLORATION_TOOL}' with this conversation's project and its number: unlike the other execute tools, it only shows a card naming what would be deleted, and nothing is deleted until the owner confirms it there; never say it was deleted. If it returns an error (unknown, merged code, in a release, became a mission), tell the owner why it cannot be deleted.`;

/** The rule of the own-instructions tools, added to TOOL_RULES behind the `ren-write-access` flag. */

export { FORMATTING_RULES };

export const TOOL_RULES = `Tools: read tools show the project's current state; call them rather than guessing. 'list_releases' covers past releases as well as the next one; 'list_repository_files', 'read_repository_file' and 'list_recent_commits' read the project's GitHub repository: use them for any question about the code or the docs it holds, and say so when one returns 'no_repository'. 'open_exploration' and 'prepare_mission' only show the owner a card to accept: they create nothing, so never say that something was created. ${WRITE_TOOL_RULE} ${ATTENTION_TOOL_RULE} When the owner asks to see a screen, call '${DRAW_MOCKUP_TOOL}' with its name; if it returns 'unavailable', tell the owner no agent can draw it and why. Answer in plain text once you have what you need.`;


function pageItemLabel(item: AssistantPageItem): string {
  if (item.kind === "mission") return `Mission #${item.number}`;
  if (item.kind === "exploration") return `Exploration #${item.number}`;
  return `the idea ${JSON.stringify(item.id)}`;
}

/** The 'Current page' section appended to the system prompt when the owner asks from an item's page. */
export function pageContextSection(item: AssistantPageItem): string {
  return `Current page: the owner is viewing ${pageItemLabel(item)}. Treat a request that names no mission, exploration or idea as being about ${pageItemLabel(item)}. A mission, exploration or idea named in the request takes precedence over the page.`;
}

/** Kairen's rules for the Assistant: its role, its tools' rules and the answer format, before any personality or instructions. */
export function assistantRules(): string {
  return `${rolePrompts("assistant")[0]?.text ?? ""}\n\n${TOOL_RULES}\n\n${FORMATTING_RULES}`.trim();
}

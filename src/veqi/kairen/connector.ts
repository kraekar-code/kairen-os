import type { ModelGateway } from "@/lib/council/providers";
import type { AgentRuntime } from "@/lib/control-plane/agents/runtime";
import {
  assistantRules,
  assistantToolDefinitions,
  drawingScreen,
  EXECUTE_APPROVE_RELEASE_TOOL,
  EXECUTE_CREATE_MISSION_TOOL,
  EXECUTE_MERGE_TOOL,
  EXECUTE_RAISE_COST_LIMIT_TOOL,
  EXECUTE_RESUME_AUTO_MERGE_TOOL,
  EXECUTE_TOOLS,
  DRAW_MOCKUP_TOOL,
  isProposalTool,
  pageContextSection,
  runAssistantToolCall,
  type AssistantDrawingContext,
  type AssistantToolService,
  type LaterTask,
} from "@/lib/control-plane/assistant";
import { parsePageItem, type AssistantPageItem } from "@/lib/control-plane/assistant-wire";
import { repositoryFileCache } from "@/lib/control-plane/repository-file";
import type { AgentRun, Project, TokenUsage } from "@/lib/control-plane/domain/types";
import { NotFoundError, type ControlService } from "@/lib/control-plane/service";
import type { ControlStore } from "@/lib/control-plane/store/store";
import { addUsage, BUILT_IN_PRICES, EMPTY_USAGE, usageOfCall, type PriceTable } from "@/lib/control-plane/usage";
import { isAllowedEmail } from "@/lib/auth/access";
import { ideaSessionRules, launchedSessionRules, launchedSessionToolDefinitions, LAUNCHED_SESSION_TOOL_NAMES, PROPOSE_STACK_DEFINITION, runProposeStack, runUpdateBrief, UPDATE_BRIEF_DEFINITION, type IdeaSessionStore } from "@/lib/control-plane/idea-session-rules";
import { PROPOSE_STACK_TOOL, UPDATE_BRIEF_TOOL } from "@/lib/control-plane/project-brief";
import type { VerifiedIdentity } from "@/veqi/core/accounts";
import type { ConnectorSession, ConnectorTool, ConnectorTurn, ToolOutcome, VeqiConnector, VeqiUsage } from "@/veqi/core/connectors";
import type { VeqiAccessLevel, VeqiAccount } from "@/veqi/core/types";
import { creationWarning, emptyCreationLedger, recordCreation } from "./creation-check";
import { errorMessage } from "@/lib/error-message";

/**
 * Kairen, Veqi's first connected application. Its connector lends Veqi the
 * Assistant's project tools exactly as Kairen's own chat offers them (reads,
 * cards, `draw_mockup`, and the execute tools behind `ren-write-access` (`veqiWriteAccessEnabled`)), so
 * nothing the assistant could do in Kairen is lost, and records each answer
 * as an `assistant` run on the project, so its cost still shows in Kairen.
 * In an idea session (`IdeaSessionItem`) it lends the brief's tools instead,
 * or the launched project's read tools once the project is launched from it.
 *
 * It acts as the connection's subject, the Kairen owner: every tool goes
 * through `ControlService`, which refuses another owner's project or mission
 * (`NotFoundError`). Runs in-process today; the same contract can be served
 * over HTTP or MCP once Veqi runs on its own (docs/veqi/architecture.md).
 */

export const KAIREN_CONNECTOR_ID = "kairen";
/** Kairen users' identity provider in Veqi: the subject is the Kairen owner id. */
export const KAIREN_IDENTITY_PROVIDER = "kairen";
export const LIST_PROJECTS_TOOL = "list_projects";

/** The consequential actions: merging, releasing, spending more, re-enabling automatic merges. */
const EXECUTE_LEVEL: ReadonlySet<string> = new Set([EXECUTE_MERGE_TOOL, EXECUTE_APPROVE_RELEASE_TOOL, EXECUTE_RAISE_COST_LIMIT_TOOL, EXECUTE_RESUME_AUTO_MERGE_TOOL]);

/** The access level of each of the Assistant's tools. */
export function kairenToolAccess(name: string): VeqiAccessLevel {
  if (isProposalTool(name)) return "propose";
  if (EXECUTE_LEVEL.has(name)) return "execute";
  if (EXECUTE_TOOLS.has(name) || name === DRAW_MOCKUP_TOOL) return "write";
  return "read";
}

/** A signed-in Kairen user, as Kairen's session verified them. */
export interface KairenUser {
  id: string;
  email?: string | null;
  name?: string | null;
}

/**
 * The identity a Kairen session proves. Kairen's owner id for a Google account
 * is `google_<Google id>`, so it is that Google account too: both reach the
 * same Veqi account, whichever the user signs in with first.
 */
export function kairenIdentity(user: KairenUser): VerifiedIdentity {
  const google = /^google_(.+)$/.exec(user.id);
  return {
    provider: KAIREN_IDENTITY_PROVIDER,
    subject: user.id,
    ...(user.email ? { email: user.email } : {}),
    ...(user.name ? { displayName: user.name } : {}),
    ...(google ? { aliases: [{ provider: "google", subject: google[1] }] } : {}),
  };
}

/**
 * Whether Kairen still admits the account as this owner: the email it was
 * linked with is in `KAIREN_ALLOWED_EMAILS`, the list Kairen's own sign-in
 * checks. A device token or a Google sign-in never outlives Kairen's access.
 */
export function kairenAdmits(account: VeqiAccount, subject: string, allowedEmails: string | undefined): boolean {
  const identity = account.identities.find((candidate) => candidate.provider === KAIREN_IDENTITY_PROVIDER && candidate.subject === subject);
  return Boolean(identity) && isAllowedEmail(identity?.email ?? account.email, allowedEmails);
}

/** Where the user is, before Kairen's own rules. */
export const KAIREN_CONTEXT_NOTE = "## Kairen\nThe user is working in Kairen, their software development control center (projects, missions, explorations, releases, agents and codebases).";

const NO_PROJECT_NOTE = `## Kairen\nThe user's development projects live in Kairen. You are not inside one of them right now: '${LIST_PROJECTS_TOOL}' names them. To work on a project's missions, decisions or code, the user opens it in Kairen (or a page of it in the browser) and asks you there.`;

/** Kairen's pages a URL can be: a project, one of its missions or explorations. */
export function recognizeKairenUrl(url: URL, origins: Pick<ReadonlySet<string>, "has">): { workspace: string; item?: AssistantPageItem } | undefined {
  if (!origins.has(url.origin)) return undefined;
  const match = /^\/projects\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:\/(missions|explore)\/(\d+))?(?:\/|$)/.exec(url.pathname);
  if (!match) return undefined;
  const number = match[3] ? Number.parseInt(match[3], 10) : undefined;
  const item: AssistantPageItem | undefined = number && number > 0 ? { kind: match[2] === "missions" ? "mission" : "exploration", number } : undefined;
  return { workspace: match[1], ...(item ? { item } : {}) };
}

/** The "New idea with Veqi" conversation the turn belongs to: Kairen's item for a session, which has no project until it is launched. */
export interface IdeaSessionItem {
  kind: "idea_session";
  id: string;
}

const IDEA_SESSION_ID_CHARS = 200;

export function parseIdeaSessionItem(value: unknown): IdeaSessionItem | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { kind, id } = value as { kind?: unknown; id?: unknown };
  const trimmed = typeof id === "string" ? id.trim() : "";
  return kind === "idea_session" && trimmed && trimmed.length <= IDEA_SESSION_ID_CHARS ? { kind, id: trimmed } : undefined;
}

/** Veqi Focus: a conversation of the owner's tied to no single project, which may bring in several (`VeqiAppContext.workspaces`). */
export interface FocusItem {
  kind: "focus";
}

export function parseFocusItem(value: unknown): FocusItem | undefined {
  return value && typeof value === "object" && !Array.isArray(value) && (value as { kind?: unknown }).kind === "focus" ? { kind: "focus" } : undefined;
}

/** The card of a Focus turn: Kairen's proposal, with the project it acts on. */
export const FOCUS_PROPOSAL_CARD = "focus_proposal";
export interface FocusProposalPayload {
  project: string;
  proposal: unknown;
}

/** A screen drawn in Focus, kept with the answer (a record, not a decision). */
export const FOCUS_MOCKUP_CARD = "focus_mockup";

/** A file the owner attached in Focus, kept on its own user message (a record): its payload is a VeqiAttachment. */
export const FOCUS_ATTACHMENT_CARD = "focus_attachment";

/** Project tools Focus leaves out: explorations are not opened from Focus any more, the conversation is the exploration. */
export function focusOffersTool(name: string): boolean {
  return !/exploration/.test(name) || name === "get_exploration" || name === "list_open_explorations";
}

/** The `project` argument every project tool takes in Focus. */
export const PROJECT_ARGUMENT = "project";

/** A project tool's definition as Focus offers it: the same, with the project it reads or acts on as its first argument. */
export function withProjectArgument(definition: { name: string; description: string; parameters: unknown }): { name: string; description: string; parameters: Record<string, unknown> } {
  const parameters = (definition.parameters ?? {}) as { properties?: Record<string, unknown>; required?: string[] } & Record<string, unknown>;
  return {
    name: definition.name,
    description: definition.description,
    parameters: {
      ...parameters,
      type: "object",
      properties: { [PROJECT_ARGUMENT]: { type: "string", description: `The project's slug, as '${LIST_PROJECTS_TOOL}' gives it` }, ...(parameters.properties ?? {}) },
      required: [PROJECT_ARGUMENT, ...(parameters.required ?? []).filter((name) => name !== PROJECT_ARGUMENT)],
    },
  };
}

/**
 * The project a Focus tool call acts on. Mission creation takes the project of
 * the conversation's context first (the one project it was opened from), then
 * the one the call names, by slug or name; with neither it is an error to read,
 * never a mission without a project. Other tools act on the project they name.
 */
export function resolveToolProject<P extends Pick<Project, "slug" | "name">>(
  name: string,
  projects: ReadonlyArray<P>,
  inContext: ReadonlyArray<P>,
  requested: unknown,
): { ok: true; project: P } | { ok: false; message: string } {
  const named = typeof requested === "string" ? requested.trim() : "";
  const find = (value: string) => projects.find((project) => project.slug === value) ?? projects.find((project) => project.slug.toLowerCase() === value.toLowerCase() || project.name.toLowerCase() === value.toLowerCase());
  if (name === EXECUTE_CREATE_MISSION_TOOL && inContext.length === 1) return { ok: true, project: inContext[0] };
  if (!named) {
    return name === EXECUTE_CREATE_MISSION_TOOL
      ? { ok: false, message: `A project is required to create a mission: ask the owner which project it is for ('${LIST_PROJECTS_TOOL}' lists them), then call again with its slug` }
      : { ok: false, message: `Unknown project '': call '${LIST_PROJECTS_TOOL}' for the user's projects` };
  }
  const project = find(named);
  if (!project) return { ok: false, message: `Unknown project '${named}': call '${LIST_PROJECTS_TOOL}' for the user's projects` };
  return { ok: true, project };
}

/** Kairen's rules in Focus, after the Assistant's own: which projects exist, which the user brought in, and how a mission comes out of the conversation. */
export function focusRules(projects: ReadonlyArray<Pick<Project, "slug" | "name">>, inContext: ReadonlyArray<Pick<Project, "slug" | "name">>): string {
  const named = (list: ReadonlyArray<Pick<Project, "slug" | "name">>) => list.map((project) => `- ${project.name} (\`${project.slug}\`)`).join("\n");
  return [
    "## Veqi Focus",
    "The user is in Veqi Focus, Kairen's main conversation space: they think through ideas with you, analyse code and products, look at screens, and turn what is agreed into missions. It replaces the explorations: never propose to open one.",
    `Every project tool takes '${PROJECT_ARGUMENT}', the project's slug: call it on each project the question involves, and cross what they return when several are concerned. Name the project whenever an answer is about one.`,
    inContext.length ? `The user brought these projects into the conversation; questions that name no project are about them:\n${named(inContext)}` : "The user brought no project into the conversation: infer the project from what they say, and ask when it is ambiguous.",
    projects.length ? `All of the user's projects:\n${named(projects)}` : "The user has no project in Kairen yet.",
    "When an idea is ready to be built, call 'prepare_mission' on its project: a short title, and a request that stands on its own (the problem, what to build, then '### Acceptance criteria' as a list of observable checks and '### Out of scope'). It shows a card the user edits and confirms; nothing is created before.",
  ].join("\n\n");
}

/** What a turn's model calls are recorded against: the owner, the project and its run when there is one, and why the call was made. */
export interface KairenTurn {
  ownerId: string;
  projectId?: string;
  runId?: string;
  purpose: string;
}

/** Where a turn's calls go, shared with the model's call records (`trace`). */
export interface KairenTurnRegistry {
  set(conversationId: string, turn: KairenTurn): void;
  get(conversationId: string): KairenTurn | undefined;
  delete(conversationId: string): void;
}

export function createTurnRegistry(): KairenTurnRegistry {
  const turns = new Map<string, KairenTurn>();
  return { set: (id, turn) => void turns.set(id, turn), get: (id) => turns.get(id), delete: (id) => void turns.delete(id) };
}

export interface KairenConnectorOptions {
  service: AssistantToolService & Pick<ControlService, "listProjects">;
  store: Pick<ControlStore, "saveRun" | "saveMockupVersion"> & IdeaSessionStore;
  agents: Pick<AgentRuntime, "resolve">;
  gateway: Pick<ModelGateway, "registry">;
  /** Whether Kairen admits this account as the owner `subject` (`kairenAdmits`). */
  admits: (account: VeqiAccount, subject: string) => boolean;
  /** Kairen's own origins, whose pages the connector recognises. */
  origins: Pick<ReadonlySet<string>, "has">;
  turns: KairenTurnRegistry;
  /**
   * Whether each answer is recorded as an `assistant` run on the project (in
   * process: the turn's model calls are Kairen's). Off when Kairen serves the
   * tools over MCP to Veqi's service, which runs and pays for the turn.
   */
  recordRuns?: boolean;
  prices?: PriceTable;
  later?: LaterTask;
  now?: () => string;
  newId?: () => string;
}

export function createKairenConnector(options: KairenConnectorOptions): VeqiConnector {
  const now = options.now ?? (() => new Date().toISOString());
  const newId = options.newId ?? (() => crypto.randomUUID());
  const prices = options.prices ?? BUILT_IN_PRICES;
  const { service, store } = options;

  /** Whether the project has a mission of this number, as the owner's workspace reads now. */
  async function missionExists(ownerId: string, slug: string, number: number): Promise<boolean> {
    const { project, missions } = await service.workspace(ownerId, slug);
    return missions.some((mission) => mission.projectId === project.id && mission.number === number);
  }

  async function projectSession(turn: ConnectorTurn, project: Project, item: AssistantPageItem | undefined): Promise<ConnectorSession> {
    const ownerId = turn.connection.subject;
    const resolution = options.agents.resolve(project, "assistant");
    const run: AgentRun = {
      id: newId(),
      projectId: project.id,
      role: "assistant",
      agentId: resolution.ok ? resolution.agent.id : "veqi",
      model: turn.modelId,
      status: "running",
      activity: "Answering a question",
      startedAt: now(),
    };
    const recordRuns = options.recordRuns ?? true;
    if (recordRuns) {
      await store.saveRun(run);
      options.turns.set(turn.conversationId, { runId: run.id, projectId: project.id, ownerId, purpose: "assistant_turn" });
    }

    // Product Design's drawings count in the answer's run, with Veqi's own turns.
    let drawingUsage: TokenUsage = EMPTY_USAGE;
    const drawing: AssistantDrawingContext = {
      agents: options.agents,
      messages: turn.messages,
      signal: turn.signal,
      onUsage: (call) => {
        drawingUsage = addUsage(drawingUsage, usageOfCall(call, prices));
      },
      versions: { store, conversationId: turn.conversationId, newId, now },
    };
    const created = emptyCreationLedger();
    // Paging through a repository file in this turn fetches it once.
    const files = repositoryFileCache();
    const tools: ConnectorTool[] = assistantToolDefinitions().map((definition) => ({ definition: { ...definition, parameters: definition.parameters as Record<string, unknown> }, access: kairenToolAccess(definition.name) }));

    return {
      instructions: `${KAIREN_CONTEXT_NOTE}\n\n${assistantRules()}`,
      ...(item ? { contextNote: pageContextSection(item) } : {}),
      tools,
      before(name, args) {
        const screen = drawingScreen(name, args);
        return screen === undefined ? undefined : { connector: KAIREN_CONNECTOR_ID, name: "drawing", data: { screen } };
      },
      async invoke(name, args) {
        const screen = drawingScreen(name, args);
        try {
          const outcome = await runAssistantToolCall(service, ownerId, project.slug, name, args, now(), drawing, options.later, files);
          if ("proposal" in outcome) return { kind: "card", card: { type: "assistant_proposal", payload: outcome.proposal } };
          recordCreation(created, name, { kind: "result", content: outcome.result });
          const events = screen === undefined ? [] : [{ connector: KAIREN_CONNECTOR_ID, name: "drawn", data: { screen, ...(outcome.mockup ? { mockup: outcome.mockup } : {}) } }];
          return { kind: "result", content: outcome.result, events };
        } catch (error) {
          const message = `${error instanceof Error ? error.name : "Error"}: ${errorMessage(error)}`;
          recordCreation(created, name, { kind: "error", message });
          return { kind: "error", message, ...(screen === undefined ? {} : { events: [{ connector: KAIREN_CONNECTOR_ID, name: "drawn", data: { screen } }] }) };
        }
      },
      review: (answer) => creationWarning(answer, created, (number) => missionExists(ownerId, project.slug, number)),
      async finish({ usage, error }) {
        if (!recordRuns) return;
        options.turns.delete(turn.conversationId);
        const total = usage.reduce((sum, entry) => addUsage(sum, usageOfVeqi(entry, prices)), drawingUsage);
        const recorded = total.calls > 0 ? total : undefined;
        await store.saveRun(error === undefined ? { ...run, status: "succeeded", summary: "Answered", usage: recorded, finishedAt: now() } : { ...run, status: "failed", error, usage: recorded, finishedAt: now() });
      },
    };
  }

  /**
   * A turn of the owner's idea session. Before the launch: the product
   * partner's rules and the brief, and the brief's tools on the session.
   * After it: the launched project's read tools. No run is stored (the
   * session's calls are recorded against the owner, and the launched
   * project), as there is none to answer for.
   */
  async function ideaSession(turn: ConnectorTurn, sessionId: string): Promise<ConnectorSession> {
    const ownerId = turn.connection.subject;
    const session = await store.getIdeaSession(ownerId, sessionId);
    if (!session) return { instructions: `${KAIREN_CONTEXT_NOTE}\nThis idea session is not one of the user's: say so if they ask about it.`, tools: [], invoke: async () => ({ kind: "error", message: "Idea session not found" }) };
    const slug = session.launch?.status === "launched" ? session.launch.state.project?.slug : undefined;
    // A project deleted since leaves the conversation as it was before the launch.
    const launched = slug
      ? await service.workspace(ownerId, slug).then(
          (view) => view.project,
          (error: unknown) => {
            if (error instanceof NotFoundError) return undefined;
            throw error;
          },
        )
      : undefined;
    const recordRuns = options.recordRuns ?? true;
    if (recordRuns) options.turns.set(turn.conversationId, { ownerId, ...(launched ? { projectId: launched.id } : {}), purpose: "idea_session_turn" });
    const finish = async () => {
      if (recordRuns) options.turns.delete(turn.conversationId);
    };
    const failed = (error: unknown): ToolOutcome => ({ kind: "error", message: `${error instanceof Error ? error.name : "Error"}: ${errorMessage(error)}` });

    if (launched) {
      return {
        instructions: `${KAIREN_CONTEXT_NOTE}\n\n${launchedSessionRules(launched.name)}`,
        tools: launchedSessionToolDefinitions().map((definition) => ({ definition: { ...definition, parameters: definition.parameters as Record<string, unknown> }, access: "read" })),
        async invoke(name, args) {
          if (!LAUNCHED_SESSION_TOOL_NAMES.includes(name)) return { kind: "error", message: `Unknown tool '${name}'` };
          try {
            const outcome = await runAssistantToolCall(service, ownerId, launched.slug, name, args, now());
            return "proposal" in outcome ? { kind: "error", message: `Unknown tool '${name}'` } : { kind: "result", content: outcome.result };
          } catch (error) {
            return failed(error);
          }
        },
        finish,
      };
    }
    return {
      instructions: `${KAIREN_CONTEXT_NOTE}\n\n${ideaSessionRules(session.brief)}`,
      tools: [UPDATE_BRIEF_DEFINITION, PROPOSE_STACK_DEFINITION].map((definition) => ({ definition: { ...definition, parameters: definition.parameters as Record<string, unknown> }, access: "write" })),
      async invoke(name, args) {
        try {
          if (name === UPDATE_BRIEF_TOOL) return { kind: "result", content: await runUpdateBrief(store, ownerId, sessionId, args, now(), newId) };
          if (name === PROPOSE_STACK_TOOL) return { kind: "result", content: await runProposeStack(store, ownerId, sessionId, args, now()) };
          return { kind: "error", message: `Unknown tool '${name}'` };
        } catch (error) {
          return failed(error);
        }
      },
      finish,
    };
  }

  /**
   * A Veqi Focus turn: the Assistant's project tools on any of the owner's
   * projects (each call names its project, `ControlService` refuses another
   * owner's), crossed as the question needs. The turn is recorded as an
   * `assistant` run on the first project brought in, else the first one a
   * tool reached; a turn that reached none is recorded against the owner only.
   */
  async function focusSession(turn: ConnectorTurn, workspaces: readonly string[]): Promise<ConnectorSession> {
    const ownerId = turn.connection.subject;
    const projects = await service.listProjects(ownerId);
    const bySlug = new Map(projects.map((project) => [project.slug, project]));
    const inContext = workspaces.map((slug) => bySlug.get(slug)).filter((project): project is Project => Boolean(project));
    const recordRuns = options.recordRuns ?? true;
    let run: AgentRun | undefined;
    if (recordRuns) options.turns.set(turn.conversationId, { ownerId, purpose: "veqi_focus_turn" });
    async function ensureRun(project: Project): Promise<void> {
      if (run || !recordRuns) return;
      const resolution = options.agents.resolve(project, "assistant");
      run = { id: newId(), projectId: project.id, role: "assistant", agentId: resolution.ok ? resolution.agent.id : "veqi", model: turn.modelId, status: "running", activity: "Answering in Veqi Focus", startedAt: now() };
      await store.saveRun(run);
      options.turns.set(turn.conversationId, { runId: run.id, projectId: project.id, ownerId, purpose: "assistant_turn" });
    }
    if (inContext[0]) await ensureRun(inContext[0]);

    let drawingUsage: TokenUsage = EMPTY_USAGE;
    const drawing: AssistantDrawingContext = {
      agents: options.agents,
      messages: turn.messages,
      signal: turn.signal,
      onUsage: (call) => {
        drawingUsage = addUsage(drawingUsage, usageOfCall(call, prices));
      },
      // An incognito conversation keeps no drawing: it is shown, never saved as a version.
      ...(turn.ephemeral ? {} : { versions: { store, conversationId: turn.conversationId, newId, now } }),
    };
    const tools: ConnectorTool[] = [
      { access: "read", definition: { name: LIST_PROJECTS_TOOL, description: "The user's Kairen projects: slug, name and whether Kairen can read its repository.", parameters: { type: "object", properties: {}, additionalProperties: false } } },
      ...assistantToolDefinitions()
        .filter((definition) => focusOffersTool(definition.name))
        .map((definition) => ({ definition: withProjectArgument(definition), access: kairenToolAccess(definition.name) })),
    ];
    const created = emptyCreationLedger();
    const touched = new Set<string>();
    // Paging through a repository file in this turn fetches it once.
    const files = repositoryFileCache();
    const failed = (error: unknown): string => `${error instanceof Error ? error.name : "Error"}: ${errorMessage(error)}`;

    return {
      instructions: `${KAIREN_CONTEXT_NOTE}\n\n${assistantRules()}\n\n${focusRules(projects, inContext)}`,
      tools,
      before(name, args) {
        const screen = drawingScreen(name, args);
        return screen === undefined ? undefined : { connector: KAIREN_CONNECTOR_ID, name: "drawing", data: { screen } };
      },
      async invoke(name, args) {
        if (name === LIST_PROJECTS_TOOL) return { kind: "result", content: projects.map((project) => ({ slug: project.slug, name: project.name, repository: project.repository ? `${project.repository.owner}/${project.repository.name}` : null })) };
        const { [PROJECT_ARGUMENT]: requested, ...rest } = args;
        const resolved = resolveToolProject(name, projects, inContext, requested);
        if (!resolved.ok) {
          if (name === EXECUTE_CREATE_MISSION_TOOL) recordCreation(created, name, { kind: "error", message: resolved.message });
          return { kind: "error", message: resolved.message };
        }
        const project = resolved.project;
        const screen = drawingScreen(name, rest);
        try {
          await ensureRun(project);
          // The write tools check the project they are given against the conversation's: hand them the resolved one.
          const outcome = await runAssistantToolCall(service, ownerId, project.slug, name, { ...rest, [PROJECT_ARGUMENT]: project.slug }, now(), drawing, options.later, files);
          if (name === EXECUTE_CREATE_MISSION_TOOL) touched.add(project.slug);
          recordCreation(created, name, "proposal" in outcome ? { kind: "card" } : { kind: "result", content: outcome.result });
          if ("proposal" in outcome) return { kind: "card", card: { type: FOCUS_PROPOSAL_CARD, payload: { project: project.slug, proposal: outcome.proposal } satisfies FocusProposalPayload } };
          const events = screen === undefined ? [] : [{ connector: KAIREN_CONNECTOR_ID, name: "drawn", data: { screen, project: project.slug, ...(outcome.mockup ? { mockup: outcome.mockup } : {}) } }];
          // A drawn screen stays in the conversation, shown again when it is reopened.
          return { kind: "result", content: outcome.result, events, ...(outcome.mockup ? { cards: [{ type: FOCUS_MOCKUP_CARD, payload: outcome.mockup }] } : {}) };
        } catch (error) {
          if (name === EXECUTE_CREATE_MISSION_TOOL) touched.add(project.slug);
          recordCreation(created, name, { kind: "error", message: failed(error) });
          return { kind: "error", message: failed(error), ...(screen === undefined ? {} : { events: [{ connector: KAIREN_CONNECTOR_ID, name: "drawn", data: { screen } }] }) };
        }
      },
      // A number is looked for on the projects a creation was tried on, else those brought in; with neither, it cannot be told.
      async review(answer) {
        const slugs = touched.size > 0 ? [...touched] : inContext.map((project) => project.slug);
        return creationWarning(answer, created, async (number) => {
          if (slugs.length === 0) return undefined;
          for (const slug of slugs) if (await missionExists(ownerId, slug, number)) return true;
          return false;
        });
      },
      async finish({ usage, error }) {
        if (!recordRuns) return;
        options.turns.delete(turn.conversationId);
        if (!run) return;
        const total = usage.reduce((sum, entry) => addUsage(sum, usageOfVeqi(entry, prices)), drawingUsage);
        const recorded = total.calls > 0 ? total : undefined;
        await store.saveRun(error === undefined ? { ...run, status: "succeeded", summary: "Answered in Veqi Focus", usage: recorded, finishedAt: now() } : { ...run, status: "failed", error, usage: recorded, finishedAt: now() });
      },
    };
  }

  function projectsSession(ownerId: string): ConnectorSession {
    return {
      instructions: NO_PROJECT_NOTE,
      tools: [
        {
          access: "read",
          definition: { name: LIST_PROJECTS_TOOL, description: "The user's Kairen projects: slug and name.", parameters: { type: "object", properties: {}, additionalProperties: false } },
        },
      ],
      async invoke(name) {
        if (name !== LIST_PROJECTS_TOOL) return { kind: "error", message: `Unknown tool '${name}'` };
        const projects = await service.listProjects(ownerId);
        return { kind: "result", content: projects.map((project) => ({ slug: project.slug, name: project.name })) };
      },
    };
  }

  return {
    id: KAIREN_CONNECTOR_ID,
    name: "Kairen",
    description: "Development projects, missions, explorations, releases, agents and codebases.",
    recognize: (url) => recognizeKairenUrl(url, options.origins),
    async open(turn) {
      // Kairen withdrew the user's access: Veqi does not reach Kairen for them either.
      if (!options.admits(turn.account, turn.connection.subject)) return { instructions: "## Kairen\nKairen no longer admits this account: if the user asks about Kairen, say they need to be given access to Kairen again.", tools: [], invoke: async () => ({ kind: "error", message: "Kairen access withdrawn" }) };
      const app = turn.context.app?.connector === KAIREN_CONNECTOR_ID ? turn.context.app : undefined;
      const idea = parseIdeaSessionItem(app?.item);
      if (idea) return ideaSession(turn, idea.id);
      if (app && parseFocusItem(app.item)) return focusSession(turn, app.workspaces ?? []);
      if (!app?.workspace) return projectsSession(turn.connection.subject);
      let project: Project;
      try {
        project = (await service.workspace(turn.connection.subject, app.workspace)).project;
      } catch (error) {
        // A project of another owner, or none by that slug, is not the user's: Veqi says so rather than reaching it.
        if (error instanceof NotFoundError) {
          const projects = projectsSession(turn.connection.subject);
          return { ...projects, instructions: `${NO_PROJECT_NOTE}\nThe project '${app.workspace}' is not one of the user's projects.` };
        }
        throw error;
      }
      return projectSession(turn, project, parsePageItem(app.item));
    },
  };
}

function usageOfVeqi(entry: VeqiUsage, prices: PriceTable): TokenUsage {
  return usageOfCall(
    { provider: entry.provider as Parameters<typeof usageOfCall>[0]["provider"], model: entry.model, inputTokens: entry.inputTokens, outputTokens: entry.outputTokens, cachedInputTokens: entry.cacheReadTokens, cacheWriteInputTokens: entry.cacheWriteTokens, ...(entry.webSearches ? { webSearches: entry.webSearches } : {}) },
    prices,
  );
}

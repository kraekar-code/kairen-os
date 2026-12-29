import type { AttentionItem } from "@/lib/control-plane/attention";
import { isReleaseRequest } from "@/lib/control-plane/domain/intake";
import { isTerminal } from "@/lib/control-plane/domain/mission-machine";
import type { Decision, DecisionKind, Exploration, Mission, Project } from "@/lib/control-plane/domain/types";
import { NotFoundError, ValidationError, type ControlService } from "@/lib/control-plane/service";

/**
 * What an app connected to Kairen (Claude) can do, over the service methods
 * the screens use: same ownership checks, same limits. It reads, hands work
 * in and answers the agents' questions. Merging, releasing, accepting work
 * the checks refused, spending more, cancelling and deleting are left out:
 * they stay on Kairen's screens, whatever a conversation asks for.
 */

export type ConnectorService = Pick<
  ControlService,
  "listProjects" | "attentionByProject" | "missionList" | "missionReport" | "submitRequest" | "answerDecision" | "explorations" | "exploration" | "startExploration" | "askExploration" | "ideas" | "saveIdea"
>;

export interface ToolContext {
  service: ConnectorService;
  ownerId: string;
  /** Kairen's address, for the links. */
  origin: string;
  /** Moves the project on once the answer is sent. */
  advance: (projectId: string) => void;
  /** Has the Explorer write its answer once the call has returned. */
  answerExploration: (slug: string, number: number) => void;
}

type Input = Record<string, unknown>;

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, object>; required?: string[]; additionalProperties: false };
  annotations: { readOnlyHint: boolean; destructiveHint: false; idempotentHint?: boolean; openWorldHint: boolean };
  run: (input: Input, context: ToolContext) => Promise<unknown>;
}

/** The questions about the work itself. Any other decision accepts, spends, merges or releases. */
export const ANSWERABLE_KINDS: readonly DecisionKind[] = ["clarification", "autopilot_question", "split", "duplicate"];
const MAX_REQUEST = 20_000;
const MAX_LISTED = 50;
const MAX_TEXT = 12_000;
const LAST_MESSAGES = 10;

const cut = (text: string, max = MAX_TEXT) => (text.length > max ? `${text.slice(0, max)}… (cut: the rest is in Kairen)` : text);

function text(input: Input, name: string, max: number): string {
  const value = input[name];
  if (typeof value !== "string" || !value.trim()) throw new ValidationError(`${name} is required`, name);
  if (value.length > max) throw new ValidationError(`${name} is too long: ${max} characters at most`, name);
  return value.trim();
}

function optional(input: Input, name: string, max: number): string | undefined {
  return input[name] === undefined || input[name] === null || input[name] === "" ? undefined : text(input, name, max);
}

function choice<T extends string>(input: Input, name: string, choices: readonly T[]): T | undefined {
  const value = input[name];
  if (value === undefined || value === null) return undefined;
  if (!choices.includes(value as T)) throw new ValidationError(`${name} must be one of ${choices.join(", ")}`, name);
  return value as T;
}

function integer(input: Input, name: string): number {
  const value = input[name];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new ValidationError(`${name} must be a positive whole number`, name);
  return value;
}

const slug = (input: Input) => text(input, "project", 200);

const page = (context: ToolContext, project: Pick<Project, "slug">, rest = "") => `${context.origin}/projects/${encodeURIComponent(project.slug)}${rest}`;
const missionUrl = (context: ToolContext, project: Pick<Project, "slug">, number: number) => page(context, project, `/missions/${number}`);
const explorationUrl = (context: ToolContext, project: Pick<Project, "slug">, number: number) => page(context, project, `/explore/${number}`);

const missionLine = (context: ToolContext, project: Project, mission: Mission) => ({
  number: mission.number,
  title: mission.title,
  status: mission.status,
  ...(mission.blocker ? { blocked: mission.blocker.message } : {}),
  ...(mission.waiting ? { waiting: mission.waiting.message } : {}),
  ...(mission.pullRequest ? { pullRequest: mission.pullRequest.url } : {}),
  updatedAt: mission.updatedAt,
  url: missionUrl(context, project, mission.number),
});

/** `cancel` is an option of some questions: it is not offered here. */
const openOptions = (decision: Pick<Decision, "options">) => decision.options.filter((option) => option.id !== "cancel");

const question = (decision: Decision) => ({
  decisionId: decision.id,
  question: decision.question,
  ...(decision.context ? { context: cut(decision.context, 4_000) } : {}),
  ...(ANSWERABLE_KINDS.includes(decision.kind)
    ? { answerHere: true, options: openOptions(decision), writtenAnswer: decision.allowFreeText }
    : { answerHere: false, why: "This decision is taken on the mission's page in Kairen" }),
});

const waitingItem = (context: ToolContext, item: AttentionItem) => ({
  title: item.title,
  explanation: item.explanation,
  since: item.at,
  ...(item.mission ? { mission: item.mission.number } : {}),
  answerHere: Boolean(item.mission && item.decision?.kind && ANSWERABLE_KINDS.includes(item.decision.kind)),
  url: new URL(item.href, context.origin).toString(),
});

const explorationLine = (context: ToolContext, project: Project, exploration: Exploration) => ({
  number: exploration.number,
  title: exploration.title,
  status: exploration.status,
  ...(exploration.mission ? { becameMission: exploration.mission.number } : {}),
  updatedAt: exploration.updatedAt,
  url: explorationUrl(context, project, exploration.number),
});

const PROJECT = { type: "string", description: "The project's slug, from list_projects" };
const MISSION = { type: "integer", minimum: 1, description: "The mission's number" };
const EXPLORATION = { type: "integer", minimum: 1, description: "The exploration's number" };

const schema = (properties: Record<string, object>, required: string[] = []): Tool["inputSchema"] => ({ type: "object", properties, ...(required.length ? { required } : {}), additionalProperties: false });
const READS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
/** Hands work to the agents, who go on with it on GitHub. */
const HANDS_IN = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;

export const TOOLS: readonly Tool[] = [
  {
    name: "list_projects",
    title: "List projects",
    description: "The person's Kairen projects, with how many things wait for them in each. Call it first: the other tools take a project's slug.",
    inputSchema: schema({}),
    annotations: READS,
    async run(_input, context) {
      const [projects, waiting] = await Promise.all([context.service.listProjects(context.ownerId), context.service.attentionByProject(context.ownerId)]);
      return {
        projects: projects
          .filter((project) => project.status !== "archived")
          .map((project) => ({ project: project.slug, name: project.name, description: cut(project.description, 500), status: project.status, waitingForYou: waiting[project.slug]?.length ?? 0, url: page(context, project) })),
      };
    },
  },
  {
    name: "list_waiting",
    title: "What is waiting for you",
    description: "What waits for the person in their projects: questions from the agents, approvals, blocked missions. answerHere says whether answer_question can settle it; everything else is decided in Kairen.",
    inputSchema: schema({ project: { ...PROJECT, description: "Only this project; every project without it" } }),
    annotations: READS,
    async run(input, context) {
      const only = optional(input, "project", 200);
      const waiting = await context.service.attentionByProject(context.ownerId);
      if (only && !Object.hasOwn(waiting, only)) throw new NotFoundError("Project not found");
      return { waiting: Object.entries(waiting).flatMap(([project, items]) => (only && project !== only ? [] : items.map((item) => ({ project, ...waitingItem(context, item) })))) };
    },
  },
  {
    name: "list_missions",
    title: "List missions",
    description: "A project's missions, the latest first: number, title, status, what holds them.",
    inputSchema: schema({ project: PROJECT, show: { type: "string", enum: ["open", "all"], description: "open (the default): neither released nor cancelled" } }, ["project"]),
    annotations: READS,
    async run(input, context) {
      const show = choice(input, "show", ["open", "all"]) ?? "open";
      const { project, missions } = await context.service.missionList(context.ownerId, slug(input));
      const shown = missions.filter((mission) => show === "all" || !isTerminal(mission.status)).reverse();
      return { total: shown.length, missions: shown.slice(0, MAX_LISTED).map((mission) => missionLine(context, project, mission)) };
    },
  },
  {
    name: "get_mission",
    title: "Read a mission",
    description: "One mission: the request, the specification, where it stands, the QA and review verdicts, the open questions and the latest events.",
    inputSchema: schema({ project: PROJECT, mission: MISSION }, ["project", "mission"]),
    annotations: READS,
    async run(input, context) {
      const { project, mission, decisions, activity } = await context.service.missionReport(context.ownerId, slug(input), integer(input, "mission"));
      return {
        ...missionLine(context, project, mission),
        request: cut(mission.request),
        mode: mission.track ?? "guided",
        ...(mission.spec ? { specification: { summary: cut(mission.spec.summary), acceptanceCriteria: mission.spec.acceptanceCriteria } } : {}),
        ...(mission.qa ? { qa: { verdict: mission.qa.verdict, summary: cut(mission.qa.summary, 2_000) } } : {}),
        ...(mission.review ? { review: { verdict: mission.review.verdict, summary: cut(mission.review.summary, 2_000) } } : {}),
        questions: decisions.filter((decision) => decision.status === "open").map(question),
        latest: activity.slice(0, LAST_MESSAGES).map(({ at, actor, message }) => ({ at, actor, message: cut(message, 500) })),
      };
    },
  },
  {
    name: "create_mission",
    title: "Create a mission",
    description:
      "Hands a piece of work to the Kairen agents: they specify it, build it on a branch, test and review it. It starts right away and uses the person's AI credit, so call it only when they asked for the mission. Write the request so it stands on its own: what to change, why, and what was agreed in this conversation. To think an idea through first, use start_exploration.",
    inputSchema: schema(
      {
        project: PROJECT,
        request: { type: "string", maxLength: MAX_REQUEST, description: "What to do, in full: the agents do not see this conversation" },
        mode: { type: "string", enum: ["guided", "pair"], description: "guided: the agents ask as they go. pair: the person builds it in their own Claude Code session. Leave it out for the project's own setting" },
      },
      ["project", "request"],
    ),
    annotations: HANDS_IN,
    async run(input, context) {
      const request = text(input, "request", MAX_REQUEST);
      // Such a text prepares a release, in the composer as here.
      if (isReleaseRequest(request)) throw new ValidationError("This reads as a request to release. Releases are made in Kairen, not from here; to describe a change instead, write it in more than one sentence", "request");
      const mode = choice(input, "mode", ["guided", "pair"]);
      const { project, result } = await context.service.submitRequest(context.ownerId, slug(input), request, [], mode === undefined ? undefined : mode === "guided" ? null : mode);
      context.advance(project.id);
      if (result.kind !== "mission") throw new ValidationError("Releases are made in Kairen, not from here", "request");
      return { created: true, mode: result.mission.track ?? "guided", ...missionLine(context, project, result.mission) };
    },
  },
  {
    name: "answer_question",
    title: "Answer an agent's question",
    description: "Gives the person's answer to a question an agent asked on a mission, which then goes on. Use only the answer the person gave: ask them when they have not. Read the question with get_mission first.",
    inputSchema: schema(
      {
        project: PROJECT,
        mission: MISSION,
        decisionId: { type: "string", description: "The question's decisionId, from get_mission" },
        option: { type: "string", description: "The id of the option chosen, when the question has options" },
        answer: { type: "string", maxLength: 8_000, description: "The answer in writing, when the question takes one" },
      },
      ["project", "mission", "decisionId"],
    ),
    annotations: HANDS_IN,
    async run(input, context) {
      const { project, mission, decisions } = await context.service.missionReport(context.ownerId, slug(input), integer(input, "mission"));
      const id = text(input, "decisionId", 200);
      const decision = decisions.find((candidate) => candidate.id === id);
      if (!decision) throw new NotFoundError("This mission has no such question");
      if (decision.status !== "open") throw new ValidationError("This question has been answered already", "decisionId");
      if (!ANSWERABLE_KINDS.includes(decision.kind)) throw new ValidationError(`This decision is taken in Kairen: ${missionUrl(context, project, mission.number)}`, "decisionId");
      const option = optional(input, "option", 200);
      if (option && !openOptions(decision).some((candidate) => candidate.id === option)) throw new ValidationError(`option must be one of ${openOptions(decision).map((candidate) => candidate.id).join(", ") || "none: write an answer"}`, "option");
      const answer = optional(input, "answer", 8_000);
      const { result } = await context.service.answerDecision(context.ownerId, decision.id, { ...(option ? { optionId: option } : {}), ...(answer ? { text: answer } : {}) });
      context.advance(project.id);
      return { answered: result.ok, message: result.message, url: missionUrl(context, project, mission.number) };
    },
  },
  {
    name: "list_explorations",
    title: "List explorations",
    description: "A project's explorations, the latest first: conversations with Kairen's Explorer, who reads the project's code before any mission exists.",
    inputSchema: schema({ project: PROJECT }, ["project"]),
    annotations: READS,
    async run(input, context) {
      const { project, explorations } = await context.service.explorations(context.ownerId, slug(input));
      const latest = [...explorations].sort((a, b) => b.number - a.number);
      return { total: latest.length, explorations: latest.slice(0, MAX_LISTED).map((exploration) => explorationLine(context, project, exploration)) };
    },
  },
  {
    name: "start_exploration",
    title: "Start an exploration",
    description: "Asks Kairen's Explorer a question about a project: it reads the code and answers in a minute or so. Nothing is built. It uses the person's AI credit. Read the answer with get_exploration.",
    inputSchema: schema({ project: PROJECT, question: { type: "string", maxLength: 8_000, description: "The question or the idea, in full: the Explorer does not see this conversation" } }, ["project", "question"]),
    annotations: HANDS_IN,
    async run(input, context) {
      const { project, exploration } = await context.service.startExploration(context.ownerId, slug(input), text(input, "question", 8_000));
      context.answerExploration(project.slug, exploration.number);
      return { started: true, ...explorationLine(context, project, exploration), next: "The Explorer is answering: read it with get_exploration in about a minute" };
    },
  },
  {
    name: "ask_exploration",
    title: "Go on with an exploration",
    description: "Asks the Explorer a further question in an exploration that exists. Read the answer with get_exploration.",
    inputSchema: schema({ project: PROJECT, exploration: EXPLORATION, question: { type: "string", maxLength: 8_000 } }, ["project", "exploration", "question"]),
    annotations: HANDS_IN,
    async run(input, context) {
      const { project, exploration } = await context.service.askExploration(context.ownerId, slug(input), integer(input, "exploration"), text(input, "question", 8_000));
      context.answerExploration(project.slug, exploration.number);
      return { asked: true, ...explorationLine(context, project, exploration), next: "The Explorer is answering: read it with get_exploration in about a minute" };
    },
  },
  {
    name: "get_exploration",
    title: "Read an exploration",
    description: "An exploration's latest messages, and whether the Explorer is still writing.",
    inputSchema: schema({ project: PROJECT, exploration: EXPLORATION }, ["project", "exploration"]),
    annotations: READS,
    async run(input, context) {
      const { project, exploration, answering, idea } = await context.service.exploration(context.ownerId, slug(input), integer(input, "exploration"));
      return {
        ...explorationLine(context, project, exploration),
        answering,
        ...(exploration.failure ? { failure: exploration.failure } : {}),
        savedAsIdea: Boolean(idea),
        messages: exploration.messages.slice(-LAST_MESSAGES).map(({ author, content, at }) => ({ author, at, content: cut(content) })),
      };
    },
  },
  {
    name: "list_ideas",
    title: "List ideas",
    description: "The ideas kept for later, in every project, the latest first.",
    inputSchema: schema({}),
    annotations: READS,
    async run(_input, context) {
      const ideas = await context.service.ideas(context.ownerId);
      return {
        total: ideas.length,
        ideas: ideas.slice(0, MAX_LISTED).map((idea) => ({ project: idea.projectSlug, title: idea.title, summary: cut(idea.summary, 1_000), exploration: idea.exploration.number, createdAt: idea.createdAt, url: `${context.origin}/ideas/${encodeURIComponent(idea.id)}` })),
      };
    },
  },
  {
    name: "save_idea",
    title: "Keep an exploration as an idea",
    description: "Keeps an exploration for later as an idea: the Explorer sums it up. Nothing is built.",
    inputSchema: schema({ project: PROJECT, exploration: EXPLORATION }, ["project", "exploration"]),
    annotations: HANDS_IN,
    async run(input, context) {
      const { project, idea } = await context.service.saveIdea(context.ownerId, slug(input), integer(input, "exploration"));
      return { saved: true, title: idea.title, summary: idea.summary, url: explorationUrl(context, project, idea.exploration.number) };
    },
  },
];

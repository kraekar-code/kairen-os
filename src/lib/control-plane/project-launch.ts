import type { MarathonSectionKey } from "./domain/marathon";
import type { ExplorationMockup, IdeaSession, MockupScreen } from "./domain/types";
import { BRIEF_SECTIONS, briefSection, briefTechStack, isBriefReady, isBriefSectionFilled, STACK_CATEGORY_LABELS, type BriefSectionKey, type ProjectBrief } from "./project-brief";
import type { ProvisioningResult } from "./provisioning";
import type { ControlService, ProjectInput } from "./service";
import { errorMessage } from "@/lib/error-message";

/**
 * "Launch the project" from a conversation with Veqi, once its brief is ready:
 * a small state machine over named steps, each run through a port so the
 * existing flows do the work (`controlServiceLaunchPorts`):
 *
 * 1. create_project: the project, its brief the session's, its Technology the validated stack;
 * 2. create_repo: its GitHub repository, as "Create this repository on GitHub" does;
 * 3. provision: M5's provisioning (Vercel, Neon), which itself skips what is done;
 * 4. write_marathon_brief: Vision, Scope, Out of scope, Architecture (the stack), Milestones (the MVP scope), and the retained screens;
 * 5. launch_marathon: one attachment per retained screen;
 * 6. add_ideas: each milestone of the long-term plan as an idea of the project, never a mission.
 *
 * Without the `marathon` feature (no `launchMarathon` port), step 4 opens the
 * MVP's exploration with the whole brief in its question and step 5 is
 * skipped: the owner picks a mission or a plan there.
 *
 * The run stops at the first step that fails and says which; the state it
 * returns records what is done, and a run given that state resumes from the
 * failed step: the project is never created twice. The caller keeps the
 * state between runs; concurrent runs on one session are not guarded.
 */

export const PROJECT_LAUNCH_STEPS = ["create_project", "create_repo", "provision", "write_marathon_brief", "launch_marathon", "add_ideas"] as const;

export type ProjectLaunchStep = (typeof PROJECT_LAUNCH_STEPS)[number];

export interface ProjectLaunchState {
  /** The steps done, in order. */
  completed: ProjectLaunchStep[];
  project?: { id: string; slug: string };
  /** The exploration holding the marathon brief. */
  exploration?: { number: number };
  marathon?: { id: string; number: number };
  /** The `marathon` feature is off: the MVP waits in its exploration, no marathon is launched. */
  withoutMarathon?: true;
  /** The ideas added, by milestone, so a retry adds only the missing ones. */
  ideas?: Array<{ milestone: string; id: string }>;
}

export const EMPTY_PROJECT_LAUNCH: ProjectLaunchState = { completed: [] };

export interface ProjectLaunchInput {
  session: Pick<IdeaSession, "id" | "title" | "brief">;
  /** The screens kept in the conversation, one version each (`retainedScreens`). */
  screens: readonly ExplorationMockup[];
  /** The repository to create, `owner/name`. */
  repository: string;
  /** The project's name; the session's title by default. */
  name?: string;
  slug?: string;
}

export interface ProjectLaunchPorts {
  createProject(input: ProjectInput): Promise<{ id: string; slug: string }>;
  createRepository(project: { slug: string }, repository: string): Promise<void>;
  provision(project: { slug: string }): Promise<ProvisioningResult>;
  writeMarathonBrief(project: { slug: string }, brief: { title: string; question: string; sections: Array<{ key: MarathonSectionKey; body: string }>; mockups: readonly ExplorationMockup[] }): Promise<{ number: number }>;
  /** Absent while the `marathon` feature is off. */
  launchMarathon?(project: { slug: string }, exploration: { number: number }): Promise<{ id: string; number: number }>;
  addIdea(project: { slug: string }, idea: { title: string; summary: string; question: string }): Promise<{ id: string }>;
}

export type ProjectLaunchResult =
  | { status: "launched"; state: ProjectLaunchState }
  /** `step` failed: run again with `state` to retry it, the steps before it are not run again. */
  | { status: "failed"; step: ProjectLaunchStep; message: string; retryable: true; state: ProjectLaunchState };

/** Thrown by a step whose outcome is a refusal rather than an exception (provisioning not done). */
export class ProjectLaunchStepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectLaunchStepError";
  }
}

/** The step a run of `state` starts from; undefined once every step is done. */
export function nextLaunchStep(state: ProjectLaunchState): ProjectLaunchStep | undefined {
  return PROJECT_LAUNCH_STEPS.find((step) => !state.completed.includes(step));
}

function items(brief: ProjectBrief | undefined, key: BriefSectionKey): string[] {
  if (!isBriefSectionFilled(brief, key)) return [];
  const state = brief!.sections[key]!;
  return state.items ? state.items.map((item) => item.trim()).filter(Boolean) : [state.text!.trim()];
}

function text(brief: ProjectBrief | undefined, key: BriefSectionKey): string {
  return isBriefSectionFilled(brief, key) ? (brief!.sections[key]!.text?.trim() ?? items(brief, key).join("\n")) : "";
}

const bullets = (entries: readonly string[]) => entries.map((entry) => `- ${entry}`).join("\n");

function stackLines(brief: ProjectBrief | undefined): string {
  return bullets((brief?.stack?.choices ?? []).map((choice) => `${STACK_CATEGORY_LABELS[choice.category]}: ${choice.name} — ${choice.justification}`));
}

/** The project's brief: the session's filled sections, each under its label, then the stack. */
export function projectBriefMarkdown(brief: ProjectBrief | undefined): string {
  const sections = BRIEF_SECTIONS.filter(({ key }) => isBriefSectionFilled(brief, key)).map(({ key, label, kind }) => `## ${label}\n\n${kind === "text" ? text(brief, key) : bullets(items(brief, key))}`);
  const stack = brief?.stack?.choices.length ? [`## Stack\n\n${stackLines(brief)}`] : [];
  return [...sections, ...stack].join("\n\n");
}

/** Of the 8,000 characters an exploration's message holds (`MAX_EXPLORATION_MESSAGE`), those the brief may take. */
const BRIEF_EXCERPT_CHARS = 7000;

/** The brief as the MVP's exploration opens with it, cut where a message would be refused: the project keeps it whole. */
function briefExcerpt(brief: ProjectBrief | undefined): string {
  const whole = projectBriefMarkdown(brief);
  return whole.length <= BRIEF_EXCERPT_CHARS ? whole : `${whole.slice(0, BRIEF_EXCERPT_CHARS)}…\n\n(Cut here: the whole brief is in the project's settings.)`;
}

/** The marathon brief's sections from the session's brief: Architecture is the stack, Milestones the MVP scope, in order. */
export function launchMarathonSections(brief: ProjectBrief | undefined, screens: readonly ExplorationMockup[]): Array<{ key: MarathonSectionKey; body: string }> {
  const scope = items(brief, "mvpScope");
  const context = (["target", "problem", "valueProposition"] as const).filter((key) => isBriefSectionFilled(brief, key)).map((key) => `${briefSection(key).label}: ${text(brief, key)}`);
  const screenNames = screens.map((screen) => screen.title);
  return [
    { key: "vision", body: [text(brief, "vision"), ...context].filter(Boolean).join("\n\n") },
    { key: "current_state", body: "A new repository: Kairen made its first commit (README.md); nothing else is built yet." },
    { key: "scope", body: [bullets(scope), screenNames.length ? `The screens kept in the conversation, attached to this marathon:\n${bullets(screenNames)}` : ""].filter(Boolean).join("\n\n") },
    { key: "out_of_scope", body: bullets(items(brief, "outOfScope")) },
    { key: "architecture", body: stackLines(brief) },
    { key: "milestones", body: scope.map((entry, index) => `${index + 1}. ${entry}`).join("\n") },
    { key: "definition_of_done", body: bullets([...scope.map((entry) => `${entry}: delivered and usable on the production deployment`), "CI passes on the default branch"]) },
  ];
}

/** The idea a milestone of the long-term plan becomes. */
export function milestoneIdea(milestone: string, position: number, total: number, projectName: string): { title: string; summary: string; question: string } {
  return {
    title: milestone,
    summary: `Milestone ${position} of ${total} of ${projectName}'s long-term plan, after the MVP: ${milestone}`,
    question: `Long-term plan of ${projectName}, milestone ${position} of ${total}: ${milestone}. How should we approach it once the MVP is live?`,
  };
}

/** The version kept of each screen, oldest screen first. */
export function retainedScreens(screens: readonly MockupScreen[]): ExplorationMockup[] {
  return screens.flatMap((screen) => {
    const version = screen.versions.find((candidate) => candidate.id === screen.retainedVersionId) ?? screen.versions.find((candidate) => candidate.retained);
    return version ? [{ id: version.id, title: version.screen, html: version.html, width: version.width, height: version.height }] : [];
  });
}

function message(error: unknown): string {
  return errorMessage(error);
}

/**
 * Runs the launch from `state` (a new launch: `EMPTY_PROJECT_LAUNCH`) to its
 * end or its first failure. Refuses a brief that is not ready (failed at
 * create_project, nothing created).
 */
export async function runProjectLaunch(input: ProjectLaunchInput, ports: ProjectLaunchPorts, state: ProjectLaunchState = EMPTY_PROJECT_LAUNCH): Promise<ProjectLaunchResult> {
  const brief = input.session.brief;
  const name = (input.name ?? input.session.title).trim();
  let current: ProjectLaunchState = { ...state, completed: [...state.completed], ...(state.ideas ? { ideas: [...state.ideas] } : {}) };
  delete current.withoutMarathon;
  if (!ports.launchMarathon && !current.marathon) current.withoutMarathon = true;
  const project = () => {
    if (!current.project) throw new ProjectLaunchStepError("The project is missing: create it first");
    return current.project;
  };

  const run: Record<ProjectLaunchStep, () => Promise<void>> = {
    async create_project() {
      if (!isBriefReady(brief)) throw new ProjectLaunchStepError("The brief is not ready: fill Vision, Target, MVP scope, a selected screen, and validate the stack");
      const created = await ports.createProject({
        name,
        ...(input.slug ? { slug: input.slug } : {}),
        description: text(brief, "vision").slice(0, 280),
        brief: projectBriefMarkdown(brief),
        techStack: briefTechStack(brief),
      });
      current = { ...current, project: { id: created.id, slug: created.slug } };
    },
    async create_repo() {
      await ports.createRepository(project(), input.repository);
    },
    async provision() {
      const result = await ports.provision(project());
      if (result.status === "not_configured") throw new ProjectLaunchStepError(result.message);
      if (result.status === "failed") throw new ProjectLaunchStepError(`${result.step}: ${result.message}`);
    },
    async write_marathon_brief() {
      const exploration = await ports.writeMarathonBrief(project(), {
        title: `${name}: MVP`,
        question: `Build the MVP of ${name}, as agreed in the conversation with Veqi.${current.withoutMarathon ? `\n\n${briefExcerpt(brief)}` : ""}`,
        sections: launchMarathonSections(brief, input.screens),
        mockups: input.screens,
      });
      current = { ...current, exploration: { number: exploration.number } };
    },
    async launch_marathon() {
      if (!ports.launchMarathon) return;
      if (!current.exploration) throw new ProjectLaunchStepError("The marathon brief is missing: write it first");
      const mission = await ports.launchMarathon(project(), current.exploration);
      current = { ...current, marathon: { id: mission.id, number: mission.number } };
    },
    async add_ideas() {
      const milestones = items(brief, "longTermPlan");
      for (const [index, milestone] of milestones.entries()) {
        if (current.ideas?.some((idea) => idea.milestone === milestone)) continue;
        const idea = await ports.addIdea(project(), milestoneIdea(milestone, index + 1, milestones.length, name));
        current = { ...current, ideas: [...(current.ideas ?? []), { milestone, id: idea.id }] };
      }
    },
  };

  for (const step of PROJECT_LAUNCH_STEPS) {
    if (current.completed.includes(step)) continue;
    try {
      await run[step]();
    } catch (error) {
      return { status: "failed", step, message: message(error), retryable: true, state: current };
    }
    current = { ...current, completed: [...current.completed, step] };
  }
  return { status: "launched", state: current };
}

/** The ports over the control plane's own flows, for `ownerId`; `marathon`: whether that feature is on. */
export function controlServiceLaunchPorts(
  service: Pick<ControlService, "createProject" | "createProjectRepository" | "provisionProject" | "writeMarathonBrief" | "launchMarathonWithScreens" | "addProjectIdea">,
  ownerId: string,
  marathon: boolean,
): ProjectLaunchPorts {
  return {
    async createProject(input) {
      const project = await service.createProject(ownerId, input);
      return { id: project.id, slug: project.slug };
    },
    async createRepository(project, repository) {
      await service.createProjectRepository(ownerId, project.slug, repository);
    },
    async provision(project) {
      return (await service.provisionProject(ownerId, project.slug)).result;
    },
    async writeMarathonBrief(project, brief) {
      const { exploration } = await service.writeMarathonBrief(ownerId, project.slug, brief);
      return { number: exploration.number };
    },
    ...(marathon
      ? {
          async launchMarathon(project: { slug: string }, exploration: { number: number }) {
            const { mission } = await service.launchMarathonWithScreens(ownerId, project.slug, exploration.number);
            if (!mission) throw new ProjectLaunchStepError("The marathon is still being launched: retry in a moment");
            return mission;
          },
        }
      : {}),
    async addIdea(project, idea) {
      return (await service.addProjectIdea(ownerId, project.slug, idea)).idea;
    },
  };
}

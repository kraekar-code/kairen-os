import type { IdeaSession, IdeaSessionLaunch } from "./domain/types";
import { getIdeaSession, updateIdeaSession } from "./idea-sessions";
import { isBriefReady } from "./project-brief";
import { EMPTY_PROJECT_LAUNCH, nextLaunchStep, PROJECT_LAUNCH_STEPS, retainedScreens, runProjectLaunch, type ProjectLaunchPorts, type ProjectLaunchResult, type ProjectLaunchState, type ProjectLaunchStep } from "./project-launch";
import { NotFoundError, parseRepository, ValidationError } from "./service";
import type { ControlStore } from "./store/store";

/**
 * "Launch the project" for an idea session: the launch pipeline
 * (`project-launch.ts`) run in the background, its progress saved on the
 * session as each step starts, so the conversation shows every step's live
 * status and a retry resumes from the failed step with what is already done.
 *
 * `startIdeaSessionLaunch` claims the run (the confirmation, or "Retry this
 * step"); `runIdeaSessionLaunch` runs it, then marks the session `lancée`.
 */

/** A run that has not saved progress for this long was cut off: it shows as failed, and can be retried. */
export const LAUNCH_STALE_MS = 15 * 60_000;

export const LAUNCH_INTERRUPTED = "The launch stopped before this step finished.";

interface Options {
  now?: () => Date;
}

const at = (options: Options) => (options.now?.() ?? new Date()).toISOString();

/** The launch as the conversation shows it: a run silent for `LAUNCH_STALE_MS` reads as failed at its step. */
export function launchProgress(launch: IdeaSessionLaunch | undefined, now: number): IdeaSessionLaunch | undefined {
  if (launch?.status !== "running" || now - Date.parse(launch.updatedAt) < LAUNCH_STALE_MS) return launch;
  return { ...launch, status: "failed", message: LAUNCH_INTERRUPTED };
}

/** `name` as a GitHub repository name: lowercase letters, digits and dashes. */
export function repositoryName(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/, "") || "project"
  );
}

async function saveLaunch(store: ControlStore, ownerId: string, id: string, launch: IdeaSessionLaunch): Promise<void> {
  if (!(await store.saveIdeaSessionLaunch(ownerId, id, launch, launch.updatedAt))) throw new NotFoundError("Idea session not found");
}

/**
 * Claims a run: the first one once the owner confirms (`repository`:
 * `owner/name`), or a retry of the failed step, which keeps the repository
 * confirmed first. Refuses a launched session, a brief that is not ready
 * and a run already under way. Returns the launch saved as `running`.
 */
export async function startIdeaSessionLaunch(store: ControlStore, ownerId: string, id: string, repository: string, options: Options = {}): Promise<IdeaSessionLaunch> {
  const session = await getIdeaSession(store, ownerId, id);
  const now = at(options);
  if (session.status === "lancée" || session.launch?.status === "launched") throw new ValidationError("This project is already launched", "launch");
  const current = launchProgress(session.launch, Date.parse(now));
  if (current?.status === "running") throw new ValidationError("The launch is already running", "launch");
  if (!current && !isBriefReady(session.brief)) throw new ValidationError("The brief is not ready yet", "launch");
  let target = current?.repository;
  if (!target) {
    const parsed = parseRepository(repository.trim());
    if (!parsed) throw new ValidationError("Use owner/name or a github.com URL", "repository");
    target = `${parsed.owner}/${parsed.name}`;
  }
  const state = current?.state ?? EMPTY_PROJECT_LAUNCH;
  const launch: IdeaSessionLaunch = { status: "running", step: nextLaunchStep(state) ?? PROJECT_LAUNCH_STEPS[0], repository: target, state, updatedAt: now };
  await saveLaunch(store, ownerId, id, launch);
  return launch;
}

/**
 * The ports, saving the progress as each step starts: when a step's port is
 * called every step before it is done (the run goes in order), and what the
 * ports return so far (the project, the brief, the marathon, the ideas) is
 * the state a retry needs, so even a run cut off resumes without redoing it.
 */
function trackedPorts(ports: ProjectLaunchPorts, initial: ProjectLaunchState, save: (step: ProjectLaunchStep, state: ProjectLaunchState) => Promise<void>): ProjectLaunchPorts {
  const { launchMarathon } = ports;
  let known: ProjectLaunchState = { ...initial, completed: [...initial.completed] };
  delete known.withoutMarathon;
  if (!launchMarathon && !known.marathon) known.withoutMarathon = true;
  const starting = async (step: ProjectLaunchStep) => {
    const before = PROJECT_LAUNCH_STEPS.slice(0, PROJECT_LAUNCH_STEPS.indexOf(step));
    known = { ...known, completed: PROJECT_LAUNCH_STEPS.filter((candidate) => known.completed.includes(candidate) || before.includes(candidate)) };
    await save(step, known);
  };
  return {
    async createProject(input) {
      await starting("create_project");
      const project = await ports.createProject(input);
      known = { ...known, project: { id: project.id, slug: project.slug } };
      return project;
    },
    async createRepository(project, repository) {
      await starting("create_repo");
      return ports.createRepository(project, repository);
    },
    async provision(project) {
      await starting("provision");
      return ports.provision(project);
    },
    async writeMarathonBrief(project, brief) {
      await starting("write_marathon_brief");
      const exploration = await ports.writeMarathonBrief(project, brief);
      known = { ...known, exploration: { number: exploration.number } };
      return exploration;
    },
    ...(launchMarathon
      ? {
          async launchMarathon(project: { slug: string }, exploration: { number: number }) {
            await starting("launch_marathon");
            const mission = await launchMarathon(project, exploration);
            known = { ...known, marathon: { id: mission.id, number: mission.number } };
            return mission;
          },
        }
      : {}),
    async addIdea(project, idea) {
      await starting("add_ideas");
      const added = await ports.addIdea(project, idea);
      known = { ...known, ideas: [...(known.ideas ?? []), { milestone: idea.title, id: added.id }] };
      return added;
    },
  };
}

/**
 * Runs the claimed launch to its end or its first failure, saving each
 * step's start and the outcome; a launched session moves to `lancée`.
 */
export async function runIdeaSessionLaunch(store: ControlStore, ports: ProjectLaunchPorts, ownerId: string, id: string, options: Options = {}): Promise<ProjectLaunchResult> {
  const session: IdeaSession = await getIdeaSession(store, ownerId, id);
  const launch = session.launch;
  if (!launch) throw new ValidationError("Confirm the launch first", "launch");
  const screens = retainedScreens(await store.listMockupScreens(ownerId, id));
  const tracked = trackedPorts(ports, launch.state, (step, state) => saveLaunch(store, ownerId, id, { ...launch, status: "running", step, state, updatedAt: at(options) }));
  const result = await runProjectLaunch({ session, screens, repository: launch.repository }, tracked, launch.state);
  if (result.status === "failed") {
    await saveLaunch(store, ownerId, id, { status: "failed", step: result.step, message: result.message, repository: launch.repository, state: result.state, updatedAt: at(options) });
    return result;
  }
  await saveLaunch(store, ownerId, id, { status: "launched", repository: launch.repository, state: result.state, updatedAt: at(options) });
  await updateIdeaSession(store, ownerId, id, { status: "lancée" }, options);
  return result;
}

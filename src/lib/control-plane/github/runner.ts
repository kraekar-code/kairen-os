import type { Project } from "../domain/types";
import { randomBytes } from "node:crypto";
import type { MissionSize, RepositoryRef } from "../domain/types";
import { DEFAULT_DEVELOPER_MODEL } from "../agents/catalog";
import { CLAUDE_SECRETS, type DeveloperSetup } from "./developer-setup";
import { GitHubError, type GitHubPort, type GitHubRepositoryInfo } from "./port";
import { errorMessage } from "@/lib/error-message";

/**
 * Kairen's central runner: Claude Code run from Kairen's own repository
 * instead of each project's, so that no project needs a workflow or a secret
 * of its own. The Claude credential lives once in the runner repository's
 * Actions secrets; for each hand-over Kairen writes the task on the
 * mission's issue (or pull request) and starts the runner's workflow through
 * its workflow_dispatch trigger. The workflow mints a token for the project's
 * repository, runs Claude Code on the task, pushes the work branch and opens
 * the pull request itself (scripts/runner/, docs/control-center/configuration.md).
 *
 * Kairen never writes to the runner repository: its workflow and secrets are
 * set once, by hand, and only checked here.
 */

export const RUNNER_WORKFLOW = "kairen-developer.yml";
/** The workflow that answers the agents' model calls on the owner's Claude plan. */
export const ANSWER_WORKFLOW = "kairen-answer.yml";
/** The runner's workflow for an exploration's deep analysis: Claude Code read-only, reporting to Kairen. */
export const ANALYSIS_WORKFLOW = "kairen-analysis.yml";
export const RUNNER_REF = "main";
/** The Kairen GitHub App's secrets the runner mints project tokens with; a personal token is the alternative. */
export const RUNNER_APP_ID_SECRET = "KAIREN_GITHUB_APP_ID";
export const RUNNER_APP_KEY_SECRET = "KAIREN_GITHUB_APP_PRIVATE_KEY";
export const RUNNER_TOKEN_SECRET = "KAIREN_GITHUB_TOKEN";

export interface RunnerConfig {
  /** The runner repository; its `defaultBranch` is `ref`. */
  repository: RepositoryRef;
  /** The workflow's file name under .github/workflows. */
  workflow: string;
  /** The branch the workflow runs from. */
  ref: string;
}

/**
 * How many runs the runner's machines take at once (`runnerLimitsFromEnv`).
 * Each bound is optional, and without either Kairen never counts the runs.
 */
export interface RunnerLimits {
  /** The workflow files whose runs count: the developer's and the analysis's. */
  workflows: string[];
  /** Past this many runs in flight, no new hand-over starts: the mission waits its turn in Kairen. */
  maxRuns?: number;
  /** Past this many runs in flight on vars.KAIREN_RUNS_ON, a run goes to the overflow runner (vars.KAIREN_OVERFLOW_RUNS_ON). */
  primaryRuns?: number;
}

export interface Runner {
  /** Who pays for every run, whatever a project says: the owner's Claude plan when the missions run on it. */
  billing?: () => "plan" | undefined;
  config: RunnerConfig;
  /** GitHub access to the runner repository (not the project's). */
  github: GitHubPort;
  /** Where the runner posts Claude Code's progress (`/api/runner/progress` on Kairen's public URL); none, no progress. */
  progressUrl?: string;
  /** How many runs it takes at once; none, as many as GitHub starts. */
  limits?: RunnerLimits;
}

/** The runner for deep analyses: its analysis workflow, and where it fetches the task and posts the report. */
export interface AnalysisRunner extends Runner {
  /** `/api/runner/analysis` on Kairen's public URL. */
  analysisUrl: string;
}

/** The runner for the Claude plan's answers (plan-tasks.ts): their workflow, and where it fetches the calls and posts the answers. */
export interface AnswerRunner extends Runner {
  /** `/api/runner/task` on Kairen's public URL. */
  taskUrl: string;
}

/** The answer workflow's inputs (.github/workflows/kairen-answer.yml). */
export type AnswerRunnerInputs = {
  dispatch_id: string;
  task_id: string;
  task_url: string;
  /** The dispatch's token for the calls and the answers. Never printed: the job reads it from the event payload. */
  progress_token: string;
};

/** The analysis workflow's inputs (.github/workflows/kairen-analysis.yml): all strings, an empty one absent. */
export type AnalysisRunnerInputs = {
  dispatch_id: string;
  repository: string;
  base: string;
  exploration_id: string;
  analysis_url: string;
  model: string;
  progress_url: string;
  /** The dispatch's token for the task, the progress and the report. Never printed: the jobs read it from the event payload. */
  progress_token: string;
  billing: string;
  max_turns: string;
  max_budget: string;
  /** A diagnosis's analysis (flag unblock-plan): the pull request whose head it reads, and that head. Both or neither. */
  pull_request?: string;
  head_sha?: string;
  /** "true" when QA starts the application and uses it (`ProjectSettings.qaOpensApp`); absent otherwise, for a runner whose workflow predates the input. */
  live?: "true";
  /** "overflow" when the primary runner is full (`runnerChoice`); absent otherwise, for a runner whose workflow predates the input. */
  runner?: "overflow";
};

/** Unique per analysis, and what its run's title carries: `a<exploration>-<8 hex>`. */
export function analysisDispatchId(explorationNumber: number): string {
  return `a${explorationNumber}-${randomBytes(4).toString("hex")}`;
}

/** The workflow's inputs for one hand-over: all strings, as GitHub passes them; an empty one is absent. */
export type RunnerInputs = {
  dispatch_id: string;
  repository: string;
  base: string;
  branch: string;
  thread: string;
  comment_id: string;
  issue: string;
  pull_request: string;
  mission_id: string;
  title: string;
  model: string;
  /** Where the claude job posts Claude Code's progress, or empty. */
  progress_url: string;
  /** The dispatch's own token for it, or empty. Never printed: the claude job reads it from the event payload. */
  progress_token: string;
  /** Which Claude credential pays: the project's setting (auto, plan or api). */
  billing: string;
  /** The run's ceiling on Claude Code's turns (`runnerMaxTurns`). */
  max_turns: string;
  /** A marathon's time limit per run, in minutes, when under the runner's own 150; absent otherwise, for the same reason as below. */
  max_minutes?: string;
  /** The run's ceiling in dollars (`runnerMaxBudget`); absent on a marathon's run, which its turns and minutes bound. */
  max_budget?: string;
  /**
   * "true" only when the owner allowed the mission to change workflows
   * (`Mission.allowWorkflowChanges`); absent otherwise, so that a runner whose
   * workflow predates the input still takes every other dispatch.
   */
  allow_workflow_changes?: "true";
  /** "overflow" when the primary runner is full (`runnerChoice`); absent otherwise, for the same reason as above. */
  runner?: "overflow";
};

/** How the workflows' run-name ends on the overflow runner, so that a run tells which machines it took. */
export const OVERFLOW_TITLE_SUFFIX = " · overflow";

/** Runs are looked for this far back: past the workflows' longest job, with room for a long wait in the queue. */
const RUNS_IN_FLIGHT_WINDOW_MS = 6 * 60 * 60_000;

/** A hand-over is counted on its own for this long, until GitHub lists its run. */
const DISPATCH_LISTING_DELAY_MS = 2 * 60_000;

export interface RunnerLoad {
  /** Runs queued or running, on either runner. */
  inFlight: number;
  /** Of those, the runs on the primary runner (vars.KAIREN_RUNS_ON). */
  onPrimary: number;
}

/**
 * The runner's runs queued or running, from GitHub: every Kairen deployment
 * and every project shares the runner's machines, so the count is GitHub's,
 * not the store's. `recent` are hand-overs just started (dispatch id → when),
 * counted until GitHub lists their run: a pass that starts several hand-overs
 * would otherwise see none of its own.
 */
export async function runnerLoad(runner: Runner, nowMs: number, recent: ReadonlyMap<string, { at: number; overflow: boolean }> = new Map()): Promise<RunnerLoad> {
  const workflows = runner.limits?.workflows ?? [runner.config.workflow];
  const since = new Date(nowMs - RUNS_IN_FLIGHT_WINDOW_MS).toISOString();
  const runs = (await Promise.all(workflows.map((workflow) => runner.github.listWorkflowRuns(since, 100, workflow)))).flat();
  const active = runs.filter((run) => run.status !== "completed");
  const unlisted = [...recent].filter(([dispatchId, { at }]) => nowMs - at < DISPATCH_LISTING_DELAY_MS && !runs.some((run) => runTitleNames(run.title, dispatchId)));
  return {
    inFlight: active.length + unlisted.length,
    onPrimary: active.filter((run) => !run.title?.endsWith(OVERFLOW_TITLE_SUFFIX)).length + unlisted.filter(([, { overflow }]) => !overflow).length,
  };
}

/** Why no new run may start now (the runner's `maxRuns` reached), else undefined. */
export function runnerFull(runner: Runner, load: RunnerLoad): string | undefined {
  const max = runner.limits?.maxRuns;
  if (!max || load.inFlight < max) return undefined;
  return `Waiting for a free runner: ${load.inFlight} runs already in flight on ${slug(runner.config)} (limit ${max})`;
}

/** The overflow runner once the primary one holds its `primaryRuns`; undefined for the primary one. */
export function runnerChoice(runner: Runner, load: RunnerLoad): "overflow" | undefined {
  const primary = runner.limits?.primaryRuns;
  return primary && load.onPrimary >= primary ? "overflow" : undefined;
}

/**
 * The turns a developer run may take (Claude Code's `--max-turns`: model
 * round-trips), the one bound on what it spends: a first round by the
 * mission's size, a correction or conflict round on its pull request less.
 * A run cut off at its limit is delivered as it stands, and the next round
 * continues it; one left to run long re-reads a longer context every turn.
 */
export function runnerMaxTurns(size: MissionSize | undefined, onPullRequest: boolean): number {
  if (onPullRequest) return 40;
  return size === "small" ? 40 : 80;
}

/**
 * The dollars a developer run may spend (Claude Code's `--max-budget-usd`),
 * beside its turns: a turn's price grows with the context it re-reads, so 80
 * turns can cost $2 or $15. About twice the size's usual cost
 * (DEFAULT_COST_BY_SIZE), and less for a round on a pull request. A run
 * stopped there is delivered as at its turn limit.
 */
export function runnerMaxBudget(size: MissionSize | undefined, onPullRequest: boolean): number {
  if (onPullRequest) return 5;
  return size === "small" ? 4 : size === "large" ? 25 : 10;
}

/**
 * The model a developer run takes: the seat's, except that a mission sized
 * small never runs on Opus (nor on the CLI's default, which may be Opus) but
 * on the Developer's default model, Sonnet, at a fraction of the price for
 * the same result on work that size.
 */
export function runnerModel(model: string, size: MissionSize | undefined): string {
  return size === "small" && (model === "" || model.startsWith("claude-opus")) ? DEFAULT_DEVELOPER_MODEL : model;
}

/** Unique per hand-over, and what the run's title carries for Kairen to find it: `m<mission>-<8 hex>`. */
export function runnerDispatchId(missionNumber: number): string {
  return `m${missionNumber}-${randomBytes(4).toString("hex")}`;
}

/** Whether a run's title (the workflow's `run-name`) names this dispatch, as a whole token rather than a part of a longer one. */
export function runTitleNames(title: string | undefined, dispatchId: string): boolean {
  return Boolean(title?.split(/[^A-Za-z0-9-]+/).includes(dispatchId));
}

function describe(error: unknown): string {
  return errorMessage(error);
}

function slug(runner: RunnerConfig): string {
  return `${runner.repository.owner}/${runner.repository.name}`;
}

/** Everything the runner lacks is fixed once on its repository, for all projects at once. */
function once(runner: RunnerConfig): string {
  return `a one-time step on ${slug(runner)}, for every project`;
}

/**
 * Whether the runner can take a hand-over, read-only: a private repository,
 * its workflow on the ref, then among its Actions secrets a Claude
 * credential and a way into the projects' repositories. Without the Secrets
 * read permission Kairen cannot tell, and the secrets are not held against
 * it; the Coordinator still watches the run.
 */
export async function runnerReadiness(runner: Runner, purpose: "missions" | "analyses" | "answers" = "missions"): Promise<DeveloperSetup> {
  const { workflow, ref } = runner.config;
  const repo = slug(runner.config);
  const path = `.github/workflows/${workflow}`;
  let info: GitHubRepositoryInfo;
  let file: Awaited<ReturnType<GitHubPort["getFile"]>>;
  try {
    // The repository first: a file GitHub hides from Kairen reads as a missing one.
    info = await runner.github.getRepository();
    file = await runner.github.getFile(path, ref);
  } catch (error) {
    return { status: "blocked", message: `Kairen cannot read its runner repository ${repo} (${describe(error)}): install the Kairen GitHub App on it, with Actions: Read and write — ${once(runner.config)}.` };
  }
  // Run names, logs, job summaries and failure notes name the project and carry Claude Code's account of its work.
  if (!info.private) {
    return {
      status: "blocked",
      message: `Kairen's runner repository ${repo} is public, and it must be private: its Actions pages show every project's name and Claude Code's summaries of its work to anyone. Make it private under Settings → General → Danger Zone — ${once(runner.config)} — or set KAIREN_RUNNER_REPOSITORY to a private repository.`,
      url: `https://github.com/${repo}/settings`,
    };
  }
  if (!file) {
    return {
      status: "blocked",
      message:
        purpose === "missions"
          ? `Kairen's runner repository ${repo} has no ${path} on ${ref}: merge the runner workflow there — ${once(runner.config)} — or set KAIREN_RUNNER_REPOSITORY=off to hand missions over by mentioning @claude instead.`
          : `Kairen's runner repository ${repo} has no ${path} on ${ref}, which runs ${purpose === "answers" ? "the agents on your Claude plan" : "deep analyses"}: merge it there from Kairen's own repository — ${once(runner.config)}.`,
      url: `https://github.com/${repo}/tree/${ref}/.github/workflows`,
    };
  }

  const missing: string[] = [];
  let unchecked = false;
  try {
    const has = (name: string) => runner.github.hasActionsSecret(name);
    let claude = false;
    const credentials = purpose === "answers" ? (["CLAUDE_CODE_OAUTH_TOKEN"] as const) : CLAUDE_SECRETS;
    for (const name of credentials) {
      claude = await has(name);
      if (claude) break;
    }
    if (!claude) missing.push(purpose === "answers" ? "your Claude plan's token (CLAUDE_CODE_OAUTH_TOKEN, made with `claude setup-token`)" : `a Claude credential (${credentials.join(" or ")})`);
    // The runner takes the app's way as soon as its key is there: a token does not make up for a missing App ID.
    if (purpose === "answers") {
      // An answer reads no project: it needs no way into one.
    } else if (await has(RUNNER_APP_KEY_SECRET)) {
      if (!(await has(RUNNER_APP_ID_SECRET))) missing.push(`${RUNNER_APP_ID_SECRET}, beside ${RUNNER_APP_KEY_SECRET}`);
    } else if (!(await has(RUNNER_TOKEN_SECRET))) {
      missing.push(`a way into the projects' repositories (${RUNNER_APP_ID_SECRET} and ${RUNNER_APP_KEY_SECRET}, or ${RUNNER_TOKEN_SECRET})`);
    }
  } catch (error) {
    if (!(error instanceof GitHubError && (error.status === 403 || error.status === 404))) throw error;
    missing.length = 0;
    unchecked = true;
  }
  if (missing.length > 0) {
    return {
      status: "blocked",
      message: `The Actions secrets of Kairen's runner repository ${repo} lack ${missing.join(" and ")}: add ${missing.length === 1 ? "it" : "them"} under Settings → Secrets and variables → Actions — ${once(runner.config)}.`,
      url: `https://github.com/${repo}/settings/secrets/actions`,
    };
  }
  return { status: "ready", message: `Kairen's runner (${path} on ${repo}, ${ref}) runs Claude Code for every project${purpose === "analyses" ? "'s deep analyses" : purpose === "answers" ? ", on your Claude plan" : ""}`, workflow: path, ...(unchecked && purpose === "answers" ? { unchecked } : {}) };
}

/** What to fix when GitHub refuses to start the runner; undefined for a refusal that is not about its setup. */
export function runnerDispatchRefusal(runner: RunnerConfig, error: GitHubError): string | undefined {
  const repo = slug(runner);
  switch (error.status) {
    case 404:
      return `GitHub found no ${runner.workflow} workflow to start on ${repo} (${runner.ref}): merge it on ${runner.ref} and install the Kairen GitHub App on ${repo} — ${once(runner)}. (${error.message})`;
    case 403:
      return `Kairen may not start workflows on ${repo}: give the Kairen GitHub App (or its token) the Actions: Read and write permission there, then accept it on the app's installation — ${once(runner)}. (${error.message})`;
    case 422:
      return `GitHub refused to start ${runner.workflow} on ${repo} (${runner.ref}): bring the workflow up to date with Kairen's (its workflow_dispatch trigger and inputs) — ${once(runner)}. (${error.message})`;
    default:
      return undefined;
  }
}

/** Who pays for a run on Claude Code: the owner's plan when all of Kairen is on it, else what the project chose. */
export function runnerBilling(runner: Pick<Runner, "billing">, project: Pick<Project, "settings">): NonNullable<Project["settings"]["developerBilling"]> {
  return runner.billing?.() ?? project.settings.developerBilling ?? "auto";
}

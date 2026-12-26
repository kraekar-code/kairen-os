import type { DevelopmentDispatchRecord, Mission, RunnerDispatch } from "../domain/types";
import { GitHubError, type GitHubComment, type GitHubCommitSummary, type GitHubPort, type GitHubWorkflowJob, type GitHubWorkflowRun, type GitHubWorkflowStep } from "./port";
import { runFailureReason, USAGE_LINE } from "../usage";
import { runTitleNames } from "./runner";
import { errorMessage } from "@/lib/error-message";

/**
 * What an external coding agent (Claude Code, Codex) is doing on GitHub
 * right now, read on demand for the Mission Detail screen. Kairen hands the
 * work over with a comment and otherwise only sees the pull request once it
 * exists; in between, this is how a person tells a busy agent from a dead
 * one: the workflow run the mention started, the progress comment the agent
 * keeps updating, and the commits it pushes.
 *
 * The run's jobs and their steps say where it is right now ("Claude Code",
 * "Pack the work"), as the run's page on GitHub does.
 *
 * Nothing here is stored: it is a live view, and each source may be missing
 * (no Actions permission, no branch yet) without failing the others.
 *
 * A hand-over to Kairen's runner (`runner.ts`) is read elsewhere: its run is
 * in the runner repository, its comments are Kairen's own, and its commits
 * land on the branch Kairen gave it.
 */

export type DevelopmentHealth = "starting" | "working" | "quiet" | "finished" | "failed" | "not_started" | "unknown";

export interface AgentTask {
  text: string;
  done: boolean;
}

export interface AgentLink {
  text: string;
  url: string;
}

/** The agent's own progress comment, reduced to what the screen shows. */
export interface AgentComment {
  author: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  /** Its first line, without markdown: "Claude finished @kairen's task in 4m 12s". */
  headline: string;
  /** Its checklist, when it keeps one. */
  tasks: AgentTask[];
  /** The rest of the text, plain, a line per entry. */
  lines: string[];
  links: AgentLink[];
}

export interface DevelopmentObservation {
  observedAt: string;
  /** When Kairen handed the work over. */
  since: string;
  health: DevelopmentHealth;
  /** One sentence: is it fine, and if not, what to check. */
  headline: string;
  /** Latest sign of life: a comment update, a commit, the run starting. */
  lastSignAt?: string;
  run?: GitHubWorkflowRun;
  /** The run's jobs and their steps, when GitHub gave them. */
  jobs?: GitHubWorkflowJob[];
  /** False when GitHub refused the Actions API (the Actions read permission is missing). */
  actionsVisible: boolean;
  comment?: AgentComment;
  branch?: string;
  commits: GitHubCommitSummary[];
  /** Sources that could not be read, for the screen to say so. */
  errors: string[];
  /** The runner repository (`owner/name`) when Kairen's runner works on the hand-over: the run is there. */
  runner?: string;
}

/** Clock skew between Kairen and GitHub, and the seconds between the hand-over and its record. */
const TOLERANCE_MS = 2 * 60_000;
/** How long before the hand-over's record its workflow run may appear to start. */
const RUN_SKEW_MS = 30_000;
/** A running agent that shows nothing for this long deserves a look. */
export const QUIET_AFTER_MS = 20 * 60_000;
/** A mention that started no run by now most likely never will. */
export const NO_RUN_AFTER_MS = 5 * 60_000;
/**
 * GitHub creates a dispatched run within seconds of the request, which Kairen
 * records right after it: a run of the runner's workflow created later than
 * this after the hand-over belongs to a later one (another project's, most
 * likely), and bounding the listing keeps a busy runner's newer runs from
 * pushing this one off the page.
 */
const RUNNER_RUN_WINDOW_MS = 10 * 60_000;

const MENTION = /^\s*@(claude|codex)\b/i;
const TRIGGER_EVENTS = new Set(["issue_comment", "issues", "pull_request_review_comment", "pull_request_review"]);
const FAILED_CONCLUSIONS = new Set(["failure", "timed_out", "cancelled", "startup_failure", "action_required", "stale"]);

// ----- the agent's comment ----------------------------------------------------------

function plain(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`)/g, "")
    .replace(/\s*—{2,}\s*/g, " — ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseAgentComment(comment: GitHubComment): AgentComment {
  const links: AgentLink[] = [];
  for (const match of comment.body.matchAll(/\[([^\]]+)\]\((https:\/\/[^)\s]+)\)/g)) {
    const text = plain(match[1]);
    if (text && !links.some((link) => link.url === match[2])) links.push({ text, url: match[2] });
  }
  const tasks: AgentTask[] = [];
  const lines: string[] = [];
  let headline = "";
  let fenced = false;
  for (const raw of comment.body.split(/\r?\n/)) {
    if (/^\s*```/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    const task = /^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(raw);
    if (task) {
      const text = plain(task[2]);
      if (text) tasks.push({ text, done: task[1] !== " " });
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(raw)) continue;
    const text = plain(raw.replace(/^\s*#{1,6}\s+/, "").replace(/^\s*[-*]\s+/, "• ").replace(/^\s*>\s?/, ""));
    if (!text) continue;
    if (!headline) headline = text;
    else lines.push(text);
  }
  return { author: comment.author, url: comment.url, createdAt: comment.createdAt, updatedAt: comment.updatedAt, headline, tasks, lines: lines.slice(0, 40), links };
}

/** "Claude finished…", "Claude encountered an error…": what the comment says about its own run. */
function commentOutcome(comment: AgentComment): "finished" | "failed" | "working" | undefined {
  const text = comment.headline.toLowerCase();
  if (/encountered an error|\bfailed\b/.test(text)) return "failed";
  if (/finished|completed|done/.test(text)) return "finished";
  if (/working|thinking|in progress|started/.test(text)) return "working";
  return undefined;
}

/** The agent posted a "Create PR" link instead of opening the pull request itself. */
export function offersPullRequestLink(comment: AgentComment): boolean {
  return comment.links.some((link) => /\/compare\//.test(link.url) || /create (a )?pr/i.test(link.text));
}

// ----- the run's jobs and steps -----------------------------------------------------

/** Steps GitHub adds to every job around the workflow's own: they say nothing about the work. */
export function isScaffoldingStep(step: Pick<GitHubWorkflowStep, "name">): boolean {
  return step.name === "Set up job" || step.name === "Complete job" || /^Post /.test(step.name);
}

/**
 * The runner's plumbing steps (`.github/workflows/kairen-developer.yml`), by
 * the stage they serve: a stage of several steps shows as one line. A step
 * not named here, from an older or another workflow, stands on its own.
 */
const RUNNER_STAGES: Record<string, string> = {
  // prepare
  "Validate the hand-over": "Check the hand-over and the credentials",
  "Check the runner's GitHub credentials": "Check the hand-over and the credentials",
  "Check the App can deliver (write)": "Check the hand-over and the credentials",
  "Check the delivery credentials": "Check the hand-over and the credentials",
  "Read the task and the work branch": "Read the task and the work branch",
  "Hand over to the claude job": "Read the task and the work branch",
  // claude
  "Take the hand-over": "Prepare the machine",
  "Check the Claude credential": "Prepare the machine",
  "Run actions/setup-node@v4": "Prepare the machine",
  "Resolve the Claude Code version": "Prepare the machine",
  "Restore Claude Code": "Prepare the machine",
  "Install Claude Code": "Prepare the machine",
  "Keep Claude Code for the next runs": "Prepare the machine",
  "Put Claude Code on the path": "Prepare the machine",
  "Check out the work branch": "Check out and install the project",
  "Restore the dependencies' cache": "Check out and install the project",
  "Install the dependencies": "Check out and install the project",
  "Keep the dependencies' cache": "Check out and install the project",
  "Pack the work": "Pack the work",
  "Hand over to the deliver job": "Pack the work",
  // deliver
  "Take the claude job's work": "Take the work and the credentials",
  // report-failure
  "Report the failure on the thread": "Report the failure on the thread",
};

/** Steps every job opens with: the scripts, the App's key and token. They join the stage beside them. */
function sharedStep(name: string): boolean {
  return name === "Check out the runner scripts" || name === "Read the App's private key" || /^Token for the project repository/.test(name);
}

/** A line of the run's steps: one workflow step, or a stage of several shown as one. */
export interface RunStep extends GitHubWorkflowStep {
  /** In a stage of several steps, the one running or that failed. */
  detail?: string;
}

function stageOf(steps: GitHubWorkflowStep[], name: string): RunStep {
  if (steps.length === 1 && steps[0].name === name) return steps[0];
  const failed = steps.find((step) => step.conclusion && FAILED_CONCLUSIONS.has(step.conclusion));
  const running = steps.find((step) => step.status === "in_progress");
  const started = steps.filter((step) => step.startedAt);
  const status = failed || steps.every((step) => step.status === "completed") ? "completed" : running || started.length ? "in_progress" : "queued";
  const conclusion = failed ? failed.conclusion : status === "completed" ? "success" : null;
  const current = failed ?? running;
  return {
    number: steps[0].number,
    name,
    status,
    conclusion,
    ...(started.length ? { startedAt: started[0].startedAt } : {}),
    ...(status === "completed" ? { completedAt: steps.map((step) => step.completedAt).filter(Boolean).at(-1) } : {}),
    ...(current && current.name !== name ? { detail: current.name } : {}),
  };
}

/**
 * The workflow's own steps of a job, as the run's stages: without GitHub's
 * set-up and clean-up around them, without the steps skipped (a cache that
 * served, a failure step never needed), the plumbing of a stage on one line.
 */
export function workSteps(job: GitHubWorkflowJob): RunStep[] {
  const steps = job.steps.filter((step) => !isScaffoldingStep(step) && step.conclusion !== "skipped");
  const names: (string | undefined)[] = steps.map((step) => (sharedStep(step.name) ? undefined : RUNNER_STAGES[step.name]));
  // A shared step joins the stage before it, or the one after when it opens the job.
  for (let index = 0; index < steps.length; index++) if (sharedStep(steps[index].name)) names[index] = names[index - 1];
  for (let index = steps.length - 1; index >= 0; index--) if (sharedStep(steps[index].name)) names[index] ??= names[index + 1];
  const stages: { name: string; steps: GitHubWorkflowStep[] }[] = [];
  steps.forEach((step, index) => {
    const name = names[index];
    const last = stages.at(-1);
    if (name && last?.name === name) last.steps.push(step);
    else stages.push({ name: name ?? step.name, steps: [step] });
  });
  return stages.map((stage) => stageOf(stage.steps, stage.name));
}

export interface RunPosition {
  job: GitHubWorkflowJob;
  /** The step running, or the one that failed; absent between steps or before the first. */
  step?: RunStep;
  state: "running" | "queued" | "failed" | "done";
}

/** Where a run is right now: the job and step running, else the step that failed, else the job waiting next. */
export function runPosition(jobs: readonly GitHubWorkflowJob[] | undefined): RunPosition | undefined {
  if (!jobs?.length) return undefined;
  const running = jobs.find((job) => job.status === "in_progress");
  if (running) {
    const steps = workSteps(running);
    return { job: running, step: steps.find((step) => step.status === "in_progress") ?? steps.filter((step) => step.status === "completed").at(-1), state: "running" };
  }
  const failed = jobs.find((job) => job.conclusion && FAILED_CONCLUSIONS.has(job.conclusion));
  if (failed) return { job: failed, step: workSteps(failed).find((step) => step.conclusion && FAILED_CONCLUSIONS.has(step.conclusion)), state: "failed" };
  const waiting = jobs.find((job) => job.status !== "completed");
  if (waiting) return { job: waiting, state: "queued" };
  // A job skipped by its condition (the setup's check) did nothing.
  const last = jobs.filter((job) => job.conclusion !== "skipped").at(-1) ?? jobs.at(-1)!;
  return { job: last, step: workSteps(last).at(-1), state: "done" };
}

/**
 * Whether the run ended because GitHub Actions never gave one of its jobs a
 * machine: the job was cancelled without running a single step (its timeout
 * ran out in the queue), and no job failed on its own. Nothing the agent did:
 * an incident of the runners, not a failed run.
 */
export function neverGotARunner(jobs: readonly GitHubWorkflowJob[] | undefined): boolean {
  if (!jobs?.length) return false;
  const starved = jobs.some((job) => job.conclusion === "cancelled" && job.steps.length === 0);
  const failed = jobs.some((job) => job.conclusion && job.conclusion !== "cancelled" && job.conclusion !== "skipped" && FAILED_CONCLUSIONS.has(job.conclusion));
  return starved && !failed;
}

/** The run's jobs, or undefined when GitHub does not give them: they only add detail to the run. */
async function readJobs(github: GitHubPort, run: GitHubWorkflowRun | undefined, errors: string[]): Promise<GitHubWorkflowJob[] | undefined> {
  if (!run) return undefined;
  try {
    return await github.listRunJobs(run.id);
  } catch (error) {
    if (!(error instanceof GitHubError && (error.status === 403 || error.status === 404))) errors.push(`Run steps: ${describe(error)}`);
    return undefined;
  }
}

// ----- assessment -------------------------------------------------------------------

export interface AssessmentInput {
  now: Date;
  since: string;
  agentLabel: string;
  run?: GitHubWorkflowRun;
  actionsVisible: boolean;
  comment?: AgentComment;
  commits: readonly GitHubCommitSummary[];
  /** The runner repository, when Kairen's runner works on the hand-over rather than an agent answering a mention. */
  runner?: string;
  /** Kairen's runner only: GitHub failed to list the runs (not a refusal), so the missing `run` says nothing. */
  runsUnreadable?: boolean;
  /** A correction round: the agent pushes to this pull request rather than opening one. */
  pullRequest?: number;
  /** Why the failed run failed: what Kairen's runner reported on the thread (scripts/runner/failed.sh), or what a run without a word points to. */
  failureReason?: string;
}

function latest(...dates: Array<string | undefined>): string | undefined {
  return dates.filter((date): date is string => Boolean(date)).sort().at(-1);
}

/**
 * The commits the agent pushed since the hand-over, from the branch's latest
 * commits (newest first). The branch's head at the hand-over (`baseSha`: the
 * pull request's head when a correction round starts) and everything before
 * it were there already, however recent: a round dispatched seconds after
 * that head lists it in the window too, and counting it as new work would
 * have the Coordinator wait for a sync that never sees a moved head. Only
 * what comes after the base is the agent's; without a base, everything is.
 */
export function commitsSince(commits: readonly GitHubCommitSummary[], baseSha: string | undefined): GitHubCommitSummary[] {
  const base = baseSha ? commits.findIndex((commit) => commit.sha === baseSha) : -1;
  return base < 0 ? [...commits] : commits.slice(0, base);
}

/** Is the agent fine? Pure, from what GitHub shows. */
export function assessDevelopment(input: AssessmentInput): Pick<DevelopmentObservation, "health" | "headline" | "lastSignAt"> {
  const { now, since, agentLabel: who, run, actionsVisible, comment, runner } = input;
  const lastSignAt = latest(comment?.updatedAt, input.commits[0]?.at, run?.createdAt, run && run.status === "completed" ? run.updatedAt : undefined);
  const elapsed = (at: string | undefined) => (at ? now.getTime() - Date.parse(at) : Number.POSITIVE_INFINITY);
  const minutes = (ms: number) => `${Math.round(ms / 60_000)} min`;
  const linkNote = comment && offersPullRequestLink(comment) ? " It left a “Create PR” link: the workflow may not let it open pull requests itself." : "";
  const count = input.commits.length;
  // What the agent's end amounts to: the commits it pushed, or the result Kairen is still missing.
  const finished = (ended: string): string => {
    if (!count) return `${ended}, but Kairen has not found ${input.pullRequest ? `its new commits on PR #${input.pullRequest}` : "its pull request"}.${linkNote}`;
    const pushed = `pushed ${count} commit${count > 1 ? "s" : ""}`;
    if (input.pullRequest) return `${ended} and ${pushed} to PR #${input.pullRequest}: the next sync picks ${count > 1 ? "them" : "it"} up.`;
    return `${ended} and ${pushed}, but Kairen has not found its pull request.${linkNote}`;
  };

  if (run?.status === "completed") {
    if (run.conclusion === "success") return { health: "finished", headline: finished(`${who}'s run finished`), lastSignAt };
    if (run.conclusion === "skipped") {
      const why = runner ? `on ${runner} skipped its job — open the run to see why.` : "workflow skipped the job: its conditions did not match Kairen's mention (check allowed_bots).";
      return { health: "not_started", headline: `The “${run.name}” ${why}`, lastSignAt };
    }
    if (run.conclusion && FAILED_CONCLUSIONS.has(run.conclusion)) {
      const ended = `${who}'s run ${run.conclusion === "cancelled" ? "was cancelled" : `failed (${run.conclusion.replace(/_/g, " ")})`}`;
      return { health: "failed", headline: input.failureReason ? `${ended}: ${input.failureReason}` : `${ended} — open the run for its logs.`, lastSignAt };
    }
    return { health: "finished", headline: finished(`${who}'s run ended (${run.conclusion ?? "no conclusion"})`), lastSignAt };
  }
  if (run && run.status !== "in_progress") return { health: "starting", headline: `Queued on GitHub Actions — ${who} starts when a runner is free.`, lastSignAt };
  // The runner pushes and comments only at the end, and its job's own timeout bounds it: running is working.
  if (run && runner) return { health: "working", headline: `${who} is working in Kairen's runner on ${runner}.`, lastSignAt };
  if (run) {
    const quiet = elapsed(lastSignAt);
    if (quiet > QUIET_AFTER_MS) return { health: "quiet", headline: `The run is still going, but ${who} has shown no progress for ${minutes(quiet)}. Long tasks can do this; open the run to be sure.`, lastSignAt };
    return { health: "working", headline: `${who} is working on GitHub Actions.`, lastSignAt };
  }

  // Kairen started the runner's run itself: a failed read of the runs (a 5xx, a timeout) is no sign it did not start.
  if (runner && input.runsUnreadable) {
    return { health: "unknown", headline: `Kairen could not read the runs on its runner repository ${runner} just now, so it cannot tell how ${who} is doing: it reads them again on its next check.`, lastSignAt };
  }

  // No run to go by: what the comment says, else how long it has been.
  const outcome = comment ? commentOutcome(comment) : undefined;
  if (outcome === "failed") return { health: "failed", headline: `${who} reported an error on GitHub.`, lastSignAt };
  if (outcome === "finished") return { health: "finished", headline: finished(`${who} says it finished`), lastSignAt };
  if (comment || input.commits.length > 0) {
    const quiet = elapsed(lastSignAt);
    if (quiet > QUIET_AFTER_MS) return { health: "quiet", headline: `No progress from ${who} for ${minutes(quiet)}.`, lastSignAt };
    return { health: "working", headline: `${who} is working.`, lastSignAt };
  }
  if (elapsed(since) < NO_RUN_AFTER_MS) return { health: "starting", headline: runner ? `Waiting for Kairen's runner on ${runner} to start ${who}.` : `Waiting for ${who} to pick up the task.`, lastSignAt };
  if (actionsVisible)
    return {
      health: "not_started",
      headline: runner
        ? `No run of Kairen's runner started on ${runner} after the hand-over. Open its Actions tab: Actions may be disabled there, or its workflow is not Kairen's current one.`
        : `No workflow run started after the hand-over. The repository may be missing the ${who} workflow, or the workflow ignores Kairen's bot (allowed_bots).`,
      lastSignAt,
    };
  return {
    health: "unknown",
    headline: runner
      ? `No sign of ${who} yet. Kairen cannot see the runs on its runner repository ${runner}: give its GitHub App the Actions permission there to tell a slow start from one that never happened.`
      : `No sign of ${who} yet. Kairen cannot see GitHub Actions runs here: grant it the Actions read permission to tell a slow start from one that never happened.`,
    lastSignAt,
  };
}

// ----- gathering --------------------------------------------------------------------

/** The thread and comment Kairen handed the work over in, from the comment's URL. */
export function handOverComment(url: string | undefined): { number: number; commentId: number } | undefined {
  const match = url ? /\/(?:issues|pull)\/(\d+)#issuecomment-(\d+)/.exec(url) : null;
  return match ? { number: Number(match[1]), commentId: Number(match[2]) } : undefined;
}

function describe(error: unknown): string {
  return errorMessage(error);
}

/** GitHub answers a branch that does not exist (yet) with one of these. */
function isMissingBranch(error: unknown): boolean {
  return error instanceof GitHubError && (error.status === 404 || error.status === 409 || error.status === 422);
}

/**
 * A hand-over to Kairen's runner: the run is the workflow's in the runner
 * repository whose title names the dispatch; no progress comment to read
 * (the runner's are Kairen's own), but a failed run's report on the thread
 * says why it failed; the commits are on the branch the runner was given,
 * which it pushes only once Claude Code is done.
 */
async function observeRunner(
  github: GitHubPort,
  dispatch: DevelopmentDispatchRecord,
  runner: RunnerDispatch,
  options: { agentLabel: string; now: Date; runner?: GitHubPort; pullRequest?: number },
): Promise<DevelopmentObservation> {
  const since = dispatch.at;
  const from = new Date(Date.parse(since) - TOLERANCE_MS).toISOString();
  const until = new Date(Date.parse(since) + RUNNER_RUN_WINDOW_MS).toISOString();
  const errors: string[] = [];

  let run: GitHubWorkflowRun | undefined;
  let actionsVisible = Boolean(options.runner);
  let runsUnreadable = false;
  if (options.runner) {
    try {
      // Other projects' hand-overs start runs of the same workflow around this one: the widest page, of a bounded window.
      run = (await options.runner.listWorkflowRuns(from, 100, runner.workflow, until)).find((candidate) => runTitleNames(candidate.title, runner.dispatchId));
    } catch (error) {
      if (error instanceof GitHubError && (error.status === 403 || error.status === 404)) actionsVisible = false;
      else {
        runsUnreadable = true;
        errors.push(`Workflow runs: ${describe(error)}`);
      }
    }
  }

  const jobs = options.runner ? await readJobs(options.runner, run, errors) : undefined;

  // Only what came after the branch's head at the hand-over is the agent's: the head itself may fall in the window.
  let commits: GitHubCommitSummary[] = [];
  try {
    commits = commitsSince(await github.listCommits(runner.branch, from, 5), dispatch.baseSha);
  } catch (error) {
    if (!isMissingBranch(error)) errors.push(`Commits: ${describe(error)}`);
  }

  // A failed run says why on the hand-over's thread (scripts/runner/failed.sh): the report that names this run.
  let failureReason: string | undefined;
  const thread = handOverComment(dispatch.externalUrl)?.number;
  if (run?.status === "completed" && run.conclusion && FAILED_CONCLUSIONS.has(run.conclusion) && thread) {
    const runId = run.id;
    try {
      const comments = await github.listComments(thread, from);
      failureReason = comments.map((comment) => runFailureReason(comment.body, runId)).filter((reason) => reason !== undefined).at(-1);
    } catch (error) {
      if (!(error instanceof GitHubError && (error.status === 403 || error.status === 404))) errors.push(`Failure report: ${describe(error)}`);
    }
  }

  const assessment = assessDevelopment({ now: options.now, since, agentLabel: options.agentLabel, run, actionsVisible, commits, runner: runner.repository, runsUnreadable, pullRequest: options.pullRequest, failureReason });
  return { observedAt: options.now.toISOString(), since, ...assessment, run, jobs, actionsVisible, branch: runner.branch, commits, errors, runner: runner.repository };
}

/**
 * Reads what the agent did since the mission's latest hand-over. Undefined
 * when the mission was not handed to an external agent. `runner`: GitHub
 * access to the runner repository of a hand-over to Kairen's runner.
 */
export async function observeDevelopment(github: GitHubPort, mission: Mission, options: { agentLabel: string; now: Date; runner?: GitHubPort }): Promise<DevelopmentObservation | undefined> {
  const dispatch = mission.dispatch;
  if (!dispatch || dispatch.mode !== "external") return undefined;
  const pullRequest = dispatch.round > 0 ? mission.pullRequest?.number : undefined;
  if (dispatch.runner) return observeRunner(github, dispatch, dispatch.runner, { ...options, pullRequest });
  const handOver = handOverComment(dispatch.externalUrl);
  const thread = handOver?.number ?? (dispatch.round > 0 ? mission.pullRequest?.number : mission.issue?.number);
  const since = dispatch.at;
  const from = new Date(Date.parse(since) - TOLERANCE_MS).toISOString();
  const errors: string[] = [];

  // The agent's progress comment: the latest comment after the hand-over that is not Kairen's own.
  let comment: AgentComment | undefined;
  let commentsRead = false;
  if (thread) {
    try {
      const comments = await github.listComments(thread, from);
      commentsRead = true;
      const kairen = comments.find((candidate) => candidate.id === handOver?.commentId)?.author;
      const candidates = comments.filter(
        (candidate) => candidate.id !== handOver?.commentId && candidate.createdAt >= from && candidate.author !== kairen && !MENTION.test(candidate.body) && !candidate.body.startsWith("**Kairen") && !USAGE_LINE.test(candidate.body),
      );
      const preferred = candidates.filter((candidate) => /claude|codex|openai|chatgpt/i.test(candidate.author));
      const chosen = (preferred.length ? preferred : candidates.filter((candidate) => candidate.authorIsBot)).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).at(-1);
      if (chosen) comment = parseAgentComment(chosen);
    } catch (error) {
      errors.push(`Comments: ${describe(error)}`);
    }
  }

  // The workflow run: the one the comment links to, else the latest run a comment or issue event started.
  let run: GitHubWorkflowRun | undefined;
  let actionsVisible = true;
  try {
    const linked = comment?.links.map((link) => /\/actions\/runs\/(\d+)/.exec(link.url)?.[1]).find(Boolean);
    if (linked) run = await github.getWorkflowRun(Number(linked));
    else {
      // The hand-over starts its run within seconds, so the first agent run after it is ours: another
      // mission handed over later starts a later one.
      const after = new Date(Date.parse(since) - RUN_SKEW_MS).toISOString();
      const runs = (await github.listWorkflowRuns(from))
        .filter((candidate) => TRIGGER_EVENTS.has(candidate.event) && candidate.createdAt >= after)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      run = runs.find((candidate) => /claude|codex/i.test(candidate.name)) ?? (runs.length === 1 ? runs[0] : undefined);
    }
  } catch (error) {
    if (error instanceof GitHubError && (error.status === 403 || error.status === 404)) actionsVisible = false;
    else errors.push(`Workflow runs: ${describe(error)}`);
  }

  const jobs = await readJobs(github, run, errors);
  // The action comments as soon as it can work: a failed run without a word stopped on the repository's setup.
  const failureReason = commentsRead && !comment && run?.conclusion === "failure" && !neverGotARunner(jobs) && /claude/i.test(run?.name ?? "") ? "it stopped before Claude Code could answer. Check that the Claude GitHub App is installed on the repository, and that its Anthropic key works" : undefined;

  // The branch it pushes to: the PR's on corrections, else the one Claude Code names after the issue.
  let branch: string | undefined;
  let commits: GitHubCommitSummary[] = [];
  try {
    const branches = mission.pullRequest && !mission.pullRequest.simulated ? [mission.pullRequest.branch] : mission.issue ? (await github.listBranches(`claude/issue-${mission.issue.number}-`)).slice(0, 3) : [];
    for (const candidate of branches) {
      const found = commitsSince(await github.listCommits(candidate, from, 5), dispatch.baseSha);
      if (!branch || (found[0]?.at ?? "") > (commits[0]?.at ?? "")) {
        branch = candidate;
        commits = found;
      }
    }
  } catch (error) {
    errors.push(`Commits: ${describe(error)}`);
  }

  const assessment = assessDevelopment({ now: options.now, since, agentLabel: options.agentLabel, run, actionsVisible, comment, commits, pullRequest, failureReason });
  return { observedAt: options.now.toISOString(), since, ...assessment, run, jobs, actionsVisible, comment, branch, commits, errors };
}

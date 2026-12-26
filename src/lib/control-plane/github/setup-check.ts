import { errorMessage } from "@/lib/error-message";
import { acceptsBot, CHECK_STEPS, claudeWorkflow, credentialSecrets, findWorkflows, newSecretUrl, prepareClaudeCode, type DeveloperSetupOptions } from "./developer-setup";
import { GitHubError, type GitHubPort, type GitHubWorkflowRun } from "./port";

/**
 * Where a repository stands on what Claude Code needs to work in it, and the
 * check that proves it. Everything is read from GitHub each time: nothing is
 * stored, so what someone changes there shows here.
 *
 * Anthropic's own GitHub App ("Claude"), which the action needs to push and
 * to open the pull request, cannot be seen from Kairen's: only a run of the
 * workflow tells. The check starts one, on one short answer.
 */

/** Where Anthropic's GitHub App is installed on a repository. */
export const CLAUDE_APP_URL = "https://github.com/apps/claude/installations/new";

export type SetupCheck =
  | { status: "never" }
  /** GitHub does not let Kairen read the runs, or the workflow is the repository's own. */
  | { status: "unavailable"; reason: string }
  | { status: "running" | "passed"; at: string; url: string }
  /** `cause`: the step of the guide to go back to. */
  | { status: "failed"; at: string; url: string; reason: string; cause?: "secret" | "app" };

export interface SetupInspection {
  workflow: { status: "installed" | "outdated" | "missing"; path?: string } | { status: "own"; path: string; problem?: string };
  /** `names`: the secrets the workflow reads, any of which will do; none when Kairen cannot tell. */
  secret: { status: "present" | "missing" | "unknown"; names: string[]; url: string };
  check: SetupCheck;
  ready: boolean;
}

/** How far back the last check is looked for: GitHub keeps runs 90 days unless told otherwise. */
const CHECK_WINDOW_MS = 90 * 24 * 60 * 60_000;
/** GitHub lists a run a few seconds after it was asked for. */
const LISTING_TRIES = 6;
const LISTING_PAUSE_MS = 1_500;

const refused = (error: unknown) => error instanceof GitHubError && (error.status === 403 || error.status === 404);
const fileName = (path: string) => path.split("/").at(-1)!;

async function lastCheck(github: GitHubPort, path: string): Promise<GitHubWorkflowRun | undefined> {
  const since = new Date(Date.now() - CHECK_WINDOW_MS).toISOString();
  const runs = await github.listWorkflowRuns(since, 5, fileName(path), undefined, "workflow_dispatch");
  return runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

async function failure(github: GitHubPort, run: GitHubWorkflowRun): Promise<{ reason: string; cause?: "secret" | "app" }> {
  const jobs = await github.listRunJobs(run.id).catch(() => []);
  const step = jobs.flatMap((job) => job.steps).find((candidate) => candidate.conclusion === "failure")?.name;
  if (step === CHECK_STEPS.secret) return { cause: "secret", reason: "The secret is empty, or GitHub did not give it to the workflow." };
  if (step === CHECK_STEPS.key) return { cause: "secret", reason: "Anthropic refused the key: it was deleted, or not copied whole." };
  if (step === CHECK_STEPS.claude || step === CHECK_STEPS.answer) {
    return { cause: "app", reason: "The key is accepted, but Claude Code did not answer. Usually the Claude GitHub App is not installed on this repository; otherwise the key's account has no credit left." };
  }
  return { reason: "The run stopped before the check could tell. Open it on GitHub to see why." };
}

async function readCheck(github: GitHubPort, path: string): Promise<SetupCheck> {
  let run: GitHubWorkflowRun | undefined;
  try {
    run = await lastCheck(github, path);
  } catch (error) {
    if (refused(error)) return { status: "unavailable", reason: "Kairen cannot see this repository's Actions: accept the Actions permission on the Kairen GitHub App's installation." };
    throw error;
  }
  if (!run) return { status: "never" };
  const seen = { at: run.createdAt, url: run.url };
  if (run.status !== "completed") return { status: "running", ...seen };
  if (run.conclusion === "success") return { status: "passed", ...seen };
  return { status: "failed", ...seen, ...(await failure(github, run)) };
}

/** Reads, never writes. Throws when the repository cannot be read. */
export async function inspectClaudeCode(github: GitHubPort, options: DeveloperSetupOptions = {}): Promise<SetupInspection> {
  const found = await findWorkflows(github, github.repository.defaultBranch);
  const managed = found.claude.find((workflow) => workflow.managed);
  const own = managed ? undefined : found.claude[0];
  const template = claudeWorkflow(options);
  const names = credentialSecrets(own?.content ?? template);
  const url = newSecretUrl(github.repository);

  const secret = async (): Promise<SetupInspection["secret"]> => {
    if (names.length === 0) return { status: "unknown", names, url };
    try {
      for (const name of names) if (await github.hasActionsSecret(name)) return { status: "present", names, url };
      return { status: "missing", names, url };
    } catch (error) {
      if (refused(error)) return { status: "unknown", names, url };
      throw error;
    }
  };
  const workflow: SetupInspection["workflow"] = own
    ? { status: "own", path: own.path, ...(options.bot && !acceptsBot(own.content, options.bot) ? { problem: `It ignores Kairen's mentions: add \`allowed_bots: "${options.bot}"\` to its Claude Code step.` } : {}) }
    : managed
      ? { status: managed.content === template ? "installed" : "outdated", path: managed.path }
      : { status: "missing" };
  const check = async (): Promise<SetupCheck> =>
    own ? { status: "unavailable", reason: "This repository has a Claude Code workflow of its own. Kairen leaves it as it is, so it cannot try it: the first mission will." } : managed ? readCheck(github, managed.path) : { status: "never" };

  const [credential, checked] = await Promise.all([secret(), check()]);
  const ready = credential.status !== "missing" && (own || workflow.status === "installed") && (own ? !(workflow.status === "own" && workflow.problem) : checked.status === "passed");
  return { workflow, secret: credential, check: checked, ready };
}

/**
 * Starts the check, once the workflow and the secret are there. One at a time:
 * each spends a little of the owner's credit.
 */
export async function startSetupCheck(github: GitHubPort, options: DeveloperSetupOptions = {}, pause: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))): Promise<{ ok: boolean; message: string }> {
  const setup = await prepareClaudeCode(github, options);
  if (setup.status === "blocked") return { ok: false, message: setup.message };
  const before = await inspectClaudeCode(github, options);
  if (before.workflow.status === "own") return { ok: false, message: before.check.status === "unavailable" ? before.check.reason : "This repository has a Claude Code workflow of its own" };
  if (before.check.status === "unavailable") return { ok: false, message: before.check.reason };
  if (before.check.status === "running") return { ok: true, message: "The check is already running" };

  const previous = await lastCheck(github, setup.workflow);
  try {
    await github.dispatchWorkflow(fileName(setup.workflow), github.repository.defaultBranch, {});
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    if (error.status === 403) return { ok: false, message: "GitHub refused to start the check: accept the Actions: Read and write permission on the Kairen GitHub App's installation, then try again" };
    // A workflow written a moment ago is not always known to GitHub yet.
    if (error.status === 404 || error.status === 422) return { ok: false, message: `GitHub could not start the workflow yet. Try again in a minute. (${errorMessage(error)})` };
    throw error;
  }
  // Until GitHub lists the run, the page would still show the former check, or none.
  for (let attempt = 0; attempt < LISTING_TRIES; attempt += 1) {
    await pause(LISTING_PAUSE_MS);
    const latest = await lastCheck(github, setup.workflow).catch(() => undefined);
    if (latest && latest.id !== previous?.id) break;
  }
  return { ok: true, message: "Check started. It takes about a minute" };
}

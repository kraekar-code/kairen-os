import type { CheckState, RepositoryRef } from "../domain/types";
import { StaticTokenCredentials, type GitHubCredentials } from "./credentials";
import {
  GitHubError,
  type GitHubBranchCiRun,
  type GitHubComment,
  type GitHubCommitSummary,
  type GitHubFailedCheck,
  type GitHubFile,
  type GitHubIssueSummary,
  type GitHubPort,
  type GitHubPullRequestDetail,
  type GitHubPullRequestFile,
  type GitHubPullRequestSummary,
  type GitHubRepositoryInfo,
  type GitHubWorkflowJob,
  type GitHubWorkflowRun,
  type MergeResult,
  repositoryPathList,
  type RepositoryPathList,
} from "./port";
import { errorMessage } from "@/lib/error-message";

/**
 * `GitHubPort` over the GitHub REST API. It authenticates through
 * `GitHubCredentials`: the Kairen GitHub App's installation token for the
 * repository, or a fine-grained personal access token. Either needs issues,
 * pull requests and contents read/write, checks, commit statuses and actions
 * read (actions: the log of a failed CI job, `listFailedChecks`);
 * preparing a repository for Claude Code also needs workflows read/write and
 * secrets read (`developer-setup.ts`), and starting Kairen's runner needs
 * actions read/write on the runner repository (`runner.ts`).
 */

const API = "https://api.github.com";
const TIMEOUT_MS = 15_000;

interface RawPullRequest {
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: "open" | "closed";
  merged_at: string | null;
  merged?: boolean;
  draft?: boolean;
  head: { ref: string; sha: string };
  base: { ref: string };
  mergeable?: boolean | null;
  mergeable_state?: string;
  additions?: number;
  deletions?: number;
}

function toSummary(raw: RawPullRequest): GitHubPullRequestSummary {
  return {
    number: raw.number,
    title: raw.title,
    body: raw.body ?? "",
    url: raw.html_url,
    branch: raw.head.ref,
    headSha: raw.head.sha,
    state: raw.merged_at || raw.merged ? "merged" : raw.state,
    draft: Boolean(raw.draft),
  };
}

interface RawWorkflowRun {
  id: number;
  name: string | null;
  display_title?: string | null;
  path?: string | null;
  event: string;
  status: string | null;
  conclusion: string | null;
  html_url: string;
  created_at: string;
  updated_at: string;
}

function toWorkflowRun(raw: RawWorkflowRun): GitHubWorkflowRun {
  return {
    id: raw.id,
    name: raw.name ?? "Workflow",
    event: raw.event,
    status: raw.status ?? "queued",
    conclusion: raw.conclusion,
    url: raw.html_url,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    ...(raw.display_title ? { title: raw.display_title } : {}),
    ...(raw.path ? { path: raw.path } : {}),
  };
}

interface RawWorkflowJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  steps?: Array<{ number: number; name: string; status: string; conclusion: string | null; started_at?: string | null; completed_at?: string | null }>;
}

function toWorkflowJob(raw: RawWorkflowJob): GitHubWorkflowJob {
  const when = (startedAt?: string | null, completedAt?: string | null) => ({ ...(startedAt ? { startedAt } : {}), ...(completedAt ? { completedAt } : {}) });
  return {
    id: raw.id,
    name: raw.name,
    status: raw.status,
    conclusion: raw.conclusion,
    url: raw.html_url ?? "",
    ...when(raw.started_at, raw.completed_at),
    steps: (raw.steps ?? []).map((step) => ({ number: step.number, name: step.name, status: step.status, conclusion: step.conclusion, ...when(step.started_at, step.completed_at) })),
  };
}

const FAILING_CONCLUSIONS = new Set(["failure", "timed_out", "cancelled", "action_required", "startup_failure"]);

/** Failed checks described to the developer: a handful, each with its first few errors. */
const FAILED_CHECKS = 5;
const ANNOTATIONS_PER_CHECK = 5;
/** The base branch's newest commits searched for its latest completed CI run. */
const BRANCH_RUN_COMMITS = 10;

interface RawCheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string | null;
  output?: { title: string | null };
}

/** The end of a failed job's log the developer is given: enough lines to show the error, a bounded comment. */
const LOG_LINES = 40;
const LOG_LINE_CHARS = 300;
const LOG_CHARS = 4000;
/** Read from the end: a job's log can run to megabytes, and the error is near its end. */
const LOG_BYTES = 512_000;

/** The job a GitHub Actions check run is (its link reads `…/actions/runs/<run>/job/<job>`); undefined for any other app's check. */
export function actionsJobId(url: string | null | undefined): number | undefined {
  const match = /\/actions\/runs\/\d+\/job\/(\d+)(?:[/?#]|$)/.exec(url ?? "");
  return match ? Number(match[1]) : undefined;
}

/**
 * What a failed GitHub Actions job printed before it failed: the last lines of the
 * failing step up to its first `##[error]`, without timestamps, colours or group markers. A script
 * that fails without annotations (`npm run verify`…) is only explained there.
 * Undefined when nothing is left.
 */
export function failedLogExcerpt(log: string): string | undefined {
  const lines = log
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\uFEFF?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/, "")
        .replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")
        .trimEnd(),
    );
  const error = lines.findIndex((line) => line.startsWith("##[error]"));
  let end = error === -1 ? lines.length : error;
  // The error line itself, unless it is GitHub's own "Process completed with exit code 1."
  if (error !== -1 && !/^##\[error\]Process completed with exit code \d+\.?$/.test(lines[error])) end += 1;
  // From the failing step on: the steps before it passed.
  let start = 0;
  for (let index = end - 1; index >= 0; index -= 1) {
    if (lines[index].startsWith("##[group]Run ")) {
      start = index;
      break;
    }
  }
  const kept = lines
    .slice(start, end)
    .filter((line) => !line.startsWith("##[endgroup]"))
    .map((line) => line.replace(/^##\[(?:group|error|warning|notice|debug)\]/, ""))
    .map((line) => (line.length > LOG_LINE_CHARS ? `${line.slice(0, LOG_LINE_CHARS)}…` : line));
  while (kept.length && !kept[kept.length - 1].trim()) kept.pop();
  let excerpt = kept.slice(-LOG_LINES);
  while (excerpt.length > 1 && excerpt.join("\n").length > LOG_CHARS) excerpt = excerpt.slice(1);
  const text = excerpt.join("\n").replace(/^\s*\n/, "");
  return text.trim() ? text.slice(-LOG_CHARS) : undefined;
}

interface RawAnnotation {
  path: string;
  start_line: number;
  annotation_level: string;
  message: string;
}

/**
 * A check's error annotations as `path:line: message`. GitHub Actions adds one
 * of its own to every failed step ("Process completed with exit code 1."),
 * which says nothing the check's name does not.
 */
export function failureAnnotations(annotations: readonly RawAnnotation[]): string[] {
  return annotations
    .filter((annotation) => annotation.annotation_level === "failure")
    .map((annotation) => ({ ...annotation, message: (annotation.message ?? "").split("\n")[0].trim().slice(0, 300) }))
    .filter((annotation) => annotation.message && !/^Process completed with exit code \d+\.?$/.test(annotation.message))
    .slice(0, ANNOTATIONS_PER_CHECK)
    .map((annotation) => (annotation.path && !annotation.path.startsWith(".github") ? `${annotation.path}:${annotation.start_line}: ${annotation.message}` : annotation.message));
}

interface RawCommitStatus {
  context: string;
  state: string;
  description: string | null;
  target_url: string | null;
}

/**
 * Vercel refusing to deploy once its team has used the day's deployments
 * ("Deployment rate limited — retry in 24 hours."): no commit can fix it, so
 * it counts neither for nor against CI. A failed Vercel build still counts.
 */
function isVercelRateLimit(status: RawCommitStatus): boolean {
  return status.context === "Vercel" && (/rate limited/i.test(status.description ?? "") || (status.target_url ?? "").includes("upgradeToPro=build-rate-limit"));
}

/** Check runs and legacy commit statuses (the latest of each context) reduced to one state. */
export function combineChecks(
  runs: ReadonlyArray<{ status: string; conclusion: string | null }>,
  statuses: ReadonlyArray<{ state: string }>,
): CheckState {
  if (runs.length === 0 && statuses.length === 0) return "none";
  if (runs.some((run) => run.status === "completed" && run.conclusion && FAILING_CONCLUSIONS.has(run.conclusion))) return "failing";
  if (statuses.some((status) => status.state === "failure" || status.state === "error")) return "failing";
  if (runs.some((run) => run.status !== "completed")) return "pending";
  if (statuses.some((status) => status.state === "pending")) return "pending";
  return "passing";
}

export class RestGitHubClient implements GitHubPort {
  private readonly credentials: GitHubCredentials;

  constructor(
    readonly repository: RepositoryRef,
    credentials: GitHubCredentials | string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.credentials = typeof credentials === "string" ? new StaticTokenCredentials(credentials) : credentials;
  }

  private path(suffix: string): string {
    return `/repos/${encodeURIComponent(this.repository.owner)}/${encodeURIComponent(this.repository.name)}${suffix}`;
  }

  private async request<T>(method: string, path: string, body?: unknown, retried = false): Promise<T> {
    const token = await this.credentials.token(this.repository);
    let response: Response;
    try {
      response = await this.fetchImpl(`${API}${path}`, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "kairen-control-center",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        cache: "no-store",
      });
    } catch (error) {
      throw new GitHubError(`GitHub is unreachable: ${errorMessage(error)}`);
    }
    if ((response.status === 401 || response.status === 403) && this.credentials.kind === "app" && !retried) {
      // An installation token revoked or expired early (401), or minted before the app was granted a
      // permission it has now (403: a token keeps the permissions it was minted with, for up to an
      // hour): renew it once. A permission the app truly lacks fails again, and is reported.
      this.credentials.invalidate(this.repository);
      return this.request<T>(method, path, body, true);
    }
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { message?: string };
      const hint =
        response.status === 401
          ? this.credentials.kind === "app"
            ? " (GitHub refused the app's installation token)"
            : " (the token is invalid or expired)"
          : response.status === 403 || response.status === 404
            ? this.credentials.kind === "app"
              ? " (the Kairen GitHub App cannot see this repository, or lacks the permission)"
              : " (the token cannot see this repository, or lacks the permission)"
            : "";
      throw new GitHubError(`GitHub ${method} ${path} failed: ${response.status} ${payload.message ?? response.statusText}${hint}`, response.status);
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  /**
   * A job's log as text, its last `LOG_BYTES`. GitHub answers with a redirect to a signed
   * download link, which is followed without the token: the link needs none.
   */
  private async jobLog(jobId: number): Promise<string> {
    const token = await this.credentials.token(this.repository);
    const path = this.path(`/actions/jobs/${jobId}/logs`);
    const response = await this.fetchImpl(`${API}${path}`, {
      method: "GET",
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "kairen-control-center" },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
    const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    const log = location ? await this.fetchImpl(location, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" }) : response;
    if (!log.ok) throw new GitHubError(`GitHub GET ${path} failed: ${log.status} ${log.statusText}`, log.status);
    const text = await log.text();
    return text.length > LOG_BYTES ? text.slice(-LOG_BYTES) : text;
  }

  async getRepository(): Promise<GitHubRepositoryInfo> {
    const raw = await this.request<{ default_branch: string; html_url: string; private: boolean; description: string | null }>("GET", this.path(""));
    return { defaultBranch: raw.default_branch, url: raw.html_url, private: raw.private, description: raw.description ?? undefined };
  }

  async isEmpty(): Promise<boolean> {
    const raw = await this.request<unknown[]>("GET", this.path("/branches?per_page=1"));
    return raw.length === 0;
  }

  async initializeRepository(input: { path: string; content: string; message: string }): Promise<{ commitUrl: string }> {
    // No branch named: on an empty repository the contents API makes the first commit on the default branch (the Git data API refuses an empty one).
    const raw = await this.request<{ commit: { html_url: string } }>("PUT", this.contentsPath(input.path), {
      message: input.message,
      content: Buffer.from(input.content, "utf8").toString("base64"),
    });
    return { commitUrl: raw.commit.html_url };
  }

  async listOpenIssues(limit = 50): Promise<GitHubIssueSummary[]> {
    const raw = await this.request<Array<{ number: number; title: string; html_url: string; pull_request?: unknown }>>(
      "GET",
      this.path(`/issues?state=open&per_page=${Math.min(100, limit)}&sort=updated`),
    );
    return raw.filter((issue) => !issue.pull_request).map((issue) => ({ number: issue.number, title: issue.title, url: issue.html_url }));
  }

  async listPullRequests(state: "open" | "all", limit = 50): Promise<GitHubPullRequestSummary[]> {
    const raw = await this.request<RawPullRequest[]>("GET", this.path(`/pulls?state=${state}&per_page=${Math.min(100, limit)}&sort=updated&direction=desc`));
    return raw.map(toSummary);
  }

  async getPullRequest(number: number): Promise<GitHubPullRequestDetail> {
    const raw = await this.request<RawPullRequest>("GET", this.path(`/pulls/${number}`));
    return { ...toSummary(raw), mergeable: raw.mergeable ?? null, mergeableState: raw.mergeable_state ?? "unknown", baseBranch: raw.base.ref, ...(typeof raw.additions === "number" && typeof raw.deletions === "number" ? { additions: raw.additions, deletions: raw.deletions } : {}) };
  }

  async listPullRequestFiles(number: number): Promise<GitHubPullRequestFile[]> {
    const files: GitHubPullRequestFile[] = [];
    for (let page = 1; page <= 10; page += 1) {
      const raw = await this.request<Array<{ filename: string; status: string; additions: number; deletions: number; patch?: string }>>(
        "GET",
        this.path(`/pulls/${number}/files?per_page=100&page=${page}`),
      );
      files.push(...raw.map(({ filename, status, additions, deletions, patch }) => ({ filename, status, additions, deletions, patch })));
      if (raw.length < 100) break;
    }
    return files;
  }

  /**
   * The latest status of each context on a commit, less Vercel's rate limit. GitHub's combined state
   * counts that one as a failure, so it is not used.
   */
  private async commitStatuses(ref: string): Promise<RawCommitStatus[]> {
    const raw = await this.request<{ statuses?: RawCommitStatus[] }>("GET", this.path(`/commits/${encodeURIComponent(ref)}/status?per_page=100`));
    return (raw.statuses ?? []).filter((status) => !isVercelRateLimit(status));
  }

  async getChecks(ref: string): Promise<CheckState> {
    const [runs, statuses] = await Promise.all([
      this.request<{ check_runs: Array<{ status: string; conclusion: string | null }> }>("GET", this.path(`/commits/${encodeURIComponent(ref)}/check-runs?per_page=100`)),
      this.commitStatuses(ref),
    ]);
    return combineChecks(runs.check_runs, statuses);
  }

  async listFailedChecks(ref: string): Promise<GitHubFailedCheck[]> {
    const commit = this.path(`/commits/${encodeURIComponent(ref)}`);
    const [runs, statuses] = await Promise.all([
      this.request<{ check_runs: RawCheckRun[] }>("GET", `${commit}/check-runs?per_page=100`),
      this.commitStatuses(ref),
    ]);
    const failed = runs.check_runs.filter((run) => run.status === "completed" && run.conclusion && FAILING_CONCLUSIONS.has(run.conclusion)).slice(0, FAILED_CHECKS);
    const checks: GitHubFailedCheck[] = await Promise.all(
      failed.map(async (run) => {
        // The annotations are the detail; a check without them (or unreadable) still names itself.
        const annotations = failureAnnotations(await this.request<RawAnnotation[]>("GET", this.path(`/check-runs/${run.id}/annotations?per_page=50`)).catch(() => []));
        // Without them, a GitHub Actions job's log is the only place that says why (the developer cannot read CI).
        const job = annotations.length === 0 ? actionsJobId(run.html_url) : undefined;
        const log = job === undefined ? undefined : failedLogExcerpt(await this.jobLog(job).catch(() => ""));
        return { name: run.name, conclusion: run.conclusion!, url: run.html_url ?? "", ...(run.output?.title ? { title: run.output.title } : {}), annotations, ...(log ? { log } : {}) };
      }),
    );
    for (const status of statuses) {
      if (checks.length >= FAILED_CHECKS) break;
      if (status.state !== "failure" && status.state !== "error") continue;
      checks.push({ name: status.context, conclusion: status.state, url: status.target_url ?? "", ...(status.description ? { title: status.description } : {}), annotations: [] });
    }
    return checks;
  }

  async listPassingChecks(ref: string): Promise<string[]> {
    const [runs, statuses] = await Promise.all([
      this.request<{ check_runs: RawCheckRun[] }>("GET", this.path(`/commits/${encodeURIComponent(ref)}/check-runs?per_page=100`)),
      this.commitStatuses(ref),
    ]);
    return [
      ...runs.check_runs.filter((run) => run.status === "completed" && run.conclusion === "success").map((run) => run.name),
      ...statuses.filter((status) => status.state === "success").map((status) => status.context),
    ];
  }

  async getLatestCompletedBranchRun(branch: string): Promise<GitHubBranchCiRun | undefined> {
    for (const commit of await this.listCommits(branch, undefined, BRANCH_RUN_COMMITS)) {
      const [runs, statuses] = await Promise.all([
        this.request<{ check_runs: RawCheckRun[] }>("GET", this.path(`/commits/${encodeURIComponent(commit.sha)}/check-runs?per_page=100`)),
        this.commitStatuses(commit.sha),
      ]);
      // A commit no CI ran on, or whose run has not finished yet: the run before it is the latest completed one.
      if (runs.check_runs.length === 0 && statuses.length === 0) continue;
      if (runs.check_runs.some((run) => run.status !== "completed") || statuses.some((status) => status.state === "pending")) continue;
      // A run cancelled on the branch (a newer push superseded it) says nothing about the code: look further back.
      if (runs.check_runs.some((run) => run.conclusion === "cancelled")) continue;
      const failed: GitHubFailedCheck[] = await Promise.all(
        runs.check_runs
          .filter((run) => run.conclusion && FAILING_CONCLUSIONS.has(run.conclusion))
          .map(async (run) => ({
            name: run.name,
            conclusion: run.conclusion!,
            url: run.html_url ?? "",
            ...(run.output?.title ? { title: run.output.title } : {}),
            annotations: failureAnnotations(await this.request<RawAnnotation[]>("GET", this.path(`/check-runs/${run.id}/annotations?per_page=50`)).catch(() => [])),
          })),
      );
      for (const status of statuses) {
        if (status.state === "failure" || status.state === "error") failed.push({ name: status.context, conclusion: status.state, url: status.target_url ?? "", annotations: [] });
      }
      return { branch, sha: commit.sha, url: commit.url, failed };
    }
    return undefined;
  }

  async lacksCommit(head: string, base: string): Promise<boolean> {
    const raw = await this.request<{ behind_by: number }>("GET", this.path(`/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?per_page=1`));
    return raw.behind_by > 0;
  }

  async listPaths(ref: string, maxDepth = 3, limit = 400): Promise<RepositoryPathList> {
    const raw = await this.request<{ tree: Array<{ path: string; type: string }> }>("GET", this.path(`/git/trees/${encodeURIComponent(ref)}?recursive=1`));
    return repositoryPathList(raw.tree, maxDepth, limit);
  }

  async createIssue(input: { title: string; body: string; labels?: string[] }): Promise<{ number: number; url: string }> {
    const raw = await this.request<{ number: number; html_url: string }>("POST", this.path("/issues"), input);
    return { number: raw.number, url: raw.html_url };
  }

  async updateIssue(number: number, input: { title?: string; body?: string; state?: "open" | "closed" }): Promise<void> {
    await this.request("PATCH", this.path(`/issues/${number}`), input);
  }

  async comment(number: number, body: string): Promise<{ url: string }> {
    const raw = await this.request<{ html_url: string }>("POST", this.path(`/issues/${number}/comments`), { body });
    return { url: raw.html_url };
  }

  async deleteComment(commentId: number): Promise<void> {
    await this.request("DELETE", this.path(`/issues/comments/${commentId}`));
  }

  async listComments(number: number, since?: string): Promise<GitHubComment[]> {
    const comments: GitHubComment[] = [];
    for (let page = 1; page <= 5; page += 1) {
      const query = `per_page=100&page=${page}${since ? `&since=${encodeURIComponent(since)}` : ""}`;
      const raw = await this.request<Array<{ id: number; user: { login: string; type: string } | null; body?: string; html_url: string; created_at: string; updated_at: string }>>(
        "GET",
        this.path(`/issues/${number}/comments?${query}`),
      );
      comments.push(
        ...raw.map((comment) => ({
          id: comment.id,
          author: comment.user?.login ?? "ghost",
          authorIsBot: comment.user?.type === "Bot",
          body: comment.body ?? "",
          url: comment.html_url,
          createdAt: comment.created_at,
          updatedAt: comment.updated_at,
        })),
      );
      if (raw.length < 100) break;
    }
    return comments;
  }

  async listWorkflowRuns(since: string, limit = 30, workflow?: string, until?: string, event?: string): Promise<GitHubWorkflowRun[]> {
    const scope = workflow ? `/actions/workflows/${encodeURIComponent(workflow)}/runs` : "/actions/runs";
    // GitHub's search syntax: `a..b` is a closed range.
    const created = until ? `${since}..${until}` : `>=${since}`;
    const raw = await this.request<{ workflow_runs: RawWorkflowRun[] }>("GET", this.path(`${scope}?per_page=${Math.min(100, limit)}&created=${encodeURIComponent(created)}${event ? `&event=${encodeURIComponent(event)}` : ""}`));
    return raw.workflow_runs.map(toWorkflowRun);
  }

  async getWorkflowRun(id: number): Promise<GitHubWorkflowRun> {
    return toWorkflowRun(await this.request<RawWorkflowRun>("GET", this.path(`/actions/runs/${id}`)));
  }

  async listRunJobs(runId: number): Promise<GitHubWorkflowJob[]> {
    const raw = await this.request<{ jobs: RawWorkflowJob[] }>("GET", this.path(`/actions/runs/${runId}/jobs?per_page=100`));
    return raw.jobs.map(toWorkflowJob);
  }

  async dispatchWorkflow(workflow: string, ref: string, inputs: Record<string, string>): Promise<void> {
    await this.request("POST", this.path(`/actions/workflows/${encodeURIComponent(workflow)}/dispatches`), { ref, inputs });
  }

  async listBranches(prefix: string): Promise<string[]> {
    const raw = await this.request<Array<{ ref: string }>>("GET", this.path(`/git/matching-refs/heads/${prefix.split("/").map(encodeURIComponent).join("/")}`));
    return raw.map((entry) => entry.ref.replace(/^refs\/heads\//, ""));
  }

  async listCommits(branch: string, since?: string, limit = 10): Promise<GitHubCommitSummary[]> {
    const query = `sha=${encodeURIComponent(branch)}&per_page=${Math.min(100, limit)}${since ? `&since=${encodeURIComponent(since)}` : ""}`;
    const raw = await this.request<Array<{ sha: string; html_url: string; commit: { message: string; committer: { date: string } | null; author: { date: string } | null } }>>(
      "GET",
      this.path(`/commits?${query}`),
    );
    return raw.map((entry) => ({
      sha: entry.sha,
      message: entry.commit.message.split("\n")[0],
      url: entry.html_url,
      at: entry.commit.committer?.date ?? entry.commit.author?.date ?? "",
    }));
  }

  async getCommitAuthor(sha: string): Promise<string | undefined> {
    const raw = await this.request<{ author: { login: string } | null; commit: { author: { name: string } | null } }>("GET", this.path(`/commits/${encodeURIComponent(sha)}`));
    return raw.author?.login ?? raw.commit.author?.name ?? undefined;
  }

  async createPullRequest(input: { title: string; body: string; head: string; base: string; draft?: boolean }): Promise<{ number: number; url: string }> {
    const raw = await this.request<{ number: number; html_url: string }>("POST", this.path("/pulls"), input);
    return { number: raw.number, url: raw.html_url };
  }

  async revertPullRequest(number: number, input: { title: string; body: string }): Promise<{ number: number; url: string }> {
    const pull = await this.request<{ node_id: string }>("GET", this.path(`/pulls/${number}`));
    const result = await this.request<{ data?: { revertPullRequest?: { revertPullRequest?: { number: number; url: string } } }; errors?: Array<{ message: string }> }>("POST", "/graphql", {
      query: "mutation($id: ID!, $title: String, $body: String) { revertPullRequest(input: { pullRequestId: $id, title: $title, body: $body }) { revertPullRequest { number url } } }",
      variables: { id: pull.node_id, title: input.title, body: input.body },
    });
    const revert = result.data?.revertPullRequest?.revertPullRequest;
    if (result.errors?.length || !revert) throw new GitHubError(`GitHub could not revert PR #${number}: ${result.errors?.map((error) => error.message).join("; ") || "no pull request returned"}`);
    return { number: revert.number, url: revert.url };
  }

  async markReadyForReview(number: number): Promise<void> {
    const pull = await this.request<{ node_id: string; draft?: boolean }>("GET", this.path(`/pulls/${number}`));
    if (pull.draft === false) return;
    const result = await this.request<{ errors?: Array<{ message: string }> }>("POST", "/graphql", {
      query: "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }",
      variables: { id: pull.node_id },
    });
    if (result.errors?.length) throw new GitHubError(`GitHub could not mark PR #${number} ready for review: ${result.errors.map((error) => error.message).join("; ")}`);
  }

  async updatePullRequestBranch(number: number, expectedHeadSha?: string): Promise<void> {
    await this.request("PUT", this.path(`/pulls/${number}/update-branch`), expectedHeadSha ? { expected_head_sha: expectedHeadSha } : {});
  }

  async mergePullRequest(number: number, input: { method: "squash" | "merge" | "rebase"; title?: string; sha?: string }): Promise<MergeResult> {
    try {
      const raw = await this.request<{ merged: boolean; sha?: string; message: string }>("PUT", this.path(`/pulls/${number}/merge`), {
        merge_method: input.method,
        commit_title: input.title,
        sha: input.sha,
      });
      return { merged: raw.merged, sha: raw.sha, message: raw.message };
    } catch (error) {
      // 405: not mergeable (protection, failing checks); 409: head moved since it was validated.
      if (error instanceof GitHubError && (error.status === 405 || error.status === 409)) return { merged: false, message: error.message };
      throw error;
    }
  }

  async createRelease(input: { tag: string; name: string; body: string; target: string }): Promise<{ url: string }> {
    const raw = await this.request<{ html_url: string }>("POST", this.path("/releases"), {
      tag_name: input.tag,
      name: input.name,
      body: input.body,
      target_commitish: input.target,
    });
    return { url: raw.html_url };
  }

  async fastForwardToTag(branch: string, tag: string): Promise<string> {
    const ref = (value: string) => value.split("/").map(encodeURIComponent).join("/");
    const tagRef = await this.request<{ object: { type: string; sha: string } }>("GET", this.path(`/git/ref/tags/${ref(tag)}`));
    // An annotated tag points at a tag object, which points at the commit.
    const sha = tagRef.object.type === "tag" ? (await this.request<{ object: { sha: string } }>("GET", this.path(`/git/tags/${tagRef.object.sha}`))).object.sha : tagRef.object.sha;
    try {
      // force: false — GitHub refuses with 422 anything that is not a fast-forward; the same commit again succeeds.
      await this.request("PATCH", this.path(`/git/refs/heads/${ref(branch)}`), { sha, force: false });
    } catch (error) {
      if (!(error instanceof GitHubError && error.status === 422 && /reference does not exist/i.test(error.message))) throw error;
      await this.request("POST", this.path("/git/refs"), { ref: `refs/heads/${branch}`, sha });
    }
    return sha;
  }

  private contentsPath(path: string, ref?: string): string {
    return this.path(`/contents/${path.split("/").map(encodeURIComponent).join("/")}${ref ? `?ref=${encodeURIComponent(ref)}` : ""}`);
  }

  async getFile(path: string, ref: string): Promise<GitHubFile | undefined> {
    try {
      const raw = await this.request<{ type?: string; content?: string; encoding?: string; sha: string } | unknown[]>("GET", this.contentsPath(path, ref));
      if (Array.isArray(raw) || raw.type !== "file" || typeof raw.content !== "string") return undefined;
      return { content: Buffer.from(raw.content, raw.encoding === "base64" ? "base64" : "utf8").toString("utf8"), sha: raw.sha };
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return undefined;
      throw error;
    }
  }

  async listDirectory(path: string, ref: string): Promise<string[]> {
    try {
      const raw = await this.request<Array<{ name: string }> | { type?: string }>("GET", this.contentsPath(path, ref));
      return Array.isArray(raw) ? raw.map((entry) => entry.name) : [];
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return [];
      throw error;
    }
  }

  async putFile(input: { path: string; content: string; message: string; branch: string; sha?: string }): Promise<{ commitUrl: string }> {
    const raw = await this.request<{ commit: { html_url: string } }>("PUT", this.contentsPath(input.path), {
      message: input.message,
      content: Buffer.from(input.content, "utf8").toString("base64"),
      branch: input.branch,
      ...(input.sha ? { sha: input.sha } : {}),
    });
    return { commitUrl: raw.commit.html_url };
  }

  async createBranch(branch: string, from: string): Promise<void> {
    const head = await this.request<{ object: { sha: string } }>("GET", this.path(`/git/ref/heads/${from.split("/").map(encodeURIComponent).join("/")}`));
    await this.request("POST", this.path("/git/refs"), { ref: `refs/heads/${branch}`, sha: head.object.sha });
  }

  async closePullRequest(number: number): Promise<void> {
    const pr = await this.request<{ state: string }>("GET", this.path(`/pulls/${number}`));
    if (pr.state !== "open") return;
    await this.request("PATCH", this.path(`/pulls/${number}`), { state: "closed" });
  }

  async deleteBranch(branch: string): Promise<void> {
    try {
      await this.request("DELETE", this.path(`/git/refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`));
    } catch (error) {
      // 404 / 422: the reference is already gone.
      if (error instanceof GitHubError && (error.status === 404 || error.status === 422)) return;
      throw error;
    }
  }

  async mergeBranch(base: string, head: string): Promise<void> {
    // 201 with the merge commit; 204 when `base` already contains `head`: nothing to merge, which is fine.
    await this.request("POST", this.path("/merges"), { base, head });
  }

  async commitsAhead(base: string, head: string): Promise<GitHubCommitSummary[] | undefined> {
    const ref = (value: string) => value.split("/").map(encodeURIComponent).join("/");
    try {
      const raw = await this.request<{ commits: Array<{ sha: string; html_url: string; commit: { message: string; committer: { date: string } | null; author: { date: string } | null } }> }>(
        "GET",
        this.path(`/compare/${ref(base)}...${ref(head)}`),
      );
      return raw.commits.map((entry) => ({
        sha: entry.sha,
        message: entry.commit.message.split("\n")[0],
        url: entry.html_url,
        at: entry.commit.committer?.date ?? entry.commit.author?.date ?? "",
      }));
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return undefined;
      throw error;
    }
  }

  async compareFiles(base: string, head: string): Promise<{ files: string[]; truncated: boolean } | undefined> {
    const ref = (value: string) => value.split("/").map(encodeURIComponent).join("/");
    const files = new Set<string>();
    let listed = 0;
    try {
      // GitHub pages the comparison's files too, 300 at most in all.
      for (let page = 1; page <= 3; page += 1) {
        const raw = await this.request<{ files?: Array<{ filename: string; previous_filename?: string }> }>("GET", this.path(`/compare/${ref(base)}...${ref(head)}?per_page=100&page=${page}`));
        const batch = raw.files ?? [];
        for (const file of batch) {
          files.add(file.filename);
          if (file.previous_filename) files.add(file.previous_filename);
        }
        listed += batch.length;
        if (batch.length < 100) break;
      }
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return undefined;
      throw error;
    }
    return { files: [...files], truncated: listed >= 300 };
  }

  async branchContains(branch: string, sha: string): Promise<boolean> {
    // Comparing the branch with the commit: "identical" or "behind" means the branch is at or ahead of it.
    const ref = (value: string) => value.split("/").map(encodeURIComponent).join("/");
    try {
      const raw = await this.request<{ status: string }>("GET", this.path(`/compare/${ref(branch)}...${encodeURIComponent(sha)}`));
      return raw.status === "identical" || raw.status === "behind";
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return false;
      throw error;
    }
  }

  async hasActionsSecret(name: string): Promise<boolean> {
    try {
      await this.request("GET", this.path(`/actions/secrets/${encodeURIComponent(name)}`));
      return true;
    } catch (error) {
      if (!(error instanceof GitHubError) || error.status !== 404) throw error;
    }
    // Not the repository's own: an organization secret shared with it counts too. Personal accounts have none.
    try {
      const raw = await this.request<{ secrets: Array<{ name: string }> }>("GET", this.path("/actions/organization-secrets?per_page=100"));
      return raw.secrets.some((secret) => secret.name === name);
    } catch {
      return false;
    }
  }
}

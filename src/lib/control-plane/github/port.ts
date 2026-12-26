import type { CheckState, PullRequestRef, RepositoryRef } from "../domain/types";

/**
 * Everything Kairen does on GitHub goes through this port
 * (architecture §B, "GitHub integration boundaries"). The REST client
 * implements it for real repositories, `FakeGitHub` for tests.
 */

export interface GitHubRepositoryInfo {
  defaultBranch: string;
  url: string;
  private: boolean;
  description?: string;
}

export interface GitHubIssueSummary {
  number: number;
  title: string;
  url: string;
}

export interface GitHubPullRequestSummary {
  number: number;
  title: string;
  body: string;
  url: string;
  branch: string;
  headSha: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
}

export interface GitHubPullRequestDetail extends GitHubPullRequestSummary {
  /** `null` while GitHub is still computing it. */
  mergeable: boolean | null;
  /** GitHub's `mergeable_state`: clean, behind, dirty, blocked, unstable, unknown… */
  mergeableState: string;
  baseBranch: string;
  /** Lines the pull request adds and deletes. */
  additions?: number;
  deletions?: number;
}

export interface GitHubPullRequestFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  /** Absent for binary or very large files. */
  patch?: string;
}

export interface GitHubComment {
  id: number;
  author: string;
  authorIsBot: boolean;
  body: string;
  url: string;
  createdAt: string;
  updatedAt: string;
}

export interface GitHubWorkflowRun {
  id: number;
  name: string;
  /** What triggered it: issue_comment, issues, pull_request_review… */
  event: string;
  /** queued, in_progress, completed… */
  status: string;
  /** success, failure, cancelled… once completed. */
  conclusion: string | null;
  url: string;
  createdAt: string;
  updatedAt: string;
  /** GitHub's `display_title`: a dispatched run's `run-name`, which is how Kairen finds the run it started. */
  title?: string;
  /** The workflow file that ran, `.github/workflows/<file>`. */
  path?: string;
}

/** A step of a workflow job, as the run's page lists it. */
export interface GitHubWorkflowStep {
  number: number;
  name: string;
  /** queued, in_progress, completed. */
  status: string;
  /** success, failure, skipped… once completed. */
  conclusion: string | null;
  startedAt?: string;
  completedAt?: string;
}

/** A job of a workflow run and its steps. */
export interface GitHubWorkflowJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  url: string;
  startedAt?: string;
  completedAt?: string;
  steps: GitHubWorkflowStep[];
}

export interface GitHubCommitSummary {
  sha: string;
  /** First line of the commit message. */
  message: string;
  url: string;
  at: string;
}

export interface MergeResult {
  merged: boolean;
  sha?: string;
  message: string;
}

export interface GitHubFile {
  /** Decoded UTF-8 text. */
  content: string;
  /** Blob sha, to update the file. */
  sha: string;
}

/** A check that failed on a commit, with what GitHub shows of why: for the developer sent back to fix it. */
export interface GitHubFailedCheck {
  name: string;
  /** failure, timed_out… for a check run; failure or error for a commit status. */
  conclusion: string;
  url: string;
  /** The check run's output title, or the commit status's description. */
  title?: string;
  /** Its error annotations, `path:line: message` (the linter's, the type-checker's…), the first few. */
  annotations: string[];
  /** A GitHub Actions job without annotations: the last lines its log printed before it failed. */
  log?: string;
}

/** A branch's latest completed CI run: the newest commit whose checks have all finished, and those that failed. */
export interface GitHubBranchCiRun {
  branch: string;
  sha: string;
  /** The commit's page on GitHub, where its checks show. */
  url: string;
  /** Empty when the run is green. */
  failed: GitHubFailedCheck[];
}

/** The repository layout `listPaths` returns, and what it left out. */
export interface RepositoryPathList {
  /** Files and directories (directories end in `/`), noise left out, within the depth and count limits. */
  paths: string[];
  /** The depth or count limit still cut entries once the noise was left out. */
  truncated: boolean;
  /** Entries left out as noise: images, fonts, media, lockfiles, generated or minified files, build output. */
  filtered: number;
  /** Entries the depth and count limits cut. */
  omitted: number;
  /** Every file of the tree, nothing left out: to recognise a path the human cites that the list does not show. */
  files: string[];
}

/** Directories of dependencies and build output, never worth reading. */
const NOISE_DIRECTORY = /(^|\/)(node_modules|\.git|dist|build|\.next|coverage|\.turbo|\.vercel|generated|__generated__|\.generated)(\/|$)/i;
/** Images, fonts, media, archives and binaries: nothing to learn from their bytes. */
const NOISE_EXTENSION =
  /\.(png|jpe?g|gif|webp|avif|bmp|ico|icns|svg|tiff?|psd|heic|woff2?|ttf|otf|eot|mp[34]|m4a|webm|mov|avi|mkv|wav|ogg|flac|aac|zip|tar|gz|tgz|7z|rar|pdf|exe|dll|so|dylib|wasm|jar|class|pyc|lock|lockb|tsbuildinfo|map|snap)$/i;
/** Minified bundles, generated sources (`api.generated.ts`, `schema.gen.go`, `user.pb.go`, `user_pb2.py`) and lockfiles without a `.lock` extension. */
const NOISE_FILE =
  /(\.min\.(js|css|mjs)|[._-](generated|gen)\.[^./]+|\.pb\.(go|cc|h)|_pb2(_grpc)?\.pyi?|(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|go\.sum))$/i;

export function isNoisePath(path: string): boolean {
  return NOISE_DIRECTORY.test(path) || NOISE_EXTENSION.test(path) || NOISE_FILE.test(path);
}

/** Cleans a recursive tree of its noise, then keeps what fits within `maxDepth` levels and `limit` entries. */
export function repositoryPathList(tree: ReadonlyArray<{ path: string; type: string }>, maxDepth: number, limit: number): RepositoryPathList {
  const kept = tree.filter((entry) => !isNoisePath(entry.path));
  const shallow = kept.filter((entry) => entry.path.split("/").length <= maxDepth);
  const paths = shallow.slice(0, limit).map((entry) => (entry.type === "tree" ? `${entry.path}/` : entry.path));
  const omitted = kept.length - paths.length;
  return { paths, truncated: omitted > 0, filtered: tree.length - kept.length, omitted, files: tree.filter((entry) => entry.type === "blob").map((entry) => entry.path) };
}

/** Entries (files and directories) the Product Owner's layout lists at most: about 400 paths keep its prompt near 4,000 tokens. */
export const REFINEMENT_LAYOUT_ENTRIES = 400;
/** Path segments a listed file has at most (`src/lib/control-plane/agents/contracts.ts` has 5). */
export const REFINEMENT_LAYOUT_DEPTH = 6;

/** The file-level layout the Product Owner cites from, and whether some directories were listed without their files. */
export interface RefinementLayout {
  /** Directories (ending in `/`) and files, sorted, noise left out. */
  paths: string[];
  /** Some directories are listed without their files: past the depth, or collapsed to fit the cap. */
  collapsed: boolean;
}

/** The directories holding a file or a directory (`a/b/` for `a/b/c.ts` and `a/b/c/`), outermost first. */
function parentDirectories(path: string): string[] {
  const segments = path.replace(/\/$/, "").split("/");
  return segments.slice(0, -1).map((_, index) => `${segments.slice(0, index + 1).join("/")}/`);
}

/**
 * The layout the Product Owner names files from: every file of the tree
 * (noise left out) and the directories holding them. A file deeper than
 * `maxDepth` shows as its directory. Past `maxEntries` entries, files and
 * directories together, directories fall back to their own entry, with
 * nothing below them: the deepest first, then the fullest, until the whole
 * listing fits. If the top level alone is still too long, it is cut at the cap.
 */
export function refinementLayout(files: readonly string[], maxEntries = REFINEMENT_LAYOUT_ENTRIES, maxDepth = REFINEMENT_LAYOUT_DEPTH): RefinementLayout {
  const kept = [...new Set(files)].filter((file) => file && !file.endsWith("/") && !isNoisePath(file)).sort();
  const entries = new Set<string>();
  let collapsed = false;
  for (const file of kept) {
    const parents = parentDirectories(file);
    if (parents.length + 1 > maxDepth) {
      parents.slice(0, maxDepth - 1).forEach((directory) => entries.add(directory));
      collapsed = true;
    } else {
      parents.forEach((directory) => entries.add(directory));
      entries.add(file);
    }
  }
  if (entries.size <= maxEntries) return { paths: [...entries].sort(), collapsed };
  // How many entries each directory still lists below it.
  const below = new Map<string, number>();
  for (const entry of entries) for (const directory of parentDirectories(entry)) below.set(directory, (below.get(directory) ?? 0) + 1);
  const depth = (directory: string) => directory.split("/").length;
  const order = [...below.keys()].sort((a, b) => depth(b) - depth(a) || below.get(b)! - below.get(a)! || a.localeCompare(b));
  const closed = new Set<string>();
  let size = entries.size;
  for (const directory of order) {
    if (size <= maxEntries) break;
    const removed = below.get(directory)!;
    size -= removed;
    closed.add(directory);
    for (const outer of parentDirectories(directory)) below.set(outer, below.get(outer)! - removed);
  }
  const paths = [...entries].filter((entry) => !parentDirectories(entry).some((directory) => closed.has(directory))).sort();
  return { paths: paths.slice(0, maxEntries), collapsed: true };
}

export interface GitHubPort {
  readonly repository: RepositoryRef;
  getRepository(): Promise<GitHubRepositoryInfo>;
  /** Whether the repository has no commit at all (no branch): nothing can be checked out or branched from it yet. */
  isEmpty(): Promise<boolean>;
  /** The first commit of an empty repository, holding one file: GitHub creates the default branch with it. */
  initializeRepository(input: { path: string; content: string; message: string }): Promise<{ commitUrl: string }>;
  /** Open issues, pull requests excluded. */
  listOpenIssues(limit?: number): Promise<GitHubIssueSummary[]>;
  listPullRequests(state: "open" | "all", limit?: number): Promise<GitHubPullRequestSummary[]>;
  getPullRequest(number: number): Promise<GitHubPullRequestDetail>;
  listPullRequestFiles(number: number): Promise<GitHubPullRequestFile[]>;
  /** CI on a commit, check runs and commit statuses combined. */
  getChecks(ref: string): Promise<CheckState>;
  /** The checks that failed on a commit and why. Optional: without it the developer hears only that CI fails. */
  listFailedChecks?(ref: string): Promise<GitHubFailedCheck[]>;
  /** The names of the checks (runs and statuses) that completed successfully on a commit. Optional: without it no check is known to have passed. */
  listPassingChecks?(ref: string): Promise<string[]>;
  /**
   * The latest completed CI run on `branch` (the base branch): its newest commit whose check runs
   * and statuses have all finished, with the checks that failed (and their annotations). Undefined
   * when none of its recent commits has a finished run. Optional: without it every red check is the pull request's.
   */
  getLatestCompletedBranchRun?(branch: string): Promise<GitHubBranchCiRun | undefined>;
  /** Whether commit `head` lacks commit `base` (`base` is not one of its ancestors). Optional: without it a red pull request is never refreshed from its base. */
  lacksCommit?(head: string, base: string): Promise<boolean>;
  /** Repository paths (files and directories) up to a small depth, noise left out, for refinement and exploration context. */
  listPaths(ref: string, maxDepth?: number, limit?: number): Promise<RepositoryPathList>;
  createIssue(input: { title: string; body: string; labels?: string[] }): Promise<{ number: number; url: string }>;
  updateIssue(number: number, input: { title?: string; body?: string; state?: "open" | "closed" }): Promise<void>;
  /** Comments on an issue or a pull request (pull requests are issues). */
  comment(number: number, body: string): Promise<{ url: string }>;
  /** Deletes a comment on an issue or a pull request, by its id. */
  deleteComment(commentId: number): Promise<void>;
  /** Comments on an issue or a pull request, oldest first; `since` keeps those updated at or after it. */
  listComments(number: number, since?: string): Promise<GitHubComment[]>;
  /**
   * Workflow runs created at or after `since` (and at or before `until`, when given), newest first; only
   * `workflow`'s (a file name) and those `event` started when given. Needs the Actions read permission.
   */
  listWorkflowRuns(since: string, limit?: number, workflow?: string, until?: string, event?: string): Promise<GitHubWorkflowRun[]>;
  getWorkflowRun(id: number): Promise<GitHubWorkflowRun>;
  /** The jobs of a run (its latest attempt) with their steps, live while it runs. Needs the Actions read permission. */
  listRunJobs(runId: number): Promise<GitHubWorkflowJob[]>;
  /** Starts `workflow` (a file name) on `ref` through its workflow_dispatch trigger. Needs the Actions write permission. */
  dispatchWorkflow(workflow: string, ref: string, inputs: Record<string, string>): Promise<void>;
  /** Branch names starting with `prefix`. */
  listBranches(prefix: string): Promise<string[]>;
  /** Commits on a branch, newest first; `since` keeps those committed at or after it. */
  listCommits(branch: string, since?: string, limit?: number): Promise<GitHubCommitSummary[]>;
  /** Who authored commit `sha`: the GitHub login, else the name in the commit. Optional: without it a commit is named by its sha alone. */
  getCommitAuthor?(sha: string): Promise<string | undefined>;
  /** Opens a pull request from `head` into `base`, for an agent that pushed its work without opening one. */
  createPullRequest(input: { title: string; body: string; head: string; base: string; draft?: boolean }): Promise<{ number: number; url: string }>;
  /** Opens a pull request that reverts the merged pull request `number` on its base branch, as GitHub's Revert button does. */
  revertPullRequest?(number: number, input: { title: string; body: string }): Promise<{ number: number; url: string }>;
  /** Closes a pull request without merging it. Closing one that is already closed or merged is a success. */
  closePullRequest(number: number): Promise<void>;
  /** Deletes `branch`. A branch that does not exist (already deleted) is a success. */
  deleteBranch(branch: string): Promise<void>;
  /** Turns a draft pull request into one ready for review (GitHub's REST API cannot; its GraphQL API can). */
  markReadyForReview(number: number): Promise<void>;
  /** Merges the base branch into the PR branch. */
  updatePullRequestBranch(number: number, expectedHeadSha?: string): Promise<void>;
  mergePullRequest(number: number, input: { method: "squash" | "merge" | "rebase"; title?: string; sha?: string }): Promise<MergeResult>;
  createRelease(input: { tag: string; name: string; body: string; target: string }): Promise<{ url: string }>;
  /**
   * Moves `branch` to the commit of the tag `tag` without a merge commit,
   * creating the branch when it does not exist, and returns that commit.
   * Rejects with a GitHubError of status 422 when it is not a fast-forward.
   */
  fastForwardToTag(branch: string, tag: string): Promise<string>;
  /** A file's text on `ref`; undefined when it does not exist. */
  getFile(path: string, ref: string): Promise<GitHubFile | undefined>;
  /** File and directory names directly in `path` on `ref`; empty when the directory does not exist. */
  listDirectory(path: string, ref: string): Promise<string[]>;
  /** Creates or (with `sha`) updates a file with a commit on `branch`. Workflow files need the Workflows write permission. */
  putFile(input: { path: string; content: string; message: string; branch: string; sha?: string }): Promise<{ commitUrl: string }>;
  /** Creates `branch` from the head of `from`. */
  createBranch(branch: string, from: string): Promise<void>;
  /** Merges `head` into `base` (REST POST /merges). Rejects with a GitHubError of status 409 on a merge conflict; nothing to merge is a success. */
  mergeBranch(base: string, head: string): Promise<void>;
  /**
   * The commits on `head` that `base` does not contain, oldest first (at most
   * 250, GitHub's limit); undefined when either branch does not exist.
   */
  commitsAhead(base: string, head: string): Promise<GitHubCommitSummary[] | undefined>;
  /**
   * The files that changed between two refs (tags, branches or commits), a renamed file under
   * both names; `truncated` when GitHub stopped listing them (it lists at most 300). Undefined
   * when either ref does not exist.
   */
  compareFiles(base: string, head: string): Promise<{ files: string[]; truncated: boolean } | undefined>;
  /** Whether `branch` contains the commit `sha` (a commit or pull request merge SHA); false when GitHub does not know the commit. */
  branchContains(branch: string, sha: string): Promise<boolean>;
  /** Whether GitHub Actions sees the secret: the repository's own, or an organization secret shared with it. Needs the Secrets read permission; never reads the value. */
  hasActionsSecret(name: string): Promise<boolean>;
}

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

/**
 * Text Kairen writes to GitHub, with every `@claude` and `@codex` defused by a
 * zero-width space after the `@`: people read the same words, but neither
 * GitHub's notifications nor an agent workflow the repository may have (they
 * start on an issue, comment or pull request containing the mention) react
 * to it. The only mention Kairen makes is the one opening its own hand-over
 * to an agent that answers mentions.
 */
export function withoutAgentMentions(text: string): string {
  return text.replace(/@(claude|codex)\b/gi, "@\u200b$1");
}

/** The mission's view of a PR, from GitHub's. */
export function toPullRequestRef(detail: GitHubPullRequestDetail, files: string[], checks: CheckState, previous?: PullRequestRef): PullRequestRef {
  return {
    number: detail.number,
    url: detail.url,
    branch: detail.branch,
    title: detail.title,
    headSha: detail.headSha,
    state: detail.state,
    draft: detail.draft,
    mergeable: detail.mergeableState === "dirty" ? false : detail.mergeable,
    behind: detail.mergeableState === "behind",
    checks,
    files,
    validatedSha: previous?.validatedSha,
  };
}

/** The unified diff Kairen hands to QA and review, bounded to what a model can read. */
export function renderDiff(files: readonly GitHubPullRequestFile[], maxChars = 60_000): string {
  const parts: string[] = [];
  let used = 0;
  let omitted = 0;
  for (const file of files) {
    const header = `--- ${file.filename} (${file.status}, +${file.additions} -${file.deletions})`;
    const body = file.patch ?? "(no textual diff: binary or too large)";
    const chunk = `${header}\n${body}\n`;
    if (used + chunk.length > maxChars) {
      omitted += 1;
      continue;
    }
    parts.push(chunk);
    used += chunk.length;
  }
  if (omitted > 0) parts.push(`… ${omitted} more file${omitted === 1 ? "" : "s"} omitted to stay within the review budget.`);
  return parts.join("\n");
}

/** A PR belongs to a mission when it carries the marker, closes/references its issue, or uses its branch. */
export function missionMarker(missionId: string): string {
  return `Kairen-Mission: ${missionId}`;
}

export function pullRequestMatchesMission(
  pr: Pick<GitHubPullRequestSummary, "body" | "title" | "branch">,
  mission: { id: string; branch?: string; issue?: { number: number } },
): boolean {
  if (pr.body.includes(missionMarker(mission.id))) return true;
  if (mission.branch && pr.branch === mission.branch) return true;
  const issue = mission.issue?.number;
  if (!issue) return false;
  const text = `${pr.title}\n${pr.body}`;
  if (new RegExp(`(close[sd]?|fix(e[sd])?|resolve[sd]?)\\s+#${issue}\\b`, "i").test(text)) return true;
  // Claude Code names its branches claude/issue-<n>-…. A bare "#n" mention is not enough: it may be a mere reference.
  return new RegExp(`(^|/)issue-${issue}(-|$)`).test(pr.branch);
}

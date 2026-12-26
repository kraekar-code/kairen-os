import type { CheckState, RepositoryRef } from "../domain/types";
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

/**
 * An in-memory GitHub for tests: issues, pull requests, comments, checks and
 * merges with just enough behaviour for the orchestrator (numbers shared
 * between issues and PRs, merging moves the base, updating a branch changes
 * its head).
 */

interface FakePullRequest extends GitHubPullRequestDetail {
  files: GitHubPullRequestFile[];
  checks: CheckState;
  /** What `listFailedChecks` says of its head while its checks fail. */
  failed?: GitHubFailedCheck[];
  /** What `listPassingChecks` says of its head while its checks pass. */
  passed?: string[];
}

export class FakeGitHub implements GitHubPort {
  readonly issues = new Map<number, GitHubIssueSummary & { body: string; state: "open" | "closed"; labels: string[] }>();
  readonly pulls = new Map<number, FakePullRequest>();
  readonly comments: Array<GitHubComment & { number: number }> = [];
  readonly workflowRuns: GitHubWorkflowRun[] = [];
  /** The jobs of each run, by run id. */
  readonly runJobs = new Map<number, GitHubWorkflowJob[]>();
  /** Commits by branch, newest first. */
  readonly branches = new Map<string, GitHubCommitSummary[]>();
  /** Set to make the Actions API refuse, as it does without the Actions read permission. */
  actionsForbidden = false;
  /** Workflows started through their workflow_dispatch trigger, oldest first. */
  readonly dispatches: Array<{ workflow: string; ref: string; inputs: Record<string, string> }> = [];
  /** Refuse dispatches, as GitHub does without the Actions write permission. */
  dispatchForbidden = false;
  readonly releases: Array<{ tag: string; name: string; body: string; target: string }> = [];
  readonly merges: number[] = [];
  paths: string[] = ["src/", "src/app/", "src/app/page.tsx", "src/lib/", "package.json"];
  /** File contents by branch, then path. */
  readonly files = new Map<string, Map<string, GitHubFile>>();
  /** Actions secrets the repository has (names only, as GitHub shows them). */
  readonly secrets = new Set<string>();
  /** Refuse workflow writes, as GitHub does without the Workflows write permission. */
  workflowsForbidden = false;
  /** Refuse secret reads, as GitHub does without the Secrets read permission. */
  secretsForbidden = false;
  /** A repository without any commit: reads find nothing, the tree and branch writes are refused, until `initializeRepository`. */
  empty = false;
  /** What `getRepository` reports. */
  visibility: "private" | "public" = "private";
  /** Branches that refuse direct commits, as a protected branch does. */
  readonly protectedBranches = new Set<string>();
  /** What `getCommitAuthor` answers, by sha; an absent sha has no known author. */
  readonly commitAuthors = new Map<string, string>();
  /** The calls to `mergeBranch`, in order. */
  readonly branchMerges: Array<{ base: string; head: string }> = [];
  /** The commits a non-default branch contains, for `branchContains`; the default branch contains every commit. */
  readonly branchShas = new Map<string, Set<string>>();
  /** What `compareFiles` answers, by "<base>...<head>"; an absent pair is a ref GitHub does not know. */
  readonly comparedFiles = new Map<string, string[]>();
  readonly comparisons: Array<{ base: string; head: string }> = [];
  /** Set: `mergeBranch` rejects with HTTP 409, as GitHub does on a merge conflict. */
  mergeConflict = false;
  readonly fileCommits: Array<{ path: string; branch: string; message: string }> = [];
  /** The calls to `fastForwardToTag` that moved a branch, in order. */
  readonly fastForwards: Array<{ branch: string; tag: string }> = [];
  /** Set: `fastForwardToTag` rejects with HTTP 422, as GitHub does when the branch has diverged. */
  notFastForward = false;
  /** GitHub's clock, for the comments it stamps; tests that let time pass share theirs. */
  now: () => Date = () => new Date();
  private nextNumber = 1;
  private nextCommentId = 1;
  private headCounter = 0;

  constructor(readonly repository: RepositoryRef = { owner: "acme", name: "snapnotes", defaultBranch: "main" }) {}

  private url(kind: "issues" | "pull", number: number): string {
    return `https://github.com/${this.repository.owner}/${this.repository.name}/${kind}/${number}`;
  }

  // ----- test controls ------------------------------------------------------

  /** What a coding agent does: open a PR. */
  openPullRequest(input: { title: string; body: string; branch: string; files: string[]; checks?: CheckState }): number {
    const number = this.nextNumber++;
    this.pulls.set(number, {
      number,
      title: input.title,
      body: input.body,
      url: this.url("pull", number),
      branch: input.branch,
      headSha: `head-${number}-${this.headCounter++}`,
      state: "open",
      draft: false,
      mergeable: true,
      mergeableState: "clean",
      baseBranch: this.repository.defaultBranch,
      files: input.files.map((filename) => ({ filename, status: "modified", additions: 3, deletions: 1, patch: `@@ -1 +1 @@\n-old\n+new in ${filename}` })),
      checks: input.checks ?? "passing",
    });
    return number;
  }

  /** What a coding agent does on corrections: push new commits. `resolveConflict` also merges the base in cleanly. */
  pushCommits(number: number, options: { resolveConflict?: boolean } = {}): void {
    const pr = this.pulls.get(number);
    if (!pr) return;
    pr.headSha = `head-${number}-${this.headCounter++}`;
    if (options.resolveConflict) Object.assign(pr, { mergeable: true, mergeableState: "clean" });
  }

  /** What a coding agent (or anyone) does: comment on an issue or PR. */
  addComment(number: number, body: string, options: { author?: string; bot?: boolean; at?: string } = {}): GitHubComment {
    const at = options.at ?? this.now().toISOString();
    const id = this.nextCommentId++;
    const comment = {
      number,
      id,
      author: options.author ?? "claude[bot]",
      authorIsBot: options.bot ?? true,
      body,
      url: `${this.url(this.pulls.has(number) ? "pull" : "issues", number)}#issuecomment-${id}`,
      createdAt: at,
      updatedAt: at,
    };
    this.comments.push(comment);
    return comment;
  }

  addWorkflowRun(run: Partial<GitHubWorkflowRun> & { createdAt: string }): GitHubWorkflowRun {
    const id = run.id ?? 1000 + this.workflowRuns.length;
    const full: GitHubWorkflowRun = {
      id,
      name: "Claude Code",
      event: "issue_comment",
      status: "in_progress",
      conclusion: null,
      url: `https://github.com/${this.repository.owner}/${this.repository.name}/actions/runs/${id}`,
      updatedAt: run.createdAt,
      ...run,
    };
    this.workflowRuns.unshift(full);
    return full;
  }

  addCommit(branch: string, message: string, at: string): void {
    const sha = `sha-${branch}-${this.headCounter++}`;
    this.branches.set(branch, [{ sha, message, url: `https://github.com/${this.repository.owner}/${this.repository.name}/commit/${sha}`, at }, ...(this.branches.get(branch) ?? [])]);
  }

  setChecks(number: number, checks: CheckState, failed: GitHubFailedCheck[] = []): void {
    const pr = this.pulls.get(number);
    if (pr) Object.assign(pr, { checks, failed });
  }

  setMergeable(number: number, mergeable: boolean | null, mergeableState = mergeable === false ? "dirty" : "clean"): void {
    const pr = this.pulls.get(number);
    if (pr) Object.assign(pr, { mergeable, mergeableState });
  }

  setFile(path: string, content: string, branch = this.repository.defaultBranch): void {
    if (!this.files.has(branch)) this.files.set(branch, new Map());
    this.files.get(branch)!.set(path, { content, sha: `blob-${this.headCounter++}` });
  }

  // ----- port ---------------------------------------------------------------

  async getRepository(): Promise<GitHubRepositoryInfo> {
    return { defaultBranch: this.repository.defaultBranch, url: `https://github.com/${this.repository.owner}/${this.repository.name}`, private: this.visibility === "private" };
  }

  async isEmpty(): Promise<boolean> {
    return this.empty;
  }

  async initializeRepository(input: { path: string; content: string; message: string }): Promise<{ commitUrl: string }> {
    const route = `/repos/${this.repository.owner}/${this.repository.name}/contents/${input.path}`;
    if (!this.empty) throw new GitHubError(`GitHub PUT ${route} failed: 422 "sha" wasn't supplied`, 422);
    this.empty = false;
    const branch = this.repository.defaultBranch;
    const files = this.files.get(branch) ?? new Map<string, GitHubFile>();
    files.set(input.path, { content: input.content, sha: `sha-${input.path}-initial` });
    this.files.set(branch, files);
    this.paths = [input.path];
    this.fileCommits.push({ path: input.path, branch, message: input.message });
    return { commitUrl: `https://github.com/${this.repository.owner}/${this.repository.name}/commit/initial` };
  }

  async listOpenIssues(): Promise<GitHubIssueSummary[]> {
    return [...this.issues.values()].filter((issue) => issue.state === "open").map(({ number, title, url }) => ({ number, title, url }));
  }

  async listPullRequests(state: "open" | "all"): Promise<GitHubPullRequestSummary[]> {
    return [...this.pulls.values()]
      .filter((pr) => state === "all" || pr.state === "open")
      .map(({ number, title, body, url, branch, headSha, state: prState, draft }) => ({ number, title, body, url, branch, headSha, state: prState, draft }));
  }

  async getPullRequest(number: number): Promise<GitHubPullRequestDetail> {
    const pr = this.pulls.get(number);
    if (!pr) throw new GitHubError(`Pull request #${number} not found`, 404);
    const { files: _files, checks: _checks, ...detail } = pr;
    return { ...detail };
  }

  async listPullRequestFiles(number: number): Promise<GitHubPullRequestFile[]> {
    return [...(this.pulls.get(number)?.files ?? [])];
  }

  /** Checks on a commit that is no pull request's head: the base branch's, after a merge. */
  readonly refChecks = new Map<string, CheckState>();
  /** Set: GitHub refuses every merge with this message, as for a branch protection rule. */
  refuseMerges?: string;

  setRefChecks(ref: string, checks: CheckState): void {
    this.refChecks.set(ref, checks);
  }

  async getChecks(ref: string): Promise<CheckState> {
    const own = this.refChecks.get(ref);
    if (own) return own;
    for (const pr of this.pulls.values()) if (pr.headSha === ref) return pr.checks;
    return "none";
  }

  async listFailedChecks(ref: string): Promise<GitHubFailedCheck[]> {
    for (const pr of this.pulls.values()) if (pr.headSha === ref) return pr.checks === "failing" ? [...(pr.failed ?? [])] : [];
    return [];
  }

  async listPassingChecks(ref: string): Promise<string[]> {
    for (const pr of this.pulls.values()) if (pr.headSha === ref) return pr.checks === "passing" ? [...(pr.passed ?? [])] : [];
    return [];
  }

  /** The latest completed CI run of each branch, as `setBranchRun` left it. */
  readonly branchRuns = new Map<string, GitHubBranchCiRun>();
  /** Set: `getLatestCompletedBranchRun` rejects, as GitHub does when it cannot be reached. */
  branchRunsUnavailable = false;

  /** A CI run completed on `branch`'s commit `sha`, failing `failed` (empty: green). */
  setBranchRun(branch: string, sha: string, failed: GitHubFailedCheck[] = []): void {
    this.branchRuns.set(branch, { branch, sha, url: `https://github.com/${this.repository.owner}/${this.repository.name}/commit/${sha}`, failed });
  }

  async getLatestCompletedBranchRun(branch: string): Promise<GitHubBranchCiRun | undefined> {
    if (this.branchRunsUnavailable) throw new GitHubError(`GitHub GET /commits?sha=${branch} failed: 503`, 503);
    const run = this.branchRuns.get(branch);
    return run ? { ...run, failed: [...run.failed] } : undefined;
  }

  /** The base commits each pull request head contains, by head sha; `updatePullRequestBranch` adds the default branch's latest run to the new head. */
  readonly headContains = new Map<string, Set<string>>();

  async lacksCommit(head: string, base: string): Promise<boolean> {
    return !(this.headContains.get(head)?.has(base) ?? false);
  }

  /** The tree is `paths` (directories end in `/`); the files set on `ref` are in it too, but only `paths` show in the list. */
  async listPaths(ref: string, maxDepth = 3, limit = 400): Promise<RepositoryPathList> {
    if (this.empty) throw new GitHubError(`GitHub GET /git/trees/${ref} failed: 409 Git Repository is empty.`, 409);
    const tree = this.paths.map((path) => (path.endsWith("/") ? { path: path.slice(0, -1), type: "tree" } : { path, type: "blob" }));
    const list = repositoryPathList(tree, maxDepth, limit);
    return { ...list, files: [...new Set([...list.files, ...(this.files.get(ref)?.keys() ?? [])])] };
  }

  async createIssue(input: { title: string; body: string; labels?: string[] }): Promise<{ number: number; url: string }> {
    const number = this.nextNumber++;
    this.issues.set(number, { number, title: input.title, body: input.body, url: this.url("issues", number), state: "open", labels: input.labels ?? [] });
    return { number, url: this.url("issues", number) };
  }

  async updateIssue(number: number, input: { title?: string; body?: string; state?: "open" | "closed" }): Promise<void> {
    const issue = this.issues.get(number);
    if (!issue) throw new GitHubError(`Issue #${number} not found`, 404);
    Object.assign(issue, Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)));
  }

  async comment(number: number, body: string): Promise<{ url: string }> {
    const { url } = this.addComment(number, body, { author: "kairen-app[bot]" });
    return { url };
  }

  async deleteComment(commentId: number): Promise<void> {
    const index = this.comments.findIndex((comment) => comment.id === commentId);
    if (index < 0) throw new GitHubError(`Comment ${commentId} not found`, 404);
    this.comments.splice(index, 1);
  }

  async listComments(number: number, since?: string): Promise<GitHubComment[]> {
    return this.comments.filter((comment) => comment.number === number && (!since || comment.updatedAt >= since)).map(({ number: _number, ...comment }) => comment);
  }

  async listWorkflowRuns(since: string, limit = 30, workflow?: string, until?: string, event?: string): Promise<GitHubWorkflowRun[]> {
    if (this.actionsForbidden) throw new GitHubError("GitHub GET /actions/runs failed: 403 Resource not accessible by integration", 403);
    // A run added without its workflow's path passes the filter: tests that do not care leave it out.
    const ofWorkflow = (run: GitHubWorkflowRun) => !workflow || !run.path || run.path.split("/").at(-1) === workflow;
    const created = (run: GitHubWorkflowRun) => run.createdAt >= since && (!until || run.createdAt <= until);
    return this.workflowRuns.filter((run) => created(run) && ofWorkflow(run) && (!event || run.event === event)).slice(0, limit).map((run) => ({ ...run }));
  }

  async getWorkflowRun(id: number): Promise<GitHubWorkflowRun> {
    if (this.actionsForbidden) throw new GitHubError(`GitHub GET /actions/runs/${id} failed: 403 Resource not accessible by integration`, 403);
    const run = this.workflowRuns.find((candidate) => candidate.id === id);
    if (!run) throw new GitHubError(`Workflow run ${id} not found`, 404);
    return { ...run };
  }

  async listRunJobs(runId: number): Promise<GitHubWorkflowJob[]> {
    if (this.actionsForbidden) throw new GitHubError(`GitHub GET /actions/runs/${runId}/jobs failed: 403 Resource not accessible by integration`, 403);
    return (this.runJobs.get(runId) ?? []).map((job) => ({ ...job, steps: job.steps.map((step) => ({ ...step })) }));
  }

  /** GitHub starts a workflow only from a file on `ref` that exists there; the run itself is the test's to add. */
  async dispatchWorkflow(workflow: string, ref: string, inputs: Record<string, string>): Promise<void> {
    const route = `/repos/${this.repository.owner}/${this.repository.name}/actions/workflows/${workflow}/dispatches`;
    if (this.dispatchForbidden) throw new GitHubError(`GitHub POST ${route} failed: 403 Resource not accessible by integration`, 403);
    if (!this.files.get(ref)?.has(`.github/workflows/${workflow}`)) throw new GitHubError(`GitHub POST ${route} failed: 404 Not Found`, 404);
    this.dispatches.push({ workflow, ref, inputs: { ...inputs } });
  }

  async listBranches(prefix: string): Promise<string[]> {
    return [...this.branches.keys(), ...[...this.pulls.values()].map((pr) => pr.branch)].filter((branch, index, all) => branch.startsWith(prefix) && all.indexOf(branch) === index);
  }

  async listCommits(branch: string, since?: string, limit = 10): Promise<GitHubCommitSummary[]> {
    return (this.branches.get(branch) ?? []).filter((commit) => !since || commit.at >= since).slice(0, limit);
  }

  async getCommitAuthor(sha: string): Promise<string | undefined> {
    return this.commitAuthors.get(sha);
  }

  async markReadyForReview(number: number): Promise<void> {
    const pr = this.pulls.get(number);
    if (!pr) throw new GitHubError(`GitHub GET /pulls/${number} failed: 404 Not Found`, 404);
    pr.draft = false;
  }

  async createPullRequest(input: { title: string; body: string; head: string; base: string; draft?: boolean }): Promise<{ number: number; url: string }> {
    if (!this.branches.has(input.head)) throw new GitHubError(`GitHub POST /pulls failed: 422 head ${input.head} does not exist`, 422);
    if ([...this.pulls.values()].some((pr) => pr.branch === input.head && pr.state === "open")) throw new GitHubError(`GitHub POST /pulls failed: 422 A pull request already exists for ${input.head}`, 422);
    const number = this.openPullRequest({ title: input.title, body: input.body, branch: input.head, files: ["src/agent-work.ts"] });
    const created = this.pulls.get(number)!;
    if (input.draft) created.draft = true;
    return { number, url: this.url("pull", number) };
  }

  /** The calls to `revertPullRequest`, in order: the reverted PR and the revert PR opened. */
  readonly reverts: Array<{ reverted: number; revert: number }> = [];

  async revertPullRequest(number: number, input: { title: string; body: string }): Promise<{ number: number; url: string }> {
    const pr = this.pulls.get(number);
    if (!pr || pr.state !== "merged") throw new GitHubError(`GitHub could not revert PR #${number}: it is not merged`, 422);
    const branch = `revert-${number}-${pr.branch}`;
    this.branches.set(branch, []);
    const revert = this.openPullRequest({ title: input.title, body: input.body, branch, files: pr.files.map((file) => file.filename), checks: "pending" });
    this.reverts.push({ reverted: number, revert });
    return { number: revert, url: this.url("pull", revert) };
  }

  async updatePullRequestBranch(number: number): Promise<void> {
    const pr = this.pulls.get(number);
    if (!pr) throw new GitHubError(`Pull request #${number} not found`, 404);
    // What GitHub answers when the base cannot be merged in automatically.
    if (pr.mergeable === false) throw new GitHubError(`GitHub PUT /pulls/${number}/update-branch failed: 422 merge conflict between base and head`, 422);
    pr.headSha = `head-${number}-${this.headCounter++}`;
    pr.mergeableState = "clean";
    const base = this.branchRuns.get(this.repository.defaultBranch);
    if (base) this.headContains.set(pr.headSha, new Set([base.sha]));
    // A new head: its CI starts over, as on GitHub.
    if (pr.checks === "failing") Object.assign(pr, { checks: "pending", failed: [] });
  }

  async mergePullRequest(number: number): Promise<MergeResult> {
    const pr = this.pulls.get(number);
    if (!pr || pr.state !== "open") return { merged: false, message: "Pull request is not open" };
    if (pr.mergeable === false || pr.checks === "failing") return { merged: false, message: "Pull request is not mergeable" };
    if (this.refuseMerges) return { merged: false, message: this.refuseMerges };
    pr.state = "merged";
    this.merges.push(number);
    for (const [path, file] of this.files.get(pr.branch) ?? []) this.setFile(path, file.content);
    for (const other of this.pulls.values()) if (other.state === "open") other.mergeableState = "behind";
    return { merged: true, sha: `merge-${number}`, message: "Pull Request successfully merged" };
  }

  async createRelease(input: { tag: string; name: string; body: string; target: string }): Promise<{ url: string }> {
    // GitHub's answer to a tag that has a release already.
    if (this.releases.some((release) => release.tag === input.tag)) throw new GitHubError(`GitHub POST /releases failed: 422 Validation Failed: already_exists (tag_name)`, 422);
    this.releases.push(input);
    return { url: `https://github.com/${this.repository.owner}/${this.repository.name}/releases/tag/${input.tag}` };
  }

  async fastForwardToTag(branch: string, tag: string): Promise<string> {
    const release = this.releases.find((candidate) => candidate.tag === tag);
    if (!release) throw new GitHubError(`GitHub GET /git/ref/tags/${tag} failed: 404 Not Found`, 404);
    if (this.notFastForward) throw new GitHubError(`GitHub PATCH /git/refs/heads/${branch} failed: 422 Update is not a fast forward`, 422);
    this.fastForwards.push({ branch, tag });
    // The branch now holds every commit of the tagged one.
    this.branches.set(branch, [...(this.branches.get(release.target) ?? [])]);
    return release.target;
  }

  async getFile(path: string, ref: string): Promise<GitHubFile | undefined> {
    // A pull request's head SHA with no files of its own: its branch's files, over the base branch's it did not change.
    const pr = this.files.has(ref) ? undefined : [...this.pulls.values()].find((candidate) => candidate.headSha === ref);
    const file = pr ? (this.files.get(pr.branch)?.get(path) ?? this.files.get(pr.baseBranch)?.get(path)) : this.files.get(ref)?.get(path);
    return file && { ...file };
  }

  async listDirectory(path: string, ref: string): Promise<string[]> {
    const prefix = `${path}/`;
    return [...new Set([...(this.files.get(ref)?.keys() ?? [])].filter((file) => file.startsWith(prefix)).map((file) => file.slice(prefix.length).split("/")[0]))];
  }

  async putFile(input: { path: string; content: string; message: string; branch: string; sha?: string }): Promise<{ commitUrl: string }> {
    const route = `/repos/${this.repository.owner}/${this.repository.name}/contents/${input.path}`;
    if (this.workflowsForbidden && input.path.startsWith(".github/workflows/")) {
      throw new GitHubError(`GitHub PUT ${route} failed: 403 refusing to allow a GitHub App to create or update workflow \`${input.path}\` without \`workflows\` permission`, 403);
    }
    if (this.empty) throw new GitHubError(`GitHub PUT ${route} failed: 404 Branch ${input.branch} not found`, 404);
    if (this.protectedBranches.has(input.branch)) throw new GitHubError(`GitHub PUT ${route} failed: 409 Repository rule violations found`, 409);
    if (input.branch !== this.repository.defaultBranch && !this.branches.has(input.branch)) throw new GitHubError(`GitHub PUT ${route} failed: 404 Branch not found`, 404);
    const existing = this.files.get(input.branch)?.get(input.path);
    if (existing && existing.sha !== input.sha) throw new GitHubError(`GitHub PUT ${route} failed: 422 "sha" wasn't supplied`, 422);
    this.setFile(input.path, input.content, input.branch);
    this.fileCommits.push({ path: input.path, branch: input.branch, message: input.message });
    this.addCommit(input.branch, input.message, this.now().toISOString());
    return { commitUrl: this.branches.get(input.branch)![0].url };
  }

  async createBranch(branch: string, from: string): Promise<void> {
    if (this.empty) throw new GitHubError(`GitHub GET /git/ref/heads/${from} failed: 409 Git Repository is empty.`, 409);
    if (this.branches.has(branch)) throw new GitHubError(`GitHub POST /git/refs failed: 422 Reference already exists`, 422);
    this.branches.set(branch, []);
    this.files.set(branch, new Map(this.files.get(from) ?? []));
  }

  /** The pull requests closed through `closePullRequest`, in order. */
  readonly closedPullRequests: number[] = [];
  /** The branches deleted through `deleteBranch`, in order. */
  readonly deletedBranches: string[] = [];

  async closePullRequest(number: number): Promise<void> {
    const pr = this.pulls.get(number);
    if (!pr) throw new GitHubError(`GitHub GET /pulls/${number} failed: 404 Not Found`, 404);
    if (pr.state !== "open") return;
    pr.state = "closed";
    this.closedPullRequests.push(number);
  }

  async deleteBranch(branch: string): Promise<void> {
    if (!this.branches.delete(branch)) return;
    this.files.delete(branch);
    this.deletedBranches.push(branch);
  }

  async mergeBranch(base: string, head: string): Promise<void> {
    this.branchMerges.push({ base, head });
    if (this.mergeConflict) throw new GitHubError(`GitHub POST /repos/${this.repository.owner}/${this.repository.name}/merges failed: 409 Merge conflict`, 409);
  }

  async commitsAhead(base: string, head: string): Promise<GitHubCommitSummary[] | undefined> {
    const exists = (branch: string) => branch === this.repository.defaultBranch || this.branches.has(branch);
    if (!exists(base) || !exists(head)) return undefined;
    const onBase = new Set((this.branches.get(base) ?? []).map((commit) => commit.sha));
    return (this.branches.get(head) ?? []).filter((commit) => !onBase.has(commit.sha)).reverse();
  }

  async compareFiles(base: string, head: string): Promise<{ files: string[]; truncated: boolean } | undefined> {
    this.comparisons.push({ base, head });
    const files = this.comparedFiles.get(`${base}...${head}`);
    return files ? { files: [...files], truncated: files.length >= 300 } : undefined;
  }

  async branchContains(branch: string, sha: string): Promise<boolean> {
    if (branch === this.repository.defaultBranch) return true;
    return this.branchShas.get(branch)?.has(sha) ?? false;
  }

  async hasActionsSecret(name: string): Promise<boolean> {
    if (this.secretsForbidden) throw new GitHubError(`GitHub GET /actions/secrets/${name} failed: 403 Resource not accessible by integration`, 403);
    return this.secrets.has(name);
  }
}

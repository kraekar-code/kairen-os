import { GitHubError, withoutAgentMentions, type GitHubPort } from "./port";

/**
 * Writes a file Kairen manages on a repository's default branch: a commit
 * when it may, else through a pull request it merges itself when the branch
 * is protected. Blocked when GitHub refuses.
 */

export type ManagedFileWrite =
  | { status: "installed"; url?: string }
  /** Something only a person can fix. */
  | { status: "blocked"; message: string; url?: string }
  /** The file changed between Kairen's read and its write. */
  | { status: "raced" };

export interface ManagedFileChange {
  path: string;
  content: string;
  /** The file's current SHA when it exists. */
  sha?: string;
  message: string;
}

export interface ManagedFileProposal {
  /** The branch the pull request comes from, reused while it is open. */
  branch: string;
  title: string;
  body: string;
  /** What the pull request adds, for the blocked message: "the Claude Code workflow". */
  subject: string;
  /** What the owner must grant when GitHub refuses the write outright. */
  permissionsHint: string;
}

export async function writeManagedFile(github: GitHubPort, change: ManagedFileChange, proposal: ManagedFileProposal): Promise<ManagedFileWrite> {
  const { owner, name, defaultBranch } = github.repository;
  try {
    const { commitUrl } = await github.putFile({ ...change, branch: defaultBranch });
    return { status: "installed", url: commitUrl };
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    // GitHub's own words, not the request path (which names the workflows directory too).
    const reason = error.message.slice(error.message.indexOf(" failed: ") + 1).toLowerCase();
    if (error.status === 403 || error.status === 404 || /without `?workflows?`? (permission|scope)/.test(reason)) {
      return { status: "blocked", message: `Kairen could not write ${change.path} on ${owner}/${name}: ${proposal.permissionsHint}. (${error.message})` };
    }
    // Another hand of Kairen wrote it in the meantime.
    if (error.status === 422 && reason.includes("sha")) return { status: "raced" };
    if (error.status !== 409 && error.status !== 422) throw error;
  }

  // The default branch is protected: the same change through a pull request.
  const open = (await github.listPullRequests("open", 50)).find((pr) => pr.branch === proposal.branch);
  let number = open?.number;
  let url: string | undefined;
  if (!number) {
    try {
      await github.createBranch(proposal.branch, defaultBranch);
    } catch (error) {
      // A branch left from an earlier attempt is reused.
      if (!(error instanceof GitHubError && error.status === 422)) throw error;
    }
    const existing = await github.getFile(change.path, proposal.branch);
    await github.putFile({ ...change, sha: existing?.sha, branch: proposal.branch });
    const created = await github.createPullRequest({ title: proposal.title, body: withoutAgentMentions(proposal.body), head: proposal.branch, base: defaultBranch });
    number = created.number;
    url = created.url;
  }
  const merged = await github.mergePullRequest(number, { method: "squash" });
  if (merged.merged) return { status: "installed", url };
  return {
    status: "blocked",
    message: `${defaultBranch} is protected, so Kairen opened pull request #${number} to add ${proposal.subject}, and could not merge it (${merged.message}). Merge it, then retry.`,
    url,
  };
}

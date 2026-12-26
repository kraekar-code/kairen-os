import { STATUS_LABELS } from "./domain/mission-machine";
import type { Mission, RepositoryRef } from "./domain/types";

/**
 * "Continue in Claude Code": a mission handed from Kairen to a Claude Code
 * session the owner drives, through the links Claude Code documents. Both only
 * prefill the prompt; the owner reads it and sends it.
 *
 * - `claude-cli://open?repo=…&q=…` opens the CLI in a new terminal, in the
 *   local clone of the repository where `claude` already ran (else the home
 *   directory). https://code.claude.com/docs/en/deep-links
 * - `https://claude.ai/code?repositories=…&prompt=…` opens Claude Code on the
 *   web on the repository. https://code.claude.com/docs/en/web-quickstart
 *
 * Neither link selects a branch, so the prompt says which one to check out.
 */

/** The deep link's documented limit on `q` is 5,000 characters; the prompt stays under it with room to spare. */
export const HANDOFF_PROMPT_MAX = 4_500;
/** A long field is cut to this before the whole prompt is. */
const FIELD_MAX = 1_200;
const LIST_MAX = 12;

export interface HandoffLinks {
  prompt: string;
  terminal: string;
  web: string;
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

function bullets(items: readonly string[]): string[] {
  const shown = items.slice(0, LIST_MAX).map((item) => `- ${clip(item, 300)}`);
  return items.length > LIST_MAX ? [...shown, `- … and ${items.length - LIST_MAX} more on the mission page`] : shown;
}

/** The branch the work continues on: the pull request's, else the mission's, else none yet. */
export function handoffBranch(mission: Pick<Mission, "pullRequest" | "branch">): string | undefined {
  const pr = mission.pullRequest && !mission.pullRequest.simulated ? mission.pullRequest : undefined;
  return pr?.branch ?? mission.branch;
}

/** A query string with `%20` for spaces (never `+`), which every handler decodes the same way. */
function query(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");
}

/**
 * The prompt that picks the mission up where Kairen's agents left it: what to
 * build, where the work stands and what is in the way, then how to hand it
 * back (the same branch, so Kairen's pull request follows it).
 */
export function handoffPrompt(input: { mission: Mission; repository: RepositoryRef; missionUrl?: string }): string {
  const { mission, repository, missionUrl } = input;
  const repo = `${repository.owner}/${repository.name}`;
  const branch = handoffBranch(mission);
  const pr = mission.pullRequest && !mission.pullRequest.simulated ? mission.pullRequest : undefined;
  const base = mission.baseBranch ?? repository.defaultBranch;
  const lines: string[] = [`Continue Kairen Mission #${mission.number} on ${repo}: ${mission.title}`];
  if (missionUrl) lines.push(`Mission page: ${missionUrl}`);
  lines.push(`Status in Kairen: ${STATUS_LABELS[mission.status]}`);
  if (mission.issue) lines.push(`GitHub issue: #${mission.issue.number} ${mission.issue.url}`);
  if (pr) lines.push(`Pull request: #${pr.number} ${pr.url} (${pr.state}, checks ${pr.checks}${pr.mergeable === false ? ", has conflicts" : ""})`);
  lines.push(branch ? `Branch: ${branch}. Check it out first: git fetch origin ${branch} && git switch ${branch}` : `No branch yet: create one from ${base}.`);

  const blocker = mission.blocker?.message ?? mission.waiting?.message;
  if (blocker) lines.push("", "Where it is stuck:", clip(blocker, FIELD_MAX));

  lines.push("", "Request (the owner's words):", clip(mission.request, FIELD_MAX));
  const spec = mission.spec;
  if (spec) {
    lines.push("", "Summary:", clip(spec.summary, FIELD_MAX));
    if (spec.acceptanceCriteria.length) lines.push("", "Acceptance criteria:", ...bullets(spec.acceptanceCriteria));
    if (spec.outOfScope.length) lines.push("", "Out of scope:", ...bullets(spec.outOfScope));
    if (spec.strategy.trim()) lines.push("", "Suggested approach:", clip(spec.strategy, FIELD_MAX));
  }
  const failedQa = mission.qa?.verdict === "fail" ? mission.qa.findings : [];
  const requestedChanges = mission.review?.verdict === "changes_requested" ? mission.review.findings : [];
  if (failedQa.length) lines.push("", "Open QA findings:", ...bullets(failedQa));
  if (requestedChanges.length) lines.push("", "Open review findings:", ...bullets(requestedChanges));

  lines.push(
    "",
    pr
      ? `When done, run the repository's checks and push to ${branch}: Kairen follows pull request #${pr.number}. Do not open another pull request.`
      : `When done, run the repository's checks, push the branch and open a pull request into ${base} that says "Closes #${mission.issue?.number ?? "<issue>"}", so Kairen attaches it.`,
  );
  const prompt = lines.join("\n");
  return prompt.length <= HANDOFF_PROMPT_MAX ? prompt : `${prompt.slice(0, HANDOFF_PROMPT_MAX - 40).trimEnd()}\n… (the rest is on the mission page)`;
}

/** The prompt and both links for a mission of a project connected to a repository. */
export function handoffLinks(input: { mission: Mission; repository: RepositoryRef; missionUrl?: string }): HandoffLinks {
  const prompt = handoffPrompt(input);
  const repo = `${input.repository.owner}/${input.repository.name}`;
  const terminal = `claude-cli://open?${query({ repo, q: prompt })}`;
  const web = `https://claude.ai/code?${query({ repositories: repo, prompt })}`;
  return { prompt, terminal, web };
}

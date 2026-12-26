import { attachmentsMarkdown } from "../domain/attachments";
import type { ReleaseReadiness } from "../domain/release";
import type { MergeConflictRecord, Mission, MissionStatus, Project, PullRequestRef, Release } from "../domain/types";
import { missionMarker } from "../github/port";

/** What several steps of the orchestrator use: limits, errors and small helpers. */

export type StepOutcome = "progressed" | "waiting" | "done";

export type IntakeResult =
  | { kind: "mission"; mission: Mission }
  | { kind: "release"; release: Release; readiness: ReleaseReadiness; message: string };

export interface CommandResult {
  ok: boolean;
  message: string;
}

export class CommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CommandError";
  }
}

export function withoutPlanWait(mission: Mission): Mission {
  return mission.waiting?.reason === "plan" ? { ...mission, waiting: undefined } : mission;
}

export function slugify(value: string, max = 40): string {
  const slug = value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, max).replace(/-+$/, "") || "change";
}

export function lastEnteredAt(mission: Mission, status: MissionStatus): string | undefined {
  for (let index = mission.history.length - 1; index >= 0; index -= 1) {
    if (mission.history[index].to === status) return mission.history[index].at;
  }
  return undefined;
}

export function numbers(values: readonly number[]): string {
  return values.map((value) => `#${value}`).join(", ");
}

/** The developer's instruction for a conflict round; the coding agent recognises it by its prefix. */
export function conflictFeedback(pr: Pick<PullRequestRef, "number">, conflict: MergeConflictRecord): string {
  const cause = conflict.causedBy.length ? ` after ${numbers(conflict.causedBy)} merged` : "";
  const files = conflict.files.length ? ` Files changed on both sides: ${conflict.files.slice(0, 8).join(", ")}${conflict.files.length > 8 ? ` +${conflict.files.length - 8}` : ""}.` : "";
  return `Merge conflict: PR #${pr.number} no longer merges into ${conflict.baseBranch}${cause}. Merge ${conflict.baseBranch} into the branch, resolve the conflicts keeping both changes, run the checks and push.${files}`;
}

/** The summary the runner reported after the current dispatch, whatever the round did; undefined when it said nothing. */
export function dispatchReport(mission: Mission): string | undefined {
  const dispatch = mission.dispatch;
  if (!dispatch) return undefined;
  const report = [...(mission.developerUsage?.reports ?? [])].reverse().find((entry) => entry.at >= dispatch.at && entry.summary?.trim());
  return report?.summary?.trim().slice(0, 3000);
}

/** How a CI round's instructions open: a hand-over of that round describes the checks again. */
export const CI_FEEDBACK = "CI is failing on PR #";

/** The branch a mission's pull request merges into: its feature branch for a part of a feature that ships together, else the project's base branch. */
export function baseBranchOf(project: Pick<Project, "repository">, mission: Pick<Mission, "baseBranch">): string {
  return mission.baseBranch ?? project.repository?.defaultBranch ?? "main";
}

/** A mission another one depends on, as the developer brief lists it. */
export interface BriefDependency {
  number: number;
  title: string;
  /** Its pull request, when it has one. */
  prNumber?: number;
  /** The branch it was merged into, once merged. */
  mergedInto?: string;
}

/** The dependencies of a mission with what the brief says about each: its pull request and the branch it was merged into, when known. */
export function briefDependencies(mission: Mission, project: Pick<Project, "repository">, missions: Mission[]): BriefDependency[] {
  const byId = new Map(missions.map((other) => [other.id, other]));
  const found: BriefDependency[] = [];
  for (const id of mission.dependsOn) {
    const dependency = byId.get(id);
    if (!dependency) continue;
    const merged = dependency.pullRequest?.state === "merged";
    found.push({
      number: dependency.number,
      title: dependency.title,
      prNumber: dependency.pullRequest?.number,
      mergedInto: merged ? baseBranchOf(project, dependency) : undefined,
    });
  }
  return found;
}

function dependencyLine(dependency: BriefDependency, missionBase: string, defaultBranch: string): string {
  const parts = [`- #${dependency.number} ${dependency.title}`];
  if (dependency.prNumber !== undefined) parts.push(`PR #${dependency.prNumber}`);
  if (dependency.mergedInto) parts.push(`merged into \`${dependency.mergedInto}\``);
  let line = parts.join(" · ");
  if (dependency.mergedInto && dependency.mergedInto !== missionBase) {
    line += ` — Warning: not yet on ${missionBase}; merge ${defaultBranch} into it first.`;
  }
  return line;
}

export function issueBody(mission: Mission, dependencies: BriefDependency[] = [], project?: Pick<Project, "repository">): string {
  const defaultBranch = project?.repository?.defaultBranch ?? "main";
  const missionBase = mission.baseBranch ?? defaultBranch;
  const spec = mission.spec;
  const sections = [spec?.summary ?? mission.request];
  if (spec) {
    sections.push(`## Acceptance criteria\n${spec.acceptanceCriteria.map((criterion) => `- [ ] ${criterion}`).join("\n")}`);
    if (spec.impactedAreas.length) sections.push(`## Expected areas\n${spec.impactedAreas.map((area) => `- \`${area}\``).join("\n")}`);
    if (spec.strategy) sections.push(`## Approach\n${spec.strategy}`);
    if (spec.designNotes) sections.push(`## Design notes\n${spec.designNotes}`);
    if (spec.outOfScope.length) sections.push(`## Out of scope\n${spec.outOfScope.map((item) => `- ${item}`).join("\n")}`);
  }
  if (dependencies.length) sections.push(`## Depends on\n${dependencies.map((dependency) => dependencyLine(dependency, missionBase, defaultBranch)).join("\n")}`);
  sections.push(`## Original request\n> ${mission.request.replace(/\n/g, "\n> ")}`);
  if (mission.attachments?.length) sections.push(`## Attached files\n${attachmentsMarkdown(mission.attachments)}`);
  if (mission.track === "pair") sections.push(pairDelivery(mission));
  sections.push(`---\nManaged by Kairen · Mission #${mission.number} · ${missionMarker(mission.id)}`);
  return sections.join("\n\n");
}

/**
 * How a Pair mission's pull request must look for Kairen to find it: the
 * human builds it in their own Claude Code session from this issue, on any
 * branch, so the pull request names the issue and carries the mission's
 * marker. No agent mention: nothing may start the repository's own agent.
 */
function pairDelivery(mission: Mission): string {
  return [
    "## How to deliver",
    "This mission is built in your own Claude Code session (Pair). Kairen dispatches no agent: it attaches your pull request, waits for its CI, and records the merge.",
    `- Work on any branch; open one pull request against \`${mission.baseBranch ?? "the default branch"}\`.`,
    `- Put these two lines in the pull request's description, as they are:\n  \`Closes #<this issue>\`\n  \`${missionMarker(mission.id)}\``,
    "- Keep the checks green: CI is this mission's validation.",
    "- Merge it on GitHub when you are happy with it.",
  ].join("\n");
}

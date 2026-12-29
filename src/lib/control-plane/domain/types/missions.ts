import type { MissionMarathon } from "../marathon";
import type { AgentRole } from "./agents";
import type { ISODateTime } from "./common";
import type { MissionTrack } from "./projects";
import type { DecisionKind, DeveloperUsage, LaunchQuestionRecord, RunArticle, TokenUsage } from "./runs";

/** Missions, from request to merge. */

export const MISSION_STATUSES = [
  "inbox",
  "refining",
  "ready",
  "in_progress",
  "testing",
  "review",
  "ready_to_merge",
  "merged",
  "ready_for_release",
  "released",
  "blocked",
  "cancelled",
] as const;

export type MissionStatus = (typeof MISSION_STATUSES)[number];

export type MissionType = "feature" | "bug" | "improvement" | "design" | "chore";

export type MissionPriority = "urgent" | "high" | "normal" | "low";

/**
 * The Product Owner's estimate of a mission against one developer run:
 * small (up to about 3 files in one area; the run gets fewer turns), medium
 * (one area of the product, up to about 8 files, one screen of visual work),
 * large (more than one run is likely to finish).
 */
export const MISSION_SIZES = ["small", "medium", "large"] as const;

export type MissionSize = (typeof MISSION_SIZES)[number];

export interface MissionSpec {
  summary: string;
  acceptanceCriteria: string[];
  /** Repository paths or path prefixes the change is expected to touch (`src/app/auth/`). */
  impactedAreas: string[];
  designRequired: boolean;
  /** Product Design output, when design was required. */
  designNotes?: string;
  /** How the Developer should approach it. */
  strategy: string;
  outOfScope: string[];
  /** Absent for missions specified before sizes were estimated. */
  size?: MissionSize;
  /** The change removes or changes behaviour, data or APIs existing customers rely on. Absent: not breaking (missions specified before this existed). */
  breaking?: boolean;
  /** The feature flag gating a breaking change (`FLAG_NAME_PATTERN`); present only when `breaking` is true. */
  flagName?: string;
}

/** A feature flag name: lowercase words joined by single hyphens (`new-billing-api`), at most 64 characters. */
export const FLAG_NAME_PATTERN = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

export const FLAG_NAME_MAX_LENGTH = 64;

export function isFlagName(value: unknown): value is string {
  return typeof value === "string" && value.length <= FLAG_NAME_MAX_LENGTH && FLAG_NAME_PATTERN.test(value);
}

/** What a flag name must be, stating the pattern: every refusal of a flag name (breaking or release) quotes it. */
export const FLAG_NAME_RULE = `a kebab-case flag name matching ${FLAG_NAME_PATTERN.source} (lowercase letters, digits and single hyphens, at most ${FLAG_NAME_MAX_LENGTH} characters, for example new-billing-api)`;

/** Why `value` is not a flag name (`FLAG_NAME_RULE`, after `subject`), or undefined when it is one. */
export function flagNameError(value: unknown, subject: string): string | undefined {
  return isFlagName(value) ? undefined : `${subject} needs ${FLAG_NAME_RULE}`;
}

/** One mission of a split the Product Owner proposes: a full specification of its own. */
export interface MissionSplitPart {
  title: string;
  type: MissionType;
  priority: MissionPriority;
  spec: MissionSpec;
  /** 1-based positions of the earlier parts it needs merged first. */
  dependsOn: number[];
}

/** A request that bundles independent deliverables, as the missions it should become. */
export interface MissionSplitProposal {
  reason: string;
  parts: MissionSplitPart[];
  /**
   * The parts are not worth showing users one by one (a screen without its
   * data, half a flow): they are built on a feature branch and reach the base
   * branch — production — together, in one pull request.
   */
  shipTogether?: boolean;
}

export type BlockerKind = "decision" | "failure";

export interface MissionBlocker {
  kind: BlockerKind;
  message: string;
  since: ISODateTime;
  /** Status the mission returns to when unblocked. */
  resumeStatus: MissionStatus;
  decisionId?: string;
}

/** What the Product Owner made of a paused mission's edited description (`Orchestrator.resumeMission`). */
export type DescriptionReviewOutcome = "approved" | "rejected" | "clarification";

/**
 * The owner paused the mission: no agent step starts on it (a run already
 * going ends on its own), and its description, `spec.summary`, may be edited.
 * Resuming sends the edited text to the Product Owner, and only its approval
 * writes it to the specification and lifts the pause.
 */
export interface MissionPause {
  since: ISODateTime;
  by: string;
  /** The description as the owner last saved it; the specification keeps the approved text until the Product Owner accepts it. */
  description: string;
  /** The Product Owner's last review: a rejection's reason, or the detail it asked for. */
  review?: { outcome: Exclude<DescriptionReviewOutcome, "approved">; reason: string; at: ISODateTime };
  /** The open clarification decision the Product Owner asked for; resuming waits for its answer. */
  decisionId?: string;
  /** The owner's answers to its clarifications, oldest first, given to its next review. */
  answers?: Array<{ question: string; answer: string }>;
}

/** Statuses a mission can be paused in: specified, not yet decided for merge. */
export const PAUSABLE_STATUSES: readonly MissionStatus[] = ["ready", "in_progress", "testing", "review"];

/** The longest description the owner may write on a paused mission, in characters. */
export const MISSION_DESCRIPTION_MAX_CHARS = 4000;

/** A pull request that no longer merges cleanly into the base branch, sent back to its developer. */
export interface MergeConflictRecord {
  baseBranch: string;
  /** Files the PR shares with the pull requests merged since it was built. */
  files: string[];
  /** PR numbers merged into the base branch that most likely caused it. */
  causedBy: number[];
  detectedAt: ISODateTime;
}

/**
 * A QA or Code Review verdict Claude Code is writing on Kairen's runner
 * (remote-verdict.ts): dispatched for one head of the pull request, then the
 * runner's report, kept until the mission's next pass applies it.
 */
export interface PendingVerdict {
  role: "qa" | "code_review";
  runId: string;
  dispatchId: string;
  /** The runner proves the dispatch with the token whose hash this is. */
  tokenHash: string;
  /** The pull request head the verdict is about: a newer head makes it stale. */
  headSha: string;
  startedAt: ISODateTime;
  /** The task the runner fetches: the mission, its criteria, what to return. */
  brief: string;
  /** Once reported: the verdict, as the API seat's contract has it (QaOutput or ReviewOutput). */
  output?: Record<string, unknown>;
  /** Once reported: why there is no verdict. */
  failure?: string;
  usage?: TokenUsage;
  /** The owner's skills and articles in the brief, for the run's record. */
  articles?: RunArticle[];
  runUrl?: string;
  /** QA was asked to start the application and use it (`ProjectSettings.qaOpensApp`): its screenshots are taken. */
  live?: boolean;
}

/** A screenshot QA took of the application, stored in Vercel Blob (verdict-screenshots.ts). */
export interface QaScreenshot extends MissionAttachment {
  /** The verdict's run it belongs to (`PendingVerdict.dispatchId`). */
  dispatchId: string;
}

/** What an active mission is waiting for. Resolves on its own; not a block. */
export interface MissionWaiting {
  /** `base_red`: the pull request's CI fails only on checks that also fail on the base branch. `verdict`: QA or Code Review runs on Claude Code on Kairen's runner (`Mission.pendingVerdict`). `plan`: an agent's answer comes from the owner's Claude plan (plan-tasks.ts). */
  reason: "dependency" | "conflict" | "capacity" | "developer" | "ci" | "merge_queue" | "base_red" | "verdict" | "plan";
  message: string;
  relatedMissionIds: string[];
  /** With `base_red`: the base branch's run the failures were found on, and the checks it shares with the pull request. */
  baseRed?: BaseRedRecord;
}

/** The base branch's latest completed CI run, red on the same checks as a mission's pull request. */
export interface BaseRedRecord {
  baseBranch: string;
  /** The base branch's commit the run checked. */
  sha: string;
  url: string;
  /** The pull request's failures the base shares: check names, each with the test files it names, e.g. `e2e (graph.spec.ts)`. */
  shared: string[];
  since: ISODateTime;
}

/**
 * A hand-over Kairen's central runner works on: a run of `workflow` in Kairen's
 * own repository (not the project's), found by the `dispatchId` in its title,
 * that commits to `branch` of the project's repository.
 */
export interface RunnerDispatch {
  /** The runner repository, `owner/name`. */
  repository: string;
  /** Its workflow file name, e.g. `kairen-developer.yml`. */
  workflow: string;
  /** The branch the workflow runs from. */
  ref: string;
  dispatchId: string;
  /** The project repository's branch the runner works on: the mission's, or its pull request's on corrections. */
  branch: string;
  /** The runner reports Claude Code's progress to Kairen with a token made for this dispatch: its SHA-256, never the token (`runner-progress.ts`). */
  progressTokenHash?: string;
}

/** The latest hand-over to the Developer; `round` is the correction round it answered. */
export interface DevelopmentDispatchRecord {
  round: number;
  at: ISODateTime;
  /** `human`: a Pair mission, built by the human in their own session; nothing is dispatched. `feature`: Kairen opened the feature branch's pull request itself. */
  mode: "external" | "completed" | "human" | "feature";
  externalUrl?: string;
  /** Present when Kairen's runner works on it, rather than an agent answering a mention in the project's repository. */
  runner?: RunnerDispatch;
  /** PR head when corrections were requested; new commits move it. */
  baseSha?: string;
  /** Hand-overs of this round so far: 1, then more each time the task is handed over again. Absent means 1. */
  attempt?: number;
  /** Hand-overs of this round made again because GitHub Actions never gave a job a machine: they do not count in `attempt`. Absent means 0. */
  infrastructureRetries?: number;
  /** The corrections this hand-over carried, to hand the round over again as it was. */
  feedback?: string[];
  /**
   * The agent's run ended without a commit but with an answer to the corrections (one it judged
   * wrong or already done): Kairen sent the pull request back to QA and review with that answer.
   */
  answer?: string;
  /** The round is to be handed over again (the agent stalled): the Developer's next step does it. */
  again?: { reason: string; by: "coordinator" | "human"; infrastructure?: boolean };
  /** The Coordinator's watch over an agent that gives no sign of progress. */
  supervision?: DispatchSupervision;
}

/** What the Coordinator last made of a silent developer agent (docs/control-center/architecture.md, "Supervising the developer"). */
export interface DispatchSupervision {
  checkedAt: ISODateTime;
  /** Its diagnosis at that check, one sentence. */
  message: string;
  /** The agent's branch holding work since the hand-over, when there is one without a pull request. */
  branch?: string;
  /** It asked you what to do: that decision is open. */
  decisionId?: string;
  /** You chose to keep waiting: it leaves the agent alone until then. */
  waitUntil?: ISODateTime;
}

export type CheckState = "none" | "pending" | "passing" | "failing";

export interface PullRequestRef {
  number: number;
  url: string;
  branch: string;
  title: string;
  headSha?: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  /** GitHub's answer; `null` while GitHub is still computing it. */
  mergeable: boolean | null;
  /** The branch is behind its base. */
  behind: boolean;
  checks: CheckState;
  files: string[];
  /** Created by the simulation provider; there is nothing on GitHub. */
  simulated?: boolean;
  /** Head SHA QA and review validated; a different head means new commits. */
  validatedSha?: string;
  /** The commit the merge made on the base branch, when Kairen merged it. */
  mergeSha?: string;
}

export interface ValidationVerdict {
  verdict: "pass" | "fail";
  summary: string;
  /** Blocking: sent back to the developer when the verdict fails. */
  findings: string[];
  /** Minor remarks the developer is never sent back for. */
  notes?: string[];
  agentId: string;
  at: ISODateTime;
  /** QA was asked to start the application and use it: the run its screenshots belong to. */
  live?: { dispatchId: string };
}

export interface ReviewVerdict {
  verdict: "approve" | "changes_requested";
  summary: string;
  /** Blocking: sent back to the developer when changes are requested. */
  findings: string[];
  /** Minor remarks the developer is never sent back for. */
  notes?: string[];
  /** A concern significant enough to ask the human instead of looping with the developer. */
  majorConcern?: string;
  agentId: string;
  at: ISODateTime;
}

export interface StatusChange {
  from: MissionStatus | null;
  to: MissionStatus;
  at: ISODateTime;
  reason: string;
  /** The type of the event that caused the transition; absent on histories written before it was recorded. */
  event?: string;
}

/** Lease on a mission while an agent works on it; stops two invocations running the same step. */
export interface ActiveRun {
  runId: string;
  role: AgentRole;
  startedAt: ISODateTime;
}

/**
 * An agent call that failed on something passing (a rate limit, an overloaded
 * provider, a network error) and is tried again later instead of blocking the
 * mission (`agent-retry.ts`): the role, how many attempts failed so far, and
 * when the next one may start.
 */
export interface AgentRetry {
  role: AgentRole;
  attempts: number;
  nextAt: ISODateTime;
  lastError: string;
}

/** A file the human attached to the request, stored in Vercel Blob. */
export interface MissionAttachment {
  url: string;
  name: string;
  contentType: string;
  size: number;
}

/**
 * One instruction the owner sent from the mission's "Provide instruction" panel
 * (`domain/instruction-thread.ts`), while the mission was blocked on a
 * correction_limit or agent_failure decision. Kept in `Mission.instructionThread`,
 * apart from `correctionHistory` and from the general comments.
 */
export interface InstructionThreadEntry {
  id: string;
  at: ISODateTime;
  text: string;
  /** The file sent with it; also added to the mission's attachments so the developer's run gets it. */
  attachment?: MissionAttachment;
  /** The block it answered. */
  decisionId: string;
  decisionKind: DecisionKind;
  /** The correction round the mission was on when it was sent. */
  round: number;
}

/** A correction round as Mission.correctionHistory keeps it: the findings it was sent back with, normalised. */
export interface CorrectionHistoryEntry {
  findings: string[];
  headSha?: string;
  /** What sent it back. Absent on older missions. */
  source?: "qa" | "ci" | "review" | "conflict";
  /** The developer's answer or report to these findings, bounded by DEVELOPER_ANSWER_MAX_CHARS. Absent when it gave neither, and on older missions. */
  answer?: string;
}

export interface Mission {
  id: string;
  projectId: string;
  /** Sequential per project: Mission #42. */
  number: number;
  title: string;
  /** The human's words, verbatim. */
  request: string;
  /** Files attached to the request (design direction, mockups, screenshots). */
  attachments?: MissionAttachment[];
  /** The exploration the request came out of, when it did. */
  exploration?: { id: string; number: number };
  /** The idea it was launched from, when it was: lets an interrupted launch find the mission it created. */
  idea?: { id: string; launch: string };
  /** The cost recommendation (recommendations.ts) it was created from, when it was: at most one mission per recommendation. */
  recommendation?: { id: string };
  /** The mission it is a part of, when a split created it. */
  splitFrom?: { id: string; number: number };
  /** Absent: the project's merge and release policies, and every question goes to the human. */
  track?: MissionTrack;
  /** A marathon (`domain/marathon.ts`): built from its brief by long runs on its own branch, validated by CI alone. */
  marathon?: MissionMarathon;
  /** The branch its pull request merges into, when it is not the project's base branch: a part of a feature built on a feature branch. */
  baseBranch?: string;
  /**
   * A feature split into parts that ship together: its parts are built and
   * merged on `branch`, and this mission then brings the branch to the base
   * branch in one pull request, validated by CI.
   */
  feature?: { branch: string; parts: string[] };
  /** Dollars the human granted past the project's cost ceiling. */
  costAllowanceUsd?: number;
  /**
   * An Autopilot mission's check for a critical question before its first
   * Developer run: set once checked, so it is asked at most once. `question`
   * is absent when none applied; `answer` is the owner's reply, given to the
   * Developer in its brief.
   */
  launchQuestion?: LaunchQuestionRecord;
  /**
   * The owner let this mission change workflows: Kairen's runner pushes its
   * changes under .github/workflows/ (and, on the runner repository itself,
   * under .github/ and scripts/runner/), which it refuses otherwise. Set on
   * the mission screen only, never by an agent, and not carried to a split's parts.
   */
  allowWorkflowChanges?: boolean;
  /** GitHub refused to merge it: not tried again before this time. */
  mergeRetryAt?: ISODateTime;
  /** The split the Product Owner proposed, while the human decides on it. */
  splitProposal?: MissionSplitProposal;
  type: MissionType;
  priority: MissionPriority;
  status: MissionStatus;
  spec?: MissionSpec;
  /** Mission ids that must be merged first. */
  dependsOn: string[];
  waiting?: MissionWaiting;
  blocker?: MissionBlocker;
  /** Paused by the owner to edit its description: no agent step starts until the Product Owner approves the edit. */
  pause?: MissionPause;
  issue?: { number: number; url: string };
  branch?: string;
  pullRequest?: PullRequestRef;
  qa?: ValidationVerdict;
  /** What QA saw of the application, over every round: the current verdict's are `verdictScreenshots`. */
  qaScreenshots?: QaScreenshot[];
  review?: ReviewVerdict;
  dispatch?: DevelopmentDispatchRecord;
  /** Rework rounds requested by QA or review. */
  corrections: number;
  /** Extra rounds the human granted past the project's limit. */
  correctionAllowance?: number;
  /** What the last correction round was sent back with, so the next round can tell whether it changed anything. */
  lastCorrection?: { findings: string[]; headSha?: string };
  /** The most recent correction rounds, oldest first, bounded by CORRECTION_HISTORY_CAP. Absent on older missions. */
  correctionHistory?: CorrectionHistoryEntry[];
  /** The owner's instructions from the "Provide instruction" panel, oldest first, bounded by INSTRUCTION_THREAD_CAP. Survives retries and other unblocks. */
  instructionThread?: InstructionThreadEntry[];
  /** Feedback for the next development round. */
  feedback: string[];
  /** Set while the developer resolves a conflict with the base branch. */
  conflict?: MergeConflictRecord;
  releaseId?: string;
  activeRun?: ActiveRun;
  /** QA or Code Review running on Claude Code on Kairen's runner, until its verdict is applied (remote-verdict.ts). */
  pendingVerdict?: PendingVerdict;
  /** Set while a failed agent call waits to be tried again; cleared when a run succeeds or the mission blocks. */
  agentRetry?: AgentRetry;
  /** What the developer agent on GitHub reported it spent, run by run. */
  developerUsage?: DeveloperUsage;
  history: StatusChange[];
  createdBy: string;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  revision: number;
}

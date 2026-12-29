import type { AgentRole } from "./agents";
import type { ISODateTime } from "./common";
import type { DocumentationUpdateProposal } from "./releases";

/** Agent runs, what they used, activity and the owner's decisions. */

// ----- usage --------------------------------------------------------------------------------

/** Tokens and estimated cost of one or more model calls (usage.ts). */
export interface TokenUsage {
  calls: number;
  /** Input not read from or written to the prompt cache. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Estimated from list prices, for the calls that have one; absent when none has. */
  costUsd?: number;
  /** Calls with no known price: `costUsd` leaves them out. */
  unpricedCalls: number;
}

/** One run of a developer agent on GitHub, from the usage comment its workflow posts. */
export interface DeveloperUsageReport {
  commentId: number;
  url: string;
  at: ISODateTime;
  model?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd?: number;
  /** What the run said it did, how it checked it and what it left undone: the summary quoted in the runner's report. */
  summary?: string;
  /** Which credential paid: the Claude plan (its cost is then an estimate at API prices, not a charge) or the API key. */
  billing?: "plan" | "api";
  /** How the run ended, from the runner's report ("**Kairen developer run** failed — …"); absent for reports read before it was recorded or posted by another workflow. Its duration is only known when Claude Code's result carried `duration_ms` (see `durationMs`). */
  status?: RunOutcome;
  /** Claude Code's `num_turns` for the run, when the usage line carries it. */
  turns?: number;
  /** Claude Code's `duration_ms` for the run, in milliseconds, when the usage line carries it. */
  durationMs?: number;
  /** How many tool calls the permission mode denied (the size of `permission_denials`), when the usage line carries it. */
  permissionDenials?: number;
}

export interface DeveloperUsage {
  reports: DeveloperUsageReport[];
  /** Comments on `threads` are read from here on (the time of the last look). */
  checkedAt?: ISODateTime;
  /** The issue and pull request numbers read up to `checkedAt`; any other thread is read from the mission's start. */
  threads?: number[];
}

// ----- agent runs -------------------------------------------------------------------------

export type AgentRunStatus = "running" | "succeeded" | "failed" | "dispatched";

/** How a finished run ended. */
export type RunOutcome = Extract<AgentRunStatus, "succeeded" | "failed">;

export interface AgentRun {
  id: string;
  projectId: string;
  missionId?: string;
  releaseId?: string;
  explorationId?: string;
  role: AgentRole;
  agentId: string;
  model?: string;
  status: AgentRunStatus;
  /** Present-tense, human-readable: "Refining requirements". */
  activity: string;
  /**
   * Plain text, or for a Product Owner run the JSON of its step-level
   * diagnostics carrying that text (`run-diagnostics.ts`): read it with
   * `runSummaryText`.
   */
  summary?: string;
  error?: string;
  externalUrl?: string;
  /** The model calls the run made. Absent for runs that call no model (rules, hand-overs to GitHub agents). */
  usage?: TokenUsage;
  /** The owner's skills and knowledge articles the agent was given, as they were then. Absent: none, or a run from before they were kept. */
  articles?: RunArticle[];
  startedAt: ISODateTime;
  finishedAt?: ISODateTime;
}

/** An article of the owner's library as a run carried it: `version` is the date of the text it had. */
export interface RunArticle {
  id: string;
  version: ISODateTime;
}

// ----- activity and decisions -------------------------------------------------------------

export type ActivityActor = AgentRole | "kairen" | "human" | "github";

export type ActivityTone = "info" | "progress" | "success" | "warning" | "attention";

export interface Activity {
  id: string;
  projectId: string;
  missionId?: string;
  missionNumber?: number;
  explorationNumber?: number;
  actor: ActivityActor;
  message: string;
  tone: ActivityTone;
  at: ISODateTime;
  /** A page outside Kairen the entry is about, such as a pull request. */
  link?: { label: string; url: string };
}

export type DecisionKind =
  | "clarification"
  | "duplicate"
  /** The Product Owner proposes to split the request into several missions. */
  | "split"
  | "architecture"
  | "correction_limit"
  | "agent_failure"
  | "pull_request_closed"
  /** The developer agent stopped giving signs of progress; the mission keeps waiting for it meanwhile. */
  | "stalled_development"
  | "release_approval"
  /** After a release, the Product Owner proposes to bring the brief and knowledge up to date. */
  | "knowledge_update"
  /** The base branch's CI failed after an automatic merge: automatic merges are suspended. */
  | "autopilot_suspended"
  /** The base branch is red and no open mission repairs it: Kairen proposes to open one. */
  | "base_repair"
  /** The base branch stays red but the commit to revert was not merged by Kairen: the human decides what to do. */
  | "revert_refused"
  /** An Autopilot mission reached the project's cost ceiling. */
  | "cost_limit"
  /** Before an Autopilot mission's first Developer run: a critical question (budget, priority, deadline or scope) to answer, or cancel the mission. */
  | "autopilot_question";

/** What a pre-launch question is about. */
export const LAUNCH_QUESTION_TOPICS = ["budget", "priority", "deadline", "scope"] as const;

export type LaunchQuestionTopic = (typeof LAUNCH_QUESTION_TOPICS)[number];

/** On a mission: the pre-launch check (`Mission.launchQuestion`). */
export interface LaunchQuestionRecord {
  checkedAt: ISODateTime;
  question?: { topic: LaunchQuestionTopic; text: string; decisionId: string };
  answer?: string;
}

export interface DecisionOption {
  id: string;
  label: string;
}

export interface Decision {
  id: string;
  projectId: string;
  missionId?: string;
  releaseId?: string;
  kind: DecisionKind;
  question: string;
  context?: string;
  options: DecisionOption[];
  allowFreeText: boolean;
  status: "open" | "resolved";
  answer?: { optionId?: string; text?: string };
  /** On a knowledge_update decision: what the Product Owner proposes to change. */
  documentationUpdate?: DocumentationUpdateProposal;
  /** Answered by Kairen on an Autopilot mission's behalf, not by the human. */
  answeredBy?: "autopilot";
  /**
   * Kairen's one automatic unblock attempt on an Autopilot mission's decision
   * (flag `unblock-plan`): set before the diagnosis starts, so a decision is
   * never diagnosed and applied automatically twice.
   */
  autoUnblock?: { at: ISODateTime; explorationNumber?: number };
  createdAt: ISODateTime;
  resolvedAt?: ISODateTime;
}

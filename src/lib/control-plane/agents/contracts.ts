import type {
  BacklogPriority,
  AuditConfidence,
  AuditPriority,
  AuditSeverity,
  AuditVerdict,
  AgentRole,
  BacklogItem,
  BusinessContext,
  Deliverable,
  DescriptionReviewOutcome,
  CoachActionKind,
  Exploration,
  ExplorationMessage,
  LaunchQuestionTopic,
  MergeConflictRecord,
  Mission,
  MissionMode,
  MissionPriority,
  MissionSpec,
  MissionSplitProposal,
  MissionStatus,
  MissionType,
  Project,
  ProjectDocumentationUpdate,
  PullRequestRef,
  Release,
  RunnerDispatch,
  TeamAssignment,
  WebSource,
} from "../domain/types";
import { LAUNCH_QUESTION_TOPICS } from "../domain/types";
import type { GitHubPort } from "../github/port";
import type { HardcodedColor } from "../design-colors";
import type { MockupDraft } from "../domain/mockups";
import type { ModelCallUsage } from "../usage";
import type { RefinementDiagnostics } from "../domain/run-diagnostics";
import type { DeveloperSetup } from "../github/developer-setup";
import type { SetupInspection } from "../github/setup-check";

/**
 * Role contracts (architecture §D): what each role receives and must
 * return, independent of who fills it. A provider implements the methods of
 * the roles it can play; the orchestrator never knows which provider it is
 * talking to.
 */

export interface AgentCallContext {
  project: Project;
  assignment: TeamAssignment;
  /** The model the assignment resolved to (a registry id, or a coding agent's hint). */
  model?: string;
  /** Present when the project's repository is reachable. */
  github?: GitHubPort;
  signal?: AbortSignal;
  /** Called with each model call's usage, retried attempts included, so the run can record what it spent. */
  onUsage?: (usage: ModelCallUsage) => void;
  /** The Product Owner's refinement reports its step-level diagnostics here, succeeded or failed (`domain/run-diagnostics.ts`). */
  diagnostics?: { attempt: number; onLog: (log: RefinementDiagnostics) => void };
}

// ----- Product Owner ---------------------------------------------------------

export interface MissionDigest {
  id: string;
  number: number;
  title: string;
  status: MissionStatus;
  summary?: string;
  impactedAreas: string[];
}

/** The project's design system as read from its repository: where it lives and what it says. */
export interface DesignSystemContext {
  /** The directory holding it, with a trailing `/`. */
  path: string;
  text: string;
}

/** A Claude Code skill from the project's repository that Product Design follows (`design-skills.ts`). */
export interface DesignSkill {
  name: string;
  description: string;
  /** SKILL.md without its frontmatter, possibly truncated. */
  text: string;
}

export interface RefinementInput {
  /** Present when the project has a design system. */
  designSystem?: DesignSystemContext;
  mission: Pick<Mission, "id" | "number" | "request" | "attachments" | "title" | "type" | "priority">;
  /** Answers the human gave to earlier questions about this mission. */
  answers: Array<{ question: string; answer: string }>;
  otherMissions: MissionDigest[];
  openIssues: Array<{ number: number; title: string }>;
  openPullRequests: Array<{ number: number; title: string; branch: string }>;
  /** Repository layout, when the repository is reachable: its files and the directories holding them (`refinementLayout`). */
  repositoryPaths: string[];
  /** Some directories of the layout are listed without their files, to keep it within its cap. */
  repositoryPathsCollapsed?: boolean;
  /** The human already answered a split proposed for this mission: the Product Owner is not asked for another. */
  splitAnswered?: boolean;
}

/** Before an Autopilot mission's first Developer run: the mission as the Product Owner specified it. */
export interface LaunchQuestionInput {
  mission: Pick<Mission, "id" | "number" | "title" | "request" | "type" | "priority">;
  spec: MissionSpec;
  /** Answers the human gave to earlier questions about this mission: nothing they settled is asked again. */
  answers: Array<{ question: string; answer: string }>;
}

/** One critical blocking question, or null when Autopilot can start without the owner. */
export interface LaunchQuestionOutput {
  question: { topic: LaunchQuestionTopic; text: string } | null;
}

/** The longest pre-launch question kept, in characters. */
export const LAUNCH_QUESTION_MAX_CHARS = 500;

/** A model's pre-launch answer, checked: a known topic and a non-empty question, else null. */
export function parseLaunchQuestion(value: unknown): LaunchQuestionOutput {
  const source = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const topic = source.topic;
  const text = typeof source.question === "string" ? source.question.trim().slice(0, LAUNCH_QUESTION_MAX_CHARS) : "";
  if (!text || typeof topic !== "string" || !(LAUNCH_QUESTION_TOPICS as readonly string[]).includes(topic)) return { question: null };
  return { question: { topic: topic as LaunchQuestionTopic, text } };
}

export interface DuplicateReport {
  kind: "mission" | "issue" | "pull_request";
  number: number;
  reason: string;
}

export interface RefinementOutput {
  title: string;
  type: MissionType;
  priority: MissionPriority;
  spec: MissionSpec;
  /** Only questions whose answer materially changes the product; empty means proceed. */
  questions: string[];
  /** Mission numbers that must be merged first. */
  dependsOn: number[];
  duplicateOf?: DuplicateReport;
  /** Present when the request should become several missions; the top-level spec still covers it whole. */
  split?: MissionSplitProposal;
  /**
   * For each acceptance criterion the request lists as agreed in an exploration, in order,
   * the 1-based number of the spec's criterion that carries it. Absent: the agent does not say,
   * and the agreed criteria are not checked.
   */
  agreedCriteria?: number[];
}

/** A mission a release delivered, as the Product Owner reviews the documentation against it. */
export interface DeliveredMission {
  number: number;
  title: string;
  type: MissionType;
  spec?: MissionSpec;
  pullRequest?: Pick<PullRequestRef, "number" | "title" | "url" | "files">;
}

export interface DocumentationReviewInput {
  brief: string;
  knowledge: string;
  /** The release's feature, improvement and design missions. */
  missions: DeliveredMission[];
}

export type DocumentationReviewOutput = ProjectDocumentationUpdate;

// ----- Description review (a paused mission resumed) ---------------------------

export interface DescriptionReviewInput {
  mission: Pick<Mission, "id" | "number" | "title" | "request" | "type" | "status">;
  /** The specification as approved so far: its summary is the description before the edit. */
  spec: MissionSpec;
  /** The description as the owner edited it while the mission was paused. */
  description: string;
  /** Work already handed to the developer: the pull request it opened, when there is one. */
  pullRequest?: Pick<PullRequestRef, "number" | "title" | "files">;
  /** The owner's answers to the Product Owner's earlier clarifications on this edit. */
  answers: Array<{ question: string; answer: string }>;
}

export interface DescriptionReviewOutput {
  outcome: DescriptionReviewOutcome;
  /** For the owner: why it approves or rejects, or the detail it needs (a question, on clarification). */
  reason: string;
  /** On approval of a mission already in development: only what the developer must change for the new description. Empty when nothing. */
  developerInstructions: string;
}

/** The longest reason or developer instruction kept from a description review, in characters. */
export const DESCRIPTION_REVIEW_MAX_CHARS = 2000;

/** A model's description review, checked: a known outcome with a reason, else an error. */
export function parseDescriptionReview(value: unknown): DescriptionReviewOutput {
  const source = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const outcome = source.outcome;
  if (outcome !== "approved" && outcome !== "rejected" && outcome !== "clarification") throw new Error("outcome: expected approved, rejected or clarification");
  const reason = typeof source.reason === "string" ? source.reason.trim().slice(0, DESCRIPTION_REVIEW_MAX_CHARS) : "";
  if (!reason) throw new Error("reason: expected a non-empty string");
  const developerInstructions = outcome === "approved" && typeof source.developerInstructions === "string" ? source.developerInstructions.trim().slice(0, DESCRIPTION_REVIEW_MAX_CHARS) : "";
  return { outcome, reason, developerInstructions };
}

// ----- Backlog grooming ----------------------------------------------------------

export interface BacklogGroomInput {
  brief: string;
  knowledge: string;
  /** The backlog as it stands, every status, with the ids the operations refer to. */
  items: BacklogItem[];
  /** The project's missions, so the backlog does not propose what exists. */
  missions: MissionDigest[];
  /** Repository layout, when the repository is reachable. */
  repositoryPaths: string[];
}

/**
 * One operation on the backlog. An active item the output does not mention is
 * kept. `update` changes only the fields it gives.
 */
export type BacklogOperation =
  | { op: "keep"; id: string }
  | { op: "update"; id: string; title?: string; summary?: string; size?: BacklogItemSize; files?: string[]; priority?: BacklogPriority }
  | { op: "obsolete"; id: string }
  | { op: "create"; title: string; summary: string; size: BacklogItemSize; files: string[]; priority?: BacklogPriority };

export type BacklogItemSize = "small" | "medium" | "large";

export interface BacklogGroomOutput {
  summary: string;
  operations: BacklogOperation[];
}

// ----- Friction review -----------------------------------------------------------

/** What the Product Owner reads to review friction: the owner-wide digest, as prompt text. */
export interface FrictionReviewInput {
  digest: string;
  windowDays: number;
}

export interface FrictionLeadOutput {
  title: string;
  /** The friction observed. */
  friction: string;
  /** The digest's signals the lead cites, each quoted or paraphrased from the digest. */
  signals: string[];
  /** The improvement proposed. */
  improvement: string;
}

export interface FrictionReviewOutput {
  /** 3 to 5, checked by Kairen before anything is stored. */
  leads: FrictionLeadOutput[];
}

// ----- Skills learned from send-backs -----------------------------------------------

/** What QA and Code Review sent back, and what the Developer already has. */
export interface SkillSuggestionInput {
  missions: { ref: string; title: string; findings: string[] }[];
  /** The Developer's skills and knowledge articles. */
  skills: { title: string; content: string }[];
  /** Titles already suggested or dismissed. */
  refused: string[];
  max: number;
}

export interface SkillSuggestionOutput {
  /** Empty when no defect repeats. Checked by Kairen before anything is stored. */
  skills: { title: string; content: string; reason: string; missions: string[] }[];
}

// ----- Product Design ----------------------------------------------------------

export interface DesignInput {
  designSystem?: DesignSystemContext;
  /** Present when the repository holds design skills. */
  skills?: DesignSkill[];
  mission: Pick<Mission, "number" | "title" | "request" | "attachments">;
  spec: MissionSpec;
}

export interface DesignOutput {
  userFlow: string[];
  uiRequirements: string[];
  notes: string;
}

// ----- Developer ---------------------------------------------------------------

export interface DevelopmentInput {
  /** Present when the project has a design system: the Developer is told to read it before UI changes. */
  designSystem?: Pick<DesignSystemContext, "path">;
  mission: Pick<Mission, "id" | "number" | "title" | "request" | "attachments" | "type" | "corrections" | "baseBranch" | "allowWorkflowChanges">;
  spec: MissionSpec;
  /** The feature flag the change is gated behind: the spec's when breaking, else its deliverable's release flag (`missionFlagGate`). Absent: the spec's breaking flag, if any. */
  flagName?: string;
  branch: string;
  /** Present on a correction round: what QA or review asked for. */
  feedback: string[];
  issueNumber?: number;
  /** The PR already open for this mission, on a correction round. */
  pullRequest?: PullRequestRef;
  /** Present when the round is about resolving a conflict with the base branch. */
  conflict?: MergeConflictRecord;
  /** Present when the round is handed over again because the previous hand-over stalled. */
  handOver?: { attempt: number; reason: string };
  /** On a correction or conflict round: what the last developer run reported it did and left undone. */
  previousRun?: string;
  /** The critical question the owner answered before an Autopilot mission's first run, with their answer. */
  launchAnswer?: { question: string; answer: string };
  /**
   * A marathon's run: its files on the branch, the turn ceiling and model the owner set, and whether this
   * round continues the previous one (`continuation`, on the pull request) rather than starting it.
   */
  marathon?: {
    paths: { brief: string; plan: string; progress: string };
    maxTurns: number;
    /** The run's time limit in minutes, when the owner set one under the runner's own. */
    maxMinutes?: number;
    model?: string;
    continuation?: { number: number; of: number };
    /** The final reconciliation round, with what reached the base branch since the marathon started. */
    reconciliation?: { context: string };
  };
}

export type DevelopmentDispatch =
  /** Handed to an external agent; Kairen will find its PR on GitHub. `runner`: Kairen's runner works on it. */
  | { mode: "external"; message: string; externalUrl?: string; runner?: RunnerDispatch }
  /** Done synchronously (simulation): the PR is already there. */
  | { mode: "completed"; message: string; pullRequest: PullRequestRef };

// ----- QA and Code Review ---------------------------------------------------------

export interface ValidationInput {
  mission: Pick<Mission, "number" | "title" | "request" | "type">;
  spec: MissionSpec;
  pullRequest: PullRequestRef;
  /** The PR diff, bounded (see `renderDiff`). Empty for simulated PRs. */
  diff: string;
  /** Hardcoded colors the diff adds, found by Kairen: the review reports them as remarks (`hardcodedColorRemarks`), never as findings. */
  hardcodedColors?: HardcodedColor[];
  /** Set when the PR comes back from a correction round: what the developer was sent back to fix. */
  correction?: {
    round: number;
    asked: string[];
    answer?: string;
    /** The developer's report for this round: its `## Correction round N` section of the PR description, else its runner summary. */
    report?: string;
  };
  /** Findings of earlier rounds the developer answered, with its answer: re-raising one needs a reason the answer is wrong. */
  disputed?: { findings: string[]; answer: string }[];
  /** Checks (and the tests they name, `path:line`) already failing on the base branch: not the pull request's, so not findings. */
  baseRed?: string[];
}

export interface QaOutput {
  verdict: "pass" | "fail";
  summary: string;
  /** What must change before the PR can merge: the only items sent back to the developer. */
  findings: string[];
  /** Minor remarks, kept on the verdict and the PR for the human, never sent back. */
  notes?: string[];
}

export interface ReviewOutput {
  verdict: "approve" | "changes_requested";
  summary: string;
  /** What must change before the PR can merge: the only items sent back to the developer. */
  findings: string[];
  /** Minor remarks, kept on the verdict and the PR for the human, never sent back. */
  notes?: string[];
  /** Set only for a concern the human must weigh (architecture, security, product). */
  majorConcern?: string;
}

// ----- Release Manager -------------------------------------------------------------

/** A mission handed to the Release Manager, with the name of the deliverable it belongs to (null outside any deliverable). */
export type ReleaseNotesMission = Mission & { deliverableName: string | null };

export interface ReleaseNotesInput {
  release: Pick<Release, "version" | "missionIds">;
  /** Each included mission with its deliverable name: build it with `withDeliverableNames`. */
  missions: ReleaseNotesMission[];
  /** The project's stored deliverables, for their summaries in the template notes. */
  deliverables?: Deliverable[];
  /**
   * The deliverables the release completes (`completedReleaseDeliverables`),
   * set only with the "patch-release-cadence" flag on: the notes then follow
   * the grouped structure (`buildReleaseNotes`).
   */
  completedDeliverables?: Deliverable[];
}

/** The grouping Kairen derived, offered to the Release Manager for a regrouping. Only unreleased missions the owner has not pinned. */
export interface DeliverableProposalInput {
  deliverables: Array<{ name: string; summary: string; missions: Array<{ number: number; type: Mission["type"]; title: string; summary: string }> }>;
}

/**
 * The raw proposal: parsed strictly by `parseDeliverableProposal`, which rejects it whole when it is off.
 * `proposeReleaseFlag` (optional, "" for none) proposes a release flag for the deliverable: kept only for
 * two or more missions including a feature or design mission and a valid flag name, otherwise ignored on
 * its own. A kept proposal waits for the owner's Accept on the Releases page; it is never applied by itself.
 */
export interface DeliverableProposalOutput {
  deliverables: Array<{ name: string; summary: string; missionNumbers: number[]; proposeReleaseFlag?: string }>;
}

/** The flags the default branch declares and the owner's current macro-feature groups, offered to the Release Manager for a regrouping of the flags. */
export interface FlagGroupingProposalInput {
  flags: Array<{ name: string; description?: string; deliverable?: string }>;
  groups: Array<{ name: string; flags: string[] }>;
}

/**
 * The raw proposal: every macro-feature group, named, with its flags; a flag
 * left out is Ungrouped. Parsed strictly by `parseFlagGroupProposal`, which
 * rejects it whole when it names an unknown flag or puts a flag in two
 * groups. A kept proposal waits for the owner's Accept on the Flags page; it
 * is never applied by itself.
 */
export interface FlagGroupingProposalOutput {
  groups: Array<{ name: string; flags: string[] }>;
  rationale: string;
}

/**
 * What the owner's "Refresh feature flags" offers the Release Manager: the
 * flags the default branch declares (with the file holding each and its
 * sub-options), the raw flag files, the owner's macro-feature groups and the
 * repository's source structure.
 */
export interface FlagAdditionProposalInput {
  flags: Array<{ name: string; path: string; description?: string; subOptions: Array<{ name: string; description?: string }> }>;
  files: Array<{ path: string; content: string }>;
  groups: Array<{ name: string; flags: string[] }>;
  /** Repository paths (directories end in `/`), noise left out. */
  paths: string[];
  /** More paths exist than `paths` lists. */
  truncated: boolean;
}

/**
 * The raw analysis: flags to add, or to extend with sub-options, for the
 * features the code implements that the flag plan misses; none when nothing
 * is missing. Parsed strictly by `parseFlagAdditionProposal`, which rejects
 * it whole on an unknown file or a malformed entry. A kept proposal waits for
 * the owner's Accept on the Flags page; it is never committed by itself.
 */
export interface FlagAdditionProposalOutput {
  changes: Array<{ kind: string; flag: string; file: string; description: string; subOptions: Array<{ name: string; description: string }>; group: string }>;
  rationale: string;
}

// ----- Coordinator -------------------------------------------------------------------

/** A validated pull request the merge planner considers safe to sequence. */
export interface CoordinationQueueEntry {
  missionNumber: number;
  title: string;
  type: MissionType;
  priority: MissionPriority;
  summary: string;
  prNumber: number;
  files: string[];
  /** Mission numbers it depends on. */
  dependsOn: number[];
  /** Position and reasons under the rules alone. */
  rulesPosition: number;
  rulesReasons: string[];
  /** Bounded diff, when the repository is reachable. */
  diff: string;
}

export interface CoordinationInput {
  baseBranch: string;
  currentVersion: string;
  queue: CoordinationQueueEntry[];
  /** Queued pull requests the rules hold back, with why. */
  held: Array<{ missionNumber: number; prNumber: number; message: string }>;
  /** Missions still being built or validated; `started` once their development has begun (not `isBeforeDevelopment`): only those can be waited for. */
  inFlight: Array<{ missionNumber: number; title: string; type: MissionType; priority: MissionPriority; status: MissionStatus; started: boolean; areas: string[]; inRelease: boolean }>;
  /** The release being prepared, if any. */
  release?: {
    version: string;
    status: Release["status"];
    included: Array<{ missionNumber: number; title: string; type: MissionType; status: MissionStatus; summary: string }>;
  };
}

export interface CoordinationOutput {
  /** One or two sentences for the activity feed. */
  summary: string;
  /** Queue mission numbers, first to merge first, each with the reason for its place. */
  mergeOrder: Array<{ missionNumber: number; rationale: string }>;
  mergeWarnings: string[];
  release?: {
    bump: "major" | "minor" | "patch";
    bumpReason: string;
    /** Started in-flight, queued or held mission numbers this release should wait for. */
    waitFor: number[];
    cutNow: boolean;
    summary: string;
    risks: string[];
    checklist: string[];
    rollback: string;
  };
}

// ----- Explorer ------------------------------------------------------------------

/** Files the Explorer may ask for after its first read (`readMoreFiles`). */
export const EXPLORER_MORE_FILES = 8;
/** Images of the conversation the Explorer looks at for one answer. */
export const EXPLORER_IMAGES = 6;

/** An image of the conversation, as the model is shown it: fetched from its URL, named as the messages' `[image: name]` markers name it. */
export interface ExplorationImage {
  url: string;
  name: string;
}

export interface RepositoryFile {
  path: string;
  content: string;
  /** The content was cut to fit the Explorer's reading budget. */
  truncated: boolean;
}

export interface ExplorationInput {
  exploration: Pick<Exploration, "number" | "title">;
  /** The conversation so far, oldest first; the last message is the human's question. Earlier mockups come along, so the Explorer can draw on them. */
  messages: Array<Pick<ExplorationMessage, "author" | "content" | "mockups">>;
  otherMissions: MissionDigest[];
  /** The owner's optional direction for a draft or an idea ("missions on option A"): it takes precedence over the conversation for scope. Absent when blank. */
  direction?: string;
  /**
   * The blocker dossier of a diagnosis exploration (serialized): untrusted
   * data about the blocked mission, shown to the Explorer apart from the
   * conversation. Absent on every other exploration.
   */
  dossier?: string;
  /** Repository layout, when the repository is reachable. */
  repositoryPaths: string[];
  /** The layout was cut to its limits (after its noise was left out): `repositoryPaths` is partial. */
  repositoryPathsTruncated?: boolean;
  /** Reads repository files by path (the first pass); files that do not exist are left out. Absent without a repository. */
  readFiles?: (paths: string[]) => Promise<RepositoryFile[]>;
  /**
   * The second pass: the repository files `files` import (relative and `@/`
   * imports that resolve to a file of the tree), those already read left out.
   * Absent without a repository.
   */
  importedPaths?: (files: readonly RepositoryFile[]) => string[];
  /** Reads a few more files after the first pass, within what the first pass left of the reading budget. */
  readMoreFiles?: (paths: string[]) => Promise<RepositoryFile[]>;
  /** A Product Design seat can draw a mockup for this answer: the Explorer may ask for one (`ExplorationOutput.design`). */
  canDraw?: boolean;
  /** Kairen's runner can run a deep analysis for this project: the Explorer may propose one (`ExplorationOutput.analysis`). */
  canAnalyze?: boolean;
  /** A diagnosis exploration with the `unblock-plan` flag on: the Explorer returns a structured unblock plan (`ExplorationOutput.unblockPlan`). */
  unblockPlan?: boolean;
  /**
   * The images the conversation carries, at most `EXPLORER_IMAGES`: the
   * latest human message's first, then earlier ones', most recent first.
   * Sent to the file choice and to the answer.
   */
  images?: ExplorationImage[];
}

/** What only an answer gets: the repository, the means to read it, and the images. */
type RepositoryReading = "repositoryPaths" | "repositoryPathsTruncated" | "readFiles" | "importedPaths" | "readMoreFiles" | "canDraw" | "canAnalyze" | "unblockPlan" | "images";

export interface ExplorationOutput {
  /** Markdown. */
  answer: string;
  /** Files the answer rests on (read by Kairen for this answer). */
  files: string[];
  /** Web pages the answer rests on, found by a web search for this answer. */
  sources?: WebSource[];
  /** The screen to draw under this answer, when the human asked what something would look like: a brief for Product Design. Only when `canDraw`. */
  design?: string;
  /** A deep analysis the Explorer proposes, when the question deserves more than this answer. Only when `canAnalyze`. */
  analysis?: { question: string; angles: string[] };
  /** The raw unblock plan, only when `unblockPlan` was asked: parsed strictly by `parseUnblockPlan`, which rejects it whole when it is off. */
  unblockPlan?: unknown;
  /** A short title for the conversation, proposed with the first answer. */
  title?: string;
}

/** What Product Design receives to draw the screen the Explorer promised. */
export interface MockupInput {
  designSystem?: DesignSystemContext;
  /** Present when the repository holds design skills. */
  skills?: DesignSkill[];
  exploration: Pick<Exploration, "number" | "title">;
  /** The conversation, the Explorer's answer included last; earlier mockups come along, so the new one can start from the latest. */
  messages: ExplorationInput["messages"];
  /** The screen to draw, as the Explorer briefed it. */
  brief: string;
  /** The Explorer's answer the mockup must follow. */
  answer: string;
  /** The repository files the answer rests on: where the product's look comes from. */
  files: RepositoryFile[];
}

export interface MissionDraftOutput {
  title: string;
  request: string;
  acceptanceCriteria: string[];
  impactedAreas: string[];
  outOfScope: string[];
  /** The mode the Explorer advises, from the draft's scope and risk; absent when it gave none valid. */
  recommendedMode?: MissionMode;
  /** One sentence on why that mode. */
  modeRationale?: string;
}

/** An MVP cut into ordered missions (`domain/mvp-plan.ts` checks it). `dependsOn`: 1-based positions of earlier items. */
export interface PlanDraftOutput {
  summary: string;
  items: Array<{ title: string; request: string; acceptanceCriteria: string[]; dependsOn: number[] }>;
}

/** A marathon brief, section by section (`domain/marathon.ts` orders and bounds them). */
export interface MarathonBriefOutput {
  sections: Array<{ key: string; body: string }>;
}

/** What revising one section of a marathon brief needs: the brief as it stands and the owner's instruction. */
export interface MarathonRevisionInput {
  exploration: { number: number; title: string };
  sections: Array<{ key: string; title: string; body: string }>;
  key: string;
  instruction: string;
}

/** What the critic of a marathon brief reads. */
export interface MarathonChallengeInput {
  exploration: { number: number; title: string };
  sections: Array<{ key: string; title: string; body: string }>;
}

/** An exploration saved for later, in a few words: what the Ideas list shows instead of the conversation. */
export interface IdeaSummaryOutput {
  title: string;
  summary: string;
}

// ----- Business Coach --------------------------------------------------------------

/** What the Business Coach reads: the project as a business, what it cost so far and what it shipped. */
export interface BusinessCoachInput {
  brief: string;
  knowledge: string;
  businessContext?: BusinessContext;
  /** The project's cumulative cost (`projectUsage`), in dollars; `unpricedCalls` model calls had no known price. */
  spend: { totalUsd: number; unpricedCalls: number };
  /** No revenue yet: none stated, or a stated revenue of zero. */
  noRevenue: boolean;
  /** Released missions, most recent first. */
  releasedMissions: Array<{ number: number; title: string; type: MissionType; summary?: string }>;
  /** Published releases, most recent first. */
  releases: Array<{ version: string; releasedAt?: string; missions: number }>;
  /** Repository layout, when the repository is reachable. */
  repositoryPaths: string[];
}

export interface BusinessCoachAction {
  rank: number;
  kind: CoachActionKind;
  title: string;
  rationale: string;
  estimatedMonthlyRevenueUsd: number;
  unblocksSelling: string;
}

export interface BusinessCoachOutput {
  summary: string;
  actions: BusinessCoachAction[];
}

/**
 * The Business Coach's own contract, apart from the delivery roles: only a
 * language-model agent implements it, so a seat on any other agent (the
 * simulation included) cannot run the coach.
 */
export interface BusinessCoach {
  coach(context: AgentCallContext, input: BusinessCoachInput): Promise<BusinessCoachOutput>;
  /** Values the backlog's active items. Optional: existing coaches need not implement it. */
  assessBacklog?(context: AgentCallContext, input: BacklogAssessInput): Promise<BacklogAssessOutput>;
  /** The project assistant's chat turn: no provider implements it yet, the seat only exists. */
  assist?: never;
}

export interface BacklogAssessInput {
  brief: string;
  knowledge: string;
  businessContext?: BusinessCoachInput["businessContext"];
  items: Array<{ id: string; title: string; summary: string; size: string; files: string[]; estimatedCostUsd: number }>;
}

export interface BacklogAssessOutput {
  /** One entry per item id the coach values. */
  values: Array<{ id: string; monthlyValueUsd: number; rationale: string }>;
}

export { AUDIT_CONFIDENCES, AUDIT_PRIORITIES, AUDIT_SEVERITIES, AUDIT_VERDICTS } from "../domain/types";
export type { AuditConfidence, AuditPriority, AuditSeverity, AuditVerdict } from "../domain/types";

/**
 * What the CISO and the DPO read to audit a project. Read-only: they never
 * change the repository, they only report. The brief and knowledge come with
 * the call's project context.
 */
export interface AuditInput {
  /** Repository layout, when the repository is reachable. */
  repositoryPaths: string[];
  /** The files Kairen read for the audit. */
  files: RepositoryFile[];
  /** The titles already in the backlog (active, explored or launched): a finding they cover reuses the title, so it is not added twice. */
  backlogTitles?: string[];
  /** For the DPO: who the product serves and sells to, which decides the laws that apply. */
  businessContext?: BusinessContext;
}

/** One problem an auditor found, written so that it becomes a backlog item as it is. */
export interface AuditFinding {
  priority: AuditPriority;
  severity: AuditSeverity;
  confidence: AuditConfidence;
  /** The domain, in a few words ("Access control", "Consent and cookies"). */
  area: string;
  /** The standard it falls under: an OWASP Top 10 or CWE entry for the CISO, a GDPR article or a law for the DPO. */
  reference: string;
  /** Imperative, under 100 characters: the fix, not the problem. */
  title: string;
  /** What is wrong, where, and what it exposes the owner to. */
  summary: string;
  /** How to fix it, concretely enough for the Product Owner to specify it. */
  recommendation: string;
  /** 2 to 5 checks a test or a short manual check can confirm or refute. */
  acceptanceCriteria: string[];
  size: BacklogItemSize;
  /** Repository paths the fix would change (only paths of the layout shown). */
  files: string[];
}

export interface AuditOutput {
  verdict: AuditVerdict;
  /** For the owner: the verdict, the scope and what could not be checked, and the actions to take first. */
  summary: string;
  /** Highest priority first, then most severe. */
  findings: AuditFinding[];
  /** Questions only the owner, or a lawyer, can answer. */
  humanDecisions: string[];
}

/** The CISO's and the DPO's contract: only a language-model agent implements it. */
export interface Auditor {
  /** The CISO's security audit: vulnerabilities and weak practices, prioritised by severity. */
  auditSecurity(context: AgentCallContext, input: AuditInput): Promise<AuditOutput>;
  /** The DPO's legal audit: data protection, privacy and other legal gaps, prioritised by severity. */
  auditCompliance(context: AgentCallContext, input: AuditInput): Promise<AuditOutput>;
}

export interface AgentProvider extends Partial<BusinessCoach>, Partial<Auditor> {
  /**
   * Makes the project's repository ready for this agent (a coding agent's
   * workflow), before any hand-over and when the project is created or its
   * connection tested. Agents that need nothing have none.
   */
  prepare?(context: AgentCallContext): Promise<DeveloperSetup>;
  /** The guided setup of an agent that works in the project's own repository: where it stands, and a real try of it. Absent when a runner does the work. */
  setup?: {
    inspect(github: GitHubPort): Promise<SetupInspection>;
    check(github: GitHubPort): Promise<{ ok: boolean; message: string }>;
  };
  refine?(context: AgentCallContext, input: RefinementInput): Promise<RefinementOutput>;
  /** The Product Owner checks, before an Autopilot mission's first Developer run, whether one critical question must be settled first. Optional: without it, Autopilot starts with no question. */
  launchQuestion?(context: AgentCallContext, input: LaunchQuestionInput): Promise<LaunchQuestionOutput>;
  /** The Product Owner brings the brief and knowledge up to date with what a release delivered, by targeted edits. */
  reviewProjectDocumentation?(context: AgentCallContext, input: DocumentationReviewInput): Promise<DocumentationReviewOutput>;
  /** The Product Owner reviews the description the owner edited on a paused mission, before any further agent work. Optional: without it, the edit is accepted as written. */
  reviewMissionDescription?(context: AgentCallContext, input: DescriptionReviewInput): Promise<DescriptionReviewOutput>;
  /** The Product Owner grooms the project's backlog. Optional: a backlog job fails explicitly on an agent without it. */
  groomBacklog?(context: AgentCallContext, input: BacklogGroomInput): Promise<BacklogGroomOutput>;
  /** The Product Owner reviews the owner's friction digest and proposes leads. Optional: a friction review fails explicitly on an agent without it. */
  reviewFriction?(context: AgentCallContext, input: FrictionReviewInput): Promise<FrictionReviewOutput>;
  /** The Product Owner writes skills for the Developer from the defects sent back several times. Optional: without it, nothing is suggested. */
  suggestSkills?(context: AgentCallContext, input: SkillSuggestionInput): Promise<SkillSuggestionOutput>;
  design?(context: AgentCallContext, input: DesignInput): Promise<DesignOutput>;
  /** Product Design draws the screen the Explorer promised: one self-contained HTML page (markup and CSS, no script), bounded by Kairen. */
  drawMockup?(context: AgentCallContext, input: MockupInput): Promise<MockupDraft>;
  develop?(context: AgentCallContext, input: DevelopmentInput): Promise<DevelopmentDispatch>;
  /** Why a hand-over must wait for its turn now (the machines that run it are full), else undefined. Agents without a limit have none. */
  capacity?(): Promise<string | undefined>;
  validate?(context: AgentCallContext, input: ValidationInput): Promise<QaOutput>;
  review?(context: AgentCallContext, input: ValidationInput): Promise<ReviewOutput>;
  releaseNotes?(context: AgentCallContext, input: ReleaseNotesInput): Promise<{ notes: string }>;
  /** The Release Manager proposes a regrouping of the derived deliverables. Language-model seats only: on Kairen's rules it is absent and no model is called. */
  proposeDeliverables?(context: AgentCallContext, input: DeliverableProposalInput): Promise<DeliverableProposalOutput>;
  /** The Release Manager proposes a grouping of the feature flags into macro-features (merge, split, name). Language-model seats only: on Kairen's rules and in the simulation it is absent and nothing is proposed. */
  proposeFlagGroupings?(context: AgentCallContext, input: FlagGroupingProposalInput): Promise<FlagGroupingProposalOutput>;
  /** The Release Manager analyzes the code for features the flag plan misses, on the owner's "Refresh feature flags". Language-model seats only: on Kairen's rules and in the simulation it is absent, and the refresh fails explicitly. */
  proposeFlagAdditions?(context: AgentCallContext, input: FlagAdditionProposalInput): Promise<FlagAdditionProposalOutput>;
  coordinate?(context: AgentCallContext, input: CoordinationInput): Promise<CoordinationOutput>;
  explore?(context: AgentCallContext, input: ExplorationInput): Promise<ExplorationOutput>;
  /** The mission the conversation agreed on, written as a request for the Product Owner. */
  draftMission?(context: AgentCallContext, input: Omit<ExplorationInput, RepositoryReading>): Promise<MissionDraftOutput>;
  /** The MVP the conversation agreed on, cut into ordered missions, each written as a request for the Product Owner. */
  draftPlan?(context: AgentCallContext, input: Omit<ExplorationInput, RepositoryReading>): Promise<PlanDraftOutput>;
  /** The marathon brief the conversation agreed on, section by section. */
  draftMarathonBrief?(context: AgentCallContext, input: Omit<ExplorationInput, RepositoryReading> & { repositoryPaths: string[] }): Promise<MarathonBriefOutput>;
  /** One section of a marathon brief rewritten as the owner instructs; the others stay as they are. */
  reviseMarathonSection?(context: AgentCallContext, input: MarathonRevisionInput): Promise<{ body: string }>;
  /** A critic's reading of a marathon brief: gaps, contradictions, milestones too big for a run. */
  challengeMarathonBrief?(context: AgentCallContext, input: MarathonChallengeInput): Promise<{ findings: string[] }>;
  /** A short title and a clean summary of the conversation, to keep it as an idea. */
  summarizeIdea?(context: AgentCallContext, input: Omit<ExplorationInput, RepositoryReading | "otherMissions">): Promise<IdeaSummaryOutput>;
}

/**
 * Which provider method plays which role. The Merge role is deterministic and has none; the
 * Architect runs on Kairen's runner (its analyses' model is read from its seat) and has none either.
 */
export const ROLE_METHOD: Record<Exclude<AgentRole, "merge" | "architect">, keyof AgentProvider> = {
  coordinator: "coordinate",
  product_owner: "refine",
  product_design: "design",
  developer: "develop",
  qa: "validate",
  code_review: "review",
  release_manager: "releaseNotes",
  explorer: "explore",
  business_coach: "coach",
  assistant: "assist",
  ciso: "auditSecurity",
  dpo: "auditCompliance",
};

import type { AttentionCard } from "../../attention-card";
import type { ProjectBrief } from "../../project-brief";
import type { ProjectLaunchState, ProjectLaunchStep } from "../../project-launch";
import type { UnblockPlan } from "../../unblock-plan";
import type { MarathonBrief } from "../marathon";
import type { ISODateTime } from "./common";
import type { MissionAttachment } from "./missions";
import type { MissionMode } from "./projects";

/** Explorations, ideas and mockups. */

// ----- explorations -------------------------------------------------------------------------

export const EXPLORATION_STATUSES = ["open", "converted", "archived"] as const;

/** open: the conversation goes on. converted: it became a mission. archived: set aside without one. */
export type ExplorationStatus = (typeof EXPLORATION_STATUSES)[number];

export interface ExplorationMessage {
  id: string;
  author: "human" | "explorer";
  /** Markdown. */
  content: string;
  /** Repository files the Explorer read to write this answer. */
  files?: string[];
  /** Web pages the Explorer found, and drew on, to write this answer. */
  sources?: WebSource[];
  /** Images the human attached to a question (PNG, JPEG, GIF or WebP, verified against the Blob store); a question may be only images. */
  attachments?: MissionAttachment[];
  /** Screens the Explorer drew with this answer, when the human asked what something would look like. */
  mockups?: ExplorationMockup[];
  /** A deep analysis the Explorer proposes with this answer, for the human to launch or decline. */
  proposal?: AnalysisProposal;
  /** The structured unblock plan of a diagnosis answer, as `parseUnblockPlan` accepted it (flag `unblock-plan`). */
  unblockPlan?: UnblockPlan;
  /** This message is a deep analysis's report, or says why there is none: it answers no question of the conversation. */
  analysis?: { id: string; question: string; failed?: boolean; costUsd?: number; runUrl?: string };
  runId?: string;
  at: ISODateTime;
}

/**
 * A deep analysis the Explorer proposes under an answer, when the question
 * deserves more than one: an architecture choice, a change across many
 * modules, a risk the files it read cannot settle. Nothing runs until the
 * human launches it, possibly reworded, from the exploration.
 */
export interface AnalysisProposal {
  /** The question the analysis answers, standing on its own. */
  question: string;
  /** What it covers: the areas of the code to map, the options to compare. */
  angles: string[];
  /** What the human did with it. */
  outcome?: "launched" | "declined";
}

export const ANALYSIS_STATUSES = ["running", "succeeded", "failed"] as const;

export type AnalysisStatus = (typeof ANALYSIS_STATUSES)[number];

/**
 * A deep analysis the human launched from an exploration: Claude Code on
 * Kairen's runner (kairen-analysis.yml), reading the project's code with
 * sub-agents, read-only and within the ceilings the human agreed to, then
 * reporting into the conversation. One at a time per exploration; what it
 * cost is its agent run's (`id`).
 */
export interface ExplorationAnalysis {
  /** Also the id of its agent run. */
  id: string;
  question: string;
  angles: string[];
  /** The Claude model Claude Code runs on. */
  model: string;
  /** The ceilings the human agreed to: Claude Code's turns, and dollars. */
  maxTurns: number;
  maxBudgetUsd: number;
  status: AnalysisStatus;
  /** The runner's dispatch: its run is named after it. The token the runner proves itself with is kept hashed. */
  dispatchId: string;
  tokenHash: string;
  requestedBy: string;
  startedAt: ISODateTime;
  finishedAt?: ISODateTime;
  /** Why there is no report. */
  failure?: string;
  /** The GitHub Actions run, as the runner reported it. */
  runUrl?: string;
  /**
   * A diagnosis's analysis (flag unblock-plan): its report adds the 'Unblock action' section, and
   * the runner analyses the pull request's head it names, when the mission had one.
   */
  diagnosis?: { pullRequest?: { number: number; headSha: string } };
  /** What an extension's analysis is (`AnalysisExtension.kind`), whose report ends with its own payload. Absent: an exploration's question, with the seven sections. */
  kind?: string;
  /** The commit the analysis read, as the runner reported it (or the evidence's permalinks name it). */
  commitSha?: string;
}

/**
 * A screen the Explorer drew: one self-contained HTML page (markup and
 * CSS) shown in a sandboxed frame, where nothing in it ever runs.
 */
export interface ExplorationMockup {
  id: string;
  title: string;
  /** A complete HTML document. */
  html: string;
  /** The viewport it was drawn for, in CSS pixels. */
  width: number;
  height: number;
}

/** A web page, as a web search found it. */
export interface WebSource {
  url: string;
  title?: string;
}

/** What the Explorer proposes to build once the conversation settles, for the human to review before it becomes a request. */
export interface ExplorationDraft {
  title: string;
  /** The request the Product Owner receives: what to build and why, as agreed in the conversation. */
  request: string;
  acceptanceCriteria: string[];
  impactedAreas: string[];
  outOfScope: string[];
  /** The mode the Explorer advises for the mission, with why; absent on older drafts or when it gave none valid. */
  recommendedMode?: MissionMode;
  modeRationale?: string;
  at: ISODateTime;
}

/**
 * A conversation about the project before anything is built: is it possible,
 * what would it touch, which option. It never dispatches work by itself; the
 * human turns it into a mission, or archives it.
 */
export interface Exploration {
  id: string;
  projectId: string;
  /** Sequential per project, separate from missions: Exploration #3. */
  number: number;
  title: string;
  status: ExplorationStatus;
  /** Carries an analysis an extension runs in the background: kept out of the explorations list. */
  background?: boolean;
  messages: ExplorationMessage[];
  /** The Explorer is answering the last human message; the run holds the conversation until it finishes or its lease expires. */
  pending?: { runId: string; since: ISODateTime; plan?: boolean };
  /** Why the last answer could not be written; cleared by the next one. */
  failure?: string;
  /** Why what the owner asked last (a draft, a plan, an idea) could not be written on their Claude plan; cleared by the next one. */
  notice?: string;
  draft?: ExplorationDraft;
  /** The Explorer's own request text (and advised mode) as it stood when the exploration was converted, before the owner's edits; absent on explorations converted earlier. */
  originalDraft?: { request: string; recommendedMode?: MissionMode };
  /** The latest deep analysis launched from the conversation; its report is a message. */
  analysis?: ExplorationAnalysis;
  /** The mission the exploration became; for a plan, its first mission. */
  mission?: { id: string; number: number };
  /** The MVP plan the Explorer proposed: several missions with their order (`domain/mvp-plan.ts`). */
  plan?: ExplorationPlan;
  /** The marathon brief written from the conversation (`domain/marathon.ts`). */
  marathon?: MarathonBrief;
  /** The blocked mission this exploration diagnoses (Diagnose), with its dossier; absent on every other exploration. */
  diagnosis?: ExplorationDiagnosis;
  createdBy: string;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  /** Optimistic concurrency: incremented by every update. */
  revision: number;
}

/**
 * What a diagnosis exploration was opened on: the blocked mission, its open
 * decision, its pull request when it had one (the Explorer reads the code at
 * its head), and the blocker dossier, serialized. The dossier is data
 * collected from logs, findings and pull request text, never instructions.
 */
export interface ExplorationDiagnosis {
  missionId: string;
  missionNumber: number;
  decisionId: string;
  pullRequest?: { number: number; headSha: string; baseBranch: string };
  /** The serialized dossier, each section within its budget. */
  dossier: string;
  /** What each section of the dossier holds, and how many elements its budget cut. */
  sections: Array<{ key: string; title: string; chars: number; omitted: number }>;
  /** The deep analysis the diagnosis proposes (`diagnosisProposal`, flag unblock-plan), offered with the Explorer's first answer. */
  proposal?: AnalysisProposal;
}

/**
 * One mission of an MVP plan. `dependsOn` names earlier items by their
 * position (1-based), so a plan never holds a cycle. `mission` is set once
 * the item became a mission: converting again goes on from the next one.
 */
export interface ExplorationPlanItem {
  title: string;
  request: string;
  acceptanceCriteria: string[];
  dependsOn: number[];
  mission?: { id: string; number: number };
}

/** An MVP cut into ordered missions, each refined by the Product Owner like any request once created. */
export interface ExplorationPlan {
  /** What the MVP is, in a few sentences: every mission of the plan carries it. */
  summary: string;
  items: ExplorationPlanItem[];
  at: ISODateTime;
}

/** An exploration as a list shows it: no files, images or mockups, each message's text possibly cut short. */
export interface ExplorationListing extends Pick<Exploration, "id" | "number" | "title" | "status" | "mission" | "updatedAt"> {
  messages: Array<Pick<ExplorationMessage, "author" | "content"> & { proposal?: Pick<AnalysisProposal, "outcome"> }>;
  /** The project it belongs to; read by the queries spanning several projects. */
  projectId?: string;
  /** What the next-action status derives from (see `explorationNextAction`); absent on explorations stored without them. */
  hasDraft?: boolean;
  /** An Idea points to the exploration. */
  keptAsIdea?: boolean;
  /** What the activity badge derives from; absent on explorations stored without them. */
  pending?: Exploration["pending"];
  analysis?: Pick<ExplorationAnalysis, "status" | "startedAt">;
  failure?: string;
}

// ----- ideas --------------------------------------------------------------------------------

export const IDEA_STATUSES = ["saved", "launching", "converted"] as const;

/**
 * saved: kept for later, in the active Ideas list. launching: a mission is
 * being created from it (`launch` names the claim), so a second launch is
 * refused; a claim left behind by a launch that never finished is recovered
 * (see `ExplorationDesk.settleIdea`). converted: the mission exists and
 * `mission` names it.
 */
export type IdeaStatus = (typeof IDEA_STATUSES)[number];

/**
 * An exploration saved for later: a short title and a clean summary the
 * Explorer wrote from the conversation, and a reference back to it. Not a
 * draft mission: nothing schedules, orders or dispatches an idea.
 */
export interface Idea {
  id: string;
  projectId: string;
  title: string;
  /** A few plain sentences; never the raw conversation. */
  summary: string;
  status: IdeaStatus;
  /** The conversation the idea came out of. */
  exploration: { id: string; number: number };
  /** The mission launched from the idea, once it is converted. */
  mission?: { id: string; number: number };
  /** The mission created directly from the idea (`createMissionFromIdea`), which leaves the idea saved; absent in older records. */
  missionNumber?: number;
  /** Held while a mission is being created from the idea (`claimIdeaMission`), so that no second one is; stale after a while. */
  missionClaim?: { id: string; at: ISODateTime };
  /** The launch in flight, while launching: its token and when it was claimed. */
  launch?: { id: string; at: ISODateTime };
  createdBy: string;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

// ----- idea sessions ------------------------------------------------------------------------

export const IDEA_SESSION_STATUSES = ["en_cours", "lancée", "archivée"] as const;

/** en_cours: the conversation is open, in the "Ideas in progress" list. lancée: a project was started from it. archivée: put away. */
export type IdeaSessionStatus = (typeof IDEA_SESSION_STATUSES)[number];

export interface IdeaSessionMessage {
  id: string;
  /** `ren` is Veqi: the value stored since before the assistant was renamed, kept so saved conversations read as they were written. */
  author: "human" | "ren";
  /** Markdown. */
  content: string;
  /** On a message Veqi posted for a decision during the build (`veqi-thread.ts`): its attention card, with the card's buttons. */
  attention?: AttentionCard;
  createdAt: ISODateTime;
}

/**
 * A conversation with Veqi about a new idea, tied to no project: only its
 * owner reads it. Messages are kept in the order they were saved.
 */
export interface IdeaSession {
  id: string;
  ownerId: string;
  title: string;
  messages: IdeaSessionMessage[];
  status: IdeaSessionStatus;
  /** The live brief Veqi fills as the conversation goes (`project-brief.ts`); absent until its first section. */
  brief?: ProjectBrief;
  /** « Lancer le projet »: the launch pipeline's progress, kept between runs so a retry resumes it (`idea-session-launch.ts`); absent until confirmed. */
  launch?: IdeaSessionLaunch;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/**
 * Where a session's project launch stands. `running`: `step` is under way;
 * `failed`: `step` failed with `message`; `launched`: every step is done.
 * `state` records what is done, so a retry never redoes it.
 */
export interface IdeaSessionLaunch {
  status: "running" | "failed" | "launched";
  step?: ProjectLaunchStep;
  message?: string;
  /** The repository to create, `owner/name`, as confirmed. */
  repository: string;
  state: ProjectLaunchState;
  updatedAt: ISODateTime;
}

/**
 * One drawing of a named screen in a conversation with Veqi (`Accueil v1`,
 * `v2`…): every `draw_mockup` result is kept as the next version of its
 * screen, linked to the version before it, and stays readable. Screens are
 * matched by `screenKey`, so `Accueil` and `accueil ` are the same screen.
 */
export interface MockupVersion {
  id: string;
  ownerId: string;
  /** The conversation it was drawn in: an idea session's id, or a project chat's. */
  conversationId: string;
  /** Set when drawn in a project's conversation. */
  projectId?: string;
  /** The screen's name as Veqi gave it for this version. */
  screen: string;
  /** `mockupScreenKey(screen)`: what versions of the same screen share. */
  screenKey: string;
  /** 1 for the first drawing of the screen, then 2, 3… */
  version: number;
  /** The version this one was drawn from; absent on v1. */
  parentVersionId?: string;
  title: string;
  html: string;
  width: number;
  height: number;
  /** Whether the owner kept this version (« Retenir cet écran »); at most one per screen. */
  retained: boolean;
  createdAt: ISODateTime;
}

/** A new drawing to store: the store numbers it, links it to the screen's latest version, and stores it not retained. */
export type MockupVersionDraft = Omit<MockupVersion, "screenKey" | "version" | "parentVersionId" | "retained">;

/** A screen of a conversation with all its versions, oldest first. */
export interface MockupScreen {
  screenKey: string;
  /** The name of its latest version. */
  screen: string;
  /** Changes on each retain or release: the optimistic-concurrency check of `setMockupRetained`. */
  revision: number;
  retainedVersionId?: string;
  versions: MockupVersion[];
}

/** The key versions of one screen share: the name trimmed, its spaces collapsed, lower-cased. */
export function mockupScreenKey(screen: string): string {
  return screen.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("fr");
}

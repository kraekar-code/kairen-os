import type { AvailableAgent } from "../agents/catalog";
import type { AIUsageRecord } from "../ai-usage";
import type { AnalysisEstimate } from "../analyses";
import type { BacklogAnalysisState } from "../backlog";
import type { ControlCenterKpis, ProjectListView, ProjectState, RosterEntry, SplitRelation, WorkflowColumn } from "../control-center";
import type { AgencyProfile, ResolvedSaasSettings, SaasSettingKey } from "../domain/agency";
import type { TimelineStep } from "../domain/mission-machine";
import type { SaasLaunch, SaasLaunchBlocker, SaasLaunchStepKey } from "../domain/saas-launch";
import type { Activity, AgentRole, AgentRun, AuditRole, AuditRun, BacklogItem, BacklogJob, CoachRun, Decision, DeveloperBilling, Exploration, ExplorationListing, FrictionReview, Idea, MergePolicy, Mission, MissionMode, MissionStatus, MissionTrack, PatchReleaseCadence, Project, ProvisioningStep, ProvisioningStepState, Release, ReleasePolicy } from "../domain/types";
import type { ExplorationActivity, ExplorationNextAction, MissionDraftInput } from "../explorations";
import type { FrictionSeat } from "../friction-review";
import type { DevelopmentObservation } from "../github/observe";
import type { MissionMergeQueue } from "../mission-notices";
import type { Recommendation } from "../recommendations";
import type { RunnerProgress } from "../runner-progress";
import type { UnblockPlanView } from "../unblock-plan";
import type { MissionRoundUsage, ProjectUsage, UsageBreakdown } from "../usage";
import type { ProjectHealth, ProjectSummary, StepDetail } from "../views";

/** What the service answers and takes, as the screens and the API see it. */

/** A project's Coach page. */
export interface BusinessCoachView {
  project: Project;
  latest?: CoachRun;
  seat: { available: true; agent: string } | { available: false; reason: string };
}

/** One auditor on the Backlog page: its latest audit, and whether its seat's agent can run one now (why not, else). */
export interface AuditorView {
  role: AuditRole;
  latest?: AuditRun;
  seat: { available: true; agent: string } | { available: false; reason: string };
}

/** The /friction page. */
export interface FrictionReviewView {
  latest?: FrictionReview;
  /** False when the digest is empty: the review would not run. */
  enoughData: boolean;
  running: boolean;
  seat: FrictionSeat;
}

/** A project's Backlog page. */
export interface BacklogView {
  project: Project;
  items: BacklogItem[];
  /** The latest grooming job; absent before the first analysis. */
  job?: BacklogJob;
  /** Where the analysis stands, from the latest job: what the Overview's header shows. */
  analysis: BacklogAnalysisState;
  /** The CISO, then the DPO. */
  auditors: AuditorView[];
}

/** One exploration as its screen shows it. */
export interface ExplorationView {
  project: Project;
  exploration: Exploration;
  /** The Explorer is writing an answer right now. */
  answering: boolean;
  /** What its open work waits for, on the owner's Claude plan. */
  waiting?: string;
  /** What it is doing now (derived, never stored). */
  activity?: ExplorationActivity;
  /** What it expects next, as in the listings ('Draft ready', 'Saved as idea', …). */
  nextAction?: ExplorationNextAction;
  /** The idea kept from it (the listings' `keptAsIdea`), when there is one. */
  idea?: { id: string };
  /** It may be deleted for good: not converted to a mission and not kept as an idea. */
  canDelete: boolean;
  /** Why it may not be deleted (converted to a mission, kept as an idea), when it may not. */
  deleteRefusal?: string;
  /**
   * Its deep analysis: what its kind is called, Claude Code's progress while one runs; otherwise
   * whether one can be launched, the model it would run on by default and
   * what it may cost.
   */
  analysis: { canLaunch: boolean; label: string; model?: string; estimate?: AnalysisEstimate; progress?: RunnerProgress };
  /** The latest unblock plan of a diagnosis exploration, with whether it still applies; only with the `unblock-plan` flag on. */
  unblock?: UnblockPlanView;
}

export interface ProjectInput {
  name: string;
  slug?: string;
  description: string;
  brief: string;
  knowledge?: string;
  /** `owner/name` or a github.com URL; empty for no repository. */
  repository?: string;
  /** Create that repository on GitHub first, private and empty (`github/repository-creation.ts`); one that exists already is used as it is. */
  createRepository?: boolean;
  defaultBranch?: string;
  previewUrl?: string;
  productionUrl?: string;
  /** Comma-separated. */
  techStack?: string;
  currentVersion?: string;
}

export interface ProjectSettingsInput extends ProjectInput {
  status?: Project["status"];
  mergePolicy?: MergePolicy;
  maxParallelDevelopment?: number;
  maxCorrectionRounds?: number;
  developerBilling?: DeveloperBilling;
  releasePolicy?: ReleasePolicy;
  /** Absent keeps the current cadence. */
  patchReleaseCadence?: PatchReleaseCadence;
  /** Absent keeps the current setting (or its default). */
  repairBaseAutomatically?: boolean;
  /** Absent keeps the current setting (off by default). */
  qaOpensApp?: boolean;
  /** Minutes before Kairen reverts the automatic merge that turned the base branch red, 0 to 10080 (a week). Absent or invalid keeps the current setting (or its default). */
  revertDelayMinutes?: number;
  /**
   * The project's revision the form was loaded at: a save made after someone
   * else's is refused with `RevisionConflictError`. Absent: checked against
   * the revision just read.
   */
  expectedRevision?: number;
  /**
   * `projectSettingsFingerprint` of the project as the form was loaded. With
   * it, a save at a stale revision goes through when only Kairen's own
   * bookkeeping changed since (the edited fields still read the same), and is
   * refused when one of them was changed.
   */
  expectedFingerprint?: string;
  /** "none": new requests start without a track. */
  defaultTrack?: MissionTrack | "none";
  /** Dollars; null clears the ceiling. */
  missionCostLimitUsd?: number | null;
  /** The repository directory of the design system; absent keeps the current one, empty is the default. */
  designSystemPath?: string;
  /** The branch the host deploys to production; absent keeps the current one, empty clears it. */
  productionBranch?: string;
  /** Absent keeps the current context; empty fields clear theirs, and a context left empty is removed. */
  businessContext?: BusinessContextInput;
}

/** Where provisioning a project's hosting stands; `message` says why it cannot run when Vercel is not configured. */
export interface ProvisioningStatusView {
  configured: boolean;
  message?: string;
  steps: Record<ProvisioningStep, ProvisioningStepState>;
  previewUrl?: string;
  productionUrl?: string;
}

/** A project's SaaS card: its resolved settings, what blocks the launch, and the launch once started. */
export interface SaasSettingsView {
  project: Project;
  profile: AgencyProfile;
  resolved: ResolvedSaasSettings;
  blockers: SaasLaunchBlocker[];
  /** The `saas-launch` flag: without it, the card shows no launch button. */
  launchEnabled: boolean;
  launch?: {
    launch: SaasLaunch;
    /** The settings that read differently today than when the launch froze them. */
    drift: SaasSettingKey[];
    steps: Array<{ key: SaasLaunchStepKey; title: string; number?: number; status?: MissionStatus }>;
  };
}

export interface BusinessContextInput {
  /** "" or "none": no stage. */
  stage?: string;
  targetCustomer?: string;
  plannedPrice?: string;
  currentRevenue?: string;
}

export interface DashboardProject extends ProjectState {
  summary: ProjectSummary;
  /** Since the project began. */
  usage: ProjectUsage;
}

/** Every project at once: the control center's dashboard and cross-project screens. */
export interface DashboardView {
  /** Active projects: KPIs, the workflow board, the roster and attention below are always drawn from these. */
  projects: DashboardProject[];
  /** How many of the owner's projects are active vs. archived, for the Active/Archived filter's counts. */
  counts: { active: number; archived: number };
  attention: Array<{ decision: Decision; project: Project; missionNumber?: number; missionTitle?: string }>;
  activity: Array<Activity & { projectName: string; projectSlug: string }>;
  kpis: ControlCenterKpis;
  workflow: WorkflowColumn[];
  roster: RosterEntry[];
  /** Every model call recorded across the projects, whatever its age: the usage widgets slice it by period (ai-usage.ts). */
  usage: AIUsageRecord[];
}

/** One active project in the sidebar: its name, its health dot and how many decisions wait for the owner. */
export interface SidebarProject {
  slug: string;
  name: string;
  health: ProjectHealth;
  attention: number;
  /** The project's uploaded favicon; absent: the default mark. */
  faviconUrl?: string;
}

/** A saved idea, with the project it belongs to: a row of the Ideas screen. */
export type IdeaListItem = Idea & { projectName: string; projectSlug: string; /** The mode the project's new requests start in: the composer default. */ defaultMode?: MissionMode };

/** An exploration in the owner's cross-project list. */
export type OwnerExploration = ExplorationListing & { projectName: string; projectSlug: string; activity?: ExplorationActivity; nextAction?: ExplorationNextAction };

/** A recommendation of the Costs page, with the exploration opened from it (or, before #62, the mission created from it), once one was. */
export type RecommendationListItem = Recommendation & {
  projectSlug: string;
  createdMission?: { id: string; number: number; projectSlug: string };
  createdExploration?: { id: string; number: number; projectSlug: string };
};

/** The idea detail screen: the idea, the conversation it came from (when it still exists) and the prefilled mission form. */
export interface IdeaDetail {
  idea: IdeaListItem;
  exploration?: Exploration;
  draft: MissionDraftInput;
}

/** The Active/Archived filter's project cards, for the Dashboard and Projects screens. */
export interface ProjectListResult {
  view: ProjectListView;
  projects: DashboardProject[];
  usage: AIUsageRecord[];
}

export interface MissionView {
  project: Project;
  mission: Mission;
  timeline: TimelineStep[];
  /** What happened in each timeline step, by step id. */
  details: Record<string, StepDetail>;
  /** What the external developer agent is doing on GitHub, while Kairen waits for it. */
  development?: DevelopmentObservation;
  /** What Claude Code reports from Kairen's runner on the current hand-over, as it works. */
  progress?: RunnerProgress;
  decisions: Decision[];
  runs: AgentRun[];
  activity: Activity[];
  dependencies: Mission[];
  dependents: Mission[];
  /** Every part of the split this mission came from (itself included), or the parts it was split into; by number. */
  splitParts: Mission[];
  /** The mission it was split from and the missions it was split into, for the "Mission relationships" section. */
  split: SplitRelation;
  /** Other active missions touching the same areas that no dependency orders against this one. */
  overlaps: Array<{ mission: Mission; areas: string[] }>;
  release?: Release;
  openReleases: Release[];
  team: Array<{ role: AgentRole; label: string; agent?: AvailableAgent; model?: string }>;
  /** What the mission's agents spent, the developer's runs on GitHub included. */
  usage: UsageBreakdown;
  /** The same, by role and development round: what each return to development cost. */
  usageByRound: MissionRoundUsage;
  /** Its place in the merge queue, while it is ready to merge. */
  mergeQueue?: MissionMergeQueue;
  /** The latest unblock plan of a diagnosis of each open decision, by decision id; only with the `unblock-plan` flag on. */
  unblockPlans?: Record<string, UnblockPlanView>;
}

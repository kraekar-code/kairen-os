import type { ProjectSaasOverrides } from "../agency";
import type { SaasLaunch } from "../saas-launch";
import type { TeamAssignment } from "./agents";
import type { ISODateTime } from "./common";

/** Projects: settings, design system, provisioning, coordination. */

export interface RepositoryRef {
  owner: string;
  name: string;
  defaultBranch: string;
}

export type ProjectStatus = "active" | "paused" | "archived";

/** `manual` waits for a click in the merge queue; `auto` lets the Merge Agent merge when the plan allows it. */
export type MergePolicy = "manual" | "auto";

/**
 * Which Claude credential pays for Claude Code's runs in Kairen's runner: "auto" runs on the Claude
 * plan (CLAUDE_CODE_OAUTH_TOKEN) and goes on with the API key (ANTHROPIC_API_KEY) when the plan's
 * usage limit stops it; "plan" and "api" use only the one.
 */
export const DEVELOPER_BILLINGS = ["auto", "plan", "api"] as const;

export type DeveloperBilling = (typeof DEVELOPER_BILLINGS)[number];

/**
 * How a mission is driven. `autopilot`:
 * the agents take it all the way — Kairen answers the questions it would
 * otherwise ask (the Product Owner's assumptions, a split, one more
 * correction round), merges it when the merge plan allows and releases it.
 * `pair`: the human builds it in their own Claude Code session from the
 * mission's GitHub issue; Kairen specifies it, writes the issue, attaches the
 * pull request, gates it on CI and records it, and never dispatches an agent,
 * sends a correction round or merges it. A mission without a track follows
 * the project's merge and release policies and asks as before.
 */
export const MISSION_TRACKS = ["autopilot", "pair"] as const;

export type MissionTrack = (typeof MISSION_TRACKS)[number];

/**
 * The mode a mission is created in, as the human picks it: a track, or
 * `guided` for none (Kairen asks the human as it goes).
 */
export const MISSION_MODES = ["autopilot", "pair", "guided"] as const;

export type MissionMode = (typeof MISSION_MODES)[number];

/** `manual` asks for the release's approval; `auto` publishes it as soon as what it ships is merged (a patch per merge, a minor for a feature). */
export type ReleasePolicy = "manual" | "auto";

/** How often patch releases go out: after each merge, once a day or once a week. */
export const PATCH_RELEASE_CADENCES = ["every-merge", "daily", "weekly"] as const;

export type PatchReleaseCadence = (typeof PATCH_RELEASE_CADENCES)[number];

/** The project's patch release cadence; a project saved without one releases on every merge. */
export function patchReleaseCadenceOf(project: { settings: Pick<ProjectSettings, "patchReleaseCadence"> }): PatchReleaseCadence {
  return PATCH_RELEASE_CADENCES.find((cadence) => cadence === project.settings.patchReleaseCadence) ?? "every-merge";
}

/** What Kairen itself stores for a project's settings. */
export interface CoreProjectSettings {
  mergePolicy: MergePolicy;
  /** Absent: "manual". */
  releasePolicy?: ReleasePolicy;
  /** Absent: "every-merge" (`patchReleaseCadenceOf`). */
  patchReleaseCadence?: PatchReleaseCadence;
  /** The track a new request starts on unless the human picks another; absent: none (the project's policies). */
  defaultTrack?: MissionTrack;
  /** Whether Kairen repairs a red base branch by itself on an Autopilot project (`repairsBaseAutomatically`); absent: on. */
  repairBaseAutomatically?: boolean;
  /** Minutes a suspension may stay red before Kairen reverts the automatic merge that caused it (`revertDelayMs`); absent: 120. */
  revertDelayMinutes?: number;
  /** Estimated dollars one mission may spend before Kairen stops and asks; absent: no ceiling. */
  missionCostLimitUsd?: number;
  /** Missions in development at the same time. */
  maxParallelDevelopment: number;
  /** QA/review rework rounds before Kairen stops and asks. */
  maxCorrectionRounds: number;
  /** Absent: "auto". */
  developerBilling?: DeveloperBilling;
  /** The repository directory holding the design system, with a trailing `/`; absent: `DEFAULT_DESIGN_SYSTEM_PATH`. */
  designSystemPath?: string;
  /** QA on Claude Code installs the pull request, starts the application and uses it in a browser, instead of only reading the code; absent: off, it costs more. */
  qaOpensApp?: boolean;
  /**
   * The branch the host deploys to production, when it is not the base
   * branch: merges then reach a QA environment only, and approving a release
   * fast-forwards this branch to the release's tag. Every release then waits
   * for the human's approval. Absent: production deploys on every merge.
   */
  productionBranch?: string;
  /**
   * The application's base URL Kairen reads its customers from (`GET {url}/api/kairen/customers`,
   * docs/control-center/customers.md). Absent: not connected.
   */
  customersUrl?: string;
  /** The token that route takes: a name in the deployment's KAIREN_CUSTOMERS_TOKENS, never the token itself. */
  customersConnection?: string;
}

/** The project's settings as stored: Kairen's, and those an extension declares on this interface. */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- extensions add their settings to it by module augmentation
export interface ProjectSettings extends CoreProjectSettings {}

/** Where a project's design system lives unless its settings say otherwise. */
export const DEFAULT_DESIGN_SYSTEM_PATH = "design/";

/** The most design-system text Kairen keeps, in characters. */
export const DESIGN_SYSTEM_MAX_CHARS = 16_000;

export type DesignSystemStatus = "found" | "absent" | "truncated" | "no_repository";

/** What the last read of the project's design system found. */
export interface DesignSystemSnapshot {
  /** The directory that was read. */
  path: string;
  /** `<path>README.md`, then `<path>responsive.md` when present, capped at `DESIGN_SYSTEM_MAX_CHARS`; empty unless found or truncated. */
  text: string;
  /** Length of `text`. */
  chars: number;
  /** The files together held more than the cap. */
  truncated: boolean;
  readAt: ISODateTime;
  status: DesignSystemStatus;
}

/** A shipped PR that changed style files but not the design system. */
export interface StaleDesignSystemPullRequest {
  number: number;
  title: string;
}

/** Where the product stands as a business. */
export const BUSINESS_STAGES = ["idea", "pre_launch", "launched", "growing"] as const;

export type BusinessStage = (typeof BUSINESS_STAGES)[number];

/** The most one business context field may hold, in characters. */
export const BUSINESS_CONTEXT_FIELD_MAX_CHARS = 200;

/** What the human says about the product as a business; every field is optional and free text but the stage. */
export interface BusinessContext {
  stage?: BusinessStage;
  /** Who it is for, e.g. "freelance designers". */
  targetCustomer?: string;
  /** e.g. "$9/month". */
  plannedPrice?: string;
  /** As the human states it, e.g. "$1,200 MRR"; never read from a payment provider. */
  currentRevenue?: string;
}

/**
 * The steps provisioning a project's hosting goes through, in order: the
 * Vercel project linked to the repository, its database, the environment
 * variables pointing at it, and the preview and production URLs read back.
 */
export const PROVISIONING_STEPS = ["vercel_project", "database", "env_vars", "urls"] as const;

export type ProvisioningStep = (typeof PROVISIONING_STEPS)[number];

export const PROVISIONING_STEP_STATUSES = ["todo", "done", "failed"] as const;

export type ProvisioningStepStatus = (typeof PROVISIONING_STEP_STATUSES)[number];

export interface ProvisioningStepState {
  status: ProvisioningStepStatus;
  /** Why the step failed, for the human; never holds a secret. Absent unless failed. */
  message?: string;
  /** When the step last changed status; absent while it was never run. */
  updatedAt?: ISODateTime;
}

/** Each step's state; a step absent from it (or a project without it) is still to do (`provisioningOf`). */
export type ProjectProvisioning = Partial<Record<ProvisioningStep, ProvisioningStepState>>;

/** What `ControlStore.updateProjectProvisioning` changes: the steps given replace theirs whole, the URLs given replace theirs; the rest stays. */
export interface ProjectProvisioningUpdate {
  steps?: ProjectProvisioning;
  previewUrl?: string;
  productionUrl?: string;
}

/** Every step's state, in `PROVISIONING_STEPS` order; a step never recorded is "todo". */
export function provisioningOf(project: Pick<Project, "provisioning">): Record<ProvisioningStep, ProvisioningStepState> {
  const steps = {} as Record<ProvisioningStep, ProvisioningStepState>;
  for (const step of PROVISIONING_STEPS) {
    const state = project.provisioning?.[step];
    steps[step] = state && PROVISIONING_STEP_STATUSES.includes(state.status) ? { ...state } : { status: "todo" };
  }
  return steps;
}

export interface Project {
  id: string;
  ownerId: string;
  /** URL segment, unique per owner. */
  slug: string;
  name: string;
  description: string;
  /** The full product brief (markdown). */
  brief: string;
  /** Persistent context every agent receives: conventions, constraints, decisions (markdown). */
  knowledge: string;
  repository?: RepositoryRef;
  environments: { preview?: string; production?: string };
  techStack: string[];
  status: ProjectStatus;
  /** When `status` last became "archived"; the source of truth for how long it has been archived. Cleared on unarchive. */
  archivedAt?: ISODateTime;
  /**
   * The owner's team (`OwnerTeam`), filled in by the store on every read.
   * What each project stored here before is kept, unread, for a rollback:
   * `updateProject` never changes it and new projects store none.
   */
  team: TeamAssignment[];
  settings: ProjectSettings;
  /** Absent until the human fills it in from the project settings; never holds an empty context. */
  businessContext?: BusinessContext;
  /** The uploaded logo (a public Vercel Blob URL) the project header shows; absent: the default project mark. */
  logoUrl?: string;
  /** The uploaded favicon (a public Vercel Blob URL) shown wherever a small project icon is; absent: the default project mark. */
  faviconUrl?: string;
  /** The SaaS launch settings this project sets itself instead of inheriting its agency's (`resolveSaasSettings`); absent: inherits them all. */
  saasOverrides?: ProjectSaasOverrides;
  /** "Get SaaS ready", once started: the settings it froze and the mission of each step. */
  saasLaunch?: SaasLaunch;
  /** The latest read of the design system; absent until the first one, and for projects stored before it existed. */
  designSystem?: DesignSystemSnapshot;
  /** Shipped PRs that changed style files without touching the design system, since it was last updated; absent when none (and for projects stored before it existed). */
  designSystemStale?: StaleDesignSystemPullRequest[];
  /** Last released version, e.g. "0.8.0". */
  currentVersion: string;
  lastSyncedAt?: ISODateTime;
  /** The Coordinator's latest view of the project: merge sequence and the lease on its next pass. */
  coordination?: ProjectCoordination;
  /** The circuit breaker on automatic merges (`autopilot.ts`). */
  autopilot?: AutopilotState;
  /**
   * The owner's macro-feature groups of feature flags (`flag-groups.ts`), in
   * `order`. Kairen's own metadata: it never changes `feature-flags.json` or
   * `feature-flags/*.json`. A flag in no group is Ungrouped; absent: none yet.
   */
  flagGroups?: FlagGroup[];
  /**
   * A regrouping of the flags a language-model Release Manager proposed
   * (`parseFlagGroupProposal`), waiting for the owner's Accept or Dismiss on
   * the Flags page; never applied by itself. Absent: none pending.
   */
  flagGroupProposal?: FlagGroupProposal;
  /**
   * The flags a language-model Release Manager proposed to add or extend
   * after the owner's "Refresh feature flags" (`parseFlagAdditionProposal`),
   * waiting for the owner's Accept or Dismiss on the Flags page; never
   * committed by itself. Absent: none pending.
   */
  flagAdditionProposal?: FlagAdditionProposal;
  /** The flag names (sorted) the Release Manager last reviewed for a regrouping: it is asked again only once the default branch declares another set. */
  flagGroupsReviewedFor?: string[];
  /** Where provisioning the project's hosting stands, step by step; absent: every step still to do (`provisioningOf`). */
  provisioning?: ProjectProvisioning;
  /** The preview deployment URL provisioning recorded; absent until then. */
  previewUrl?: string;
  /** The production deployment URL provisioning recorded; absent until then. */
  productionUrl?: string;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  /** Optimistic concurrency: incremented by every update. */
  revision: number;
}

/** A macro-feature the owner groups feature flags under (e.g. "Billing & Invoicing"); a flag belongs to one group at most. */
export interface FlagGroup {
  id: string;
  name: string;
  /** Position on the Flags page, 0 first; the groups of a project number 0 to n-1. */
  order: number;
  /** The flag names (`FLAG_NAME_PATTERN`) in the group, in the order shown. */
  flags: string[];
}

/** The Release Manager's proposed grouping of the flags: every macro-feature, named, in order; a flag it leaves out is Ungrouped once accepted. */
export interface FlagGroupProposal {
  groups: Array<{ name: string; flags: string[] }>;
  /** Why, in a sentence or two, for the owner. */
  rationale: string;
  proposedAt: ISODateTime;
}

/**
 * One flag the Release Manager's analysis proposes: a new flag in its own
 * `feature-flags/<flag>.json` ("add"), or sub-options added to a flag already
 * declared, in the file that holds it ("modify"). `group` ("" for none) names
 * the macro-feature an added flag goes in, created when no group has that name.
 */
export interface ProposedFlagChange {
  kind: "add" | "modify";
  flag: string;
  /** The file the change writes: `feature-flags/<flag>.json` for an addition, the flag's current file for a modification. */
  file: string;
  /** The added flag's description; "" for a modification. */
  description: string;
  subOptions: Array<{ name: string; description: string }>;
  group: string;
}

/** The Release Manager's proposed flag additions and modifications, from the owner's "Refresh feature flags". */
export interface FlagAdditionProposal {
  changes: ProposedFlagChange[];
  /** Why, in a sentence or two, for the owner. */
  rationale: string;
  proposedAt: ISODateTime;
}

/**
 * After Kairen merges on its own, it watches the base branch's CI on that
 * merge; a red CI there suspends automatic merges until the human resumes
 * them, so one broken merge is never followed by more.
 */
export interface AutopilotState {
  /** The automatic merge whose CI on the base branch is not known yet. */
  watch?: { sha: string; missionId: string; missionNumber: number; prNumber: number; at: ISODateTime };
  /** Set while automatic merges are suspended. */
  suspended?: {
    reason: string;
    since: ISODateTime;
    decisionId: string;
    /** The merged mission whose CI failure suspended them. */ missionId?: string;
    missionNumber?: number;
    /** The title of the mission that repairs the base branch: it may merge on its own while the others wait. */
    baseRepairTitle?: string;
    /** The checks that failed on the base branch: the repair merges on its own only when its CI passes all of them. */
    failingChecks?: string[];
    /** The automatic merge that turned the base branch red: its pull request and merge commit. Absent on suspensions recorded before reverts. */
    prNumber?: number;
    sha?: string;
    /**
     * The pull request reverting that merge, when the repair failed or the base stayed red too long: at most one per suspension.
     * `prNumber` is absent while Kairen is opening it; `followUp` is the mission that lands the change again once the revert merged.
     */
    revert?: { requestedAt: ISODateTime; prNumber?: number; url?: string; mergedAt?: ISODateTime; followUp?: { missionId: string; missionNumber: number } };
    /** Set once Kairen refused to revert a commit it did not merge itself, and asked the human instead. */
    revertRefused?: { decisionId: string };
    /** Repair missions Kairen opened on its own for this suspension: at most `SELF_HEALING_CAP`. Absent: none. */
    repairMissionCount?: number;
    /** The repair mission Kairen opened on its own for this suspension. */
    repairMission?: { missionId: string; missionNumber: number };
    /** Revert pull requests Kairen opened for this suspension: at most `SELF_HEALING_CAP`. Absent: none. */
    revertPrCount?: number;
    /** The commit that broke the base branch when Kairen did not merge it, named with its author from GitHub: only a repair is attempted for it. */
    breakingCommit?: { sha: string; author?: string };
    /** Set once self-healing stopped because the project's cost limit was exceeded: no repair mission or revert PR is opened after it. */
    costLimitReached?: { at: ISODateTime; spentUsd: number; limitUsd: number };
  };
}

/** The images a project can upload from its settings, each saved on its own. */
export const PROJECT_IMAGE_KINDS = ["logo", "favicon"] as const;

export type ProjectImageKind = (typeof PROJECT_IMAGE_KINDS)[number];

/** The `Project` field holding each image's URL. */
export const PROJECT_IMAGE_FIELD = { logo: "logoUrl", favicon: "faviconUrl" } as const satisfies Record<ProjectImageKind, keyof Project>;

/** The most a project's brief or knowledge may hold, in characters. */
export const PROJECT_DOCUMENT_MAX_CHARS = 40_000;

/**
 * The Product Owner's review of the project's documentation after a release:
 * the brief and knowledge as they should read, only those that change.
 */
export interface ProjectDocumentationUpdate {
  changed: boolean;
  /** The whole brief after the edits; absent when it stays as it is. */
  brief?: string;
  /** The whole knowledge after the edits; absent when it stays as it is. */
  knowledge?: string;
  /** What changed and why, or why nothing needed to; for the human. */
  summary: string;
}

/** The Coordinator's merge sequence: a preferred order the merge planner applies within its safety rules. */
export interface CoordinatedMergeOrder {
  /** Mission ids, first to merge first. */
  order: string[];
  /** Why each mission sits where it does, by mission id. */
  rationale: Record<string, string>;
  warnings: string[];
}

export interface ProjectCoordination {
  /** State the last pass was computed from; a different one triggers a new pass. */
  signature: string;
  summary: string;
  merge?: CoordinatedMergeOrder;
  agentId: string;
  model?: string;
  at: ISODateTime;
  /** A pass in progress: another invocation leaves it alone until the lease expires. */
  running?: { runId: string; signature: string; startedAt: ISODateTime };
  /** The last pass failed; the rules apply until the state changes and a new pass succeeds. */
  error?: string;
}

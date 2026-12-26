import type { ISODateTime } from "./common";

/** Releases, deliverables and their documentation. */

// ----- documentation updates --------------------------------------------------------------

/** A document before and after the Product Owner's edits. */
export interface DocumentChange {
  before: string;
  after: string;
}

/** The Product Owner's proposed change to the project's documentation after a release: only the documents that change. */
export interface DocumentationUpdateProposal {
  summary: string;
  brief?: DocumentChange;
  knowledge?: DocumentChange;
  /**
   * The project's revision the proposal was made against: accepting it writes
   * at this revision first (`documentation-update.ts`). Absent on proposals
   * made before it was recorded.
   */
  projectRevision?: number;
}

/**
 * The documentation review owed to an approved release, stored when the
 * release is approved so that it outlives the process: the approval starts it
 * in the background, and whatever is still pending once due — interrupted,
 * never started or failed — runs again, from the scheduled advance
 * (`Orchestrator.processDueDocumentationJobs`) or the project's next advance
 * (`Orchestrator.reconcileDocumentation`), until it succeeds or has been
 * tried `ANALYSIS_MAX_ATTEMPTS` times. One per release.
 */
export interface DocumentationJob {
  releaseId: string;
  projectId: string;
  status: "pending" | "done" | "failed";
  /** Reviews tried so far. */
  attempts: number;
  /** While pending: when reconciliation may run it. */
  dueAt: ISODateTime;
  /** Once done: the knowledge_update decision it created, if the Product Owner proposed a change. */
  decisionId?: string;
  lastError?: string;
  updatedAt: ISODateTime;
}

// ----- releases ---------------------------------------------------------------------------

export type ReleaseStatus = "planned" | "ready" | "released";

/** The Coordinator's release plan: version, scope, timing, risks and how to verify and roll back. */
export interface ReleasePlan {
  bump: "major" | "minor" | "patch";
  bumpReason: string;
  /** In-flight missions (ids) that should ship in this release; it waits for them. */
  waitFor: string[];
  /** Propose the release once its missions are merged, without waiting for the rest of the work in flight. */
  cutNow: boolean;
  summary: string;
  risks: string[];
  /** What to verify once it is in production. */
  checklist: string[];
  rollback: string;
  agentId: string;
  model?: string;
  at: ISODateTime;
}

export interface Release {
  id: string;
  projectId: string;
  version: string;
  status: ReleaseStatus;
  missionIds: string[];
  notes?: string;
  createdAt: ISODateTime;
  readyAt?: ISODateTime;
  releasedAt?: ISODateTime;
  approvedBy?: string;
  githubUrl?: string;
  /** The flags this release itself activated in `feature-flags.json` on approval (breaking and release flags, `releaseFlagActivation`); they are no longer pending. */
  activatedFlags?: string[];
  plan?: ReleasePlan;
  revision: number;
}

// ----- deliverables -------------------------------------------------------------------------

/** What a deliverable was derived from: an exploration, the split of a mission, `dependsOn` links, or a lone mission. `owner`: the owner pinned its membership. */
export type DeliverableSource = "exploration" | "split" | "dependency" | "mission" | "owner";

/**
 * Something the product ships, made of one or more unreleased missions.
 * Derived from the links between missions on every project pass
 * (`deliverables.ts`); the owner can pin its name or its membership, and a
 * pin wins over derivation.
 */
export interface Deliverable {
  id: string;
  projectId: string;
  name: string;
  summary: string;
  /** Mission numbers, ascending. */
  missionNumbers: number[];
  source: DeliverableSource;
  /** The owner chose the name: derivation leaves it alone. */
  namePinned?: boolean;
  /** The owner chose the members: derivation leaves them alone. */
  membersPinned?: boolean;
  /** Mission numbers the owner moved out of every deliverable (on a membership-pinned deliverable): derivation never puts them back. Ascending. */
  excludedNumbers?: number[];
  /** The feature flag the owner chose to gate the deliverable's merged code until it ships (`FLAG_NAME_PATTERN`). Absent: no release flag. */
  releaseFlag?: string;
  /** A release flag the Release Manager proposed, pending the owner's Accept or Dismiss on the Releases page. Never gates a mission (`missionFlagGate` reads `releaseFlag` only). Absent once a release flag is set. */
  proposedReleaseFlag?: string;
  /** The last proposed flag the owner dismissed: the Release Manager proposing it again is ignored. */
  dismissedReleaseFlag?: string;
  /** Fingerprint of the Release Manager's input this deliverable came from: while the input is the same, the Release Manager is not asked again. */
  regroupedFor?: string;
  /** When the Release Manager last answered for this deliverable: within `REGROUP_COOLDOWN_MS`, the same missions are not offered again even if their titles changed. */
  regroupedAt?: ISODateTime;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

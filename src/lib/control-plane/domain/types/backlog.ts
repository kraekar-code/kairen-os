import type { ISODateTime } from "./common";

/** Backlog, business coach, audits and friction review. */

// ----- backlog ------------------------------------------------------------------------------

/** active: ranked and waiting. obsolete: no longer relevant. explored: an exploration took it up. launched: a mission was created from it. */
export const BACKLOG_ITEM_STATUSES = ["active", "obsolete", "explored", "launched"] as const;

export type BacklogItemStatus = (typeof BACKLOG_ITEM_STATUSES)[number];

/** One candidate piece of work in a project's ROI-ranked backlog. The id is stable: grooming again keeps it. */
export interface BacklogItem {
  id: string;
  projectId: string;
  title: string;
  summary: string;
  size: string;
  /** The files the work is expected to touch. */
  files: string[];
  /** Estimated cost of building it, in dollars. */
  estimatedCostUsd: number;
  /** The cost is a default, not an estimate from the item's files. */
  defaultEstimate: boolean;
  /** Estimated monthly value, in dollars; absent when the Business Coach is unavailable. */
  monthlyValueUsd?: number;
  /** Why the item is worth that much; absent without a value. */
  valueRationale?: string;
  /**
   * When to do it: P0 immediate, P1 urgent, P2 planned, P3 when there is room.
   * Set by the audit that found it, by the Product Owner when it grooms an item
   * that has none, or by the owner. Absent: not prioritised yet. Read it with
   * `backlogPriority`: items an audit created before this field existed keep it
   * in `audit.priority` until data migration 0003 has copied it here.
   */
  priority?: BacklogPriority;
  /** Present when a CISO or DPO audit created the item. */
  audit?: BacklogAudit;
  /** Value over cost; absent without a value. */
  roi?: number;
  status: BacklogItemStatus;
  /** The exploration or mission that took the item up. */
  exploration?: { id: string; number: number };
  mission?: { id: string; number: number };
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/**
 * A grooming of a project's backlog, stored so that it outlives the process:
 * whatever is still pending once due — interrupted, never started or failed
 * attempt — runs again (`Orchestrator.processDueBacklogJobs`) until it
 * succeeds or has been tried `BACKLOG_JOB_MAX_ATTEMPTS` times. A project has at
 * most one pending job; the store refuses a second.
 */
export interface BacklogJob {
  id: string;
  projectId: string;
  status: "pending" | "done" | "failed";
  /** Groomings tried so far. */
  attempts: number;
  /** While pending: when the processor may run it. */
  dueAt: ISODateTime;
  lastError?: string;
  /** Why the items were stored without a value or ROI (no Business Coach, or it could not value them); absent when they were valued. */
  valueMessage?: string;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

// ----- business coach -----------------------------------------------------------------------

/** commercial: selling, pricing, positioning, outreach. technical: a change to the product, only when it unblocks selling. */
export const COACH_ACTION_KINDS = ["commercial", "technical"] as const;

export type CoachActionKind = (typeof COACH_ACTION_KINDS)[number];

/** One action the Business Coach proposes, ranked by its estimated revenue impact (1 first). */
export interface CoachAction {
  rank: number;
  kind: CoachActionKind;
  title: string;
  /** Why this action, tied to the project's context. */
  rationale: string;
  /** The coach's estimate of the monthly revenue the action could bring, in dollars. */
  estimatedMonthlyRevenueUsd: number;
  /** For a technical action: what selling it unblocks. Empty for a commercial one. */
  unblocksSelling?: string;
}

// ----- audits (CISO, DPO) -------------------------------------------------------------------

/**
 * How serious an auditor's finding is, from the most to the least: the
 * qualitative ratings of CVSS (critical, high, medium, low), plus "info" for a
 * good practice with no exploitable or legal exposure today.
 */
export const AUDIT_SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;

export type AuditSeverity = (typeof AUDIT_SEVERITIES)[number];

/** How sure the auditor is, apart from how severe: from an unambiguous code path to a point to verify. */
export const AUDIT_CONFIDENCES = ["confirmed", "high", "medium", "low"] as const;

export type AuditConfidence = (typeof AUDIT_CONFIDENCES)[number];

/**
 * When to fix a finding, from its severity plus its real exposure: P0
 * immediate, P1 within 7 days, P2 within 30, P3 within 90 (planning defaults).
 */
export const AUDIT_PRIORITIES = ["P0", "P1", "P2", "P3"] as const;

export type AuditPriority = (typeof AUDIT_PRIORITIES)[number];

/** A backlog item's priority: the same P0 to P3 scale as an audit finding's. */
export const BACKLOG_PRIORITIES = AUDIT_PRIORITIES;

export type BacklogPriority = AuditPriority;

/** The auditor's release recommendation. Never a certification: the owner decides. */
export const AUDIT_VERDICTS = ["pass", "pass_with_conditions", "block", "insufficient_evidence"] as const;

export type AuditVerdict = (typeof AUDIT_VERDICTS)[number];

/** The roles that audit a project on demand: the CISO (security) and the DPO (legal compliance). */
export const AUDIT_ROLES = ["ciso", "dpo"] as const;

export type AuditRole = (typeof AUDIT_ROLES)[number];

/** What an audit finding kept on its backlog item: the item's title, summary, size and files hold the rest. */
export interface BacklogAudit {
  /** Which auditor found it. */
  role: AuditRole;
  /** The audit run it comes from. */
  auditId: string;
  /** The priority the auditor gave; the item's own `priority` is the one that counts, and the owner may change it. */
  priority: AuditPriority;
  severity: AuditSeverity;
  confidence: AuditConfidence;
  area: string;
  /** The rule it falls under (an OWASP entry, a GDPR article) or "Good practice". */
  reference: string;
  recommendation: string;
  acceptanceCriteria: string[];
}

/** An audit the owner launched from the Backlog page, stored once its output passed validation. */
export interface AuditRun {
  id: string;
  projectId: string;
  role: AuditRole;
  agentId: string;
  model?: string;
  verdict: AuditVerdict;
  summary: string;
  /** Questions only the owner, or a lawyer, can answer. */
  humanDecisions: string[];
  /** Findings by priority, those already in the backlog included. */
  findings: Record<AuditPriority, number>;
  /** The backlog items the audit created. */
  createdItemIds: string[];
  /** Findings left out because the backlog already holds an item with the same title. */
  duplicates: number;
  /** The repository files the auditor read. */
  filesRead: string[];
  createdAt: ISODateTime;
}

/** A Business Coach run the owner launched, stored once its actions passed validation. */
export interface CoachRun {
  id: string;
  projectId: string;
  agentId: string;
  model?: string;
  /** The coach's diagnosis, in a few sentences. */
  summary: string;
  /** The project's cumulative cost when the coach ran, in dollars. */
  spentUsd: number;
  /** The revenue the business context stated, if any. */
  revenue?: string;
  /** No revenue yet: none stated, or a stated revenue of zero. */
  noRevenue: boolean;
  /** 3 to 5, rank 1 first. */
  actions: CoachAction[];
  createdAt: ISODateTime;
}

/** One lead of a friction review: a friction the owner met, the signals that show it and a proposed improvement. */
export interface FrictionLead {
  title: string;
  friction: string;
  /** The digest's signals cited, at least one. */
  signals: string[];
  improvement: string;
}

/**
 * A friction review of the owner's usage, run on demand by the Product Owner.
 * `running` is the marker that keeps a second launch out until `leaseExpiresAt`
 * (it carries no leads); `done` is a stored review of 3 to 5 leads.
 */
export interface FrictionReview {
  id: string;
  ownerId: string;
  status: "running" | "done";
  /** A running review not finished by then is abandoned and no longer blocks a launch. */
  leaseExpiresAt?: ISODateTime;
  agentId: string;
  model?: string;
  /** 3 to 5 once done. */
  leads: FrictionLead[];
  /** The review's date: when it was stored (running: when it started). */
  createdAt: ISODateTime;
}

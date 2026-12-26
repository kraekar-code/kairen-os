import type { PlanDesk } from "./plan-tasks";
import type { CouncilLogger } from "@/lib/council/logger";
import type { AgentCallContext, FrictionReviewOutput } from "./agents/contracts";
import type { AgentRuntime } from "./agents/runtime";
import type { AgentRun, FrictionLead, FrictionReview, Project, TokenUsage } from "./domain/types";
import { buildFrictionDigest, FRICTION_WINDOW_DAYS, type FrictionDigest } from "./friction-digest";
import type { ControlStore } from "./store/store";
import { addUsage, EMPTY_USAGE, usageOfCall, type PriceTable } from "./usage";
import { errorMessage } from "@/lib/error-message";

/**
 * The friction review, run on demand from the /friction page: it builds the
 * owner-wide friction digest from the owner's stores and asks the Product Owner
 * seat for 3 to 5 leads. Output outside those bounds, or without a lead's
 * cited signals, is rejected and nothing is stored. The review never runs on an
 * empty digest, runs only on the agent of the Product Owner seat (no
 * substitute, no simulation) and never twice at once for an owner.
 */

export const FRICTION_MIN_LEADS = 3;
export const FRICTION_MAX_LEADS = 5;
/** A running review not finished after this long no longer blocks a launch. */
export const FRICTION_LEASE_MS = 10 * 60_000;

export const NOT_ENOUGH_USAGE_DATA = "There is not enough usage data yet to review friction.";

export class FrictionReviewError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrictionReviewError";
  }
}

/** The review's leads as they are stored, or `FrictionReviewError` saying why the output is rejected. */
export function validateFrictionOutput(output: FrictionReviewOutput): FrictionLead[] {
  const count = Array.isArray(output?.leads) ? output.leads.length : 0;
  if (count < FRICTION_MIN_LEADS || count > FRICTION_MAX_LEADS) {
    throw new FrictionReviewError(`The Product Owner proposed ${count} leads; ${FRICTION_MIN_LEADS} to ${FRICTION_MAX_LEADS} are required`);
  }
  return output.leads.map((lead, index) => {
    const title = lead.title?.trim() ?? "";
    const friction = lead.friction?.trim() ?? "";
    const improvement = lead.improvement?.trim() ?? "";
    const signals = (Array.isArray(lead.signals) ? lead.signals : []).map((signal) => (typeof signal === "string" ? signal.trim() : "")).filter(Boolean);
    const missing = !title ? "title" : !friction ? "friction" : signals.length === 0 ? "cited signals" : !improvement ? "improvement" : undefined;
    if (missing) throw new FrictionReviewError(`Lead ${index + 1} has no ${missing}`);
    return { title, friction, signals, improvement };
  });
}

export interface FrictionReviewDeskOptions {
  /** The missions' model calls on the owner's Claude plan. */
  plan: PlanDesk;
  store: ControlStore;
  agents: AgentRuntime;
  now: () => string;
  newId: () => string;
  prices: PriceTable;
  logger?: CouncilLogger;
  leaseMs?: number;
}

/** Whether the Product Owner seat can review friction now: its agent's label, or why not. */
export type FrictionSeat = { available: true; agent: string } | { available: false; reason: string };


/** The review's step on the owner's Claude plan (`PlanDesk`). */
export function frictionScope(ownerId: string): string {
  return `friction:${ownerId}`;
}

export class FrictionReviewDesk {
  constructor(private readonly options: FrictionReviewDeskOptions) {}

  /** The owner's latest stored review, if one ever ran. */
  async latest(ownerId: string): Promise<FrictionReview | undefined> {
    return (await this.options.store.listFrictionReviews(ownerId, { limit: 1 }))[0];
  }

  /** The owner-wide digest of the last `FRICTION_WINDOW_DAYS` days, from the owner's stores. */
  async digest(projects: readonly Project[], ownerId: string): Promise<FrictionDigest> {
    const { store } = this.options;
    const now = new Date(this.options.now());
    const ids = projects.map((project) => project.id);
    const since = new Date(now.getTime() - FRICTION_WINDOW_DAYS * 86_400_000).toISOString();
    const [missions, decisions, explorations, ideas, runs, usageEvents] = await Promise.all([
      Promise.all(ids.map((id) => store.listMissions(id))),
      store.listDecisions(ids),
      Promise.all(ids.map((id) => store.listExplorations(id))),
      store.listIdeas(ids),
      Promise.all(ids.map((id) => store.listRuns(id))),
      store.listUsageEvents(ownerId, { since }),
    ]);
    return buildFrictionDigest({ projects: [...projects], missions: missions.flat(), decisions, explorations: explorations.flat(), ideas, agentRuns: runs.flat(), usageEvents, now });
  }

  /** The project the review is resolved and recorded on: the Product Owner seat is the owner's, AgentRun is project-scoped. */
  host(projects: readonly Project[]): Project | undefined {
    return projects.find((project) => project.status !== "archived") ?? projects[0];
  }

  /** Whether the Product Owner seat can run the review: no other agent stands in for it. */
  seat(project: Project | undefined): FrictionSeat {
    if (!project)return { available: false, reason: "The owner has no project, so there is no Product Owner seat to resolve" };
    const resolution = this.options.agents.resolve(project, "product_owner");
    if (!resolution.ok) return { available: false, reason: resolution.reason };
    if (typeof resolution.provider.reviewFriction !== "function") return { available: false, reason: `${resolution.agent.label} cannot review friction: its provider has no reviewFriction` };
    return { available: true, agent: resolution.agent.label };
  }

  /** Whether a review of the owner is running now (its lease has not expired). */
  async running(ownerId: string): Promise<boolean> {
    const waiting = this.options.plan.active && (await this.options.store.getPlanTaskByScope(frictionScope(ownerId)));
    return Boolean(waiting) || this.options.store.hasRunningFrictionReview(ownerId, this.options.now());
  }

  /**
   * Runs the review and stores its leads; throws `FrictionReviewError` when
   * the digest is empty, the seat is unavailable, a review is already running,
   * or the output is rejected. Nothing is stored in those cases.
   */
  async run(ownerId: string, projects: readonly Project[]): Promise<FrictionReview> {
    const { store } = this.options;
    const project = this.host(projects);
    const digest = await this.digest(projects, ownerId);
    if (digest.empty) throw new FrictionReviewError(NOT_ENOUGH_USAGE_DATA);
    const seat = this.seat(project);
    if (!seat.available) throw new FrictionReviewError(`The friction review cannot run: ${seat.reason}`);
    const resolution = this.options.agents.resolve(project!, "product_owner");
    if (!resolution.ok) throw new FrictionReviewError(`The friction review cannot run: ${resolution.reason}`);

    const startedAt = this.options.now();
    const marker: FrictionReview = {
      id: this.options.newId(),
      ownerId,
      status: "running",
      leaseExpiresAt: new Date(Date.parse(startedAt) + (this.options.leaseMs ?? FRICTION_LEASE_MS)).toISOString(),
      agentId: resolution.agent.id,
      ...(resolution.model ? { model: resolution.model } : {}),
      leads: [],
      createdAt: startedAt,
    };
    // On the owner's Claude plan the open step is what keeps a second review out: a marker would outlive a step that is dropped.
    const onPlan = this.options.plan.startedAt() !== undefined;
    if (!onPlan && !(await store.startFrictionReview(marker, startedAt))) throw new FrictionReviewError("A friction review is already running");

    // The run is recorded on the owner's first project: AgentRun is project-scoped, the review is not.
    const run: AgentRun = {
      id: marker.id,
      projectId: project!.id,
      role: "product_owner",
      agentId: resolution.agent.id,
      model: resolution.model,
      status: "running",
      activity: "Reviewing friction",
      startedAt,
    };
    let usage: TokenUsage | undefined;
    try {
      if (!onPlan) await store.saveRun(run);
      const onUsage: NonNullable<AgentCallContext["onUsage"]> = (call) => {
        usage = addUsage(usage ?? EMPTY_USAGE, usageOfCall(call, this.options.prices));
      };
      const output = await resolution.provider.reviewFriction!({ project: project!, assignment: resolution.assignment, model: resolution.model, onUsage }, { digest: digest.text, windowDays: digest.windowDays });
      const leads = validateFrictionOutput(output);
      const { leaseExpiresAt: _lease, ...rest } = marker;
      const review: FrictionReview = { ...rest, status: "done", leads, createdAt: this.options.now() };
      await store.saveFrictionReview(review);
      await store.saveRun({ ...run, status: "succeeded", summary: `${leads.length} friction leads proposed`, usage, finishedAt: this.options.now() });
      return review;
    } catch (error) {
      const message = errorMessage(error);
      this.options.logger?.log("warn", "control.friction_review_failed", { ownerId, message });
      await store.deleteFrictionReview(ownerId, marker.id);
      await store.saveRun({ ...run, status: "failed", error: message, usage, finishedAt: this.options.now() });
      throw error instanceof FrictionReviewError ? error : new FrictionReviewError(`${resolution.agent.label}: ${message}`);
    }
  }
}

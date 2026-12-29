import { AuditError } from "../audits";
import { backlogAnalysisState, type BacklogJobStart } from "../backlog";
import { canDiagnose, DIAGNOSABLE_DECISION_KINDS } from "../blocker-dossier";
import { BusinessCoachError } from "../business-coach";
import { AUDIT_ROLES, type AuditRole, type AuditRun, BACKLOG_PRIORITIES, type BacklogItem, type BacklogJob, type CoachAction, type CoachRun, type Exploration, type FrictionLead, type FrictionReview, type Idea, type Mission, type MissionAttachment, type MissionTrack, type Project } from "../domain/types";
import { backlogItemQuestion, backlogItemRequest, blockerDossierQuestion, coachActionIdea, coachActionQuestion, frictionLeadIdea, frictionLeadQuestion } from "../explorations";
import { SkillLearningError } from "../skill-learning";
import { FrictionReviewError, frictionScope } from "../friction-review";
import type { IntakeResult } from "../orchestrator";
import { KAIREN_PLATFORM_PROJECT_SLUG } from "../recommendations";
import { ReadService } from "./reads";
import { NotFoundError, ValidationError } from "./shared";
import type { AuditorView, BacklogView, BusinessCoachView, FrictionReviewView } from "./views";

/** Business coach, friction review, audits and backlog. */
export abstract class GrowthService extends ReadService {
  // Defined further down the chain.
  abstract exploring<T>(field: string, work: () => Promise<T>): Promise<T>;
  abstract submitRequest(ownerId: string, slug: string, text: string, attachments?: MissionAttachment[], track?: MissionTrack | null, origin?: { title: string; idea: { id: string; launch: string } }): Promise<{ project: Project; result: IntakeResult }>;

  /** The project's Coach page: its latest stored run, and whether the Coach seat's agent can run it now (why not, else). */
  async businessCoach(ownerId: string, slug: string): Promise<BusinessCoachView> {
    const project = await this.project(ownerId, slug);
    const resolution = this.agents.resolve(project, "business_coach");
    return {
      project,
      latest: await this.orchestrator.coach.latest(project),
      seat: resolution.ok ? { available: true, agent: resolution.agent.label } : { available: false, reason: resolution.reason },
    };
  }

  /** Runs the Business Coach now; its refusal or a rejected output is a validation error on `coach`, and nothing is stored. */
  async runBusinessCoach(ownerId: string, slug: string): Promise<{ project: Project; run: CoachRun }> {
    const project = await this.project(ownerId, slug);
    try {
      return { project, run: await this.command("runBusinessCoach", { project, scope: `coach:${project.id}`, role: "business_coach", args: [ownerId, slug] }, () => this.orchestrator.coach.run(project)) };
    } catch (error) {
      if (error instanceof BusinessCoachError) throw new ValidationError(error.message, "coach");
      throw error;
    }
  }

  /** The /friction page: the owner's latest stored review, whether there is usage data to review, whether one is running, and whether the Product Owner seat can run it. */
  async frictionReview(ownerId: string): Promise<FrictionReviewView> {
    const desk = this.orchestrator.friction;
    const projects = await this.store.listProjects(ownerId);
    const [latest, digest, running] = await Promise.all([desk.latest(ownerId), desk.digest(projects, ownerId), desk.running(ownerId)]);
    return { latest, enoughData: !digest.empty, running, seat: desk.seat(desk.host(projects)) };
  }

  /** Runs the friction review now; its refusal or a rejected output is a validation error on `friction`, and nothing is stored. */
  async runFrictionReview(ownerId: string): Promise<FrictionReview> {
    try {
      const projects = await this.store.listProjects(ownerId);
      const review = () => this.orchestrator.friction.run(ownerId, projects);
      const project = this.orchestrator.friction.host(projects);
      return await (project ? this.command("runFrictionReview", { project, scope: frictionScope(ownerId), role: "product_owner", args: [ownerId] }, review) : review());
    } catch (error) {
      if (error instanceof FrictionReviewError) throw new ValidationError(error.message, "friction");
      throw error;
    }
  }

  /** Why the Product Owner's seat cannot write skills now; undefined when it can. */
  async skillSuggestionsUnavailable(ownerId: string): Promise<string | undefined> {
    const project = (await this.store.listProjects(ownerId)).find((candidate) => candidate.status !== "archived");
    const seat = this.orchestrator.learning.seat(project);
    return seat.available ? undefined : seat.reason;
  }

  /** Reads what QA and review sent back and stores the skills it suggests for the Developer; how many were added. */
  async suggestSkills(ownerId: string): Promise<number> {
    try {
      return (await this.orchestrator.learning.look(ownerId)).length;
    } catch (error) {
      if (error instanceof SkillLearningError) throw new ValidationError(error.message, "learning");
      throw error;
    }
  }

  /** One lead of a stored friction review of the owner, and the active Kairen platform project it is explored in; the lead is left as it is. */
  private async frictionLead(ownerId: string, reviewId: string, index: number): Promise<{ project: Project; lead: FrictionLead }> {
    const review = (await this.store.listFrictionReviews(ownerId)).find((candidate) => candidate.id === reviewId);
    const lead = review?.status === "done" ? review.leads[index] : undefined;
    if (!lead) throw new NotFoundError("Friction lead not found");
    const project = (await this.store.listProjects(ownerId)).find((candidate) => candidate.slug === KAIREN_PLATFORM_PROJECT_SLUG);
    if (!project) throw new ValidationError(`Create the Kairen project (slug “${KAIREN_PLATFORM_PROJECT_SLUG}”) first: friction leads are explored there`, "request");
    if (project.status !== "active") throw new ValidationError(`${project.name} is ${project.status}; reactivate it in settings first`, "request");
    return { project, lead };
  }

  /** Opens an exploration in the Kairen platform project seeded with the lead; no mission is created and the lead stays as it is. */
  async exploreFrictionLead(ownerId: string, reviewId: string, index: number): Promise<{ project: Project; exploration: Exploration }> {
    const { project, lead } = await this.frictionLead(ownerId, reviewId, index);
    return { project, exploration: await this.exploring("request", () => this.orchestrator.explorations.start(project, frictionLeadQuestion(lead), ownerId)) };
  }

  /** Keeps the lead as an idea (its title and the friction with its improvement), backed by an exploration in the Kairen platform project. */
  async keepFrictionLeadAsIdea(ownerId: string, reviewId: string, index: number): Promise<{ project: Project; idea: Idea }> {
    const { project, lead } = await this.frictionLead(ownerId, reviewId, index);
    const { idea } = await this.exploring("request", () => this.orchestrator.explorations.keepIdea(project, { ...frictionLeadIdea(lead), question: frictionLeadQuestion(lead) }, ownerId));
    return { project, idea };
  }

  /** One action of a stored coach run of the project, left as it is. */
  private async coachAction(project: Project, runId: string, rank: number): Promise<CoachAction> {
    const run = (await this.store.listCoachRuns(project.id)).find((candidate) => candidate.id === runId);
    const action = run?.actions.find((candidate) => candidate.rank === rank);
    if (!action) throw new NotFoundError("Coach action not found");
    return action;
  }

  /** Opens an exploration whose first message is the coach's recommendation; `answerExploration` writes the reply. */
  async exploreCoachAction(ownerId: string, slug: string, runId: string, rank: number): Promise<{ project: Project; exploration: Exploration }> {
    const project = await this.project(ownerId, slug);
    const action = await this.coachAction(project, runId, rank);
    return { project, exploration: await this.exploring("coach", () => this.orchestrator.explorations.start(project, coachActionQuestion(action), ownerId)) };
  }

  /**
   * Opens an exploration on a mission blocked on an open decision of a diagnosable kind: a short first question, and the blocker
   * dossier (with its pull request's description, files, diff and failed checks) stored in `Exploration.diagnosis`.
   * Rechecks that the decision is still open; creates no mission, answers nothing and leaves the mission as it is.
   */
  async diagnoseBlocker(ownerId: string, slug: string, decisionId: string): Promise<{ project: Project; exploration: Exploration }> {
    const { decision, project } = await this.ownedDecision(ownerId, decisionId);
    if (project.slug !== slug || !decision.missionId) throw new NotFoundError("Decision not found");
    if (decision.status !== "open") throw new ValidationError("Decision already resolved", "diagnose");
    if (!DIAGNOSABLE_DECISION_KINDS.includes(decision.kind)) throw new ValidationError("This decision cannot be diagnosed", "diagnose");
    const mission = await this.store.getMission(decision.missionId);
    if (!mission) throw new NotFoundError("Mission not found");
    if (!canDiagnose(mission, decision)) throw new ValidationError("The mission is no longer blocked on this decision", "diagnose");
    const diagnosis = await this.orchestrator.blockerDiagnosis(project, mission, decision);
    const exploration = await this.exploring("diagnose", () => this.orchestrator.explorations.start(project, blockerDossierQuestion(mission, decision), ownerId, [], diagnosis));
    return { project, exploration };
  }

  /** Keeps the coach's action as an idea with its title and rationale, backed by an exploration opened with the recommendation. */
  async keepCoachActionAsIdea(ownerId: string, slug: string, runId: string, rank: number): Promise<{ project: Project; idea: Idea }> {
    const project = await this.project(ownerId, slug);
    const action = await this.coachAction(project, runId, rank);
    const { idea } = await this.exploring("coach", () => this.orchestrator.explorations.keepIdea(project, { ...coachActionIdea(action), question: coachActionQuestion(action) }, ownerId));
    return { project, idea };
  }

  /** The project's Backlog page: its items, and the latest grooming job (none before the first analysis). */
  async backlog(ownerId: string, slug: string): Promise<BacklogView> {
    const project = await this.project(ownerId, slug);
    const [items, jobs, auditors] = await Promise.all([
      this.store.listBacklogItems(project.id),
      this.store.listBacklogJobs(project.id),
      Promise.all(AUDIT_ROLES.map((role) => this.auditor(project, role))),
    ]);
    return { project, items, job: jobs[jobs.length - 1], analysis: backlogAnalysisState(jobs), auditors };
  }

  private async auditor(project: Project, role: AuditRole): Promise<AuditorView> {
    const resolution = this.agents.resolve(project, role);
    return {
      role,
      latest: await this.orchestrator.audits.latest(project, role),
      seat: resolution.ok ? { available: true, agent: resolution.agent.label } : { available: false, reason: resolution.reason },
    };
  }

  /** Runs the CISO's or the DPO's audit now and adds its findings to the backlog; a refusal or a rejected output is a validation error on `audit`. */
  async runAudit(ownerId: string, slug: string, role: string): Promise<{ project: Project; run: AuditRun }> {
    const project = await this.project(ownerId, slug);
    const auditor = AUDIT_ROLES.find((candidate) => candidate === role);
    if (!auditor) throw new ValidationError(`Unknown auditor: ${role}`, "audit");
    try {
      return { project, run: await this.command("runAudit", { project, scope: `audit:${project.id}:${auditor}`, role: auditor, args: [ownerId, slug, auditor] }, () => this.orchestrator.audits.run(project, auditor)) };
    } catch (error) {
      if (error instanceof AuditError) throw new ValidationError(error.message, "audit");
      throw error;
    }
  }

  /**
   * Starts the analysis; a pending job is returned as it is and no second one
   * is created. `immediate` (the Overview's Refresh) makes the new job due now
   * instead of after BACKLOG_JOB_GRACE_MS.
   */
  async startBacklogAnalysis(ownerId: string, slug: string, options: BacklogJobStart = {}): Promise<{ project: Project; job: BacklogJob; created: boolean }> {
    const project = await this.project(ownerId, slug);
    return { project, ...(await this.orchestrator.startBacklogJob(project.id, options)) };
  }

  /** An active item of the project; anything else is refused. */
  private async activeBacklogItem(project: Project, itemId: string): Promise<BacklogItem> {
    const item = await this.store.getBacklogItem(itemId);
    if (!item || item.projectId !== project.id) throw new NotFoundError("Backlog item not found");
    if (item.status !== "active") throw new ValidationError(`This item is already ${item.status}`, "backlog");
    return item;
  }

  /**
   * Sets an active item's priority (P0 to P3), or clears it with "". An audit
   * finding always keeps one: it can be changed, not cleared.
   */
  async setBacklogItemPriority(ownerId: string, slug: string, itemId: string, priority: string): Promise<{ project: Project; item: BacklogItem }> {
    const project = await this.project(ownerId, slug);
    const item = await this.activeBacklogItem(project, itemId);
    const value = priority.trim();
    if (value && !(BACKLOG_PRIORITIES as readonly string[]).includes(value)) throw new ValidationError(`The priority must be one of ${BACKLOG_PRIORITIES.join(", ")}`, "priority");
    if (!value && item.audit) throw new ValidationError("An audit finding keeps a priority: pick P0 to P3", "priority");
    const { priority: _previous, ...rest } = item;
    const saved: BacklogItem = { ...rest, ...(value ? { priority: value as BacklogItem["priority"] } : {}), updatedAt: this.now() };
    await this.store.saveBacklogItem(saved);
    return { project, item: saved };
  }

  /** Opens an exploration seeded with the item and marks the item explored, with a link to it; `answerExploration` writes the reply. */
  async exploreBacklogItem(ownerId: string, slug: string, itemId: string): Promise<{ project: Project; exploration: Exploration }> {
    const project = await this.project(ownerId, slug);
    const item = await this.activeBacklogItem(project, itemId);
    const exploration = await this.exploring("backlog", () => this.orchestrator.explorations.start(project, backlogItemQuestion(item), ownerId));
    await this.store.saveBacklogItem({ ...item, status: "explored", exploration: { id: exploration.id, number: exploration.number }, updatedAt: this.now() });
    return { project, exploration };
  }

  /** Creates a mission from the item with `submitRequest`, and marks the item launched, with a link to it. */
  async launchBacklogItem(ownerId: string, slug: string, itemId: string): Promise<{ project: Project; mission: Mission }> {
    const project = await this.project(ownerId, slug);
    const item = await this.activeBacklogItem(project, itemId);
    const { result } = await this.submitRequest(ownerId, slug, backlogItemRequest(item));
    if (result.kind !== "mission") throw new ValidationError("The item could not be turned into a mission", "backlog");
    await this.store.saveBacklogItem({ ...item, status: "launched", mission: { id: result.mission.id, number: result.mission.number }, updatedAt: this.now() });
    return { project, mission: result.mission };
  }
}

import { createHash } from "node:crypto";
import { errorMessage } from "@/lib/error-message";
import { autoApplyDocUpdatesEnabled } from "@/lib/feature-flags";
import { INVALID_ANSWER_MAX_ATTEMPTS, isInvalidAnswerError } from "../agent-retry";
import type { AgentProvider, BacklogGroomInput, DeliveredMission } from "../agents/contracts";
import type { ResolvedAgent } from "../agents/runtime";
import { applyBacklogEstimates, BACKLOG_JOB_MAX_ATTEMPTS, type BacklogJobStart, backlogRetryDelayMs, newBacklogJob, reconcileBacklog, validateGroomOutput } from "../backlog";
import { applyDeliverableProposal, deriveDeliverables, dropIneligibleReleaseFlagProposals, isOfferedToReleaseManager, parseDeliverableProposal, type ProposedDeliverable, sameDeliverables } from "../deliverables";
import { applyDocumentationUpdate } from "../documentation-update";
import type { AgentRole, AgentRun, BacklogJob, Deliverable, DocumentationUpdateProposal, Mission, MissionType, Project, Release } from "../domain/types";
import { isFeatureEnabled } from "../feature-flags";
import { GitHubError, refinementLayout } from "../github/port";
import { PlanPendingError } from "../plan-tasks";
import { ANALYSIS_GRACE_MS, ANALYSIS_MAX_ATTEMPTS, analysisRetryDelayMs } from "../recommendations";
import { estimateCostBySize } from "../usage";
import { AgentRuns } from "./agent-runs";

/** Mission types whose delivery can change what the brief and knowledge should say; bugs and chores do not. */
export const DOCUMENTED_MISSION_TYPES: readonly MissionType[] = ["feature", "improvement", "design"];

/** The release's missions the Product Owner reviews the documentation against. */
export function documentedMissions(release: Pick<Release, "missionIds">, missions: readonly Mission[]): Mission[] {
  return missions.filter((mission) => release.missionIds.includes(mission.id) && DOCUMENTED_MISSION_TYPES.includes(mission.type)).sort((a, b) => a.number - b.number);
}

/** The one knowledge_update decision a release may have: its id is derived from the release. */
export function knowledgeUpdateDecisionId(releaseId: string): string {
  return `${releaseId}:knowledge_update`;
}

function deliveredMission(mission: Mission): DeliveredMission {
  const pullRequest = mission.pullRequest;
  return {
    number: mission.number,
    title: mission.title,
    type: mission.type,
    ...(mission.spec ? { spec: mission.spec } : {}),
    ...(pullRequest ? { pullRequest: { number: pullRequest.number, title: pullRequest.title, url: pullRequest.url, files: pullRequest.files } } : {}),
  };
}

/** Records on the deliverables the Release Manager was offered which input they answer (`Deliverable.regroupedFor`); without a fingerprint, the list unchanged. */
function stampRegrouping(deliverables: Deliverable[], fingerprint: string | undefined, now: string): Deliverable[] {
  if (!fingerprint) return deliverables;
  return deliverables.map((deliverable) => (isOfferedToReleaseManager(deliverable) && deliverable.regroupedFor !== fingerprint ? { ...deliverable, regroupedFor: fingerprint, regroupedAt: now } : deliverable));
}

/** The missions the Release Manager may regroup: those of the derived deliverables the owner has not pinned nor given a release flag. */
/** The Release Manager is offered the same missions at most once in this window, even when their titles changed meanwhile. */
const REGROUP_COOLDOWN_MS = 30 * 60_000;

function offeredNumbers(derived: readonly Deliverable[]): Set<number> {
  return new Set(derived.filter(isOfferedToReleaseManager).flatMap((deliverable) => deliverable.missionNumbers));
}

/** The jobs that follow a release or a merge: recommendations, deliverables, documentation and backlog. */
export abstract class BackgroundJobs extends AgentRuns {
  /**
   * A mission just merged: its analysis job is stored first, so that it
   * outlives this process, then runs in the background, so the merge and the
   * steps after it never wait for it. Whatever keeps it from finishing —
   * a failure, or the process ending first — leaves the job pending for
   * `reconcileRecommendations` to retry.
   */
  /**
   * Brings the default branch into a split mission's feature branch. A conflict (or any refusal)
   * is a warning on the mission, never a block: the developer resolves it in their pull request.
   */
  protected async refreshFeatureBranch(project: Project, mission: Mission, featureBranch: string): Promise<void> {
    const github = this.github(project);
    if (!github) return;
    const defaultBranch = project.repository?.defaultBranch ?? "main";
    try {
      await github.mergeBranch(featureBranch, defaultBranch);
    } catch (error) {
      const conflict = error instanceof GitHubError && error.status === 409;
      await this.record(project, mission, "kairen", `${conflict ? "Merge conflict: " : "Could not merge "}${defaultBranch} into ${featureBranch}${conflict ? "" : `: ${errorMessage(error)}`}`, "warning");
    }
  }

  /** A mission is merged on the default branch: the feature branches of the split parts that depend on it take it in. */
  protected async refreshDependentFeatureBranches(project: Project, merged: Mission): Promise<void> {
    if (merged.baseBranch) return;
    for (const other of await this.store.listMissions(project.id)) {
      if (!other.baseBranch || !other.splitFrom || !other.dependsOn.includes(merged.id)) continue;
      if (other.status === "merged" || other.status === "cancelled" || other.status === "released") continue;
      await this.refreshFeatureBranch(project, other, other.baseBranch);
    }
  }

  protected async missionCompleted(mission: Pick<Mission, "id" | "projectId" | "number" | "title" | "pullRequest">): Promise<void> {
    const now = this.clock().getTime();
    try {
      await this.store.saveRecommendationJob({
        missionId: mission.id,
        projectId: mission.projectId,
        status: "pending",
        attempts: 0,
        dueAt: new Date(now + ANALYSIS_GRACE_MS).toISOString(),
        updatedAt: new Date(now).toISOString(),
      });
    } catch (error) {
      // Reconciliation finds merged missions without a job as well.
      this.log("warn", "recommendations_enqueue_failed", { projectId: mission.projectId, missionId: mission.id, message: errorMessage(error) });
    }
    this.background(() => this.runAnalysisJob(mission));
    this.background(async () => {
      const project = await this.store.getProject(mission.projectId);
      if (project) await this.learning.afterMerge(project.ownerId);
    });
    if (mission.pullRequest) {
      const project = await this.store.getProject(mission.projectId);
      if (project) await this.postToVeqiThread(project, { kind: "milestone_merged", mission, pullRequest: mission.pullRequest });
    }
  }

  /**
   * Runs the analysis still owed to the project's merged missions: the jobs
   * pending and due (interrupted, never started, or waiting to be retried),
   * and merged missions with no job at all — at most `limit` per call.
   */
  async reconcileRecommendations(projectId: string, limit = 5): Promise<void> {
    const jobs = new Map((await this.store.listRecommendationJobs(projectId)).map((job) => [job.missionId, job]));
    const now = this.now();
    const owed = (await this.store.listMissions(projectId)).filter((mission) => {
      if (!mission.history.some((change) => change.to === "merged")) return false;
      const job = jobs.get(mission.id);
      return !job || (job.status === "pending" && job.dueAt <= now);
    });
    for (const mission of owed.slice(0, limit)) await this.runAnalysisJob(mission);
  }

  /**
   * Runs the analysis jobs due across every project, the longest overdue
   * first, at most `limit`: what the scheduled processor calls
   * (`/api/cron/recommendations`), so that a job whose background run was lost
   * is revisited even when nothing advances its project again. Returns how
   * many jobs it attempted.
   */
  async processDueRecommendationJobs(limit = 20): Promise<number> {
    const due = await this.store.listDueRecommendationJobs(this.now(), limit);
    for (const job of due) await this.runAnalysisJob({ id: job.missionId, projectId: job.projectId });
    return due.length;
  }

  /** One attempt at the mission's analysis job, recorded on the job: done, or pending again later, or failed once out of attempts. */
  private async runAnalysisJob(mission: Pick<Mission, "id" | "projectId">): Promise<void> {
    if (this.analyzing.has(mission.id)) return;
    this.analyzing.add(mission.id);
    try {
      const job = await this.store.getRecommendationJob(mission.id);
      if (job && job.status !== "pending") return;
      const attempts = (job?.attempts ?? 0) + 1;
      const base = { missionId: mission.id, projectId: mission.projectId, attempts };
      try {
        await this.recommend(mission.id);
        await this.store.saveRecommendationJob({ ...base, status: "done", dueAt: this.now(), updatedAt: this.now() });
      } catch (error) {
        const message = errorMessage(error);
        this.log("warn", "recommendations_failed", { projectId: mission.projectId, missionId: mission.id, attempts, message });
        const failed = attempts >= ANALYSIS_MAX_ATTEMPTS;
        const dueAt = new Date(this.clock().getTime() + analysisRetryDelayMs(attempts)).toISOString();
        await this.store.saveRecommendationJob({ ...base, status: failed ? "failed" : "pending", dueAt, lastError: message, updatedAt: this.now() });
      }
    } catch (error) {
      // The job could not be read or saved: it stays as stored, and reconciliation comes back to it.
      this.log("warn", "recommendations_job_failed", { projectId: mission.projectId, missionId: mission.id, message: errorMessage(error) });
    } finally {
      this.analyzing.delete(mission.id);
    }
  }

  /**
   * A release is about to be approved: when it delivers a feature,
   * improvement or design mission, its documentation review job is stored
   * before anything is released, so that the approval only goes ahead once
   * the review is durably owed. A store failure fails the approval, which
   * changed nothing yet and can be tried again. A release of bugs and chores
   * changes nothing the brief or knowledge say, and has no job. Returns
   * whether a job is owed.
   *
   * The job waits out a grace delay before reconciliation may run it, and a
   * run that finds the release still unapproved (the approval failed after
   * this) sets it aside; a later approval stores it afresh.
   */
  protected async enqueueDocumentationJob(release: Pick<Release, "id" | "projectId" | "missionIds">, missions: readonly Mission[]): Promise<boolean> {
    if (documentedMissions(release, missions).length === 0) return false;
    const existing = await this.store.getDocumentationJob(release.id);
    if (existing?.status === "done") return true;
    const now = this.clock().getTime();
    await this.store.saveDocumentationJob({
      releaseId: release.id,
      projectId: release.projectId,
      status: "pending",
      attempts: 0,
      dueAt: new Date(now + ANALYSIS_GRACE_MS).toISOString(),
      updatedAt: new Date(now).toISOString(),
    });
    return true;
  }

  /** Runs the project's documentation reviews pending and due (interrupted, never started, or waiting to be retried), at most `limit` per call. */
  /** Derives the project's deliverables from its missions' links and stores them, keeping the owner's pins (`deliverables.ts`). */
  async refreshDeliverables(projectId: string): Promise<void> {
    const [missions, explorations, existing] = await Promise.all([
      this.store.listMissions(projectId),
      this.store.listExplorations(projectId),
      this.store.listDeliverables(projectId),
    ]);
    const now = this.now();
    const explorationTitles = new Map(explorations.map((exploration) => [exploration.id, exploration.title]));
    const derive = (stored: Deliverable[]) => deriveDeliverables({ projectId, missions, explorationTitles, existing: stored, now });
    if (!isFeatureEnabled("patch-release-cadence")) {
      const derived = dropIneligibleReleaseFlagProposals(await this.regroupDeliverables(projectId, missions, derive(existing), existing, now), missions);
      if (JSON.stringify(derived) !== JSON.stringify(existing)) await this.store.replaceDeliverables(projectId, derived);
      return;
    }
    // The Release Manager's call takes seconds, and the owner may accept or
    // dismiss a release flag (or rename, or move a mission) meanwhile: the
    // proposal is applied to the deliverables as stored right before writing,
    // so it never overwrites what the owner did, and a deliverable it leaves
    // unchanged keeps its revision (`updatedAt`) for the Releases page.
    const regrouping = await this.proposeRegrouping(projectId, missions, derive(existing), existing, now);
    const proposal = regrouping?.deliverables;
    let stored = existing;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const derived = derive(stored);
      const allowed = offeredNumbers(derived);
      const groups = proposal?.flatMap((group) => {
        const missionNumbers = group.missionNumbers.filter((number) => allowed.has(number));
        return missionNumbers.length > 0 ? [{ ...group, missionNumbers }] : [];
      });
      const next = stampRegrouping(dropIneligibleReleaseFlagProposals(groups?.length ? applyDeliverableProposal({ projectId, derived, proposal: groups, existing: stored, now, keepUnchanged: true }) : derived, missions), regrouping?.fingerprint, now);
      const latest = await this.store.listDeliverables(projectId);
      if (!sameDeliverables(latest, stored)) {
        stored = latest;
        continue;
      }
      if (!sameDeliverables(next, stored)) await this.store.replaceDeliverables(projectId, next);
      return;
    }
    this.log("warn", "deliverables_refresh_contended", { projectId });
  }

  /**
   * Asks a language-model Release Manager for a regrouping of the derived
   * deliverables. On Kairen's rules (or any seat without the method) no model is
   * called; a failed or rejected proposal keeps the derived grouping.
   */
  private async regroupDeliverables(projectId: string, missions: Mission[], derived: Deliverable[], existing: Deliverable[], now: string): Promise<Deliverable[]> {
    const regrouping = await this.proposeRegrouping(projectId, missions, derived, existing, now);
    const proposal = regrouping?.deliverables;
    return stampRegrouping(proposal ? applyDeliverableProposal({ projectId, derived, proposal, existing, now, keepUnchanged: regrouping?.reused }) : derived, regrouping?.fingerprint, now);
  }

  /**
   * The Release Manager's regrouping of the derived deliverables
   * (`regroupDeliverables`), with the fingerprint of the input it answers, or
   * undefined when none is asked for or the call failed. A rejected proposal
   * comes back without deliverables. When the stored deliverables already came
   * from the same input (`regroupedFor`), the model is not called again: every
   * pass of a project re-derives the deliverables, and asking on each one cost
   * about fifteen calls per mission.
   */
  private async proposeRegrouping(projectId: string, missions: Mission[], derived: Deliverable[], existing: readonly Deliverable[], now: string): Promise<{ fingerprint: string; deliverables?: ProposedDeliverable[]; reused?: boolean } | undefined> {
    const project = await this.store.getProject(projectId);
    if (!project) return undefined;
    const resolution = this.agents.resolve(project, "release_manager");
    if (!resolution.ok || resolution.agent.provider === "kairen" || !resolution.provider.proposeDeliverables) return undefined;
    // Only what the owner has not pinned or flagged is offered, and never a released mission.
    const offered = derived.filter(isOfferedToReleaseManager);
    const byNumber = new Map(missions.map((mission) => [mission.number, mission]));
    const allowed = offeredNumbers(derived);
    if (allowed.size < 2) return undefined;
    const request = {
      deliverables: offered.map((deliverable) => ({
        name: deliverable.name,
        summary: deliverable.summary,
        missions: deliverable.missionNumbers.map((number) => ({ number, type: byNumber.get(number)?.type ?? "chore", title: byNumber.get(number)?.title ?? "", summary: byNumber.get(number)?.spec?.summary ?? byNumber.get(number)?.request ?? "" })),
      })),
    };
    // The fingerprint covers the missions offered, never the deliverables' names
    // and summaries: those are the previous answer, reworded on every call, so
    // a fingerprint over them never matched twice and the Release Manager was
    // asked again on each pass of the project (3,358 calls in 30 days, up to
    // 149 an hour on one project, in October 2026).
    const numbers = [...allowed].sort((a, b) => a - b);
    const offeredMissions = numbers.map((number) => [number, byNumber.get(number)?.type ?? "chore", byNumber.get(number)?.title ?? ""]);
    const fingerprint = createHash("sha256").update(`${resolution.model ?? ""}|${JSON.stringify(offeredMissions)}`).digest("hex").slice(0, 24);
    const answered = existing.filter(isOfferedToReleaseManager);
    // And whatever changed, the same missions are offered at most once per cooldown.
    const answeredNumbers = [...new Set(answered.flatMap((deliverable) => deliverable.missionNumbers))].sort((a, b) => a - b);
    const sameMissions = answeredNumbers.length === numbers.length && answeredNumbers.every((number, index) => number === numbers[index]);
    const answeredRecently = answered.every((deliverable) => deliverable.regroupedAt !== undefined && Date.parse(now) - Date.parse(deliverable.regroupedAt) < REGROUP_COOLDOWN_MS);
    if (answered.length > 0 && (answered.every((deliverable) => deliverable.regroupedFor === fingerprint) || (sameMissions && answeredRecently))) {
      return {
        fingerprint,
        reused: true,
        deliverables: answered.map((deliverable) => ({ name: deliverable.name, summary: deliverable.summary, missionNumbers: deliverable.missionNumbers, ...(deliverable.proposedReleaseFlag ? { proposedReleaseFlag: deliverable.proposedReleaseFlag } : {}) })),
      };
    }
    try {
      const step = await this.projectStep(project, `deliverables:${projectId}:${fingerprint}`, "release_manager");
      const output = await step.run(() => resolution.provider.proposeDeliverables!({ project, assignment: resolution.assignment, model: resolution.model, github: this.github(project) }, request));
      // A proposed release flag is only kept for a qualifying deliverable, and only stored as pending: the owner accepts it.
      const parsed = parseDeliverableProposal(output, allowed, new Map(missions.map((mission) => [mission.number, mission.type])));
      if (!parsed.ok) {
        this.log("warn", "deliverable_proposal_rejected", { projectId, reason: parsed.reason });
        return { fingerprint };
      }
      return { fingerprint, deliverables: parsed.deliverables };
    } catch (error) {
      if (error instanceof PlanPendingError) return undefined;
      this.log("warn", "deliverable_proposal_failed", { projectId, message: errorMessage(error) });
      return undefined;
    }
  }

  async reconcileDocumentation(projectId: string, limit = 2): Promise<void> {
    const now = this.now();
    const owed = (await this.store.listDocumentationJobs(projectId)).filter((job) => job.status === "pending" && job.dueAt <= now);
    for (const job of owed.slice(0, limit)) await this.runDocumentationJob({ id: job.releaseId, projectId: job.projectId });
  }

  /**
   * Runs the documentation reviews due across every project, the longest
   * overdue first, at most `limit`: what the scheduled advance calls, so that
   * a job whose background run was lost is revisited even when nothing
   * advances its project again. Returns how many jobs it attempted.
   */
  async processDueDocumentationJobs(limit = 5): Promise<number> {
    const due = await this.store.listDueDocumentationJobs(this.now(), limit);
    for (const job of due) await this.runDocumentationJob({ id: job.releaseId, projectId: job.projectId });
    return due.length;
  }

  /** One attempt at the release's documentation review, recorded on its job: done, or pending again later, or failed once out of attempts. */
  protected async runDocumentationJob(release: Pick<Release, "id" | "projectId">): Promise<void> {
    if (this.documenting.has(release.id)) return;
    this.documenting.add(release.id);
    try {
      const job = await this.store.getDocumentationJob(release.id);
      if (job && job.status !== "pending") return;
      const stored = await this.store.getRelease(release.id);
      if (stored && stored.status !== "released") {
        // Its approval failed after storing the job: nothing is owed until an approval succeeds and stores it again.
        const now = this.now();
        await this.store.saveDocumentationJob({ releaseId: release.id, projectId: release.projectId, attempts: job?.attempts ?? 0, status: "failed", dueAt: now, lastError: "The release was not approved", updatedAt: now });
        return;
      }
      const attempts = (job?.attempts ?? 0) + 1;
      const base = { releaseId: release.id, projectId: release.projectId, attempts };
      try {
        const project = await this.store.getProject(release.projectId);
        const step = await this.plan.step({ scope: `documentation:${release.id}`, ownerId: project?.ownerId ?? "", projectId: release.projectId, role: "product_owner", resume: { operation: "documentation", args: [release.id, release.projectId] } });
        const decisionId = await step.run(() => this.reviewReleaseDocumentation(release.id));
        await this.store.saveDocumentationJob({ ...base, status: "done", dueAt: this.now(), ...(decisionId ? { decisionId } : {}), updatedAt: this.now() });
      } catch (error) {
        // Still owed, and not a failed attempt: the review goes on once the plan's answer is there.
        if (error instanceof PlanPendingError) return;
        const message = errorMessage(error);
        this.log("warn", "documentation_review_failed", { projectId: release.projectId, releaseId: release.id, attempts, message });
        const failed = attempts >= (isInvalidAnswerError(error) ? INVALID_ANSWER_MAX_ATTEMPTS : ANALYSIS_MAX_ATTEMPTS);
        const dueAt = new Date(this.clock().getTime() + analysisRetryDelayMs(attempts)).toISOString();
        await this.store.saveDocumentationJob({ ...base, status: failed ? "failed" : "pending", dueAt, lastError: message, updatedAt: this.now() });
      }
    } catch (error) {
      // The job could not be read or saved: it stays as stored, and reconciliation comes back to it.
      this.log("warn", "documentation_job_failed", { projectId: release.projectId, releaseId: release.id, message: errorMessage(error) });
    } finally {
      this.documenting.delete(release.id);
    }
  }

  /**
   * Starts a grooming of the project's backlog and runs it in the background.
   * A project with a pending job gets that job back, and nothing new starts:
   * the store decides, so that two requests (or two processes) never groom
   * the same backlog at once. `immediate` makes the new job due now, so the
   * due-jobs processor also picks it up at once if the background run is lost.
   */
  async startBacklogJob(projectId: string, options: BacklogJobStart = {}): Promise<{ job: BacklogJob; created: boolean }> {
    const started = await this.store.startBacklogJob(newBacklogJob(projectId, this.newId(), this.clock(), options));
    if (started.created) this.background(() => this.runBacklogJob(started.job.id));
    return started;
  }

  /** Runs the backlog jobs pending and due across every project, at most `limit`: what the scheduled advance calls. Returns how many it attempted. */
  async processDueBacklogJobs(limit = 5): Promise<number> {
    const due = await this.store.listDueBacklogJobs(this.now(), limit);
    for (const job of due) await this.runBacklogJob(job.id);
    return due.length;
  }

  /**
   * One attempt at a backlog job, recorded on it: done, or pending again
   * later, or failed once out of attempts. A Product Owner seat that is
   * unavailable or cannot groom ends the job failed at once, with the reason,
   * and the backlog stays as it was.
   */
  protected async runBacklogJob(jobId: string): Promise<void> {
    if (this.grooming.has(jobId)) return;
    this.grooming.add(jobId);
    let projectId: string | undefined;
    try {
      const job = await this.store.getBacklogJob(jobId);
      if (!job || job.status !== "pending") return;
      projectId = job.projectId;
      const attempts = job.attempts + 1;
      const base = { ...job, attempts };
      const fail = async (message: string) => this.store.saveBacklogJob({ ...base, status: "failed", dueAt: this.now(), lastError: message, updatedAt: this.now() });
      const project = await this.store.getProject(job.projectId);
      if (!project) return void (await fail("The project no longer exists"));
      const productOwner = this.agents.resolve(project, "product_owner");
      if (!productOwner.ok) return void (await fail(`Backlog grooming needs the Product Owner: ${productOwner.reason}`));
      const provider = productOwner.provider;
      if (typeof provider.groomBacklog !== "function") return void (await fail(`The Product Owner (${productOwner.agent.id}) cannot groom a backlog: its provider has no groomBacklog`));
      try {
        const step = (scope: string, role: AgentRole) => this.plan.step({ scope, ownerId: project.ownerId, projectId: project.id, role, resume: { operation: "backlog", args: [jobId] } });
        // The items are written between the two: once the coach has been asked, the grooming is done.
        const valuing = await step(`backlog:${jobId}:value`, "business_coach");
        if (valuing.state === "new") await (await step(`backlog:${jobId}`, "product_owner")).run(() => this.groomBacklog(project, productOwner, provider.groomBacklog!.bind(provider)));
        const valueMessage = await valuing.run(() => this.estimateBacklog(project));
        await this.store.saveBacklogJob({ ...base, status: "done", dueAt: this.now(), ...(valueMessage ? { valueMessage } : {}), updatedAt: this.now() });
      } catch (error) {
        if (error instanceof PlanPendingError) return;
        const message = errorMessage(error);
        this.log("warn", "backlog_grooming_failed", { projectId: job.projectId, jobId, attempts, message });
        const failed = attempts >= (isInvalidAnswerError(error) ? INVALID_ANSWER_MAX_ATTEMPTS : BACKLOG_JOB_MAX_ATTEMPTS);
        const dueAt = new Date(this.clock().getTime() + backlogRetryDelayMs(attempts)).toISOString();
        await this.store.saveBacklogJob({ ...base, status: failed ? "failed" : "pending", dueAt, lastError: message, updatedAt: this.now() });
      }
    } catch (error) {
      // The job could not be read or saved: it stays as stored, and the processor comes back to it.
      this.log("warn", "backlog_job_failed", { projectId, jobId, message: errorMessage(error) });
    } finally {
      this.grooming.delete(jobId);
    }
  }

  /**
   * One grooming call, recorded as a Product Owner run with what it spent.
   * Kairen validates the whole output before it writes anything: a rejected
   * output leaves the backlog as it was and fails the run.
   */
  private async groomBacklog(
    project: Project,
    productOwner: ResolvedAgent,
    groom: NonNullable<AgentProvider["groomBacklog"]>,
  ): Promise<void> {
    const run: AgentRun = {
      id: this.newId(),
      projectId: project.id,
      role: "product_owner",
      agentId: productOwner.agent.id,
      model: productOwner.model,
      status: "running",
      activity: "Grooming the backlog",
      startedAt: this.startedAt(),
    };
    await this.store.saveRun(run);
    const meter = this.usageMeter();
    try {
      const items = await this.store.listBacklogItems(project.id);
      const github = this.github(project);
      const input: BacklogGroomInput = {
        brief: project.brief,
        knowledge: project.knowledge,
        items,
        missions: (await this.store.listMissions(project.id))
          .filter((mission) => mission.status !== "cancelled")
          .map((mission) => ({ id: mission.id, number: mission.number, title: mission.title, status: mission.status, summary: mission.spec?.summary, impactedAreas: mission.spec?.impactedAreas ?? [] })),
        repositoryPaths: [],
      };
      if (github && project.repository) {
        try {
          const tree = await github.listPaths(project.repository.defaultBranch);
          const layout = refinementLayout(tree.files);
          input.repositoryPaths = layout.paths.length ? layout.paths : tree.paths;
        } catch (error) {
          this.log("warn", "backlog_context_partial", { projectId: project.id, message: errorMessage(error) });
        }
      }
      const raw = await groom({ project, assignment: productOwner.assignment, model: productOwner.model, github, onUsage: meter.onUsage }, input);
      // The call can be long: validate and reconcile against the backlog as it is now, not as the agent saw it.
      const current = await this.store.listBacklogItems(project.id);
      const output = validateGroomOutput(raw, current);
      const at = this.now();
      const saved = reconcileBacklog(current, output, project.id, () => this.newId(), at);
      const known = new Map(current.map((item) => [item.id, item]));
      const expected = saved.filter((item) => known.has(item.id)).map((item) => ({ id: item.id, updatedAt: known.get(item.id)!.updatedAt }));
      // Atomic: written only if every changed item is still as read and no active title is taken meanwhile.
      if (!(await this.store.applyBacklogReconciliation(project.id, expected, saved))) {
        this.log("warn", "backlog_item_changed", { projectId: project.id });
        throw new Error("The backlog changed while it was being groomed: nothing was written, the next attempt grooms it again");
      }
      await this.store.saveRun({ ...run, status: "succeeded", summary: output.summary, usage: meter.usage(), finishedAt: this.now() });
    } catch (error) {
      await this.store.saveRun({ ...run, status: "failed", error: errorMessage(error), usage: meter.usage(), finishedAt: this.now() });
      throw error;
    }
  }

  /**
   * After grooming: the active items' cost from the project's history, then
   * their value from the Business Coach, and ROI. Never fails the job: it
   * returns the message to record when the items were stored without a value.
   */
  private async estimateBacklog(project: Project): Promise<string | undefined> {
    try {
      const [missions, runs] = await Promise.all([this.store.listMissions(project.id), this.store.listRunUsage(project.id)]);
      const costs = estimateCostBySize(missions, runs);
      const groomed = await this.store.listBacklogItems(project.id);
      // The coach is shown each active item with its estimated cost.
      const priced = new Map(applyBacklogEstimates(groomed, costs, undefined, this.now()).map((item) => [item.id, item]));
      const items = groomed.filter((item) => item.status === "active").map((item) => priced.get(item.id) ?? item);
      const assessment = await this.coach.assessBacklog(project, items);
      const current = await this.store.listBacklogItems(project.id);
      const saved = applyBacklogEstimates(current, costs, assessment.values, this.now());
      const known = new Map(current.map((item) => [item.id, item]));
      const expected = saved.map((item) => ({ id: item.id, updatedAt: known.get(item.id)!.updatedAt }));
      if (saved.length > 0 && !(await this.store.applyBacklogReconciliation(project.id, expected, saved))) {
        this.log("warn", "backlog_item_changed", { projectId: project.id });
        return "The backlog changed while its items were being valued: costs and values were not stored, the next grooming estimates them again";
      }
      return assessment.message;
    } catch (error) {
      this.log("warn", "backlog_estimate_failed", { projectId: project.id, message: errorMessage(error) });
      return `The items' cost and value could not be stored: ${errorMessage(error)}`;
    }
  }

  /**
   * The Product Owner reviews the brief and knowledge against the release's
   * feature, improvement and design missions, once for the whole release. A
   * proposed change becomes a knowledge_update decision, under an id derived
   * from the release so that a retried or concurrent review never makes a
   * second one; the brief and knowledge themselves are left as they are. With
   * the "auto-apply-doc-updates" flag on, the change is written to the project
   * instead and no decision is made (`autoApplyDocumentationUpdate`).
   * Returns the decision's id, if there is one.
   */
  private async reviewReleaseDocumentation(releaseId: string): Promise<string | undefined> {
    const release = await this.store.getRelease(releaseId);
    const project = release && (await this.store.getProject(release.projectId));
    if (!release || !project) return undefined;
    const decisionId = knowledgeUpdateDecisionId(release.id);
    if (await this.store.getDecision(decisionId)) return decisionId;
    const missions = documentedMissions(release, await this.store.listMissions(project.id));
    if (missions.length === 0) return undefined;
    const productOwner = this.agents.resolve(project, "product_owner");
    if (!productOwner.ok) throw new Error(productOwner.reason);
    // An agent that cannot review documentation has nothing to propose.
    if (!productOwner.provider.reviewProjectDocumentation) return undefined;

    const run: AgentRun = {
      id: this.newId(),
      projectId: project.id,
      releaseId: release.id,
      role: "product_owner",
      agentId: productOwner.agent.id,
      model: productOwner.model,
      status: "running",
      activity: `Reviewing the brief and knowledge after v${release.version}`,
      startedAt: this.startedAt(),
    };
    await this.store.saveRun(run);
    const meter = this.usageMeter();
    let output;
    try {
      output = await productOwner.provider.reviewProjectDocumentation(
        { project, assignment: productOwner.assignment, model: productOwner.model, github: this.github(project), onUsage: meter.onUsage },
        { brief: project.brief, knowledge: project.knowledge, missions: missions.map(deliveredMission) },
      );
    } catch (error) {
      await this.store.saveRun({ ...run, status: "failed", error: errorMessage(error), usage: meter.usage(), finishedAt: this.now() });
      throw error;
    }
    await this.store.saveRun({ ...run, status: "succeeded", summary: output.summary, usage: meter.usage(), finishedAt: this.now() });

    const proposal: DocumentationUpdateProposal | undefined = output.changed
      ? {
          summary: output.summary,
          ...(output.brief !== undefined && output.brief !== project.brief ? { brief: { before: project.brief, after: output.brief } } : {}),
          ...(output.knowledge !== undefined && output.knowledge !== project.knowledge ? { knowledge: { before: project.knowledge, after: output.knowledge } } : {}),
          projectRevision: project.revision,
        }
      : undefined;
    if (!proposal?.brief && !proposal?.knowledge) return undefined;
    if (autoApplyDocUpdatesEnabled()) {
      await this.autoApplyDocumentationUpdate(project, release, proposal);
      return undefined;
    }
    const documents = [proposal.brief ? "brief" : "", proposal.knowledge ? "knowledge" : ""].filter(Boolean).join(" and ");
    const decision = this.newDecision(
      project,
      undefined,
      "knowledge_update",
      `Update the project ${documents} with what v${release.version} delivered?`,
      [
        { id: "apply", label: "Apply the update" },
        { id: "dismiss", label: `Keep the ${documents} as they are` },
      ],
      { id: decisionId, releaseId: release.id, context: output.summary, documentationUpdate: proposal },
    );
    await this.store.saveDecision(decision);
    await this.record(project, undefined, "product_owner", `Proposed an update of the ${documents} after v${release.version}: ${output.summary}`, "attention");
    return decisionId;
  }

  /**
   * The "auto-apply-doc-updates" flag (Mission #436): the Product Owner's
   * documentation update is written to the project as soon as it is proposed,
   * through the same revision-checked write an accepted knowledge_update
   * decision uses, and recorded in the project's activity. When the brief or
   * knowledge was edited meanwhile, or the write kept losing to other writes,
   * nothing is written and the activity says so.
   */
  private async autoApplyDocumentationUpdate(project: Project, release: Pick<Release, "id" | "version">, proposal: DocumentationUpdateProposal): Promise<void> {
    const outcome = await applyDocumentationUpdate(this.store, project.id, proposal, this.now());
    if (outcome.kind === "missing") return;
    if (outcome.kind === "applied") {
      const documents = outcome.documents.join(" and ");
      if (documents) await this.record(outcome.project, undefined, "product_owner", `Updated the ${documents} after v${release.version}: ${proposal.summary}`, "info");
      return;
    }
    const reason = outcome.kind === "edited" ? `the ${outcome.documents.join(" and ")} changed since the review started` : "the project kept changing while the update was written";
    this.log("warn", "documentation_update_not_applied", { projectId: project.id, releaseId: release.id, reason: outcome.kind });
    await this.record(project, undefined, "product_owner", `Did not update the brief and knowledge after v${release.version}: ${reason}. Proposed: ${proposal.summary}`, "attention");
  }
}

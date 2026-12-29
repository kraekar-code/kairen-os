import { errorMessage } from "@/lib/error-message";
import { AGENT_RETRY_DELAYS_MS, isTransientAgentError, nextAgentAttemptAt } from "../agent-retry";
import { runArticles } from "../agents/seat-instructions";
import { roleDisplayName } from "../agents/catalog";
import type { AgentCallContext } from "../agents/contracts";
import type { ResolvedAgent } from "../agents/runtime";
import { overCostLimit } from "../autopilot";
import { type RefinementDiagnostics, storeFailureDiagnostics } from "../domain/run-diagnostics";
import type { ActiveRun, AgentRole, AgentRun, Mission, MissionWaiting, Project } from "../domain/types";
import { PLAN_RUNNING, PlanPendingError, type PlanStep } from "../plan-tasks";
import { RevisionConflictError } from "../store/store";
import { missionUsage } from "../usage";
import { OrchestratorBase } from "./base";
import { withoutPlanWait } from "./shared";

/** The mission once its agent's run is over: no longer held, nor waiting for that run's answer from the Claude plan. */
function withoutRun(mission: Mission): Mission {
  return { ...withoutPlanWait(mission), activeRun: undefined };
}

/** Runs one agent's step: its lease, its cost, its retries and its failures. */
export abstract class AgentRuns extends OrchestratorBase {
  /**
   * Claims the mission, runs one agent call, and returns the claimed mission
   * with the run. "busy": another invocation holds the lease. "failed": the
   * agent was unavailable or threw; the mission is blocked on a decision.
   */
  protected async runAgent<T>(
    project: Project,
    mission: Mission,
    role: AgentRole,
    activity: string,
    call: (resolved: ResolvedAgent, context: AgentCallContext) => Promise<T>,
    /** A failed run's summary (the Product Owner's diagnostics), and what to do when that run cannot be saved. */
    failure?: { summary: () => string | undefined; storeFailed: (run: AgentRun, error: unknown) => Promise<void> },
  ): Promise<{ mission: Mission; run: AgentRun; output: T; resolved: ResolvedAgent } | "busy" | "failed"> {
    const step = await this.plan.step({ scope: `mission:${mission.id}:${role}`, ownerId: project.ownerId, projectId: project.id, role, resume: { operation: "mission", args: [mission.id] } });
    let resumed: ActiveRun | undefined;
    if (step.state !== "new") {
      // Read again: the pass that asked claimed the mission just before, and this one may have read it earlier.
      mission = (await this.store.getMission(mission.id)) ?? mission;
      if (mission.activeRun?.runId !== step.runId) {
        // The mission moved on (its request was edited, another run took it over): the answer is to a question nobody asks any more.
        await step.drop();
        return "busy";
      }
      if (step.state === "waiting") {
        await this.setWaiting(mission, { reason: "plan", message: step.message!, relatedMissionIds: [] });
        return "busy";
      }
      resumed = mission.activeRun;
    } else {
      if (this.leaseHeld(mission.activeRun)) return "busy";
      // A call that failed on something passing waits out its delay before it is tried again.
      if (mission.agentRetry?.role === role && Date.parse(mission.agentRetry.nextAt) > this.clock().getTime()) return "busy";
    }
    const resolution = this.agents.resolve(project, role);
    if (!resolution.ok) {
      await this.blockOnAgentFailure(project, mission, role, resolution.reason);
      return "failed";
    }
    if (!resumed && (await this.blockOnCostLimit(project, mission))) return "failed";
    const run: AgentRun = {
      id: step.runId,
      projectId: project.id,
      missionId: mission.id,
      role,
      agentId: resolution.agent.id,
      model: resolution.model,
      status: "running",
      activity,
      startedAt: resumed?.startedAt ?? this.now(),
      ...runArticles(resolution.assignment),
    };
    let claimed = mission;
    if (!resumed) {
      try {
        claimed = await this.store.updateMission({ ...mission, activeRun: { runId: run.id, role, startedAt: run.startedAt } });
      } catch (error) {
        if (error instanceof RevisionConflictError) return "busy";
        throw error;
      }
      await this.store.saveRun(run);
    }
    const meter = this.usageMeter();
    try {
      const output = await step.run(() => call(resolution, { project, assignment: resolution.assignment, model: resolution.model, github: this.github(project), onUsage: meter.onUsage }));
      const usage = meter.usage();
      return { mission: claimed, run: usage ? { ...run, usage } : run, output, resolved: resolution };
    } catch (error) {
      if (error instanceof PlanPendingError) {
        // The run goes on elsewhere: it keeps the mission, and the step runs again with the answer.
        await this.mutateMission(claimed.id, (current) => (current.activeRun?.runId === run.id && current.waiting?.reason !== "plan" ? { ...current, waiting: { reason: "plan", message: PLAN_RUNNING, relatedMissionIds: [] } } : undefined));
        return "busy";
      }
      const message = errorMessage(error);
      this.log("warn", "agent_failed", { missionId: mission.id, role, agent: resolution.agent.id, message });
      const summary = failure?.summary();
      const failed: AgentRun = { ...run, status: "failed", error: message, usage: meter.usage(), finishedAt: this.now(), ...(summary ? { summary } : {}) };
      try {
        await this.store.saveRun(failed);
      } catch (storeError) {
        await failure?.storeFailed(failed, storeError);
        throw storeError;
      }
      if (isTransientAgentError(error) && (await this.scheduleAgentRetry(project, claimed, run, role, `${resolution.agent.label}: ${message}`))) return "busy";
      await this.blockOnAgentFailure(project, claimed, role, `${resolution.agent.label}: ${message}`);
      return "failed";
    }
  }

  private leaseHeld(run: Pick<ActiveRun, "startedAt"> | undefined): boolean {
    return Boolean(run && this.clock().getTime() - Date.parse(run.startedAt) < this.leaseMs);
  }

  /** An agent holds the mission: within its lease, or for as long as the answer takes on the owner's Claude plan. */
  protected agentAtWork(mission: Pick<Mission, "activeRun" | "waiting">): boolean {
    return this.leaseHeld(mission.activeRun) || Boolean(mission.activeRun && mission.waiting?.reason === "plan" && this.plan.active);
  }

  /** A step of the whole project's work on the owner's Claude plan; the project's next pass runs it again. */
  protected projectStep(project: Pick<Project, "id" | "ownerId">, scope: string, role: AgentRole): Promise<PlanStep> {
    return this.plan.step({ scope, ownerId: project.ownerId, projectId: project.id, role, resume: { operation: "project", args: [project.id] } });
  }

  /**
   * After a transient failure: releases the run's claim and sets when the call
   * may be tried again (`agent-retry.ts`). False once the retries are spent,
   * or when the mission changed meanwhile: the caller then blocks as before.
   */
  private async scheduleAgentRetry(project: Project, claimed: Mission, run: AgentRun, role: AgentRole, reason: string): Promise<boolean> {
    const failures = claimed.agentRetry?.role === role ? claimed.agentRetry.attempts + 1 : 1;
    const nextAt = nextAgentAttemptAt(failures, this.clock());
    if (!nextAt) return false;
    const saved = await this.mutateMission(claimed.id, (current) =>
      current.activeRun?.runId === run.id ? { ...withoutRun(current), agentRetry: { role, attempts: failures, nextAt, lastError: reason.slice(0, 500) } } : undefined,
    );
    // mutateMission hands back the unchanged mission when the run no longer held it.
    if (saved?.agentRetry?.nextAt !== nextAt || saved.activeRun) return false;
    const minutes = Math.round((Date.parse(nextAt) - this.clock().getTime()) / 60_000);
    await this.record(project, saved, "kairen", `${roleDisplayName(role)} failed on Mission #${saved.number} (${reason}): trying again in ${minutes} min, attempt ${failures + 1} of ${AGENT_RETRY_DELAYS_MS.length + 1}`, "warning");
    return true;
  }

  /** Writes an agent's result, if the run still holds the mission (it was not cancelled or taken over meanwhile). */
  protected async completeRun(
    claimed: Mission,
    run: AgentRun,
    runUpdate: Partial<AgentRun>,
    mutate: (current: Mission) => Mission,
  ): Promise<Mission | undefined> {
    await this.store.saveRun({ ...run, status: "succeeded", finishedAt: this.now(), ...runUpdate });
    let current: Mission | undefined = claimed;
    for (let attempt = 0; attempt < 4 && current; attempt += 1) {
      if (current.activeRun?.runId !== run.id) return undefined;
      try {
        return await this.store.updateMission(mutate({ ...withoutRun(current), agentRetry: undefined }));
      } catch (error) {
        if (!(error instanceof RevisionConflictError)) throw error;
        current = await this.store.getMission(claimed.id);
      }
    }
    return undefined;
  }

  /**
   * The project's ceiling on what one mission may spend (estimated, all its
   * agents together): past it, no agent starts on the mission until the
   * human grants another ceiling's worth or cancels it. Returns whether it
   * blocked.
   */
  protected async blockOnCostLimit(project: Project, mission: Mission): Promise<boolean> {
    const limit = project.settings.missionCostLimitUsd;
    if (!limit) return false;
    const runs = (await this.store.listRunUsage(project.id)).filter((run) => run.missionId === mission.id);
    const spent = missionUsage(mission, runs).total.costUsd ?? 0;
    if (!overCostLimit(project, spent, mission.costAllowanceUsd)) return false;
    const ceiling = limit + (mission.costAllowanceUsd ?? 0);
    // Green CI on a pull request QA or review already judged: the owner may take it as it stands rather than pay for another round.
    const acceptable = mission.pullRequest?.checks === "passing" && Boolean(mission.qa || mission.review);
    const decision = this.newDecision(project, mission, "cost_limit", `Mission #${mission.number} has spent about $${spent.toFixed(2)}, past its ceiling of $${ceiling.toFixed(2)}`, [
      { id: "more", label: `Allow another $${limit.toFixed(2)}` },
      ...(acceptable ? [{ id: "accept", label: "Accept it as it is and send it to the merge queue" }] : []),
      { id: "cancel", label: "Cancel the mission" },
    ], { context: "Estimated from list prices, all of the mission's agents together. The ceiling is set in the project's settings." });
    await this.blockOnDecision(project, mission.id, decision, `Cost ceiling reached ($${spent.toFixed(2)} of $${ceiling.toFixed(2)})`);
    return true;
  }

  /**
   * A Product Owner run whose result could not be saved: its diagnostics, the
   * step `stored` failed, go to the log, then once more to the store as a
   * failed run should it take them now. Never throws: the caller rethrows the
   * store's error as before.
   */
  protected async recordStoreFailure(run: AgentRun, diagnostics: RefinementDiagnostics | undefined, error: unknown): Promise<void> {
    try {
      const failed = diagnostics ? storeFailureDiagnostics(diagnostics, error, this.now()) : undefined;
      this.log("error", "product_owner_store_failed", { runId: run.id, missionId: run.missionId, message: errorMessage(error), diagnostics: failed ? JSON.stringify(failed) : undefined });
      if (!failed) return;
      await this.store.saveRun({ ...run, status: "failed", error: run.error ?? `The result could not be saved: ${errorMessage(error)}`, summary: JSON.stringify({ ...failed, summary: "" }), finishedAt: run.finishedAt ?? this.now() });
    } catch {
      // The log line above is what is left of the run.
    }
  }

  protected async blockOnAgentFailure(project: Project, mission: Mission, role: AgentRole, reason: string): Promise<void> {
    const decision = this.newDecision(project, mission, "agent_failure", `${roleDisplayName(role)} could not work on Mission #${mission.number}`, [
      { id: "retry", label: "Retry" },
      { id: "cancel", label: "Cancel the mission" },
    ], { context: `${reason}\n\nFix the cause (the Agents screen shows the team's availability), then retry.` });
    await this.blockOnDecision(project, mission.id, decision, `${roleDisplayName(role)} failed: ${reason}`, "failure");
  }

  protected async setWaiting(mission: Mission, waiting: MissionWaiting): Promise<void> {
    if (mission.waiting?.message === waiting.message) return;
    await this.mutateMission(mission.id, (current) => (current.status === mission.status ? { ...current, waiting } : undefined));
  }
}

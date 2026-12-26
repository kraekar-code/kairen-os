import { createHash } from "node:crypto";
import { errorMessage } from "@/lib/error-message";
import type { CoordinationInput, CoordinationOutput } from "../agents/contracts";
import { type MergePlan, planMerges } from "../domain/merge-planner";
import { isBeforeDevelopment, isTerminal } from "../domain/mission-machine";
import { bumpVersion } from "../domain/release";
import { missionAreas } from "../domain/scheduling";
import type { AgentRun, Mission, Project, Release, ReleasePlan } from "../domain/types";
import { renderDiff } from "../github/port";
import { PlanPendingError } from "../plan-tasks";
import { RevisionConflictError } from "../store/store";
import { MergeAndRelease } from "./merge-release";

/** The coordinator's plan across the missions in flight. */
export abstract class Coordination extends MergeAndRelease {
  /** In-flight work the Coordinator plans around: everything active that is not yet validated. */
  private static inFlight(missions: readonly Mission[]): Mission[] {
    return missions.filter((mission) => ["inbox", "refining", "ready", "in_progress", "testing", "review", "blocked"].includes(mission.status));
  }

  /**
   * What the Coordinator's last pass depends on. Its own effects (a renamed
   * release, missions it planned in) are part of the state it records after
   * the pass, so applying a plan never triggers another pass by itself.
   */
  private coordinationSignature(plan: MergePlan, missions: readonly Mission[], release: Release | undefined, agentId: string): string {
    const byId = new Map(missions.map((mission) => [mission.id, mission]));
    const parts = [
      `agent:${agentId}`,
      `queue:${plan.steps.map((step) => `${step.missionId}@${byId.get(step.missionId)?.pullRequest?.headSha ?? ""}`).sort().join(",")}`,
      `held:${plan.held.map((entry) => `${entry.missionId}:${entry.reason}`).sort().join(",")}`,
      `flight:${Coordination.inFlight(missions).map((mission) => mission.id).sort().join(",")}`,
      `release:${release ? `${release.id}:${release.status}:${[...release.missionIds].sort().join(",")}` : "none"}`,
    ];
    return createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 24);
  }

  private async coordinationInput(project: Project, rules: MergePlan, missions: readonly Mission[], release: Release | undefined): Promise<CoordinationInput> {
    const byId = new Map(missions.map((mission) => [mission.id, mission]));
    const numberOf = (id: string) => byId.get(id)?.number;
    const github = this.github(project);
    const diffs = new Map<string, string>();
    let budget = 48_000;
    for (const step of rules.steps) {
      const pr = byId.get(step.missionId)?.pullRequest;
      if (!github || !pr || pr.simulated || budget <= 2_000) continue;
      try {
        const diff = renderDiff(await github.listPullRequestFiles(pr.number), Math.min(12_000, budget));
        diffs.set(step.missionId, diff);
        budget -= diff.length;
      } catch (error) {
        this.log("warn", "coordination_diff_failed", { pr: pr.number, message: errorMessage(error) });
      }
    }
    return {
      baseBranch: project.repository?.defaultBranch ?? "main",
      currentVersion: project.currentVersion,
      queue: rules.steps.map((step) => {
        const mission = byId.get(step.missionId)!;
        return {
          missionNumber: mission.number,
          title: mission.title,
          type: mission.type,
          priority: mission.priority,
          summary: mission.spec?.summary ?? mission.request,
          prNumber: step.prNumber,
          files: mission.pullRequest?.files ?? [],
          dependsOn: mission.dependsOn.map(numberOf).filter((value): value is number => value !== undefined),
          rulesPosition: step.position,
          rulesReasons: step.reasons,
          diff: diffs.get(step.missionId) ?? "",
        };
      }),
      held: rules.held.map((entry) => ({ missionNumber: entry.missionNumber, prNumber: entry.prNumber, message: entry.message })),
      inFlight: Coordination.inFlight(missions).map((mission) => ({
        missionNumber: mission.number,
        title: mission.title,
        type: mission.type,
        priority: mission.priority,
        status: mission.status,
        started: !isBeforeDevelopment(mission),
        areas: missionAreas(mission),
        inRelease: Boolean(release && release.missionIds.includes(mission.id)),
      })),
      release: release
        ? {
            version: release.version,
            status: release.status,
            included: release.missionIds
              .map((id) => byId.get(id))
              .filter((mission): mission is Mission => Boolean(mission) && mission!.status !== "cancelled")
              .map((mission) => ({ missionNumber: mission.number, title: mission.title, type: mission.type, status: mission.status, summary: mission.spec?.summary ?? mission.request })),
          }
        : undefined,
    };
  }

  /**
   * One Coordinator pass over the project: the merge sequence and the plan of
   * the release being prepared. It runs only when the state it depends on
   * changed, holds a lease so concurrent invocations do not pay twice, and
   * never blocks work: when it fails, Kairen's rules apply until the next
   * pass succeeds. Returns true when a new plan was recorded.
   */
  async coordinate(project: Project, options: { force?: boolean } = {}): Promise<boolean> {
    const coordinator = this.activeCoordinator(project);
    if (!coordinator || project.status !== "active") return false;
    const missions = await this.store.listMissions(project.id);
    const release = (await this.store.listReleases(project.id)).find((candidate) => candidate.status !== "released");
    const rules = planMerges(missions, project.repository?.defaultBranch ?? "main");
    const signature = this.coordinationSignature(rules, missions, release, coordinator.agent.id);
    const step = await this.projectStep(project, `coordination:${project.id}`, "coordinator");
    if (step.state === "waiting") return false;
    const previous = project.coordination;
    const resumed = step.state === "answered" && previous?.running?.runId === step.runId;
    if (step.state === "answered" && !resumed) {
      await step.drop();
      return false;
    }
    const leaseHeld = previous?.running && this.clock().getTime() - Date.parse(previous.running.startedAt) < this.leaseMs;
    if (!resumed && (leaseHeld || (!options.force && previous?.signature === signature))) return false;

    // A release is worth planning as soon as anything is on its way into it: in flight, queued or merged.
    const planningRelease = release?.status === "planned" && release.missionIds.length + Coordination.inFlight(missions).length + rules.steps.length + rules.held.length > 0;
    if (!resumed && rules.steps.length < 2 && !planningRelease) {
      // Nothing to decide: remember the state so the next pass does not ask again.
      await this.mutateProject(project.id, (current) =>
        current.coordination?.signature === signature ? undefined : { ...current, coordination: { ...(current.coordination ?? { summary: "", agentId: coordinator.agent.id, at: this.now() }), signature, running: undefined } },
      );
      return false;
    }

    // Claim the pass with the project's revision: a concurrent invocation loses and leaves it.
    const run: AgentRun = {
      id: step.runId,
      projectId: project.id,
      releaseId: release?.id,
      role: "coordinator",
      agentId: coordinator.agent.id,
      model: coordinator.model,
      status: "running",
      activity: "Coordinating merges and the next release",
      startedAt: step.startedAt,
    };
    if (!resumed) {
      try {
        await this.store.updateProject({
          ...project,
          coordination: { ...(previous ?? { summary: "", agentId: coordinator.agent.id, at: this.now() }), signature: previous?.signature ?? "", running: { runId: run.id, signature, startedAt: run.startedAt } },
        });
      } catch (error) {
        if (error instanceof RevisionConflictError) return false;
        throw error;
      }
      await this.store.saveRun(run);
    }

    let output: CoordinationOutput;
    const meter = this.usageMeter();
    try {
      output = await step.run(async () => {
        const input = await this.coordinationInput(project, rules, missions, release);
        return coordinator.provider.coordinate!({ project, assignment: coordinator.assignment, model: coordinator.model, github: this.github(project), onUsage: meter.onUsage }, input);
      });
    } catch (error) {
      // Kairen's rules order the merges meanwhile.
      if (error instanceof PlanPendingError) return false;
      const message = errorMessage(error);
      this.log("warn", "coordinator_failed", { projectId: project.id, agent: coordinator.agent.id, message });
      await this.store.saveRun({ ...run, status: "failed", error: message, usage: meter.usage(), finishedAt: this.now() });
      await this.mutateProject(project.id, (current) =>
        current.coordination?.running?.runId === run.id ? { ...current, coordination: { ...current.coordination, signature, running: undefined, error: message } } : undefined,
      );
      if (previous?.error !== message) await this.record(project, undefined, "coordinator", `The Coordinator could not plan (${message}) — Kairen's rules apply meanwhile`, "warning");
      return false;
    }

    // The merge sequence.
    const byNumber = new Map(missions.map((mission) => [mission.number, mission]));
    const order: string[] = [];
    const rationale: Record<string, string> = {};
    for (const entry of output.mergeOrder) {
      const mission = byNumber.get(entry.missionNumber);
      if (!mission || order.includes(mission.id)) continue;
      order.push(mission.id);
      if (entry.rationale) rationale[mission.id] = entry.rationale;
    }

    // The release plan: version, what to wait for, when to cut, risks and rollback.
    let renamed: { from: string; to: string } | undefined;
    if (release && output.release && release.status === "planned") {
      const plan = output.release;
      // A release waits only for work under way: what has not started development ships in a later one.
      // Only started missions that share a deliverable with a mission already in the release are planned into it.
      const deliverables = await this.store.listDeliverables(project.id);
      const includedNumbers = new Set(missions.filter((mission) => release.missionIds.includes(mission.id)).map((mission) => mission.number));
      const sharesDeliverable = (mission: Mission) => deliverables.some((deliverable) => deliverable.missionNumbers.includes(mission.number) && deliverable.missionNumbers.some((number) => includedNumbers.has(number)));
      const waitFor = plan.waitFor
        .map((number) => byNumber.get(number))
        .filter((mission): mission is Mission => Boolean(mission) && !isTerminal(mission!.status) && !isBeforeDevelopment(mission!))
        .filter(sharesDeliverable);
      for (const mission of waitFor) {
        if (release.missionIds.includes(mission.id)) continue;
        try {
          await this.planIntoRelease(project, release.id, mission.id, true);
        } catch (error) {
          this.log("warn", "coordinator_plan_into_release_failed", { missionId: mission.id, message: errorMessage(error) });
        }
      }
      // An earlier plan may have waited for missions that have not started: they leave the release instead of holding it back.
      const byId = new Map(missions.map((mission) => [mission.id, mission]));
      const unstarted = (release.plan?.waitFor ?? []).map((id) => byId.get(id)).filter((mission): mission is Mission => Boolean(mission) && release.missionIds.includes(mission!.id) && isBeforeDevelopment(mission!));
      for (const mission of unstarted) {
        try {
          await this.planIntoRelease(project, release.id, mission.id, false);
          await this.record(project, mission, "coordinator", `Mission #${mission.number} left v${release.version}: the release no longer waits for work that has not started`, "info");
        } catch (error) {
          this.log("warn", "coordinator_plan_out_of_release_failed", { missionId: mission.id, message: errorMessage(error) });
        }
      }
      const version = bumpVersion(project.currentVersion, plan.bump);
      const releasePlan: ReleasePlan = {
        bump: plan.bump,
        bumpReason: plan.bumpReason,
        waitFor: waitFor.map((mission) => mission.id),
        cutNow: plan.cutNow,
        summary: plan.summary,
        risks: plan.risks,
        checklist: plan.checklist,
        rollback: plan.rollback,
        agentId: coordinator.agent.id,
        model: coordinator.model,
        at: this.now(),
      };
      const updated = await this.mutateRelease(release.id, (current) => {
        if (current.status !== "planned") return undefined;
        const rename = current.version !== version;
        return { ...current, plan: releasePlan, version, notes: rename ? undefined : current.notes };
      });
      if (updated && updated.version !== release.version) renamed = { from: release.version, to: updated.version };
    }

    // Record the state the plan was made for, including its own effects.
    const after = await this.store.listMissions(project.id);
    const afterRelease = release ? await this.store.getRelease(release.id) : undefined;
    const recorded = this.coordinationSignature(planMerges(after, project.repository?.defaultBranch ?? "main"), after, afterRelease, coordinator.agent.id);
    await this.mutateProject(project.id, (current) =>
      current.coordination?.running?.runId === run.id
        ? {
            ...current,
            coordination: {
              signature: recorded,
              summary: output.summary,
              merge: order.length ? { order, rationale, warnings: output.mergeWarnings } : undefined,
              agentId: coordinator.agent.id,
              model: coordinator.model,
              at: this.now(),
            },
          }
        : undefined,
    );
    await this.store.saveRun({ ...run, status: "succeeded", summary: output.summary, usage: meter.usage(), finishedAt: this.now() });
    if (output.summary && output.summary !== previous?.summary) await this.record(project, undefined, "coordinator", output.summary, "info");
    for (const warning of output.mergeWarnings) await this.record(project, undefined, "coordinator", `Merge warning: ${warning}`, "warning");
    if (renamed) {
      await this.record(project, undefined, "coordinator", `Next release is v${renamed.to} (was v${renamed.from}): ${output.release!.bump} — ${output.release!.bumpReason}`, "info");
    }
    return true;
  }
}

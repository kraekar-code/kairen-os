import { errorMessage } from "@/lib/error-message";
import { agreedCriteria, uncoveredAgreedCriteria } from "../acceptance-criteria";
import type { DesignOutput, RefinementInput, RefinementOutput } from "../agents/contracts";
import { isPair, trackFor } from "../autopilot";
import { designSkillsFor } from "../design-skills";
import { designSystemOf } from "../design-system";
import { MAX_ATTACHMENTS } from "../domain/attachments";
import { classifyRequest } from "../domain/intake";
import type { MissionMarathon } from "../domain/marathon";
import { openMissions } from "../account-usage";
import type { ReleaseReadiness } from "../domain/release";
import { diagnosticSummary, type RefinementDiagnostics } from "../domain/run-diagnostics";
import type { AgentRun, Mission, MissionAttachment, MissionSpec, MissionSplitProposal, MissionTrack, MissionType, Project, Release } from "../domain/types";
import { refinementLayout, withoutAgentMentions } from "../github/port";
import { RevisionConflictError } from "../store/store";
import { BackgroundJobs } from "./background-jobs";
import { briefDependencies, CommandError, type IntakeResult, issueBody, type StepOutcome } from "./shared";

function describeDesign(output: DesignOutput): string {
  const parts = [];
  if (output.userFlow.length) parts.push(`User flow:\n${output.userFlow.map((step, index) => `${index + 1}. ${step}`).join("\n")}`);
  if (output.uiRequirements.length) parts.push(`UI requirements:\n${output.uiRequirements.map((item) => `- ${item}`).join("\n")}`);
  if (output.notes) parts.push(output.notes);
  return parts.join("\n\n");
}

/** A proposed split as the human reads it in the decision: why, then each mission, what it needs first and what it delivers. */
export function describeSplit(proposal: MissionSplitProposal): string {
  const parts = proposal.parts.map((part, index) => {
    const after = part.dependsOn.length ? ` (after ${part.dependsOn.join(", ")})` : "";
    const criteria = part.spec.acceptanceCriteria.map((criterion) => `   - ${criterion}`).join("\n");
    return `${index + 1}. ${part.title}${after}\n${criteria}`;
  });
  const together = proposal.shipTogether ? "The parts reach production together: they are built on a feature branch, which merges into the base branch once every part is in." : "";
  return [proposal.reason, ...parts, together].filter(Boolean).join("\n\n");
}

/**
 * The agreed criteria of the request (`agreedCriteria`) that the refinement
 * does not account for, as the exploration wrote them; [] when the agent
 * does not report which criterion carries each (`RefinementOutput.agreedCriteria`).
 */
export function restoredAgreedCriteria(request: string, output: Pick<RefinementOutput, "spec" | "agreedCriteria">): string[] {
  if (!output.agreedCriteria) return [];
  return uncoveredAgreedCriteria(agreedCriteria(request), output.agreedCriteria, output.spec.acceptanceCriteria.length).map((item) => item.criterion);
}

/** From a request to a specified mission: intake, Product Owner and design. */
export abstract class Refinement extends BackgroundJobs {
  // Defined further down the chain.
  abstract prepareRelease(projectId: string): Promise<{ release: Release; readiness: ReleaseReadiness; message: string }>;

  /** "What do you want to work on?" — a new mission, or a release request routed to the Release Manager. */
  async submitRequest(
    project: Project,
    text: string,
    actorId: string,
    attachments: MissionAttachment[] = [],
    origin?: {
      title: string;
      type?: MissionType;
      exploration?: { id: string; number: number };
      idea?: { id: string; launch: string };
      recommendation?: { id: string };
      dependsOn?: readonly string[];
      /** Repairs the base branch, which the open missions wait on: never refused for their number. */
      repair?: boolean;
      /** A marathon launched from its brief: it carries its own specification, so the Product Owner is not asked for one. */
      marathon?: { run: MissionMarathon; spec: MissionSpec };
    },
    /** Undefined: the project's default track; null: none (the project's policies). */
    track?: MissionTrack | null,
  ): Promise<IntakeResult> {
    // Stored exactly as submitted; only the emptiness check and the classification ignore surrounding whitespace.
    const request = text;
    if (!request.trim()) throw new CommandError("Describe what you want to work on");
    if (attachments.length > MAX_ATTACHMENTS) throw new CommandError(`Attach at most ${MAX_ATTACHMENTS} files`);
    const classification = classifyRequest(request.trim());
    // A request agreed in an exploration is always a mission, whatever words it uses.
    if (classification.kind === "release" && attachments.length === 0 && !origin) {
      const { release, readiness, message } = await this.prepareRelease(project.id);
      return { kind: "release", release, readiness, message };
    }
    if (this.limits && !origin?.repair && actorId !== "autopilot") await this.requireRoomForMission(project.ownerId, this.limits.missions);
    const at = this.now();
    const number = await this.store.allocateMissionNumber(project.id);
    const mission: Mission = {
      id: this.newId(),
      projectId: project.id,
      number,
      title: origin?.title || classification.title,
      request,
      ...(attachments.length ? { attachments } : {}),
      ...(origin?.exploration ? { exploration: origin.exploration } : {}),
      ...(origin?.idea ? { idea: origin.idea } : {}),
      ...(origin?.recommendation ? { recommendation: origin.recommendation } : {}),
      ...(origin?.marathon ? { marathon: origin.marathon.run, spec: origin.marathon.spec } : {}),
      ...(trackFor(project, track) ? { track: trackFor(project, track) } : {}),
      type: origin?.type ?? classification.type,
      priority: classification.priority,
      status: "inbox",
      // An MVP plan's mission waits on the plan's earlier missions it builds on.
      dependsOn: [...new Set(origin?.dependsOn ?? [])],
      corrections: 0,
      feedback: [],
      history: [{ from: null, to: "inbox", at, reason: "Request received" }],
      createdBy: actorId,
      createdAt: at,
      updatedAt: at,
      revision: 1,
    };
    await this.store.createMission(mission);
    await this.record(project, mission, "human", origin?.exploration ? `New request from Exploration #${origin.exploration.number}: “${mission.title}”` : origin?.recommendation ? `New request from a cost recommendation: “${mission.title}”` : `New request: “${mission.title}”`, "info");
    return { kind: "mission", mission };
  }

  /** Refuses one more open mission than the account may have, over all its projects. */
  private async requireRoomForMission(ownerId: string, limit: number): Promise<void> {
    const open = await openMissions(this.store, ownerId);
    if (open >= limit) throw new CommandError(`You have ${open} open mission${open === 1 ? "" : "s"}, the most an account can have here. Finish or cancel one first`);
  }

  private async refinementInput(project: Project, mission: Mission): Promise<RefinementInput> {
    const missions = await this.store.listMissions(project.id);
    const decisions = await this.store.listDecisions([project.id], { missionId: mission.id });
    const answers = decisions
      .filter((decision) => decision.status === "resolved" && (decision.kind === "clarification" || decision.kind === "duplicate" || decision.kind === "split"))
      .reverse()
      .map((decision) => ({
        question: decision.question,
        answer: [decision.options.find((option) => option.id === decision.answer?.optionId)?.label, decision.answer?.text].filter(Boolean).join(" — "),
      }));
    const input: RefinementInput = {
      mission,
      answers,
      otherMissions: missions
        .filter((other) => other.id !== mission.id && other.status !== "cancelled")
        .map((other) => ({ id: other.id, number: other.number, title: other.title, status: other.status, summary: other.spec?.summary, impactedAreas: other.spec?.impactedAreas ?? [] })),
      openIssues: [],
      openPullRequests: [],
      splitAnswered: decisions.some((decision) => decision.kind === "split" && decision.status === "resolved"),
      repositoryPaths: [],
    };
    const designSystem = designSystemOf(project);
    if (designSystem) input.designSystem = designSystem;
    const github = this.github(project);
    if (github) {
      const [issues, pulls, paths] = await Promise.allSettled([
        github.listOpenIssues(50),
        github.listPullRequests("open", 50),
        github.listPaths(project.repository!.defaultBranch),
      ]);
      if (issues.status === "fulfilled") input.openIssues = issues.value.filter((issue) => issue.number !== mission.issue?.number).map(({ number, title }) => ({ number, title }));
      if (pulls.status === "fulfilled") input.openPullRequests = pulls.value.map(({ number, title, branch }) => ({ number, title, branch }));
      if (paths.status === "fulfilled") {
        // File by file, so the spec can name the files to change; the shallow list only when the tree gave no file.
        const layout = refinementLayout(paths.value.files);
        input.repositoryPaths = layout.paths.length ? layout.paths : paths.value.paths;
        if (layout.paths.length && layout.collapsed) input.repositoryPathsCollapsed = true;
      }
      const failed = [issues, pulls, paths].find((result) => result.status === "rejected") as PromiseRejectedResult | undefined;
      if (failed) this.log("warn", "refinement_context_partial", { missionId: mission.id, message: errorMessage(failed.reason) });
    }
    return input;
  }

  protected async refine(project: Project, mission: Mission): Promise<StepOutcome> {
    if (!mission.spec) return this.runProductOwner(project, mission);
    if (mission.spec.designRequired && mission.spec.designNotes === undefined) return this.runDesign(project, mission);
    return this.finishRefinement(project, mission);
  }

  private async runProductOwner(project: Project, mission: Mission): Promise<StepOutcome> {
    const input = await this.refinementInput(project, mission);
    // The refinement's step-level diagnostics go into the run's summary, succeeded or failed (`domain/run-diagnostics.ts`).
    let diagnostics: RefinementDiagnostics | undefined;
    const attempt = mission.agentRetry?.role === "product_owner" ? mission.agentRetry.attempts + 1 : 1;
    const storeFailed = (failed: AgentRun, error: unknown) => this.recordStoreFailure(failed, diagnostics, error);
    const result = await this.runAgent(
      project,
      mission,
      "product_owner",
      "Refining requirements",
      (resolved, context) => resolved.provider.refine!({ ...context, diagnostics: { attempt, onLog: (log) => (diagnostics = log) } }, input),
      { summary: () => diagnosticSummary(diagnostics, "", this.now()), storeFailed },
    );
    if (typeof result === "string") return "waiting";
    const { run } = result;
    let output = result.output;
    const completeRun = async (summary: string, mutate: (current: Mission) => Mission): Promise<Mission | undefined> => {
      try {
        return await this.completeRun(result.mission, run, { summary: diagnosticSummary(diagnostics, summary, this.now()) }, mutate);
      } catch (error) {
        await storeFailed(run, error);
        throw error;
      }
    };

    const decisions = await this.store.listDecisions([project.id], { missionId: mission.id });
    const duplicateAccepted = decisions.some((decision) => decision.kind === "duplicate" && decision.status === "resolved" && decision.answer?.optionId === "continue");

    if (output.duplicateOf && !duplicateAccepted) {
      const target = output.duplicateOf;
      const label = target.kind === "mission" ? `Mission #${target.number}` : target.kind === "issue" ? `issue #${target.number}` : `pull request #${target.number}`;
      const decision = this.newDecision(project, mission, "duplicate", `Is Mission #${mission.number} a duplicate of ${label}?`, [
        { id: "cancel", label: "Yes — cancel it" },
        { id: "continue", label: "No — it's different, continue" },
      ], { context: target.reason });
      const saved = await completeRun(`Possible duplicate of ${label}`, (current) =>
        this.event({ ...current, title: output.title }, { type: "block", reason: `Possible duplicate of ${label}`, blocker: { kind: "decision", message: `Possible duplicate of ${label}`, decisionId: decision.id } }),
      );
      if (saved) {
        await this.store.saveDecision(decision);
        await this.record(project, saved, "product_owner", `Mission #${saved.number} may duplicate ${label}: ${target.reason}`, "attention");
      }
      return "waiting";
    }

    if (output.questions.length > 0) {
      const question = output.questions.length === 1 ? output.questions[0] : output.questions.map((entry, index) => `${index + 1}. ${entry}`).join("\n");
      const decision = this.newDecision(project, mission, "clarification", question, [], { allowFreeText: true, context: output.spec.summary });
      const saved = await completeRun(`${output.questions.length} question${output.questions.length === 1 ? "" : "s"} for you`, (current) =>
        this.event({ ...current, title: output.title, type: output.type, priority: output.priority }, {
          type: "block",
          reason: "The Product Owner needs an answer",
          blocker: { kind: "decision", message: "Waiting for your answer", decisionId: decision.id },
        }),
      );
      if (saved) {
        await this.store.saveDecision(decision);
        await this.record(project, saved, "product_owner", `Question on Mission #${saved.number}: ${output.questions[0]}`, "attention");
      }
      return "waiting";
    }

    // An agreed criterion the Product Owner still leaves out is added back as the exploration wrote it, and said.
    const restored = restoredAgreedCriteria(mission.request, output);
    if (restored.length) {
      output = { ...output, spec: { ...output.spec, acceptanceCriteria: [...output.spec.acceptanceCriteria, ...restored] } };
      await this.record(project, mission, "product_owner", `Mission #${mission.number}: ${restored.length} acceptance criteri${restored.length === 1 ? "on" : "a"} agreed in the exploration ${restored.length === 1 ? "was" : "were"} missing from the specification and ${restored.length === 1 ? "was" : "were"} added back as written: ${restored.map((criterion) => `“${criterion}”`).join(", ")}`, "warning");
    }

    const numbers = new Map(input.otherMissions.map((other) => [other.number, other.id]));
    const dependsOn = output.dependsOn.map((number) => numbers.get(number)).filter((id): id is string => Boolean(id));

    const splitDeclined = decisions.some((decision) => decision.kind === "split" && decision.status === "resolved" && decision.answer?.optionId === "keep");
    if (output.split && !splitDeclined) {
      const { parts, reason } = output.split;
      const decision = this.newDecision(project, mission, "split", `Split Mission #${mission.number} into ${parts.length} missions?`, [
        { id: "split", label: `Yes — split into ${parts.length} missions` },
        { id: "keep", label: "No — keep one mission" },
      ], { context: describeSplit(output.split) });
      // The whole request's specification stays on the mission: keeping it as one needs no second refinement.
      const saved = await completeRun(`Proposes ${parts.length} missions`, (current) =>
        this.event(
          { ...current, title: output.title || current.title, type: output.type, priority: output.priority, spec: output.spec, dependsOn: [...new Set([...current.dependsOn, ...dependsOn])], splitProposal: output.split },
          { type: "block", reason: `The Product Owner proposes ${parts.length} missions`, blocker: { kind: "decision", message: `Split into ${parts.length} missions?`, decisionId: decision.id } },
        ),
      );
      if (saved) {
        await this.store.saveDecision(decision);
        await this.record(project, saved, "product_owner", `Mission #${saved.number} could be ${parts.length} missions${reason ? `: ${reason}` : ""}`, "attention");
      }
      return "waiting";
    }

    const saved = await completeRun(`${output.spec.acceptanceCriteria.length} acceptance criteria`, (current) => ({
      ...current,
      title: output.title || current.title,
      type: output.type,
      priority: output.priority,
      spec: output.spec,
      dependsOn: [...new Set([...current.dependsOn, ...dependsOn])],
      updatedAt: this.now(),
    }));
    if (saved) {
      const areas = saved.spec?.impactedAreas.length ? ` · areas: ${saved.spec.impactedAreas.slice(0, 3).join(", ")}` : "";
      const dependencies = dependsOn.length ? ` · depends on ${output.dependsOn.map((number) => `#${number}`).join(", ")}` : "";
      await this.record(project, saved, "product_owner", `Specified Mission #${saved.number}: ${saved.spec?.acceptanceCriteria.length ?? 0} acceptance criteria${areas}${dependencies}`, "success");
      await this.checkDependenciesOnBase(project, saved);
    }
    return "progressed";
  }

  /**
   * A mission built on a branch other than the default one needs the dependencies merged on the
   * default branch to be on its base branch too: each one missing is an attention, then the default
   * branch is merged into the base branch once. A conflict is a warning there, never a block.
   */
  private async checkDependenciesOnBase(project: Project, mission: Mission): Promise<void> {
    const github = this.github(project);
    const base = mission.baseBranch;
    const defaultBranch = project.repository?.defaultBranch ?? "main";
    if (!github || !base || base === defaultBranch || mission.dependsOn.length === 0) return;
    const byId = new Map((await this.store.listMissions(project.id)).map((other) => [other.id, other]));
    let missing = false;
    for (const id of mission.dependsOn) {
      const dependency = byId.get(id);
      const sha = dependency?.pullRequest?.state === "merged" ? dependency.pullRequest.mergeSha : undefined;
      if (!dependency || !sha) continue;
      try {
        if (await github.branchContains(base, sha)) continue;
      } catch (error) {
        this.log("warn", "dependency_check_failed", { missionId: mission.id, message: errorMessage(error) });
        continue;
      }
      missing = true;
      await this.record(project, mission, "kairen", `Mission #${mission.number} depends on #${dependency.number}, merged on ${defaultBranch} but absent from ${base}`, "attention");
    }
    if (missing) await this.refreshFeatureBranch(project, mission, base);
  }

  private async runDesign(project: Project, mission: Mission): Promise<StepOutcome> {
    const resolution = this.agents.resolve(project, "product_design");
    if (!resolution.ok) {
      const saved = await this.mutateMission(mission.id, (current) => (current.spec ? { ...current, spec: { ...current.spec, designNotes: "" } } : undefined));
      if (saved) await this.record(project, saved, "kairen", `Mission #${saved.number} needs design, but ${resolution.reason.charAt(0).toLowerCase()}${resolution.reason.slice(1)} — continuing without a design pass`, "warning");
      return "progressed";
    }
    const spec = mission.spec!;
    const skills = await designSkillsFor(project, this.github(project), (message) => this.log("warn", "design_skills_read_failed", { missionId: mission.id, message }));
    const result = await this.runAgent(project, mission, "product_design", "Defining the user experience", (resolved, context) =>
      resolved.provider.design!(context, { mission, spec, designSystem: designSystemOf(project), ...skills }),
    );
    if (typeof result === "string") return "waiting";
    const saved = await this.completeRun(result.mission, result.run, { summary: `${result.output.uiRequirements.length} UI requirements` }, (current) => ({
      ...current,
      spec: { ...(current.spec ?? spec), designNotes: describeDesign(result.output) },
    }));
    if (saved) await this.record(project, saved, "product_design", `Design specification ready for Mission #${saved.number}`, "success");
    return "progressed";
  }

  private async finishRefinement(project: Project, mission: Mission): Promise<StepOutcome> {
    // Writing the issue is an outside side effect: hold the lease so a concurrent invocation cannot create a second one.
    const leaseId = this.newId();
    if (this.agentAtWork(mission)) return "waiting";
    try {
      mission = await this.store.updateMission({ ...mission, activeRun: { runId: leaseId, role: "product_owner", startedAt: this.now() } });
    } catch (error) {
      if (error instanceof RevisionConflictError) return "waiting";
      throw error;
    }
    let issue = mission.issue;
    const github = this.github(project);
    if (github) {
      try {
        // A request quoting "@claude" would otherwise start the repository's agent on the issue before any hand-over.
        const title = withoutAgentMentions(mission.title);
        const dependencies = mission.dependsOn.length ? briefDependencies(mission, project, await this.store.listMissions(project.id)) : [];
        const body = withoutAgentMentions(issueBody(mission, dependencies, project));
        if (issue) await github.updateIssue(issue.number, { title, body });
        else issue = await github.createIssue({ title, body, labels: ["kairen"] });
      } catch (error) {
        this.log("warn", "issue_sync_failed", { missionId: mission.id, message: errorMessage(error) });
        await this.record(project, mission, "kairen", `Could not write the GitHub issue for Mission #${mission.number}: ${errorMessage(error)}`, "warning");
        // A Pair mission is worked on from its issue: without one there is nothing to give the human.
        if (isPair(mission) && !issue) {
          await this.blockOnAgentFailure(project, mission, "product_owner", `the GitHub issue could not be written: ${errorMessage(error)}`);
          return "waiting";
        }
      }
    }
    const saved = await this.mutateMission(mission.id, (current) =>
      current.activeRun?.runId === leaseId ? this.event({ ...current, issue, activeRun: undefined }, { type: "refined", reason: "Specification ready" }) : undefined,
    );
    if (!saved || saved.status !== "ready") return "waiting";
    await this.record(
      project,
      saved,
      "product_owner",
      issue && !mission.issue ? `Mission #${saved.number} is ready — GitHub issue #${issue.number} created` : `Mission #${saved.number} is ready for development`,
      "success",
    );
    return "progressed";
  }
}

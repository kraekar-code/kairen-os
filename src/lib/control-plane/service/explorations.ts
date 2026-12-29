import { createHash } from "node:crypto";
import { marathonEnabled, mvpPlanEnabled, unblockPlanEnabled } from "@/lib/feature-flags";
import { roleDisplayName } from "../agents/catalog";
import { AnalysisError, analysisRunning, parseAnalysisReportBody } from "../analyses";
import { CustomersError, type CustomersSettingsView, type CustomersTestResult } from "../customers/desk";
import { buildCustomersOverview, type CustomersOverview, type ProjectCustomers } from "../customers/overview";
import type { Decision, Exploration, ExplorationMockup, Idea, Mission, MissionAttachment, Project } from "../domain/types";
import { type AnalysisRequest, type ExplorationActivity, ExplorationError, explorationNextAction, type ExplorationNextAction, type MissionDraftInput, type PlanInput } from "../explorations";
import type { CommandResult } from "../orchestrator";
import { RevisionConflictError } from "../store/store";
import { hasApplyButton, latestUnblockPlan, type UnblockApplication, type UnblockPlan, unblockPlanApplicability, type UnblockPlanView, unblockPlanView } from "../unblock-plan";
import { GrowthService } from "./growth";
import { NotFoundError, type PlanCommand, ValidationError } from "./shared";
import type { ExplorationView, OwnerExploration } from "./views";

/** What a project's open work is called, by the first word of its scope (`PlanDesk`). */
const PLAN_WORK: Record<string, string> = {
  audit: "Audit",
  backlog: "Backlog",
  coach: "Business Coach",
  coordination: "Merge plan",
  deliverables: "Deliverables",
  documentation: "Documentation review",
  "flag-groups": "Feature flag groups",
  flags: "Missing feature flags",
  "release-notes": "Release notes",
};

/** Explorations, analyses, marathon briefs and the Customers screens. */
export abstract class ExplorationService extends GrowthService {
  // Defined further down the chain.
  abstract answerDecision(ownerId: string, decisionId: string, answer: { optionId?: string; text?: string; allowanceUsd?: number }): Promise<{ project: Project; decision: Decision; result: CommandResult }>;

  /**
   * What the project waits for on the owner's Claude plan, beyond its missions
   * and explorations, which say it on their own screen.
   */
  async planWork(projectId: string): Promise<{ label: string; message: string }[]> {
    const pending = await this.orchestrator.plan.pending(projectId);
    return pending
      .filter((task) => !/^(mission|exploration|friction):/.test(task.scope))
      .map((task) => ({ label: PLAN_WORK[task.scope.split(":")[0]] ?? roleDisplayName(task.role ?? "coordinator"), message: task.message }));
  }

  /** A command of the owner on an exploration that takes the Explorer (`command`). */
  protected async explorerCommand<T>(name: PlanCommand, field: string, project: Project, number: number, args: (string | number | undefined)[], work: () => Promise<T>): Promise<T> {
    return this.exploring(field, async () => {
      const exploration = await this.orchestrator.explorations.get(project, number);
      if (exploration.notice) await this.orchestrator.explorations.notice(project, number, undefined);
      // Another section or direction is another request, not the one already waiting.
      const given = args.filter((arg) => arg !== undefined && arg !== "");
      const asked = given.length ? `:${createHash("sha256").update(JSON.stringify(given)).digest("hex").slice(0, 16)}` : "";
      return this.command(name, { project, scope: `exploration:${exploration.id}:${name}${asked}`, role: "explorer", args: [project.ownerId, project.slug, number, ...args] }, work);
    });
  }

  /** Runs an exploration command, reporting the Explorer's refusals as validation errors on `field`. */
  async exploring<T>(field: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ExplorationError) {
        if (error.message === "Exploration not found" || error.message === "Idea not found" || error.message === "Mockup not found") throw new NotFoundError(error.message);
        throw new ValidationError(error.message, field);
      }
      if (error instanceof Error && error.name === "CommandError") throw new ValidationError(error.message, field);
      throw error;
    }
  }

  /** Every exploration of the owner's projects, most recently updated first, each with its project, activity and next action. */
  async allExplorations(ownerId: string): Promise<OwnerExploration[]> {
    const projects = await this.store.listProjects(ownerId);
    const byId = new Map(projects.map((project) => [project.id, project]));
    const listed = await this.store.listExplorationListings([...byId.keys()]);
    return listed.flatMap((exploration) => {
      const project = byId.get(exploration.projectId ?? "");
      if (!project) return [];
      return [
        {
          ...exploration,
          projectName: project.name,
          projectSlug: project.slug,
          activity: this.orchestrator.explorations.activity({ messages: exploration.messages as Exploration["messages"], pending: exploration.pending, analysis: exploration.analysis as Exploration["analysis"], failure: exploration.failure }),
          nextAction: explorationNextAction(exploration),
        },
      ];
    });
  }

  async explorations(ownerId: string, slug: string): Promise<{ project: Project; explorations: Array<Exploration & { activity?: ExplorationActivity; nextAction?: ExplorationNextAction }> }> {
    const project = await this.project(ownerId, slug);
    const [stored, ideas] = await Promise.all([this.store.listExplorations(project.id), this.store.listIdeas([project.id])]);
    const kept = new Set(ideas.map((idea) => idea.exploration.id));
    const explorations = stored.filter((exploration) => !exploration.background).map((exploration) => ({
      ...exploration,
      activity: this.orchestrator.explorations.activity(exploration),
      nextAction: explorationNextAction({ ...exploration, keptAsIdea: kept.has(exploration.id) }),
    }));
    return { project, explorations };
  }

  /**
   * One exploration, with whether the Explorer is writing an answer right
   * now, and its deep analysis: Claude Code's progress while one runs, else
   * whether one can be launched, on which model by default and at what
   * likely cost. An analysis that never reported is settled here.
   */
  async exploration(ownerId: string, slug: string, number: number): Promise<ExplorationView> {
    const project = await this.project(ownerId, slug);
    const desk = this.orchestrator.explorations;
    let exploration = await this.exploring("exploration", () => desk.get(project, number));
    exploration = await desk.settleAnalysis(project, exploration).catch(() => exploration);
    const running = analysisRunning(exploration.analysis, this.now());
    const label = desk.analysisLabel(exploration.analysis);
    const analysis: ExplorationView["analysis"] = running
      ? { canLaunch: false, label, progress: await desk.analysisProgress(exploration) }
      : desk.canAnalyze(project) && exploration.status === "open"
        ? await (async () => {
            const model = desk.analysisModel(project);
            return { canLaunch: true, label, model, estimate: await desk.analysisEstimate(project, model).catch(() => ({})) };
          })()
        : { canLaunch: false, label };
    const idea = (await this.store.listIdeas([project.id])).find((candidate) => candidate.exploration.id === exploration.id);
    const unblock = await this.explorationUnblockPlan(exploration);
    const deleteRefusal = desk.deleteRefusal(exploration, Boolean(idea));
    const waiting = (await this.orchestrator.plan.pending(project.id)).find((task) => task.scope.startsWith(`exploration:${exploration.id}:`))?.message;
    return {
      ...(unblock ? { unblock } : {}),
      ...(waiting ? { waiting } : {}),
      project,
      exploration,
      answering: desk.isAnswering(exploration),
      activity: desk.activity(exploration),
      nextAction: explorationNextAction({ ...exploration, keptAsIdea: Boolean(idea) }),
      ...(idea ? { idea: { id: idea.id } } : {}),
      canDelete: !deleteRefusal,
      ...(deleteRefusal ? { deleteRefusal } : {}),
      analysis,
    };
  }

  /** The exploration's latest unblock plan, checked against its decision and mission as they are now; only with the `unblock-plan` flag on. */
  private async explorationUnblockPlan(exploration: Exploration): Promise<UnblockPlanView | undefined> {
    const latest = exploration.diagnosis && unblockPlanEnabled() ? latestUnblockPlan(exploration.messages) : undefined;
    if (!latest) return undefined;
    return unblockPlanView(exploration, latest, await this.unblockBasis(exploration.projectId, latest.plan.decisionId));
  }

  /** The plan's decision and the mission it blocks, as they are now. */
  private async unblockBasis(projectId: string, decisionId: string): Promise<{ decision?: Decision; mission?: Mission }> {
    const decision = await this.store.getDecision(decisionId);
    if (!decision || decision.projectId !== projectId) return {};
    const mission = decision.missionId ? await this.store.getMission(decision.missionId) : undefined;
    return { decision, ...(mission ? { mission } : {}) };
  }

  /**
   * Applies the unblock plan an Explorer message carries, on the owner's
   * click: rechecks that its decision is still open, the mission still
   * blocked on it and the pull request's head unchanged, then answers the
   * decision through `answerDecision` with the plan's option and text
   * (another_round's instructions reach the developer as feedback).
   * follow_up_mission answers no decision: it goes through
   * `draftUnblockFollowUp` and the owner's conversion of the draft.
   * merge_as_is and needs_human have nothing to apply: Kairen never merges.
   */
  async applyUnblockPlan(ownerId: string, slug: string, number: number, messageId: string): Promise<{ project: Project; result: CommandResult }> {
    const { project, plan, application } = await this.applicableUnblockPlan(ownerId, slug, number, messageId);
    if (application.kind === "draft") throw new ValidationError("A follow-up mission goes through its draft: prepare it, review it, then create it", "unblock");
    if (application.kind !== "answer") throw new ValidationError("This plan has nothing to apply: the move is yours", "unblock");
    const { result } = await this.answerDecision(ownerId, plan.decisionId, { optionId: application.optionId, ...(application.text ? { text: application.text } : {}) });
    return { project, result };
  }

  /**
   * follow_up_mission, on the owner's confirmed click: drafts the follow-up
   * mission in the diagnosis exploration from the plan's instructions, after
   * the same rechecks as `applyUnblockPlan`. Nothing is created and the
   * decision stays open: the mission exists only once the owner reviews the
   * draft and converts it (`convertExploration`).
   */
  async draftUnblockFollowUp(ownerId: string, slug: string, number: number, messageId: string): Promise<{ project: Project; exploration: Exploration }> {
    const { application } = await this.applicableUnblockPlan(ownerId, slug, number, messageId);
    if (application.kind !== "draft") throw new ValidationError("Only a follow_up_mission plan drafts a mission", "unblock");
    return this.draftExplorationMission(ownerId, slug, number, application.direction);
  }

  /** The plan an Explorer message carries, rechecked against its decision and mission as they are now; throws when it no longer applies. */
  private async applicableUnblockPlan(ownerId: string, slug: string, number: number, messageId: string): Promise<{ project: Project; plan: UnblockPlan; application: UnblockApplication }> {
    if (!unblockPlanEnabled()) throw new ValidationError("Unblock plans are not enabled", "unblock");
    const project = await this.project(ownerId, slug);
    const exploration = await this.exploring("exploration", () => this.orchestrator.explorations.get(project, number));
    const plan = exploration.diagnosis ? exploration.messages.find((message) => message.id === messageId)?.unblockPlan : undefined;
    if (!plan) throw new NotFoundError("Unblock plan not found");
    if (!hasApplyButton(plan)) throw new ValidationError("This plan has nothing to apply: the move is yours", "unblock");
    const applicability = unblockPlanApplicability(plan, await this.unblockBasis(project.id, plan.decisionId));
    if (!applicability.ok) throw new ValidationError(applicability.reason, "unblock");
    return { project, plan, application: applicability.application };
  }

  /** Starts the deep analysis the owner approved; its report lands in the conversation when the runner posts it. */
  async launchExplorationAnalysis(ownerId: string, slug: string, number: number, request: AnalysisRequest): Promise<{ project: Project; exploration: Exploration }> {
    const project = await this.project(ownerId, slug);
    return { project, exploration: await this.exploring("analysis", () => this.orchestrator.explorations.launchAnalysis(project, number, request, ownerId)) };
  }

  async declineExplorationAnalysis(ownerId: string, slug: string, number: number, messageId: string): Promise<{ project: Project; exploration: Exploration }> {
    const project = await this.project(ownerId, slug);
    return { project, exploration: await this.exploring("analysis", () => this.orchestrator.explorations.declineAnalysis(project, number, messageId)) };
  }

  /**
   * The task Kairen's runner fetches for a deep analysis
   * (`GET /api/runner/analysis`). Not an owner's request: the runner proves
   * the dispatch with the token Kairen made for it.
   */
  async runnerAnalysisTask(token: string | undefined, explorationId: string, dispatchId: string): Promise<{ outcome: "unauthorized" | "gone" | "invalid" } | { outcome: "ok"; brief: string }> {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(explorationId) || !/^[A-Za-z0-9-]{8,64}$/.test(dispatchId)) return { outcome: "invalid" };
    return this.orchestrator.explorations.analysisTask(token, explorationId, dispatchId);
  }

  /** The task Kairen's runner fetches for QA or Code Review on Claude Code (`GET /api/runner/verdict`). */
  async runnerVerdictTask(token: string | undefined, missionId: string, dispatchId: string): Promise<{ outcome: "unauthorized" | "gone" | "invalid" } | { outcome: "ok"; brief: string }> {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(missionId) || !/^[A-Za-z0-9-]{8,64}$/.test(dispatchId)) return { outcome: "invalid" };
    return this.orchestrator.verdictTask(token, missionId, dispatchId);
  }

  /** QA's or Code Review's verdict from Claude Code, or why there is none (`POST /api/runner/verdict`): the mission's next pass applies it, started at once. */
  async recordVerdictReport(token: string | undefined, body: unknown, options: { defer?: (task: () => Promise<void>) => void } = {}): Promise<"accepted" | "invalid" | "unauthorized" | "gone"> {
    let report;
    try {
      report = parseAnalysisReportBody(body);
    } catch (error) {
      if (error instanceof AnalysisError) return "invalid";
      throw error;
    }
    const outcome = await this.orchestrator.recordVerdictReport(token, report);
    if (outcome === "accepted") {
      const advance = () => this.orchestrator.advanceMission(report.explorationId);
      if (options.defer) options.defer(advance);
      else await advance();
    }
    return outcome;
  }

  /** A screenshot QA took of the application (`POST /api/runner/verdict/screenshots`). */
  async recordVerdictScreenshot(
    token: string | undefined,
    shot: { missionId: string; dispatchId: string; name: string; bytes: Uint8Array },
    store: (name: string, bytes: Uint8Array, contentType: string) => Promise<string>,
  ): Promise<"accepted" | "invalid" | "unauthorized" | "gone"> {
    return this.orchestrator.recordVerdictScreenshot(token, shot, store);
  }

  /** A deep analysis's report, or why there is none, posted by Kairen's runner (`POST /api/runner/analysis`). */
  async recordAnalysisReport(token: string | undefined, body: unknown, options: { defer?: (task: () => Promise<void>) => void } = {}): Promise<"accepted" | "invalid" | "unauthorized" | "gone"> {
    let report;
    try {
      report = parseAnalysisReportBody(body);
    } catch (error) {
      if (error instanceof AnalysisError) return "invalid";
      throw error;
    }
    const outcome = await this.orchestrator.explorations.recordAnalysisReport(token, report);
    if (outcome === "accepted") {
      // What an extension does with the report; after the runner's answer when the caller can defer it.
      const deliver = () => this.orchestrator.explorations.deliverAnalysis(report.explorationId);
      if (options.defer) options.defer(deliver);
      else await deliver();
    }
    return outcome;
  }

  /** The project's customers connection as its settings show it. */
  async customersSettings(ownerId: string, slug: string): Promise<{ project: Project; customers: CustomersSettingsView }> {
    const project = await this.project(ownerId, slug);
    return { project, customers: this.customers.settings(project) };
  }

  /**
   * Sets the project's customers connection: the application's base URL and a
   * name in KAIREN_CUSTOMERS_TOKENS. Empty values clear them.
   */
  async setCustomersConnection(ownerId: string, slug: string, input: { url: string; connection: string }): Promise<Project> {
    let url: string | undefined;
    let connection: string | undefined;
    try {
      url = this.customers.checkBaseUrl(input.url);
      connection = this.customers.checkConnection(input.connection);
    } catch (error) {
      if (error instanceof CustomersError) throw new ValidationError(error.message, error.field);
      throw error;
    }
    for (let attempt = 0; ; attempt += 1) {
      const project = await this.project(ownerId, slug);
      const settings = { ...project.settings };
      if (url) settings.customersUrl = url;
      else delete settings.customersUrl;
      if (connection) settings.customersConnection = connection;
      else delete settings.customersConnection;
      try {
        return await this.store.updateProject({ ...project, settings, updatedAt: this.now() });
      } catch (error) {
        if (!(error instanceof RevisionConflictError) || attempt >= 3) throw error;
      }
    }
  }

  /** Calls the project's customers route with its connection. */
  async testCustomersConnection(ownerId: string, slug: string): Promise<CustomersTestResult> {
    return this.customers.test(await this.project(ownerId, slug));
  }

  /** One project's customers, or why there are none to show. */
  async projectCustomers(ownerId: string, slug: string): Promise<{ project: Project; result: ProjectCustomers }> {
    const project = await this.project(ownerId, slug);
    return { project, result: await this.customers.load(project) };
  }

  /** Every active project's customers, read in parallel: one application failing leaves the others shown. */
  async customersOverview(ownerId: string): Promise<CustomersOverview> {
    const projects = (await this.store.listProjects(ownerId)).filter((project) => project.status !== "archived").sort((a, b) => a.name.localeCompare(b.name));
    return buildCustomersOverview(await Promise.all(projects.map((project) => this.customers.load(project))));
  }

  /** One mockup the Explorer drew in an exploration, to serve on its own URL. */
  async explorationMockup(ownerId: string, slug: string, number: number, mockupId: string): Promise<ExplorationMockup> {
    const project = await this.project(ownerId, slug);
    return this.exploring("exploration", () => this.orchestrator.explorations.mockup(project, number, mockupId));
  }

  /** Opens an exploration with its first question; `answerExploration` writes the reply. */
  async startExploration(ownerId: string, slug: string, text: string, attachments: MissionAttachment[] = []): Promise<{ project: Project; exploration: Exploration }> {
    const project = await this.project(ownerId, slug);
    return { project, exploration: await this.exploring("question", () => this.orchestrator.explorations.start(project, text, ownerId, attachments)) };
  }

  async askExploration(ownerId: string, slug: string, number: number, text: string, attachments: MissionAttachment[] = []): Promise<{ project: Project; exploration: Exploration }> {
    const project = await this.project(ownerId, slug);
    return { project, exploration: await this.exploring("question", () => this.orchestrator.explorations.ask(project, number, text, attachments)) };
  }

  /** Writes the Explorer's reply to the last question, if one is awaited. Takes as long as the model does. */
  async answerExploration(ownerId: string, slug: string, number: number): Promise<{ project: Project; exploration: Exploration }> {
    const project = await this.project(ownerId, slug);
    return { project, exploration: await this.exploring("question", () => this.orchestrator.explorations.answer(project, number)) };
  }

  async draftExplorationMission(ownerId: string, slug: string, number: number, direction?: string): Promise<{ project: Project; exploration: Exploration }> {
    const project = await this.project(ownerId, slug);
    return { project, exploration: await this.explorerCommand("draftExplorationMission", "draft", project, number, [direction], () => this.orchestrator.explorations.draft(project, number, direction)) };
  }

  /** Hands the reviewed draft to the ordinary intake: the Product Owner refines it like any request. */
  async convertExploration(ownerId: string, slug: string, number: number, draft: MissionDraftInput): Promise<{ project: Project; exploration: Exploration; mission?: Mission }> {
    const project = await this.project(ownerId, slug);
    if (project.status !== "active") throw new ValidationError(`${project.name} is ${project.status}; reactivate it in settings first`, "request");
    const result = await this.exploring("request", () => this.orchestrator.explorations.convert(project, number, draft, ownerId));
    return { project, ...result };
  }

  /** The Explorer cuts the agreed MVP into ordered missions; nothing is created until `convertExplorationPlan`. */
  async draftExplorationPlan(ownerId: string, slug: string, number: number, direction?: string): Promise<{ project: Project; exploration: Exploration }> {
    if (!mvpPlanEnabled()) throw new ValidationError("MVP plans are not enabled", "plan");
    const project = await this.project(ownerId, slug);
    return { project, exploration: await this.explorerCommand("draftExplorationPlan", "plan", project, number, [direction], () => this.orchestrator.explorations.draftPlan(project, number, direction)) };
  }

  /** Creates the reviewed plan's missions, in order, each through the ordinary intake. */
  async convertExplorationPlan(ownerId: string, slug: string, number: number, plan: PlanInput): Promise<{ project: Project; exploration: Exploration; missions: Mission[] }> {
    if (!mvpPlanEnabled()) throw new ValidationError("MVP plans are not enabled", "plan");
    const project = await this.project(ownerId, slug);
    if (project.status !== "active") throw new ValidationError(`${project.name} is ${project.status}; reactivate it in settings first`, "plan");
    const result = await this.exploring("plan", () => this.orchestrator.explorations.convertPlan(project, number, plan, ownerId));
    return { project, ...result };
  }

  private async marathonDesk<T>(ownerId: string, slug: string, work: (project: Project) => Promise<T>): Promise<{ project: Project } & T> {
    if (!marathonEnabled()) throw new ValidationError("Marathons are not enabled", "marathon");
    const project = await this.project(ownerId, slug);
    return { project, ...(await this.exploring("marathon", () => work(project))) };
  }

  /** The Explorer writes the marathon brief; sections the owner edited are kept. */
  async draftMarathonBrief(ownerId: string, slug: string, number: number, direction?: string): Promise<{ project: Project; exploration: Exploration }> {
    return this.marathonDesk(ownerId, slug, async (project) => ({ exploration: await this.explorerCommand("draftMarathonBrief", "marathon", project, number, [direction], () => this.orchestrator.explorations.draftMarathon(project, number, direction)) }));
  }

  async saveMarathonSection(ownerId: string, slug: string, number: number, key: string, body: string): Promise<{ project: Project; exploration: Exploration }> {
    return this.marathonDesk(ownerId, slug, async (project) => ({ exploration: await this.orchestrator.explorations.saveMarathonSection(project, number, key, body) }));
  }

  async reviseMarathonSection(ownerId: string, slug: string, number: number, key: string, instruction: string): Promise<{ project: Project; exploration: Exploration }> {
    return this.marathonDesk(ownerId, slug, async (project) => ({ exploration: await this.explorerCommand("reviseMarathonSection", "marathon", project, number, [key, instruction], () => this.orchestrator.explorations.reviseMarathonSection(project, number, key, instruction)) }));
  }

  async acceptMarathonRevision(ownerId: string, slug: string, number: number, key: string): Promise<{ project: Project; exploration: Exploration }> {
    return this.marathonDesk(ownerId, slug, async (project) => ({ exploration: await this.orchestrator.explorations.acceptMarathonRevision(project, number, key) }));
  }

  async discardMarathonRevision(ownerId: string, slug: string, number: number): Promise<{ project: Project; exploration: Exploration }> {
    return this.marathonDesk(ownerId, slug, async (project) => ({ exploration: await this.orchestrator.explorations.discardMarathonRevision(project, number) }));
  }

  async challengeMarathonBrief(ownerId: string, slug: string, number: number): Promise<{ project: Project; exploration: Exploration }> {
    return this.marathonDesk(ownerId, slug, async (project) => ({ exploration: await this.explorerCommand("challengeMarathonBrief", "marathon", project, number, [], () => this.orchestrator.explorations.challengeMarathon(project, number)) }));
  }

  /** Launches the marathon from its brief, with the model, turn ceiling and continuations the owner confirmed. */
  async launchMarathon(ownerId: string, slug: string, number: number, settings: { model?: string; maxTurns?: number; continuations?: number; maxMinutes?: number; maxHours?: number }): Promise<{ project: Project; exploration: Exploration; mission?: Mission }> {
    return this.marathonDesk(ownerId, slug, async (project) => {
      if (project.status !== "active") throw new ValidationError(`${project.name} is ${project.status}; reactivate it in settings first`, "marathon");
      return this.orchestrator.explorations.launchMarathon(project, number, settings, ownerId);
    });
  }

  /** Opens an exploration holding a marathon brief written outside the conversation, with the screens to carry (`project-launch.ts`). Not behind the `marathon` flag: without it, the exploration offers a mission or a plan. */
  async writeMarathonBrief(ownerId: string, slug: string, input: { title: string; question: string; sections: ReadonlyArray<{ key: string; body: string }>; mockups: readonly ExplorationMockup[] }): Promise<{ project: Project; exploration: Exploration }> {
    const project = await this.project(ownerId, slug);
    return { project, exploration: await this.exploring("marathon", () => this.orchestrator.explorations.writeMarathonBrief(project, input, ownerId)) };
  }

  /**
   * Launches the marathon of a brief written by `writeMarathonBrief`, with
   * the default settings and one attachment per screen it holds. A marathon
   * already launched from it is returned, not launched again.
   */
  async launchMarathonWithScreens(ownerId: string, slug: string, number: number): Promise<{ project: Project; exploration: Exploration; mission?: { id: string; number: number } }> {
    return this.marathonDesk(ownerId, slug, async (project) => {
      if (project.status !== "active") throw new ValidationError(`${project.name} is ${project.status}; reactivate it in settings first`, "marathon");
      const { exploration, mission } = await this.orchestrator.explorations.launchMarathon(project, number, {}, ownerId, { carryMockups: true });
      const launched = mission ? { id: mission.id, number: mission.number } : exploration.marathon?.mission;
      return { exploration, ...(launched && launched.number > 0 ? { mission: launched } : {}) };
    });
  }

  /** Adds an idea to the project, backed by an exploration opened with `question`; no mission is created. */
  async addProjectIdea(ownerId: string, slug: string, input: { title: string; summary: string; question: string }): Promise<{ project: Project; idea: Idea }> {
    const project = await this.project(ownerId, slug);
    const { idea } = await this.exploring("idea", () => this.orchestrator.explorations.keepIdea(project, input, ownerId));
    return { project, idea };
  }

  async archiveExploration(ownerId: string, slug: string, number: number): Promise<{ project: Project; exploration: Exploration }> {
    const project = await this.project(ownerId, slug);
    return { project, exploration: await this.exploring("exploration", () => this.orchestrator.explorations.archive(project, number)) };
  }

  /** Permanent, with its images in the blob store; refused for one converted to a mission or kept as an idea. */
  async deleteExploration(ownerId: string, slug: string, number: number): Promise<{ project: Project; exploration: Exploration }> {
    const project = await this.project(ownerId, slug);
    return { project, exploration: await this.exploring("exploration", () => this.orchestrator.explorations.delete(project, number, this.deleteAttachments)) };
  }

  async reopenExploration(ownerId: string, slug: string, number: number): Promise<{ project: Project; exploration: Exploration }> {
    const project = await this.project(ownerId, slug);
    return { project, exploration: await this.exploring("exploration", () => this.orchestrator.explorations.reopen(project, number)) };
  }
}

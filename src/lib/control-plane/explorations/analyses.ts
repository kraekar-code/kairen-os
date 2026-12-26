import type { AnalysisExtension } from "@/extensions/host";
import { errorMessage } from "@/lib/error-message";
import { unblockPlanEnabled } from "@/lib/feature-flags";
import { DEFAULT_DEVELOPER_MODEL, MODEL_ID_PATTERN } from "../agents/catalog";
import { ANALYSIS_LIMITS, ANALYSIS_MAX_BUDGET_USD, ANALYSIS_QUESTION_CHARS, ANALYSIS_REPORT_GRACE_MS, ANALYSIS_RUN_CHECK_MS, ANALYSIS_RUN_TOLERANCE_MS, ANALYSIS_RUN_WINDOW_MS, analysisBrief, type AnalysisEstimate, analysisEstimate, type AnalysisReport, analysisRunning, checkedAnalysisReport, cleanAngles, reportUnblockPlanJson } from "../analyses";
import type { AgentRole, AgentRun, Exploration, ExplorationAnalysis, ExplorationMessage, Project, TeamAssignment, TokenUsage } from "../domain/types";
import { GitHubError, type GitHubWorkflowRun } from "../github/port";
import { analysisDispatchId, type AnalysisRunner, type AnalysisRunnerInputs, runnerBilling, runnerChoice, runnerDispatchRefusal, runnerLoad, runnerReadiness, runTitleNames } from "../github/runner";
import { foldProgress, PROGRESS_WINDOW_MS, type ProgressBatch, progressToken, progressTokenMatches } from "../runner-progress";
import { parseUnblockPlan, type UnblockPlan } from "../unblock-plan";
import { runnerTokenUsage } from "../usage";
import { ExplorationBase } from "./base";
import { conversationForModel, ExplorationError } from "./shared";

/** What the human asks of a deep analysis, as they left the launch form. */
export interface AnalysisRequest {
  question: string;
  angles: string[];
  /** Empty: the Developer's model when Claude Code holds that seat, else Kairen's default. */
  model?: string;
  /** Dollars; empty: the kind's default (`analysisLimits`). */
  maxBudgetUsd?: number;
  /** The Explorer's message whose proposal this launches, if any. */
  proposal?: string;
  /** An extension's analysis (`AnalysisExtension.kind`); absent: the exploration's question. */
  kind?: string;
  /** What the extension stores on it from the start; absent: `AnalysisExtension.fields`. */
  extra?: Partial<ExplorationAnalysis>;
}

/** What `startExtensionAnalysis` launches, once checked. */
export interface ExtensionAnalysisRequest {
  question: string;
  /** The exploration's title and first message. */
  title: string;
  note: string;
  model?: string;
  maxBudgetUsd?: number;
  /** Carry the analysis on an exploration kept out of the explorations list. */
  background?: boolean;
  extra?: Partial<ExplorationAnalysis>;
}

/** The messages with the proposal of `messageId` marked (or unmarked) with what the human did. */
function withProposalOutcome(messages: readonly ExplorationMessage[], messageId: string | undefined, outcome: "launched" | "declined" | undefined): ExplorationMessage[] {
  return messages.map((message) => {
    if (!messageId || message.id !== messageId || !message.proposal) return message;
    const { outcome: _previous, ...proposal } = message.proposal;
    return { ...message, proposal: outcome ? { ...proposal, outcome } : proposal };
  });
}

/** Deep analyses: proposed in a conversation, run by the runner or an extension. */
export abstract class ExplorationAnalyses extends ExplorationBase {
  /** Adds a kind of analysis (an extension's). */
  addAnalysisKind(extension: AnalysisExtension): void {
    if (this.analysisKinds.has(extension.kind)) throw new Error(`Two extensions add the analysis kind ${extension.kind}`);
    this.analysisKinds.set(extension.kind, extension);
  }

  /** What an analysis is called: its kind's label, or that of any analysis when no extension of this build knows its kind. */
  analysisLabel(analysis: Pick<ExplorationAnalysis, "kind"> | undefined): string {
    return (analysis?.kind ? this.analysisKinds.get(analysis.kind)?.label : undefined) ?? "Deep analysis";
  }

  /** The seat an analysis runs for. */
  private analysisRole(analysis: Pick<ExplorationAnalysis, "kind">): AgentRole {
    return (analysis.kind ? this.analysisKinds.get(analysis.kind)?.role : undefined) ?? "explorer";
  }

  /** A deep analysis can be launched from the project's explorations: Kairen's runner runs them, on its repository. */
  canAnalyze(project: Pick<Project, "repository">): boolean {
    return Boolean(this.options.analysisRunner && project.repository);
  }

  /**
   * The model an analysis runs on unless the human picks another: for an
   * extension's analysis (`kind`), that of the seat it runs for when Claude
   * Code holds it with a model; otherwise the Developer's when Claude Code
   * holds that seat, else Kairen's default for it.
   */
  analysisModel(project: Pick<Project, "team">, kind?: string): string {
    const valid = (seat: TeamAssignment | undefined) => (seat?.agentId === "claude-code" && seat.model && MODEL_ID_PATTERN.test(seat.model) ? seat.model : undefined);
    const seatOf = (role: AgentRole) => valid(project.team.find((assignment) => assignment.role === role));
    const extension = kind ? this.analysisKinds.get(kind) : undefined;
    return (extension ? seatOf(extension.role) : undefined) ?? seatOf("developer") ?? DEFAULT_DEVELOPER_MODEL;
  }

  /** What an analysis on `model` may cost: the project's earlier ones, else the model's price. */
  async analysisEstimate(project: Project, model: string): Promise<AnalysisEstimate> {
    return analysisEstimate(await this.store.listRunUsage(project.id), model, this.options.prices);
  }

  /**
   * Starts a deep analysis the human approved, with the question, angles,
   * model and ceiling as they left them (`proposal`: the Explorer's message
   * it came from, if any). The exploration holds the analysis before the
   * runner is started, so a double click never starts two; a runner that
   * refuses leaves it failed, with nothing to wait for.
   */
  async launchAnalysis(project: Project, number: number, request: AnalysisRequest, actorId: string): Promise<Exploration> {
    const runner = this.requireAnalysisRunner(project);
    const repository = project.repository!;
    const kind = request.kind;
    const extension = kind ? this.analysisKinds.get(kind) : undefined;
    if (kind && !extension) throw new ExplorationError(`Unknown analysis kind: ${kind}`);
    const question = request.question.replace(/\r\n?/g, "\n").trim();
    if (!question) throw new ExplorationError("Say what the analysis should find out");
    if (question.length > ANALYSIS_QUESTION_CHARS) throw new ExplorationError(`Keep the question under ${ANALYSIS_QUESTION_CHARS.toLocaleString("en")} characters`);
    const model = request.model?.trim() || this.analysisModel(project, request.kind);
    if (!MODEL_ID_PATTERN.test(model)) throw new ExplorationError(`“${model}” is not a model id Claude Code takes, such as claude-opus-5-5`);
    const limits = extension?.limits ?? ANALYSIS_LIMITS;
    const budget = request.maxBudgetUsd ?? limits.defaultBudgetUsd;
    if (!Number.isFinite(budget) || budget < 1 || budget > ANALYSIS_MAX_BUDGET_USD) throw new ExplorationError(`Set a ceiling from $1 to $${ANALYSIS_MAX_BUDGET_USD}`);
    const exploration = await this.get(project, number);
    if (exploration.status !== "open") throw new ExplorationError(`Exploration #${exploration.number} is ${exploration.status}; reopen it to analyse further`);
    if (analysisRunning(exploration.analysis, this.now())) throw new ExplorationError("A deep analysis is already running in this exploration; wait for its report");
    // Checked before anything is written: a runner that cannot run it says what to fix.
    const setup = await runnerReadiness(runner, "analyses");
    if (setup.status === "blocked") throw new ExplorationError(setup.message);

    const token = progressToken();
    // A diagnosis's analysis (flag unblock-plan) reads the blocked pull request's head, with its base beside it, and ends with an unblock plan.
    const diagnosed = exploration.diagnosis && unblockPlanEnabled() && !kind ? exploration.diagnosis : undefined;
    const head = diagnosed?.pullRequest;
    const analysis: ExplorationAnalysis = {
      ...(request.extra ?? extension?.fields?.(question)),
      id: this.options.newId(),
      question,
      angles: cleanAngles(request.angles),
      model,
      maxTurns: limits.maxTurns,
      maxBudgetUsd: Math.round(budget * 100) / 100,
      status: "running",
      dispatchId: analysisDispatchId(number),
      tokenHash: token.hash,
      requestedBy: actorId,
      startedAt: this.now(),
      ...(diagnosed ? { diagnosis: head ? { pullRequest: { number: head.number, headSha: head.headSha } } : {} } : {}),
      ...(kind ? { kind } : {}),
    };
    const claimed = await this.mutate(project, number, (current) => {
      if (current.status !== "open") throw new ExplorationError(`Exploration #${current.number} is ${current.status}; reopen it to analyse further`);
      if (analysisRunning(current.analysis, this.now())) throw new ExplorationError("A deep analysis is already running in this exploration; wait for its report");
      return { ...current, messages: withProposalOutcome(current.messages, request.proposal, "launched"), analysis };
    });
    const run = this.analysisRun(project, claimed, analysis);
    await this.store.saveRun({ ...run, status: "dispatched" });

    const inputs: AnalysisRunnerInputs = {
      dispatch_id: analysis.dispatchId,
      repository: `${repository.owner}/${repository.name}`,
      base: head?.baseBranch || repository.defaultBranch,
      exploration_id: claimed.id,
      ...(head ? { pull_request: String(head.number), head_sha: head.headSha } : {}),
      analysis_url: runner.analysisUrl,
      model,
      progress_url: runner.progressUrl ?? "",
      progress_token: token.token,
      billing: runnerBilling(runner, project),
      max_turns: String(analysis.maxTurns),
      max_budget: analysis.maxBudgetUsd.toFixed(2).replace(/\.00$/, ""),
    };
    // A failed count keeps the primary runner, as without a limit.
    const choice = runner.limits?.primaryRuns ? await runnerLoad(runner, Date.parse(this.now())).then((load) => runnerChoice(runner, load), () => undefined) : undefined;
    if (choice) inputs.runner = choice;
    try {
      await runner.github.dispatchWorkflow(runner.config.workflow, runner.config.ref, inputs);
    } catch (error) {
      const reason = (error instanceof GitHubError ? runnerDispatchRefusal(runner.config, error) : undefined) ?? errorMessage(error);
      this.options.logger?.log("warn", "control.analysis_not_started", { projectId: project.id, exploration: number, message: reason });
      // Nothing started: the proposal can be launched again, and the conversation stays as it was.
      await this.mutate(project, number, (current) =>
        current.analysis?.id === analysis.id && current.analysis.status === "running"
          ? { ...current, messages: withProposalOutcome(current.messages, request.proposal, undefined), analysis: { ...current.analysis, status: "failed", failure: reason, finishedAt: this.now() } }
          : undefined,
      );
      await this.store.saveRun({ ...run, status: "failed", error: reason, finishedAt: this.now() });
      throw new ExplorationError(`Kairen could not start the analysis: ${reason}`);
    }
    await this.record(project, claimed, `${this.analysisLabel(analysis)} started in Exploration #${number}: “${question.length > 80 ? `${question.slice(0, 79)}…` : question}”`, undefined, this.analysisRole(analysis));
    return claimed;
  }

  /** Why no analysis can be launched on the project, whatever it asks: no runner, or no repository to read. */
  private requireAnalysisRunner(project: Pick<Project, "repository">): AnalysisRunner {
    const runner = this.options.analysisRunner;
    if (!runner) throw new ExplorationError("Deep analyses run on Kairen's runner, which this deployment does not have");
    if (!project.repository) throw new ExplorationError("A deep analysis reads the project's repository: connect one first");
    return runner;
  }

  /**
   * Opens an exploration for an extension's analysis and launches it there.
   * The exploration starts with a note of what was asked (the Explorer is not
   * asked anything); the report lands in it like any analysis's. `prepare`
   * checks what was asked once the project is known to be analysable; it
   * throws an `ExplorationError`. Nothing is left behind when the analysis
   * cannot start.
   */
  async startExtensionAnalysis(project: Project, kind: string, prepare: () => ExtensionAnalysisRequest, actorId: string): Promise<Exploration> {
    if (!this.analysisKinds.has(kind)) throw new ExplorationError(`Unknown analysis kind: ${kind}`);
    const runner = this.requireAnalysisRunner(project);
    const request = prepare();
    const setup = await runnerReadiness(runner, "analyses");
    if (setup.status === "blocked") throw new ExplorationError(setup.message);
    const at = this.now();
    const number = await this.store.allocateExplorationNumber(project.id);
    const exploration: Exploration = {
      id: this.options.newId(),
      projectId: project.id,
      number,
      title: request.title,
      status: "open",
      ...(request.background ? { background: true } : {}),
      messages: [this.message("explorer", request.note)],
      createdBy: actorId,
      createdAt: at,
      updatedAt: at,
      revision: 1,
    };
    await this.store.createExploration(exploration);
    try {
      return await this.launchAnalysis(project, number, { question: request.question, angles: [], model: request.model, maxBudgetUsd: request.maxBudgetUsd, kind, extra: request.extra ?? {} }, actorId);
    } catch (error) {
      // A launch refused before the runner started leaves no analysis to wait for: the exploration goes too.
      const current = await this.store.getExploration(exploration.id);
      if (!current?.analysis || current.analysis.status === "failed") await this.store.deleteExploration(exploration.id).catch(() => false);
      throw error;
    }
  }

  /** The human does not want the analysis the Explorer proposed under `messageId`. */
  async declineAnalysis(project: Project, number: number, messageId: string): Promise<Exploration> {
    return this.mutate(project, number, (current) => {
      const message = current.messages.find((item) => item.id === messageId);
      if (!message?.proposal) throw new ExplorationError("No deep analysis was proposed there");
      if (message.proposal.outcome) return undefined;
      return { ...current, messages: withProposalOutcome(current.messages, messageId, "declined") };
    });
  }

  /**
   * The runner's side, proven by the dispatch's token: the analysis of the
   * exploration, if it is still `dispatchId` and still waits for its report.
   * `gone` tells the runner to stop: another analysis replaced it, or it ended.
   */
  private async runnerAnalysis(token: string | undefined, explorationId: string, dispatchId: string): Promise<{ outcome: "unauthorized" | "gone" } | { outcome: "ok"; exploration: Exploration; analysis: ExplorationAnalysis }> {
    const exploration = await this.store.getExploration(explorationId);
    const analysis = exploration?.analysis;
    if (!exploration || !analysis || analysis.dispatchId !== dispatchId) return { outcome: "gone" };
    if (!token || !progressTokenMatches(token, analysis.tokenHash)) return { outcome: "unauthorized" };
    if (analysis.status !== "running") return { outcome: "gone" };
    return { outcome: "ok", exploration, analysis };
  }

  /** The task the runner fetches before Claude Code starts (`GET /api/runner/analysis`). */
  async analysisTask(token: string | undefined, explorationId: string, dispatchId: string): Promise<{ outcome: "unauthorized" | "gone" } | { outcome: "ok"; brief: string }> {
    const found = await this.runnerAnalysis(token, explorationId, dispatchId);
    if (found.outcome !== "ok") return found;
    const { exploration, analysis } = found;
    const project = await this.store.getProject(exploration.projectId);
    if (!project || !analysisRunning(analysis, this.now())) return { outcome: "gone" };
    // The images' markers, as the Explorer reads the conversation; earlier reports marked as such.
    const readable = conversationForModel(exploration.messages).map((message, index) => ({ ...message, analysis: exploration.messages[index].analysis }));
    if (analysis.kind) {
      const extension = this.analysisKinds.get(analysis.kind);
      return extension ? { outcome: "ok", brief: extension.brief(project, analysis) } : { outcome: "gone" };
    }
    return { outcome: "ok", brief: analysisBrief(project, exploration, analysis, readable) };
  }

  /** A batch of Claude Code's progress on the exploration's analysis (`POST /api/runner/progress`). */
  async recordAnalysisProgress(token: string | undefined, batch: ProgressBatch): Promise<"accepted" | "unauthorized" | "gone"> {
    if (!batch.explorationId) return "gone";
    const { exploration, progress } = await this.store.getExplorationWithAnalysisProgress(batch.explorationId);
    const analysis = exploration?.analysis;
    if (!analysis || analysis.dispatchId !== batch.dispatchId) return "gone";
    if (!token || !progressTokenMatches(token, analysis.tokenHash)) return "unauthorized";
    const now = this.now();
    if (analysis.status !== "running" || Date.parse(now) - Date.parse(analysis.startedAt) > PROGRESS_WINDOW_MS) return "gone";
    await this.store.saveAnalysisProgress(foldProgress(progress, batch, now));
    return "accepted";
  }

  /** What Claude Code's progress on the exploration's analysis shows, when it has reported any. */
  async analysisProgress(exploration: Pick<Exploration, "id" | "analysis">) {
    const progress = exploration.analysis ? await this.store.getAnalysisProgress(exploration.id) : undefined;
    return progress && progress.dispatchId === exploration.analysis?.dispatchId ? progress : undefined;
  }

  /** The report the runner posts when the analysis ends (`POST /api/runner/analysis`): it lands in the conversation, and its cost on the analysis's run. */
  async recordAnalysisReport(token: string | undefined, report: AnalysisReport): Promise<"accepted" | "unauthorized" | "gone"> {
    const found = await this.runnerAnalysis(token, report.explorationId, report.dispatchId);
    if (found.outcome !== "ok") return found.outcome;
    const project = await this.store.getProject(found.exploration.projectId);
    if (!project) return "gone";
    const usage = runnerTokenUsage(report.usage, this.options.prices);
    const diagnosis = found.exploration.diagnosis;
    const kind = found.analysis.kind;
    const extension = kind ? this.analysisKinds.get(kind) : undefined;
    if (kind && !extension) {
      const reason = `This Kairen has no extension that reads this report (analysis kind: ${kind}).`;
      await this.finishAnalysis(project, found.exploration.number, found.analysis, { outcome: "failed", reason, runUrl: report.runUrl }, usage);
      return "accepted";
    }
    // What the report must hold depends on the analysis: the seven sections, a diagnosis's unblock action, or an extension's sections and payload.
    const checked = checkedAnalysisReport(report, { diagnosis: Boolean(found.analysis.diagnosis && diagnosis), ...(extension ? { sections: extension.sections } : {}) });
    if (checked.outcome === "succeeded" && checked.report && extension) {
      const accepted = extension.accept(checked.report, { project, analysis: found.analysis, commitSha: report.commitSha, now: this.now() });
      if ("refused" in accepted) {
        await this.finishAnalysis(project, found.exploration.number, found.analysis, { outcome: "failed", reason: accepted.refused, runUrl: report.runUrl }, usage);
        return "accepted";
      }
      await this.finishAnalysis(project, found.exploration.number, found.analysis, { ...checked, report: accepted.report }, usage, undefined, accepted.extra);
      return "accepted";
    }
    if (checked.outcome === "succeeded" && checked.report && found.analysis.diagnosis && diagnosis) {
      // A diagnosis's report also needs its 'Unblock action'; a plan that does not parse leaves the report, without Appliquer.
      const plan = parseUnblockPlan(reportUnblockPlanJson(checked.report), { decisionId: diagnosis.decisionId, headSha: found.analysis.diagnosis.pullRequest?.headSha ?? diagnosis.pullRequest?.headSha });
      if (!plan.ok) this.options.logger?.log("warn", "control.unblock_plan_rejected", { projectId: project.id, exploration: found.exploration.number, reason: plan.reason });
      await this.finishAnalysis(project, found.exploration.number, found.analysis, checked, usage, plan.ok ? plan.plan : undefined);
      return "accepted";
    }
    await this.finishAnalysis(project, found.exploration.number, found.analysis, checked, usage);
    return "accepted";
  }

  /**
   * An analysis that will not report: its run on the runner ended without
   * the report reaching Kairen, or it is past the time any run takes.
   * Failed, said in the conversation. The exploration as it is otherwise.
   * Called when the exploration is read.
   */
  async settleAnalysis(project: Project, exploration: Exploration): Promise<Exploration> {
    const analysis = exploration.analysis;
    if (!analysis || analysis.status !== "running") return exploration;
    if (!analysisRunning(analysis, this.now())) {
      return this.finishAnalysis(project, exploration.number, analysis, {
        outcome: "failed",
        reason: "Kairen's runner never reported back: the run did not start, or it stopped before its report. Its page on the runner repository's Actions tab says why.",
      });
    }
    const ended = await this.endedAnalysisRun(analysis);
    if (!ended) return exploration;
    return this.finishAnalysis(project, exploration.number, analysis, {
      outcome: "failed",
      reason: `Kairen's runner ended its run (${ended.conclusion ?? "no conclusion"}) and its report never reached Kairen. The run's page says what happened; if its "Report to Kairen" step passed, the runner could not reach Kairen at the address it was given (KAIREN_PUBLIC_URL, else Vercel's production domain).`,
      runUrl: ended.url,
    });
  }

  /**
   * The analysis's run on the runner, once GitHub says it has completed and
   * a report it posted would have landed; undefined while it runs, when
   * Kairen cannot see it, or when Kairen asked GitHub less than
   * `ANALYSIS_RUN_CHECK_MS` ago (the page refreshes every few seconds).
   */
  private async endedAnalysisRun(analysis: ExplorationAnalysis): Promise<GitHubWorkflowRun | undefined> {
    const runner = this.options.analysisRunner;
    if (!runner) return undefined;
    const now = Date.parse(this.now());
    const checked = this.analysisRunChecks.get(analysis.id);
    if (checked !== undefined && now - checked < ANALYSIS_RUN_CHECK_MS) return undefined;
    this.analysisRunChecks.set(analysis.id, now);
    const started = Date.parse(analysis.startedAt);
    const from = new Date(started - ANALYSIS_RUN_TOLERANCE_MS).toISOString();
    const until = new Date(started + ANALYSIS_RUN_WINDOW_MS).toISOString();
    let run: GitHubWorkflowRun | undefined;
    try {
      run = (await runner.github.listWorkflowRuns(from, 100, runner.config.workflow, until)).find((candidate) => runTitleNames(candidate.title, analysis.dispatchId));
    } catch (error) {
      this.options.logger?.log("warn", "control.analysis_run_unreadable", { analysisId: analysis.id, message: errorMessage(error) });
      return undefined;
    }
    if (run?.status !== "completed" || now - Date.parse(run.updatedAt) < ANALYSIS_REPORT_GRACE_MS) return undefined;
    return run;
  }

  /**
   * Ends the analysis with the runner's report, or why there is none: a
   * message in the conversation (before a question still waiting for its
   * answer, which keeps its place last), the analysis's status, and its run
   * with what it cost. Once only: a report for an analysis that already
   * ended changes nothing.
   */
  private async finishAnalysis(
    project: Project,
    number: number,
    analysis: ExplorationAnalysis,
    result: Pick<AnalysisReport, "outcome" | "report" | "reason" | "runUrl">,
    usage?: TokenUsage,
    unblockPlan?: UnblockPlan,
    /** What a report that succeeded adds to the analysis: an extension's (`AnalysisExtension.accept`). */
    extra: Partial<ExplorationAnalysis> = {},
  ): Promise<Exploration> {
    this.analysisRunChecks.delete(analysis.id);
    const now = this.now();
    const failed = result.outcome === "failed";
    const reason = result.reason ?? "The runner gave no reason.";
    let finished = false as boolean;
    const exploration = await this.mutate(project, number, (latest) => {
      finished = false;
      if (latest.analysis?.id !== analysis.id || latest.analysis.status !== "running") return undefined;
      finished = true;
      const meta = { id: analysis.id, question: analysis.question, ...(failed ? { failed: true } : {}), ...(usage?.costUsd !== undefined ? { costUsd: usage.costUsd } : {}), ...(result.runUrl ? { runUrl: result.runUrl } : {}) };
      const message = this.message("explorer", failed ? `The deep analysis could not finish: ${reason}` : (result.report ?? ""), { analysis: meta, runId: analysis.id, ...(!failed && unblockPlan ? { unblockPlan } : {}) });
      let at = latest.messages.length;
      while (at > 0 && latest.messages[at - 1].author === "human") at -= 1;
      return {
        ...latest,
        messages: [...latest.messages.slice(0, at), message, ...latest.messages.slice(at)],
        analysis: { ...latest.analysis, ...(failed ? { failure: reason } : extra), status: failed ? "failed" : "succeeded", finishedAt: now, ...(result.runUrl ? { runUrl: result.runUrl } : {}) },
      };
    });
    if (!finished) return exploration;
    const run = this.analysisRun(project, exploration, analysis);
    await this.store.saveRun({
      ...run,
      status: failed ? "failed" : "succeeded",
      ...(failed ? { error: reason } : { summary: `Report: ${analysis.question.length > 80 ? `${analysis.question.slice(0, 79)}…` : analysis.question}` }),
      ...(usage ? { usage } : {}),
      ...(result.runUrl ? { externalUrl: result.runUrl } : {}),
      finishedAt: now,
    });
    if (analysis.kind) await this.analysisKinds.get(analysis.kind)?.ended?.(project, exploration.id);
    const label = this.analysisLabel(analysis);
    await this.record(project, exploration, failed ? `${label} failed in Exploration #${number}: ${reason}` : `${label} reported in Exploration #${number}`, undefined, this.analysisRole(analysis));
    return exploration;
  }

  /** What follows a report that was stored, once the runner has its answer; never throws. */
  async deliverAnalysis(explorationId: string): Promise<void> {
    try {
      const kind = (await this.store.getExploration(explorationId))?.analysis?.kind;
      if (kind) await this.analysisKinds.get(kind)?.delivered?.(explorationId);
    } catch (error) {
      this.options.logger?.log("error", "control.analysis_delivery_failed", { explorationId, message: errorMessage(error) });
    }
  }

  /** An analysis's own agent run, by Claude Code on the runner (`isAnalysisRun`), holding what it cost. */
  private analysisRun(project: Pick<Project, "id">, exploration: Pick<Exploration, "id" | "number">, analysis: ExplorationAnalysis): AgentRun {
    return {
      id: analysis.id,
      projectId: project.id,
      explorationId: exploration.id,
      role: this.analysisRole(analysis),
      agentId: "claude-code",
      model: analysis.model,
      status: "dispatched",
      activity: `${this.analysisLabel(analysis)} for Exploration #${exploration.number}`,
      startedAt: analysis.startedAt,
    };
  }
}

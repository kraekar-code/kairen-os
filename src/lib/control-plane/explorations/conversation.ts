import { errorMessage } from "@/lib/error-message";
import { unblockPlanEnabled } from "@/lib/feature-flags";
import { type ExplorationInput, EXPLORER_IMAGES, EXPLORER_MORE_FILES, type MockupInput, type RepositoryFile } from "../agents/contracts";
import { drawWithProductDesign } from "../agents/draw-mockup";
import type { ResolvedAgent } from "../agents/runtime";
import { normalizeProposal } from "../analyses";
import { designSkillsFor } from "../design-skills";
import { designSystemOf } from "../design-system";
import { type MockupDraft, normalizeMockups } from "../domain/mockups";
import type { AgentRun, Exploration, ExplorationDiagnosis, MissionAttachment, Project } from "../domain/types";
import { isNoisePath } from "../github/port";
import { PlanPendingError } from "../plan-tasks";
import { parseUnblockPlan } from "../unblock-plan";
import { ExplorationAnalyses } from "./analyses";
import { EXPLORER_DOSSIER_FILES } from "./questions";
import { citedPaths, EXPLORER_TREE_DEPTH, EXPLORER_TREE_LIMIT, filesForDrawing, importedPaths, readingBudget, readRepositoryFiles } from "./repository-files";
import { conversationForModel, digests, ExplorationError, explorationImages, fallbackTitle } from "./shared";

/** The conversation: questions, answers and mockups. */
export abstract class ExplorationConversation extends ExplorationAnalyses {
  /** Opens an exploration with its first question. The answer is written by `answer`. */
  async start(project: Project, text: string, actorId: string, attachments: readonly MissionAttachment[] = [], diagnosis?: ExplorationDiagnosis): Promise<Exploration> {
    const question = this.question(text, attachments);
    const at = this.now();
    const number = await this.store.allocateExplorationNumber(project.id);
    const exploration: Exploration = {
      id: this.options.newId(),
      projectId: project.id,
      number,
      title: "",
      status: "open",
      messages: [question],
      ...(diagnosis ? { diagnosis } : {}),
      createdBy: actorId,
      createdAt: at,
      updatedAt: at,
      revision: 1,
    };
    await this.store.createExploration(exploration);
    return exploration;
  }

  /** Adds the human's next message. Refused while the Explorer is still answering the previous one. */
  async ask(project: Project, number: number, text: string, attachments: readonly MissionAttachment[] = []): Promise<Exploration> {
    const question = this.question(text, attachments);
    return this.mutate(project, number, (current) => {
      if (current.status !== "open") throw new ExplorationError(`Exploration #${current.number} is ${current.status}; reopen it to continue`);
      if (this.isAnswering(current)) throw new ExplorationError("The Explorer is still answering; wait for its reply");
      // A new question makes an earlier draft stale: the conversation may have moved on.
      return { ...current, messages: [...current.messages, question], draft: undefined, failure: undefined };
    });
  }

  /**
   * Writes the Explorer's answer to the last human message, if one is
   * awaited. Safe to call from several invocations: the first claims the
   * conversation, the others return it as it is. On the owner's Claude plan
   * the answer comes later: the conversation is returned still pending.
   */
  async answer(project: Project, number: number): Promise<Exploration> {
    const { id, pending } = await this.get(project, number);
    const step = await this.options.plan.step({ scope: `exploration:${id}:answer`, ownerId: project.ownerId, projectId: project.id, role: "explorer", resume: { operation: "exploration", args: [project.id, number] } });
    const resumed = step.state === "answered" && pending?.runId === step.runId;
    if (step.state === "answered" && !resumed) await step.drop();
    const { runId } = step;
    try {
      return await step.run(() => this.writeAnswer(project, number, runId, resumed));
    } catch (error) {
      if (!(error instanceof PlanPendingError)) throw error;
      return this.mutate(project, number, (current) => (current.pending?.runId === runId && !current.pending.plan ? { ...current, pending: { ...current.pending, plan: true } } : undefined));
    }
  }

  private async writeAnswer(project: Project, number: number, runId: string, resumed: boolean): Promise<Exploration> {
    const resolution = this.options.agents.resolve(project, "explorer");
    const since = this.options.plan.startedAt() ?? this.now();
    let claimed = false as boolean;
    const current = await this.mutate(project, number, (exploration) => {
      // Re-run after a lost write: only the attempt that is written counts.
      claimed = false;
      if (resumed && resolution.ok) {
        claimed = exploration.pending?.runId === runId;
        return undefined;
      }
      if (!this.awaitsAnswer(exploration)) return undefined;
      if (!resolution.ok) return { ...exploration, pending: undefined, failure: resolution.reason };
      claimed = true;
      return { ...exploration, pending: { runId, since } };
    });
    if (!claimed || !resolution.ok) return current;

    const github = this.options.github(project);
    // A diagnosis reads the code the blocked pull request holds, not the default branch.
    const diagnosis = current.diagnosis;
    const ref = diagnosis?.pullRequest?.headSha || project.repository?.defaultBranch;
    const missions = await this.store.listMissions(project.id);
    // Product Design draws the screens the Explorer promises; without a seat that can, the Explorer never promises one.
    const designer = this.options.agents.resolve(project, "product_design");
    const canDraw = designer.ok && typeof designer.provider.drawMockup === "function";
    // The Explorer looks at the latest images, those of the question it answers first.
    const images = explorationImages(current, EXPLORER_IMAGES).map(({ url, name }) => ({ url, name }));
    // The Explorer proposes a deep analysis only where one can run: Kairen's runner, on the project's repository.
    const canAnalyze = Boolean(this.options.analysisRunner && project.repository);
    // Only a diagnosis asks for a structured unblock plan, and only with the flag on.
    const unblockPlan = Boolean(diagnosis) && unblockPlanEnabled();
    const input: ExplorationInput = {
      exploration: { number: current.number, title: current.title },
      messages: conversationForModel(current.messages),
      otherMissions: digests(missions),
      repositoryPaths: [],
      canDraw,
      ...(canAnalyze ? { canAnalyze } : {}),
      ...(unblockPlan ? { unblockPlan } : {}),
      ...(images.length ? { images } : {}),
      ...(diagnosis?.dossier ? { dossier: diagnosis.dossier } : {}),
    };
    // Files read by each pass, as the run reports them; and the files themselves, for the drawing.
    const passes: { first?: number; second?: number } = {};
    const readFiles: RepositoryFile[] = [];
    if (github && ref) {
      try {
        const layout = await github.listPaths(ref, EXPLORER_TREE_DEPTH, EXPLORER_TREE_LIMIT);
        input.repositoryPaths = layout.paths;
        if (layout.truncated) {
          input.repositoryPathsTruncated = true;
          this.options.logger?.log("warn", "control.exploration_tree_truncated", {
            projectId: project.id,
            exploration: number,
            shown: layout.paths.length,
            filtered: layout.filtered,
            omitted: layout.omitted,
            removed: layout.filtered + layout.omitted,
          });
        }
        // The files the human names are read whatever the Explorer picks, even when the list was cut before them.
        // A diagnosis also reads the files its dossier names (the pull request's files among them), after the human's.
        const named = citedPaths(current.messages.at(-1)?.content ?? "", layout.files);
        const cited = diagnosis ? [...new Set([...named, ...citedPaths(diagnosis.dossier, layout.files).slice(0, EXPLORER_DOSSIER_FILES)])] : named;
        // Both passes draw on one budget; the second only reaches files the first did not read.
        const budget = readingBudget();
        const read = new Set<string>();
        const readable = new Set(layout.files.filter((path) => !path.endsWith("/") && !isNoisePath(path)));
        // The second pass reads only files the first one's imports lead to, at most EXPLORER_MORE_FILES of them, and runs once.
        const offered = new Set<string>();
        let spent = false;
        input.readFiles = async (paths) => {
          const files = await readRepositoryFiles(github, ref, paths, cited, budget, read);
          for (const file of files) read.add(file.path);
          readFiles.push(...files);
          passes.first = (passes.first ?? 0) + files.length;
          return files;
        };
        input.importedPaths = (files) => {
          const imported = importedPaths(files, readable).filter((path) => !read.has(path));
          for (const path of imported) offered.add(path);
          return imported;
        };
        input.readMoreFiles = async (paths) => {
          if (spent) return [];
          spent = true;
          const chosen = [...new Set(paths)].filter((path) => offered.has(path) && !read.has(path)).slice(0, EXPLORER_MORE_FILES);
          const files = await readRepositoryFiles(github, ref, chosen, [], budget, read);
          for (const file of files) read.add(file.path);
          readFiles.push(...files);
          passes.second = (passes.second ?? 0) + files.length;
          return files;
        };
      } catch (error) {
        // Without the layout the Explorer still answers, and says it did not read the code.
        this.options.logger?.log("warn", "control.exploration_tree_failed", { projectId: project.id, message: errorMessage(error) });
      }
    }

    const run: AgentRun = {
      id: runId,
      projectId: project.id,
      explorationId: current.id,
      role: "explorer",
      agentId: resolution.agent.id,
      model: resolution.model,
      status: "running",
      activity: `Answering Exploration #${current.number}`,
      startedAt: since,
    };
    await this.store.saveRun(run);
    const meter = this.usageMeter();
    try {
      const output = await this.call(resolution, project, github, meter.onUsage, (provider, context) => provider.explore!(context, input));
      const sources = output.sources?.length ? `, ${output.sources.length} web ${output.sources.length === 1 ? "source" : "sources"}` : "";
      const first = passes.first ?? output.files.length;
      const filesRead = passes.second === undefined ? `${first} files read` : `${first} + ${passes.second} files read`;
      await this.store.saveRun({ ...run, status: "succeeded", summary: `${filesRead}${sources}`, usage: meter.usage(), finishedAt: this.now() });
      // The screen the Explorer promised: Product Design draws it from the answer and the files the answer rests on.
      const drawing =
        output.design && designer.ok && canDraw
          ? await this.draw(project, current, designer, {
              ...(designSystemOf(project) ? { designSystem: designSystemOf(project) } : {}),
              exploration: input.exploration,
              messages: [...input.messages, { author: "explorer", content: output.answer }],
              brief: output.design,
              answer: output.answer,
              files: filesForDrawing(readFiles, output.files),
            })
          : undefined;
      const mockups = normalizeMockups(drawing?.mockup ? [drawing.mockup] : [], this.options.newId);
      const answer = drawing?.failure ? `${output.answer}\n\n_The mockup could not be drawn: ${drawing.failure}_` : output.answer;
      // The Explorer's own proposal, else, with its first answer on a diagnosis, the deep analysis the diagnosis proposes (flag unblock-plan).
      const firstAnswer = !current.messages.some((message) => message.author === "explorer");
      const proposal = canAnalyze ? (normalizeProposal(output.analysis) ?? (unblockPlan && firstAnswer ? diagnosis?.proposal : undefined)) : undefined;
      const plan = unblockPlan && diagnosis && output.unblockPlan !== undefined ? parseUnblockPlan(output.unblockPlan, { decisionId: diagnosis.decisionId, headSha: diagnosis.pullRequest?.headSha }) : undefined;
      // A plan the parser rejects is dropped whole: the answer stands, with no Apply button.
      if (plan && !plan.ok) this.options.logger?.log("warn", "control.unblock_plan_rejected", { projectId: project.id, exploration: number, reason: plan.reason });
      const accepted = plan?.ok ? plan.plan : undefined;
      return await this.mutate(project, number, (latest) => {
        if (latest.pending?.runId !== runId) return undefined;
        return {
          ...latest,
          title: latest.title || output.title || fallbackTitle(latest),
          messages: [
            ...latest.messages,
            this.message("explorer", answer, {
              files: output.files,
              sources: output.sources?.length ? output.sources : undefined,
              mockups: mockups.length ? mockups : undefined,
              ...(proposal ? { proposal } : {}),
              ...(accepted ? { unblockPlan: accepted } : {}),
              runId,
            }),
          ],
          pending: undefined,
          failure: undefined,
        };
      });
    } catch (error) {
      const message = errorMessage(error);
      this.options.logger?.log("warn", "control.exploration_failed", { projectId: project.id, exploration: number, message });
      await this.store.saveRun({ ...run, status: "failed", error: message, usage: meter.usage(), finishedAt: this.now() });
      return this.mutate(project, number, (latest) =>
        latest.pending?.runId === runId ? { ...latest, title: latest.title || fallbackTitle(latest), pending: undefined, failure: `${resolution.agent.label}: ${message}` } : undefined,
      );
    }
  }

  /**
   * Product Design draws the screen the Explorer promised, as a run of its
   * own on the exploration. A drawing that fails leaves the answer, which
   * says so, rather than losing it.
   */
  private async draw(project: Project, exploration: Exploration, designer: ResolvedAgent, input: MockupInput): Promise<{ mockup?: MockupDraft; failure?: string }> {
    const run: AgentRun = {
      id: this.options.newId(),
      projectId: project.id,
      explorationId: exploration.id,
      role: "product_design",
      agentId: designer.agent.id,
      model: designer.model,
      status: "running",
      activity: `Drawing a mockup for Exploration #${exploration.number}`,
      startedAt: this.options.plan.startedAt() ?? this.now(),
    };
    await this.store.saveRun(run);
    const meter = this.usageMeter();
    try {
      const github = this.options.github(project);
      const skills = await designSkillsFor(project, github, (message) =>
        this.options.logger?.log("warn", "control.design_skills_read_failed", { projectId: project.id, exploration: exploration.number, message }),
      );
      const drawing = await drawWithProductDesign({ ok: true, ...designer }, { project, github, onUsage: meter.onUsage }, { ...input, ...skills });
      if (drawing.status === "unavailable") throw new Error(drawing.reason);
      const { mockup } = drawing;
      await this.store.saveRun({ ...run, status: "succeeded", summary: `Mockup “${mockup.title}”, ${mockup.width}×${mockup.height}`, usage: meter.usage(), finishedAt: this.now() });
      return { mockup };
    } catch (error) {
      const message = errorMessage(error);
      this.options.logger?.log("warn", "control.exploration_mockup_failed", { projectId: project.id, exploration: exploration.number, message });
      await this.store.saveRun({ ...run, status: "failed", error: message, usage: meter.usage(), finishedAt: this.now() });
      return { failure: `${designer.agent.label}: ${message}` };
    }
  }
}

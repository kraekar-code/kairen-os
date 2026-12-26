import { errorMessage } from "@/lib/error-message";
import { MODEL_ID_PATTERN } from "../agents/catalog";
import type { AgentCallContext, AgentProvider } from "../agents/contracts";
import { MAX_ATTACHMENTS } from "../domain/attachments";
import { launchRefusal, MARATHON_SECTION_CHARS, MARATHON_SECTIONS, type MarathonBrief, marathonPaths, type MarathonSectionKey, marathonSpec, type MissionMarathon, normalizeSections, normalizeSettings, renderBrief } from "../domain/marathon";
import type { AgentRun, Exploration, ExplorationMockup, Mission, Project } from "../domain/types";
import { ExplorationDecisions } from "./deciding";
import { conversationForModel, digests, directionInput, ExplorationError, explorationMockups, MAX_EXPLORATION_MESSAGE } from "./shared";

/**
 * Explorations: a conversation with the Explorer about the project before
 * anything is built. Nothing here dispatches work; the only way out towards
 * development is `convert`, which the human asks for and which hands the
 * agreed request to the ordinary intake (the Product Owner still refines it).
 *
 * Writes are optimistic like the rest of the control plane. An answer holds
 * the conversation through `pending` (a lease, as `activeRun` does for a
 * mission), so two invocations never answer the same question twice.
 */
export class ExplorationDesk extends ExplorationDecisions {
  /** The exploration open, answered and not being answered: what every brief step needs. */
  private async briefable(project: Project, number: number): Promise<Exploration> {
    const exploration = await this.get(project, number);
    if (exploration.status !== "open") throw new ExplorationError(`Exploration #${exploration.number} is ${exploration.status}`);
    if (this.isAnswering(exploration)) throw new ExplorationError("The Explorer is still answering; wait for its reply");
    if (!exploration.messages.some((message) => message.author === "explorer")) throw new ExplorationError("Wait for the Explorer's first answer before writing a marathon brief");
    return exploration;
  }

  /** One Explorer call on the brief, metered and recorded as a run like the other explorer calls. */
  private async briefCall<T>(project: Project, exploration: Exploration, activity: string, call: (provider: AgentProvider, context: AgentCallContext) => Promise<T>, available: (provider: AgentProvider) => boolean): Promise<T> {
    const resolution = this.options.agents.resolve(project, "explorer");
    if (!resolution.ok) throw new ExplorationError(resolution.reason);
    if (!available(resolution.provider)) throw new ExplorationError(`${resolution.agent.label} cannot write a marathon brief`);
    const run: AgentRun = {
      id: this.options.newId(),
      projectId: project.id,
      explorationId: exploration.id,
      role: "explorer",
      agentId: resolution.agent.id,
      model: resolution.model,
      status: "running",
      activity: `${activity} (Exploration #${exploration.number})`,
      startedAt: this.options.plan.startedAt() ?? this.now(),
    };
    await this.store.saveRun(run);
    const meter = this.usageMeter();
    try {
      const output = await this.call(resolution, project, this.options.github(project), meter.onUsage, call);
      await this.store.saveRun({ ...run, status: "succeeded", summary: activity, usage: meter.usage(), finishedAt: this.now() });
      return output;
    } catch (error) {
      await this.store.saveRun({ ...run, status: "failed", error: errorMessage(error), usage: meter.usage(), finishedAt: this.now() });
      throw new ExplorationError(`${resolution.agent.label} could not finish: ${errorMessage(error)}`);
    }
  }

  /**
   * The Explorer writes the marathon brief from the conversation and the
   * repository's layout. Writing it again keeps every section the human
   * edited or had revised: those change only when they ask.
   */
  /**
   * Opens an exploration that holds a marathon brief written outside the
   * conversation (a project launched from Veqi's, `project-launch.ts`): its
   * sections as given, kept as the owner's, and the screens to carry with
   * the marathon as the Explorer's mockups. No model is called.
   */
  async writeMarathonBrief(
    project: Project,
    input: { title: string; question: string; sections: ReadonlyArray<{ key: string; body: string }>; mockups: readonly ExplorationMockup[] },
    actorId: string,
  ): Promise<Exploration> {
    const started = await this.start(project, input.question, actorId);
    const sections = normalizeSections(input.sections.map((section) => ({ ...section, edited: true })));
    const screens = input.mockups.length ? [this.message("explorer", "The screens kept in the conversation with Veqi.", { mockups: [...input.mockups] })] : [];
    return this.mutate(project, started.number, (current) => ({ ...current, title: input.title.trim().slice(0, 120), messages: [...current.messages, ...screens], marathon: { sections, at: this.now() } }));
  }

  async draftMarathon(project: Project, number: number, direction?: string): Promise<Exploration> {
    const exploration = await this.briefable(project, number);
    if (exploration.marathon?.mission) throw new ExplorationError(`Marathon #${exploration.marathon.mission.number} was already launched from this brief`);
    const github = this.options.github(project);
    let repositoryPaths: string[] = [];
    if (github) {
      try {
        repositoryPaths = (await github.listPaths(project.repository?.defaultBranch ?? github.repository.defaultBranch, 4, 400)).paths;
      } catch {
        // An empty or unreachable repository: the brief says so in its current state.
      }
    }
    const input = {
      exploration: { number: exploration.number, title: exploration.title },
      messages: conversationForModel(exploration.messages),
      otherMissions: digests(await this.store.listMissions(project.id)),
      repositoryPaths,
      ...directionInput(direction),
    };
    const output = await this.briefCall(project, exploration, "Writing the marathon brief", (provider, context) => provider.draftMarathonBrief!(context, input), (provider) => typeof provider.draftMarathonBrief === "function");
    return this.mutate(project, number, (latest) => {
      if (latest.status !== "open" || latest.marathon?.mission) return undefined;
      const kept = new Map((latest.marathon?.sections ?? []).filter((section) => section.edited).map((section) => [section.key, section]));
      const sections = normalizeSections(output.sections).map((section) => kept.get(section.key) ?? section);
      return { ...latest, marathon: { sections, at: this.now() } };
    });
  }

  private sectionKey(key: string): MarathonSectionKey {
    const found = MARATHON_SECTIONS.find((section) => section.key === key);
    if (!found) throw new ExplorationError(`No section “${key}” in a marathon brief`);
    return found.key;
  }

  private briefOf(exploration: Exploration): MarathonBrief {
    if (!exploration.marathon) throw new ExplorationError("Write the marathon brief first");
    if (exploration.marathon.mission) throw new ExplorationError(`Marathon #${exploration.marathon.mission.number} was already launched from this brief`);
    return exploration.marathon;
  }

  /** The human's own text for one section: kept as theirs from then on. */
  async saveMarathonSection(project: Project, number: number, key: string, body: string): Promise<Exploration> {
    const sectionKey = this.sectionKey(key);
    return this.mutate(project, number, (current) => {
      const brief = this.briefOf(current);
      const sections = normalizeSections(brief.sections.map((section) => (section.key === sectionKey ? { ...section, body, edited: true } : section)));
      // A revision proposed against the text just replaced no longer reads as a diff of it.
      const revision = brief.revision?.key === sectionKey ? undefined : brief.revision;
      return { ...current, marathon: { ...brief, sections, revision } };
    });
  }

  /** The Explorer rewrites one section as the human instructs; the others stay as they are. */
  async reviseMarathonSection(project: Project, number: number, key: string, instruction: string): Promise<Exploration> {
    const sectionKey = this.sectionKey(key);
    if (!instruction.trim()) throw new ExplorationError("Say how to revise the section");
    const exploration = await this.get(project, number);
    const brief = this.briefOf(exploration);
    const input = { exploration: { number: exploration.number, title: exploration.title }, sections: brief.sections, key: sectionKey, instruction: instruction.trim().slice(0, MAX_EXPLORATION_MESSAGE) };
    const { body } = await this.briefCall(project, exploration, "Revising a section of the marathon brief", (provider, context) => provider.reviseMarathonSection!(context, input), (provider) => typeof provider.reviseMarathonSection === "function");
    // Proposed, not applied: the owner reads it as a diff and accepts or discards it.
    return this.mutate(project, number, (current) => {
      const latest = this.briefOf(current);
      return { ...current, marathon: { ...latest, revision: { key: sectionKey, body: body.trim().slice(0, MARATHON_SECTION_CHARS), instruction: input.instruction, at: this.now() } } };
    });
  }

  /** The proposed revision replaces its section, which becomes the owner's; refused when there is none for that section. */
  async acceptMarathonRevision(project: Project, number: number, key: string): Promise<Exploration> {
    const sectionKey = this.sectionKey(key);
    return this.mutate(project, number, (current) => {
      const brief = this.briefOf(current);
      if (brief.revision?.key !== sectionKey) throw new ExplorationError("No revision is proposed for this section");
      const body = brief.revision.body;
      const sections = normalizeSections(brief.sections.map((section) => (section.key === sectionKey ? { ...section, body, edited: true } : section)));
      return { ...current, marathon: { ...brief, sections, revision: undefined } };
    });
  }

  /** The proposed revision is dropped; the section stays as it was. */
  async discardMarathonRevision(project: Project, number: number): Promise<Exploration> {
    return this.mutate(project, number, (current) => {
      const brief = this.briefOf(current);
      return brief.revision ? { ...current, marathon: { ...brief, revision: undefined } } : undefined;
    });
  }

  /** A critic reads the brief: gaps, contradictions, milestones too big for a run. */
  async challengeMarathon(project: Project, number: number): Promise<Exploration> {
    const exploration = await this.get(project, number);
    const brief = this.briefOf(exploration);
    const input = { exploration: { number: exploration.number, title: exploration.title }, sections: brief.sections };
    const { findings } = await this.briefCall(project, exploration, "Challenging the marathon brief", (provider, context) => provider.challengeMarathonBrief!(context, input), (provider) => typeof provider.challengeMarathonBrief === "function");
    return this.mutate(project, number, (current) => (current.marathon && !current.marathon.mission ? { ...current, marathon: { ...current.marathon, challenge: { findings, at: this.now() } } } : undefined));
  }

  /**
   * Launches the marathon: one mission carrying the brief, its own
   * specification and the owner's settings, with no Product Owner pass. The
   * brief is marked launched first, so a double click never starts two;
   * when the intake refuses, it is released again.
   */
  async launchMarathon(
    project: Project,
    number: number,
    input: { model?: string; maxTurns?: number; continuations?: number; maxMinutes?: number; maxHours?: number },
    actorId: string,
    options: { carryMockups?: boolean } = {},
  ): Promise<{ exploration: Exploration; mission?: Mission }> {
    const settings = normalizeSettings(input, (model) => MODEL_ID_PATTERN.test(model));
    const claim = this.options.newId();
    let brief: MarathonBrief | undefined;
    const claimed = await this.mutate(project, number, (current) => {
      brief = undefined;
      if (current.marathon?.mission) return undefined;
      if (current.status !== "open") throw new ExplorationError(`Exploration #${current.number} is ${current.status}; reopen it first`);
      if (this.isAnswering(current)) throw new ExplorationError("The Explorer is still answering; wait for its reply");
      if (!current.marathon) throw new ExplorationError("Write the marathon brief first");
      const refusal = launchRefusal(current.marathon);
      if (refusal) throw new ExplorationError(refusal);
      brief = current.marathon;
      return { ...current, status: "converted", marathon: { ...current.marathon, mission: { id: claim, number: 0 } } };
    });
    if (!brief) return { exploration: claimed };
    const title = (claimed.title || "Marathon").slice(0, 120);
    const spec = marathonSpec(brief, title);
    const run: MissionMarathon = { exploration: { id: claimed.id, number: claimed.number }, settings, brief: renderBrief(claimed, brief), continuationsUsed: 0 };
    // Oldest first, as they were drawn.
    const attachments = options.carryMockups ? await this.publishMockups(project, claimed, explorationMockups(claimed, MAX_ATTACHMENTS).reverse()) : [];
    let mission: Mission;
    try {
      mission = await this.options.submit(
        project,
        `Marathon from Exploration #${claimed.number}: ${spec.summary}\n\nThe full brief is committed on the marathon's branch as the mission starts.`,
        actorId,
        { title, exploration: { id: claimed.id, number: claimed.number }, marathon: { run, spec } },
        attachments,
        // Merged as any guided mission is: by the human, or by the project's merge policy.
        null,
      );
    } catch (error) {
      await this.discard(project, attachments);
      await this.mutate(project, number, (current) => (current.marathon?.mission?.id === claim ? { ...current, status: "open", marathon: { ...current.marathon, mission: undefined } } : undefined));
      throw error;
    }
    const exploration = await this.mutate(project, number, (current) =>
      current.marathon?.mission?.id === claim ? { ...current, mission: { id: mission.id, number: mission.number }, marathon: { ...current.marathon, mission: { id: mission.id, number: mission.number } } } : undefined,
    );
    await this.record(project, exploration, `Exploration #${exploration.number} became Marathon #${mission.number}: “${mission.title}” (brief at ${marathonPaths(mission.number).brief})`, mission);
    return { exploration, mission };
  }
}

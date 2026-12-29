import { errorMessage } from "@/lib/error-message";
import { missionModeAdvice, modeTrack, parseMissionMode } from "../autopilot";
import { MAX_ATTACHMENTS } from "../domain/attachments";
import { MAX_MISSION_MOCKUPS } from "../domain/mockups";
import { normalizePlan, PlanError, type PlanItemDraft, planItemRequest, remainingPlanItems } from "../domain/mvp-plan";
import type { AgentRun, Exploration, ExplorationDraft, ExplorationMockup, Idea, Mission, MissionAttachment, MissionMode, Project } from "../domain/types";
import { DuplicateIdeaMissionError } from "../store/store";
import { ExplorationConversation } from "./conversation";
import { explorationRequest } from "./questions";
import { conversationForModel, digests, directionInput, ExplorationError, explorationImages, explorationMockups, fallbackTitle, type MissionDraftInput } from "./shared";

/** An MVP plan as the human reviewed it, with the mockups its missions carry and the mode they start in. */
export interface PlanInput {
  summary: string;
  items: PlanItemDraft[];
  mockups?: string[];
  mode?: MissionMode;
}

function cleanList(values: readonly string[], maxItems: number, maxLength = 500): string[] {
  return values
    .map((value) => value.trim().slice(0, maxLength))
    .filter(Boolean)
    .slice(0, maxItems);
}

/**
 * The mockups the human chose for the mission, the most recent first: the
 * ids ticked in the form (an unknown id is ignored), or the most recent
 * mockup when nobody chose. More than `MAX_MISSION_MOCKUPS` is refused.
 */
export function chosenMockups(exploration: Pick<Exploration, "messages">, ids: readonly string[] | undefined): ExplorationMockup[] {
  if (!ids) return explorationMockups(exploration, 1);
  const wanted = new Set(ids);
  const chosen = explorationMockups(exploration).filter((mockup) => wanted.has(mockup.id));
  if (chosen.length > MAX_MISSION_MOCKUPS) throw new ExplorationError(`Choose at most ${MAX_MISSION_MOCKUPS} mockups for the mission`);
  return chosen;
}

/** The request the Product Owner receives: the agreed mission, standing on its own. */
/** A mission was already launched from the idea (or is being launched): `idea.mission` names it once created. */
export class IdeaConvertedError extends Error {
  constructor(readonly idea: Idea) {
    super(idea.mission ? `This idea already became Mission #${idea.mission.number}` : "A mission is already being launched from this idea");
    this.name = "IdeaConvertedError";
  }
}

function normalizeDraft(draft: MissionDraftInput): MissionDraftInput {
  return {
    title: draft.title.trim().slice(0, 120),
    request: draft.request,
    acceptanceCriteria: cleanList(draft.acceptanceCriteria, 12),
    impactedAreas: cleanList(draft.impactedAreas, 10, 200),
    outOfScope: cleanList(draft.outOfScope, 8),
    ...missionModeAdvice(draft),
  };
}

/** From a conversation to missions. */
export abstract class ExplorationDecisions extends ExplorationConversation {
  /** The Explorer writes the mission the conversation agreed on, for the human to review before `convert`. */
  async draft(project: Project, number: number, direction?: string): Promise<Exploration> {
    const exploration = await this.get(project, number);
    if (exploration.status !== "open") throw new ExplorationError(`Exploration #${exploration.number} is ${exploration.status}`);
    if (this.isAnswering(exploration)) throw new ExplorationError("The Explorer is still answering; wait for its reply");
    if (!exploration.messages.some((message) => message.author === "explorer")) throw new ExplorationError("Wait for the Explorer's first answer before drafting a mission");
    const resolution = this.options.agents.resolve(project, "explorer");
    if (!resolution.ok) throw new ExplorationError(resolution.reason);
    if (typeof resolution.provider.draftMission !== "function") throw new ExplorationError(`${resolution.agent.label} cannot draft a mission`);

    const run: AgentRun = {
      id: this.options.newId(),
      projectId: project.id,
      explorationId: exploration.id,
      role: "explorer",
      agentId: resolution.agent.id,
      model: resolution.model,
      status: "running",
      activity: `Drafting a mission from Exploration #${exploration.number}`,
      startedAt: this.options.plan.startedAt() ?? this.now(),
    };
    await this.store.saveRun(run);
    const meter = this.usageMeter();
    const input = {
      exploration: { number: exploration.number, title: exploration.title },
      messages: conversationForModel(exploration.messages),
      otherMissions: digests(await this.store.listMissions(project.id)),
      ...directionInput(direction),
    };
    let output;
    try {
      output = await this.call(resolution, project, this.options.github(project), meter.onUsage, (provider, context) => provider.draftMission!(context, input));
    } catch (error) {
      await this.store.saveRun({ ...run, status: "failed", error: errorMessage(error), usage: meter.usage(), finishedAt: this.now() });
      throw new ExplorationError(`${resolution.agent.label} could not draft the mission: ${errorMessage(error)}`);
    }
    await this.store.saveRun({ ...run, status: "succeeded", summary: output.title, usage: meter.usage(), finishedAt: this.now() });
    const draft: ExplorationDraft = { ...normalizeDraft(output), at: this.now() };
    return this.mutate(project, number, (latest) => (latest.status === "open" ? { ...latest, draft } : undefined));
  }

  /**
   * Turns the exploration into a mission, with the draft as the human
   * reviewed it. The exploration is marked converted before the mission is
   * created, so a double click never creates two; if the intake refuses the
   * request, the exploration is reopened.
   */
  async convert(project: Project, number: number, edited: MissionDraftInput, actorId: string): Promise<{ exploration: Exploration; mission?: Mission }> {
    const draft = normalizeDraft(edited);
    if (!draft.request.trim()) throw new ExplorationError("Describe what to build");
    // The mode picked at confirmation, whatever the Explorer advised.
    const mode = parseMissionMode(edited.mode);
    let claimed = false as boolean;
    let chosen: ExplorationMockup[] = [];
    const marked = await this.mutate(project, number, (current) => {
      claimed = false;
      if (current.status === "converted") return undefined;
      if (current.status !== "open") throw new ExplorationError(`Exploration #${current.number} is ${current.status}; reopen it first`);
      if (this.isAnswering(current)) throw new ExplorationError("The Explorer is still answering; wait for its reply");
      chosen = chosenMockups(current, edited.mockups);
      claimed = true;
      // The Explorer's draft is kept next to the converted one, and never overwritten once set.
      const original = current.originalDraft ?? (current.draft ? { request: current.draft.request, ...(current.draft.recommendedMode ? { recommendedMode: current.draft.recommendedMode } : {}) } : undefined);
      return { ...current, status: "converted", draft: { ...draft, at: this.now() }, ...(original ? { originalDraft: original } : {}) };
    });
    if (!claimed) return { exploration: marked };

    let mission: Mission;
    const mockups = await this.publishMockups(project, marked, chosen);
    try {
      mission = await this.options.submit(
        project,
        explorationRequest(marked, draft),
        actorId,
        { title: draft.title, exploration: { id: marked.id, number: marked.number } },
        [...mockups, ...explorationImages(marked, MAX_ATTACHMENTS - mockups.length)],
        mode ? modeTrack(mode) : undefined,
      );
    } catch (error) {
      await this.discard(project, mockups);
      await this.mutate(project, number, (current) => (current.status === "converted" && !current.mission ? { ...current, status: "open" } : undefined));
      throw error;
    }
    const exploration = await this.mutate(project, number, (current) => ({ ...current, mission: { id: mission.id, number: mission.number } }));
    await this.record(project, exploration, `Exploration #${exploration.number} became Mission #${mission.number}: “${mission.title}”`, mission);
    return { exploration, mission };
  }

  /**
   * The Explorer cuts what the conversation agreed into an MVP plan: several
   * missions in order, each one depending only on earlier ones. Nothing is
   * created: the human reviews the plan, then `convertPlan` creates them.
   */
  async draftPlan(project: Project, number: number, direction?: string): Promise<Exploration> {
    const exploration = await this.get(project, number);
    if (exploration.status !== "open") throw new ExplorationError(`Exploration #${exploration.number} is ${exploration.status}`);
    if (this.isAnswering(exploration)) throw new ExplorationError("The Explorer is still answering; wait for its reply");
    if (!exploration.messages.some((message) => message.author === "explorer")) throw new ExplorationError("Wait for the Explorer's first answer before drafting a plan");
    if (exploration.plan?.items.some((item) => item.mission)) throw new ExplorationError("Part of this plan is already created; create the rest of its missions");
    const resolution = this.options.agents.resolve(project, "explorer");
    if (!resolution.ok) throw new ExplorationError(resolution.reason);
    if (typeof resolution.provider.draftPlan !== "function") throw new ExplorationError(`${resolution.agent.label} cannot draft a plan`);

    const run: AgentRun = {
      id: this.options.newId(),
      projectId: project.id,
      explorationId: exploration.id,
      role: "explorer",
      agentId: resolution.agent.id,
      model: resolution.model,
      status: "running",
      activity: `Drafting an MVP plan from Exploration #${exploration.number}`,
      startedAt: this.options.plan.startedAt() ?? this.now(),
    };
    await this.store.saveRun(run);
    const meter = this.usageMeter();
    const input = {
      exploration: { number: exploration.number, title: exploration.title },
      messages: conversationForModel(exploration.messages),
      otherMissions: digests(await this.store.listMissions(project.id)),
      ...directionInput(direction),
    };
    let plan;
    try {
      const output = await this.call(resolution, project, this.options.github(project), meter.onUsage, (provider, context) => provider.draftPlan!(context, input));
      plan = normalizePlan(output.summary, output.items);
    } catch (error) {
      await this.store.saveRun({ ...run, status: "failed", error: errorMessage(error), usage: meter.usage(), finishedAt: this.now() });
      throw new ExplorationError(`${resolution.agent.label} could not draft the plan: ${errorMessage(error)}`);
    }
    await this.store.saveRun({ ...run, status: "succeeded", summary: `${plan.items.length} missions`, usage: meter.usage(), finishedAt: this.now() });
    return this.mutate(project, number, (latest) => (latest.status === "open" ? { ...latest, plan: { ...plan, at: this.now() } } : undefined));
  }

  /**
   * Creates the plan's missions, in order, as the human reviewed it: each one
   * through the ordinary intake (the Product Owner refines it), depending on
   * the missions created for the items it builds on. The exploration is marked
   * converted first, so a double click never creates them twice; each mission
   * is recorded on its item as soon as it exists, so when one is refused the
   * exploration reopens with the rest still to create, and creating again goes
   * on from there (the edits are then ignored: the plan is partly built).
   */
  async convertPlan(project: Project, number: number, edited: PlanInput, actorId: string): Promise<{ exploration: Exploration; missions: Mission[] }> {
    const mode = parseMissionMode(edited.mode);
    let claimed = false as boolean;
    let chosen: ExplorationMockup[] = [];
    let reviewed: ReturnType<typeof normalizePlan> | undefined;
    const marked = await this.mutate(project, number, (current) => {
      claimed = false;
      if (current.status === "converted") return undefined;
      if (current.status !== "open") throw new ExplorationError(`Exploration #${current.number} is ${current.status}; reopen it first`);
      if (this.isAnswering(current)) throw new ExplorationError("The Explorer is still answering; wait for its reply");
      const started = current.plan?.items.some((item) => item.mission);
      if (!started) {
        try {
          reviewed ??= normalizePlan(edited.summary, edited.items);
        } catch (error) {
          if (error instanceof PlanError) throw new ExplorationError(error.message);
          throw error;
        }
      }
      chosen = chosenMockups(current, edited.mockups);
      claimed = true;
      return { ...current, status: "converted", plan: started ? current.plan : { ...reviewed!, at: this.now() } };
    });
    if (!claimed || !marked.plan) return { exploration: marked, missions: [] };

    const mockups = await this.publishMockups(project, marked, chosen);
    const attachments = [...mockups, ...explorationImages(marked, MAX_ATTACHMENTS - mockups.length)];
    const plan = { ...marked.plan, items: marked.plan.items.map((item) => ({ ...item })) };
    const created: Mission[] = [];
    try {
      for (const index of remainingPlanItems(plan)) {
        const item = plan.items[index];
        const dependsOn = item.dependsOn.map((position) => plan.items[position - 1].mission?.id).filter((id): id is string => Boolean(id));
        const mission = await this.options.submit(
          project,
          planItemRequest(marked, plan, index),
          actorId,
          { title: item.title, exploration: { id: marked.id, number: marked.number }, dependsOn },
          attachments,
          mode ? modeTrack(mode) : undefined,
        );
        item.mission = { id: mission.id, number: mission.number };
        created.push(mission);
        await this.mutate(project, number, (current) => (current.plan ? { ...current, plan: { ...current.plan, items: current.plan.items.map((stored, at) => (at === index ? { ...stored, mission: item.mission } : stored)) } } : undefined));
      }
    } catch (error) {
      if (!plan.items.some((item) => item.mission)) await this.discard(project, mockups);
      await this.mutate(project, number, (current) => (current.status === "converted" && !current.mission ? { ...current, status: "open" } : undefined));
      const done = created.length ? ` Created ${created.map((mission) => `#${mission.number}`).join(", ")}; create the plan again to add the rest.` : "";
      throw new ExplorationError(`The plan's next mission could not be created: ${errorMessage(error)}.${done}`);
    }
    const first = plan.items[0].mission!;
    const exploration = await this.mutate(project, number, (current) => ({ ...current, mission: first }));
    const numbers = plan.items.map((item) => `#${item.mission!.number}`).join(", ");
    await this.record(project, exploration, `Exploration #${exploration.number} became an MVP plan of ${plan.items.length} missions: ${numbers}`, created[0]);
    return { exploration, missions: created };
  }

  /**
   * Publishes the mockups the human chose for the mission to carry. A
   * mockup that cannot be stored is left out (and logged) rather than
   * holding the mission back: the exploration keeps it, and the mission
   * links back to the exploration.
   */
  protected async publishMockups(project: Project, exploration: Pick<Exploration, "number">, mockups: readonly ExplorationMockup[]): Promise<MissionAttachment[]> {
    const publish = this.options.publishMockup;
    if (!mockups.length) return [];
    if (!publish) {
      this.options.logger?.log("warn", "control.exploration_mockups_not_carried", { projectId: project.id, exploration: exploration.number, mockups: mockups.length, message: "No Blob store to publish the mockups to" });
      return [];
    }
    const published = await Promise.all(
      mockups.map(async (mockup) => {
        try {
          return await publish(mockup, project.ownerId);
        } catch (error) {
          this.options.logger?.log("warn", "control.exploration_mockup_not_carried", { projectId: project.id, exploration: exploration.number, mockup: mockup.id, message: errorMessage(error) });
          return undefined;
        }
      }),
    );
    return published.filter((attachment): attachment is MissionAttachment => Boolean(attachment));
  }

  /** Removes mockups published for a mission the intake then refused. */
  protected async discard(project: Project, attachments: readonly MissionAttachment[]): Promise<void> {
    if (!attachments.length || !this.options.discardAttachments) return;
    await this.options.discardAttachments(attachments.map((attachment) => attachment.url)).catch((error) => {
      this.options.logger?.log("warn", "control.exploration_mockups_orphaned", { projectId: project.id, message: errorMessage(error) });
    });
  }

  /**
   * Keeps the exploration for later as an idea: the Explorer writes a short
   * title and a clean summary of the conversation, and the idea points back
   * to it. No mission is created and the exploration stays as it is. Ideas
   * live in their own collection, so scheduling and dependency resolution,
   * which only read missions, never see them.
   */
  async saveIdea(project: Project, number: number, actorId: string, direction?: string): Promise<Idea> {
    const exploration = await this.get(project, number);
    if (exploration.status === "converted") throw new ExplorationError(`Exploration #${exploration.number} already became Mission #${exploration.mission?.number ?? "?"}`);
    if (this.isAnswering(exploration)) throw new ExplorationError("The Explorer is still answering; wait for its reply");
    if (!exploration.messages.some((message) => message.author === "explorer")) throw new ExplorationError("Wait for the Explorer's first answer before saving an idea");
    const resolution = this.options.agents.resolve(project, "explorer");
    if (!resolution.ok) throw new ExplorationError(resolution.reason);
    if (typeof resolution.provider.summarizeIdea !== "function") throw new ExplorationError(`${resolution.agent.label} cannot summarize an idea`);

    const run: AgentRun = {
      id: this.options.newId(),
      projectId: project.id,
      explorationId: exploration.id,
      role: "explorer",
      agentId: resolution.agent.id,
      model: resolution.model,
      status: "running",
      activity: `Summarizing Exploration #${exploration.number} as an idea`,
      startedAt: this.options.plan.startedAt() ?? this.now(),
    };
    await this.store.saveRun(run);
    const meter = this.usageMeter();
    const input = {
      exploration: { number: exploration.number, title: exploration.title },
      messages: conversationForModel(exploration.messages),
      ...directionInput(direction),
    };
    let output;
    try {
      output = await this.call(resolution, project, this.options.github(project), meter.onUsage, (provider, context) => provider.summarizeIdea!(context, input));
    } catch (error) {
      await this.store.saveRun({ ...run, status: "failed", error: errorMessage(error), usage: meter.usage(), finishedAt: this.now() });
      throw new ExplorationError(`${resolution.agent.label} could not summarize the idea: ${errorMessage(error)}`);
    }
    const summary = output.summary.trim().slice(0, 1200);
    if (!summary) {
      await this.store.saveRun({ ...run, status: "failed", error: "Empty summary", usage: meter.usage(), finishedAt: this.now() });
      throw new ExplorationError(`${resolution.agent.label} could not summarize the idea: the summary was empty`);
    }
    await this.store.saveRun({ ...run, status: "succeeded", summary: output.title, usage: meter.usage(), finishedAt: this.now() });
    const at = this.now();
    const idea: Idea = {
      id: this.options.newId(),
      projectId: project.id,
      title: output.title.trim().slice(0, 120) || exploration.title || fallbackTitle(exploration),
      summary,
      status: "saved",
      exploration: { id: exploration.id, number: exploration.number },
      createdBy: actorId,
      createdAt: at,
      updatedAt: at,
    };
    await this.store.createIdea(idea);
    await this.record(project, exploration, `Exploration #${exploration.number} saved as an idea: “${idea.title}”`);
    return idea;
  }

  /**
   * Keeps an idea that did not come out of a conversation (a Business Coach
   * action) with the title and summary given, no summarizing call. Every idea
   * points to an exploration, so one is opened with `question` to back it; it
   * waits there for whoever wants to take the idea further.
   */
  async keepIdea(project: Project, input: { title: string; summary: string; question: string }, actorId: string): Promise<{ exploration: Exploration; idea: Idea }> {
    const title = input.title.trim().slice(0, 120);
    const summary = input.summary.trim().slice(0, 1200);
    if (!title || !summary) throw new ExplorationError("An idea needs a title and a summary");
    const exploration = await this.start(project, input.question, actorId);
    const at = this.now();
    const idea: Idea = {
      id: this.options.newId(),
      projectId: project.id,
      title,
      summary,
      status: "saved",
      exploration: { id: exploration.id, number: exploration.number },
      createdBy: actorId,
      createdAt: at,
      updatedAt: at,
    };
    await this.store.createIdea(idea);
    await this.record(project, exploration, `Kept as an idea: “${idea.title}”`);
    return { exploration, idea };
  }

  /**
   * Launches a mission from a saved idea, with the draft as the human
   * reviewed it. The idea is claimed (launching, under a fresh token) before
   * the mission is created, so a double click never creates two, and the
   * mission carries the token, so a launch cut short after creating it can
   * still be finished (see `settleIdea`). If the intake refuses the request,
   * the idea goes back to the active list unchanged. The exploration it came
   * from is left as it is.
   */
  async launchIdea(project: Project, idea: Idea, edited: MissionDraftInput, actorId: string): Promise<{ idea: Idea; mission: Mission }> {
    const current = await this.settleIdea(project, idea);
    if (current.status !== "saved") throw new IdeaConvertedError(current);
    const draft = normalizeDraft(edited);
    if (!draft.request.trim()) throw new ExplorationError("Describe what to build");
    // The exploration is kept with the idea: its images and the chosen mockups come along, as they would have on `convert`.
    const exploration = await this.store.getExplorationByNumber(project.id, current.exploration.number).catch(() => undefined);
    const chosen = exploration ? chosenMockups(exploration, edited.mockups) : [];
    const launch = { id: this.options.newId(), at: this.now() };
    const claimed: Idea = { ...current, status: "launching", mission: undefined, launch, updatedAt: launch.at };
    if (!(await this.store.updateIdea(claimed, "saved"))) {
      const latest = await this.store.getIdea(idea.id);
      if (!latest) throw new ExplorationError("Idea not found");
      throw new IdeaConvertedError(latest);
    }

    let mission: Mission;
    const mockups = exploration ? await this.publishMockups(project, exploration, chosen) : [];
    try {
      mission = await this.options.submit(
        project,
        explorationRequest(current.exploration, draft),
        actorId,
        { title: draft.title || current.title, exploration: current.exploration, idea: { id: current.id, launch: launch.id } },
        exploration ? [...mockups, ...explorationImages(exploration, MAX_ATTACHMENTS - mockups.length)] : [],
      );
    } catch (error) {
      await this.discard(project, mockups);
      // Finishes the launch if a mission for the idea was created before the failure, else releases the claim.
      const settled = await this.settleIdea(project, claimed, { abandoned: true }).catch(() => undefined);
      // An earlier launch whose claim had expired created the idea's mission first.
      if (error instanceof DuplicateIdeaMissionError) throw new IdeaConvertedError(settled ?? claimed);
      throw error;
    }
    const launched = await this.finishLaunch(claimed, mission);
    await this.record(project, current.exploration, `Idea “${current.title}” became Mission #${mission.number}: “${mission.title}”`, mission);
    return { idea: launched, mission };
  }

  /**
   * Brings an idea left launching back to a settled state: converted when a
   * mission was launched from it, else saved again once the claim is older
   * than the lease (or at once when `abandoned`, its launcher having given
   * up), so no idea stays out of the list without a mission. Releasing an
   * expired claim cannot lead to a second mission: the store refuses more
   * than one mission per idea, whichever launch creates it.
   */
  async settleIdea(project: Project, idea: Idea, options: { abandoned?: boolean } = {}): Promise<Idea> {
    if (idea.status !== "launching") return idea;
    const token = idea.launch?.id;
    const mission = (await this.store.listMissions(project.id)).find((candidate) => candidate.idea?.id === idea.id);
    if (mission) return this.finishLaunch(idea, mission);
    const fresh = idea.launch && Date.parse(this.now()) - Date.parse(idea.launch.at) < this.options.leaseMs;
    if (fresh && !options.abandoned) return idea;
    const released: Idea = { ...idea, status: "saved", launch: undefined, updatedAt: this.now() };
    if (await this.store.updateIdea(released, "launching", token)) return released;
    return (await this.store.getIdea(idea.id)) ?? idea;
  }

  /**
   * Records the mission on the idea. The mission is the only one the idea
   * can have, so it is recorded whichever state the idea reached meanwhile
   * (released, or claimed again by a later launch), each write checked
   * against the state it read; a write that still fails is an error rather
   * than a silent loss, the idea staying for `settleIdea` to finish.
   */
  private async finishLaunch(claimed: Idea, mission: Mission): Promise<Idea> {
    const launched: Idea = { ...claimed, status: "converted", mission: { id: mission.id, number: mission.number }, launch: undefined, updatedAt: this.now() };
    if (await this.store.updateIdea(launched, "launching", claimed.launch?.id)) return launched;
    const latest = await this.store.getIdea(claimed.id);
    // Deleted while launching: the mission stands on its own.
    if (!latest) return launched;
    if (latest.mission?.id === mission.id) return latest;
    if (latest.status !== "converted") {
      const converted: Idea = { ...latest, status: "converted", mission: launched.mission, launch: undefined, updatedAt: launched.updatedAt };
      if (await this.store.updateIdea(converted, latest.status, latest.launch?.id)) return converted;
    }
    throw new ExplorationError(`Mission #${mission.number} was launched, but the idea could not be marked as converted`);
  }

  /** Sets the exploration aside without building anything; it stays readable. */
  async archive(project: Project, number: number): Promise<Exploration> {
    return this.mutate(project, number, (current) => {
      if (current.status === "archived") return undefined;
      if (current.status === "converted") throw new ExplorationError(`Exploration #${current.number} already became Mission #${current.mission?.number ?? "?"}`);
      return { ...current, status: "archived", pending: undefined };
    });
  }

  /**
   * Why the exploration cannot be deleted, or undefined when it can: one
   * converted to a mission, or kept as an idea, is what those link back to.
   */
  deleteRefusal(exploration: Pick<Exploration, "number" | "status" | "mission">, keptAsIdea: boolean): string | undefined {
    if (exploration.status === "converted" || exploration.mission) return `Exploration #${exploration.number} already became Mission #${exploration.mission?.number ?? "?"}; it cannot be deleted`;
    if (keptAsIdea) return `Exploration #${exploration.number} is kept as an idea; delete the idea first`;
    return undefined;
  }

  /**
   * Deletes the exploration for good, refusing one converted to a mission or
   * kept as an idea. Its images go from the blob store first: a storage
   * failure leaves the exploration and its references in place for a retry.
   */
  async delete(project: Project, number: number, deleteAttachments: (urls: readonly string[]) => Promise<void>): Promise<Exploration> {
    const exploration = await this.get(project, number);
    const ideas = await this.store.listIdeas([project.id]);
    const refusal = this.deleteRefusal(exploration, ideas.some((idea) => idea.exploration.id === exploration.id));
    if (refusal) throw new ExplorationError(refusal);
    const urls = new Set(exploration.messages.flatMap((message) => message.attachments?.map((attachment) => attachment.url) ?? []));
    await deleteAttachments([...urls]);
    if (!(await this.store.deleteExploration(exploration.id))) {
      const latest = await this.store.getExploration(exploration.id);
      if (!latest) throw new ExplorationError("Exploration not found");
      throw new ExplorationError(`Exploration #${exploration.number} was converted or kept as an idea meanwhile; it cannot be deleted`);
    }
    return exploration;
  }

  async reopen(project: Project, number: number): Promise<Exploration> {
    return this.mutate(project, number, (current) => {
      if (current.status === "open") return undefined;
      if (current.status === "converted") throw new ExplorationError(`Exploration #${current.number} already became Mission #${current.mission?.number ?? "?"}`);
      return { ...current, status: "open" };
    });
  }
}

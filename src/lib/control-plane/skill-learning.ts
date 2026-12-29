import { errorMessage } from "@/lib/error-message";
import type { CouncilLogger } from "@/lib/council/logger";
import type { AgentCallContext, SkillSuggestionInput, SkillSuggestionOutput } from "./agents/contracts";
import { ARTICLE_TITLE_MAX_CHARS, articlesFor } from "./agents/library";
import type { AgentRuntime } from "./agents/runtime";
import type { AgentRun, Mission, OwnerTeam, Project, SkillLearning, SkillSuggestion, TokenUsage } from "./domain/types";
import { PlanPendingError, type PlanDesk } from "./plan-tasks";
import { type ControlStore, RevisionConflictError } from "./store/store";
import { addUsage, developmentRounds, EMPTY_USAGE, isSendBackRound, type PriceTable, usageOfCall } from "./usage";

/**
 * The team learns from its mistakes: when QA or Code Review keeps sending back
 * the same defect, the Product Owner's model writes a skill for the Developer
 * that would have avoided it. A suggestion waits on the Developer's page and
 * changes nothing until the owner adds it. Kairen looks by itself after a
 * merge once enough missions were sent back since the last look; the owner may
 * ask at any time.
 */

/** Missions sent back since the last look before Kairen looks again by itself. */
export const LEARNING_AFTER_MISSIONS = 3;
/** A defect is repeated when it was sent back on this many missions. */
export const LEARNING_MIN_EVIDENCE = 2;
/** The most suggestions one look adds, and the most that wait: past it, Kairen no longer looks by itself. */
export const LEARNING_MAX_SUGGESTIONS = 3;
const WINDOW_DAYS = 90;
const MAX_MISSIONS = 30;
const FINDINGS_PER_MISSION = 8;
const FINDING_CHARS = 400;
const SKILL_CHARS = 3_000;
const MAX_DISMISSED = 30;

export const NOTHING_SENT_BACK = "Not enough to learn from yet: QA and Code Review sent back fewer than two missions in the last 90 days.";

export class SkillLearningError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkillLearningError";
  }
}

export interface SentBackMission {
  /** What the model cites: `project-slug#12`. */
  ref: string;
  project: Pick<Project, "slug" | "name">;
  mission: Pick<Mission, "number" | "title">;
  /** The last time it was sent back. */
  at: string;
  findings: string[];
}

/** The missions QA or Code Review sent back since `since`, latest first, each with what was found. */
export function sentBackMissions(projects: readonly Project[], missions: readonly Mission[], since: string): SentBackMission[] {
  const byId = new Map(projects.map((project) => [project.id, project]));
  return missions
    .flatMap((mission): SentBackMission[] => {
      const project = byId.get(mission.projectId);
      const at = developmentRounds(mission.history).filter(isSendBackRound).at(-1)?.at;
      if (!project || !at || at < since) return [];
      // Red CI and conflicts are not habits a skill corrects; entries from before the source was kept are read as well.
      const entries = (mission.correctionHistory ?? []).filter((entry) => !entry.source || entry.source === "qa" || entry.source === "review");
      const findings = [...new Set(entries.flatMap((entry) => entry.findings))].slice(-FINDINGS_PER_MISSION).map((finding) => (finding.length > FINDING_CHARS ? `${finding.slice(0, FINDING_CHARS)}…` : finding));
      return findings.length ? [{ ref: `${project.slug}#${mission.number}`, project, mission, at, findings }] : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at));
}

/** The suggestions as they are stored: only complete ones, that cite at least two of the missions shown, under a title not used already. */
export function validSuggestions(output: SkillSuggestionOutput, shown: readonly SentBackMission[], taken: readonly string[], stamp: { newId: () => string; now: string }): SkillSuggestion[] {
  const byRef = new Map(shown.map((entry) => [entry.ref, entry]));
  const titles = new Set(taken.map((title) => title.toLowerCase()));
  const kept: SkillSuggestion[] = [];
  for (const skill of output.skills) {
    const title = skill.title.replace(/\s+/g, " ").trim().slice(0, ARTICLE_TITLE_MAX_CHARS);
    const content = skill.content.trim();
    const reason = skill.reason.replace(/\s+/g, " ").trim();
    const evidence = [...new Set(skill.missions.map((ref) => ref.trim()))].flatMap((ref) => byRef.get(ref) ?? []);
    if (!title || !content || !reason || content.length > SKILL_CHARS || evidence.length < LEARNING_MIN_EVIDENCE || titles.has(title.toLowerCase())) continue;
    titles.add(title.toLowerCase());
    kept.push({
      id: stamp.newId(),
      title,
      content,
      reason,
      evidence: evidence.map(({ project, mission }) => ({ projectSlug: project.slug, projectName: project.name, missionNumber: mission.number, missionTitle: mission.title })),
      createdAt: stamp.now,
    });
  }
  return kept;
}

/** The learning record once a suggestion was added or dismissed; the title of a dismissed one is kept so it is not made again. */
export function withoutSuggestion(learning: SkillLearning | undefined, id: string, dismissed: boolean): SkillLearning | undefined {
  const suggestion = learning?.suggestions.find((candidate) => candidate.id === id);
  if (!learning || !suggestion) return learning;
  return {
    ...learning,
    suggestions: learning.suggestions.filter((candidate) => candidate.id !== id),
    dismissed: dismissed ? [...learning.dismissed, suggestion.title].slice(-MAX_DISMISSED) : learning.dismissed,
  };
}

export interface SkillLearningDeskOptions {
  plan: PlanDesk;
  store: ControlStore;
  agents: AgentRuntime;
  now: () => string;
  newId: () => string;
  prices: PriceTable;
  logger?: CouncilLogger;
}

export class SkillLearningDesk {
  /** Owners whose send-backs this process is reading. */
  private readonly reading = new Set<string>();

  constructor(private readonly options: SkillLearningDeskOptions) {}

  private async sentBack(ownerId: string): Promise<{ projects: Project[]; sentBack: SentBackMission[] }> {
    const { store } = this.options;
    const projects = (await store.listProjects(ownerId)).filter((project) => project.status !== "archived");
    const missions = (await Promise.all(projects.map((project) => store.listMissions(project.id)))).flat();
    const since = new Date(Date.parse(this.options.now()) - WINDOW_DAYS * 86_400_000).toISOString();
    return { projects, sentBack: sentBackMissions(projects, missions, since) };
  }

  /** After a merge: looks again once `LEARNING_AFTER_MISSIONS` missions were sent back since the last look. Never throws. */
  async afterMerge(ownerId: string): Promise<void> {
    try {
      const learning = (await this.options.store.getOwnerTeam(ownerId))?.learning;
      if ((learning?.suggestions.length ?? 0) >= LEARNING_MAX_SUGGESTIONS) return;
      const { projects, sentBack } = await this.sentBack(ownerId);
      const fresh = sentBack.filter((entry) => !learning?.reviewedAt || entry.at > learning.reviewedAt);
      if (fresh.length < LEARNING_AFTER_MISSIONS || !this.seat(projects[0]).available) return;
      await this.look(ownerId);
    } catch (error) {
      if (!(error instanceof PlanPendingError)) this.options.logger?.log("warn", "control.skill_learning_failed", { ownerId, message: errorMessage(error) });
    }
  }

  /** Whether the Product Owner's seat can write skills now, or why not. */
  seat(project: Project | undefined): { available: true } | { available: false; reason: string } {
    if (!project) return { available: false, reason: "Create a project first" };
    const resolution = this.options.agents.resolve(project, "product_owner");
    if (!resolution.ok) return { available: false, reason: resolution.reason };
    if (!resolution.provider.suggestSkills) return { available: false, reason: `${resolution.agent.label} cannot write skills` };
    return { available: true };
  }

  /** Reads the send-backs and stores what they suggest; the suggestions added, or a `SkillLearningError`. */
  async look(ownerId: string): Promise<SkillSuggestion[]> {
    if (this.reading.has(ownerId)) throw new SkillLearningError("Kairen is already reading what was sent back");
    this.reading.add(ownerId);
    try {
      const { projects, sentBack } = await this.sentBack(ownerId);
      if (sentBack.length < LEARNING_MIN_EVIDENCE) throw new SkillLearningError(NOTHING_SENT_BACK);
      // The run is recorded on the owner's first project: the seat is the owner's, a run belongs to a project.
      const project = projects[0];
      const step = await this.options.plan.step({ scope: `learning:${ownerId}`, ownerId, projectId: project.id, role: "product_owner", resume: { operation: "command", args: ["suggestSkills", ownerId] } });
      return await step.run(() => this.write(ownerId, project, sentBack.slice(0, MAX_MISSIONS)));
    } finally {
      this.reading.delete(ownerId);
    }
  }

  private async write(ownerId: string, project: Project, shown: SentBackMission[]): Promise<SkillSuggestion[]> {
    const { store, agents, plan } = this.options;
    const resolution = agents.resolve(project, "product_owner");
    if (!resolution.ok) throw new SkillLearningError(resolution.reason);
    if (!resolution.provider.suggestSkills) throw new SkillLearningError(`${resolution.agent.label} cannot write skills`);
    const team = await store.getOwnerTeam(ownerId);
    const input: SkillSuggestionInput = {
      missions: shown.map(({ ref, mission, findings }) => ({ ref, title: mission.title, findings })),
      skills: articlesFor(team?.library, "developer").map(({ title, content }) => ({ title, content })),
      refused: [...(team?.learning?.dismissed ?? []), ...(team?.learning?.suggestions ?? []).map((suggestion) => suggestion.title)],
      max: LEARNING_MAX_SUGGESTIONS,
    };
    const run: AgentRun = { id: this.options.newId(), projectId: project.id, role: "product_owner", agentId: resolution.agent.id, model: resolution.model, status: "running", activity: "Learning from what was sent back", startedAt: plan.startedAt() ?? this.options.now() };
    let usage: TokenUsage | undefined;
    const onUsage: NonNullable<AgentCallContext["onUsage"]> = (call) => {
      usage = addUsage(usage ?? EMPTY_USAGE, usageOfCall(call, this.options.prices));
    };
    try {
      const output = await resolution.provider.suggestSkills({ project, assignment: resolution.assignment, model: resolution.model, onUsage }, input);
      const now = this.options.now();
      const titles = [...input.skills.map((skill) => skill.title), ...input.refused];
      const suggestions = validSuggestions(output, shown, titles, { newId: this.options.newId, now }).slice(0, input.max);
      await this.save(ownerId, (learning) => ({ dismissed: learning?.dismissed ?? [], suggestions: [...(learning?.suggestions ?? []), ...suggestions], reviewedAt: now }));
      await store.saveRun({ ...run, status: "succeeded", summary: suggestions.length ? `Suggested ${suggestions.map((suggestion) => `“${suggestion.title}”`).join(", ")}` : "No repeated defect found", usage, finishedAt: now });
      return suggestions;
    } catch (error) {
      if (error instanceof PlanPendingError) throw error;
      const message = errorMessage(error);
      await store.saveRun({ ...run, status: "failed", error: message, usage, finishedAt: this.options.now() });
      throw new SkillLearningError(`${resolution.agent.label}: ${message}`);
    }
  }

  /** One change to the learning record, on the team as it is now. */
  private async save(ownerId: string, change: (learning: SkillLearning | undefined) => SkillLearning): Promise<OwnerTeam | undefined> {
    for (let attempt = 0; ; attempt += 1) {
      const team = await this.options.store.getOwnerTeam(ownerId);
      if (!team) return undefined;
      try {
        return await this.options.store.saveOwnerTeam({ ...team, learning: change(team.learning), updatedAt: this.options.now() });
      } catch (error) {
        if (!(error instanceof RevisionConflictError) || attempt >= 5) throw error;
      }
    }
  }
}

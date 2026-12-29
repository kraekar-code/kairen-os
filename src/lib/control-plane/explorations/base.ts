import type { AnalysisExtension } from "@/extensions/host";
import type { CouncilLogger } from "@/lib/council/logger";
import type { AgentCallContext, AgentProvider } from "../agents/contracts";
import type { AgentRuntime, ResolvedAgent } from "../agents/runtime";
import { analysisRunning } from "../analyses";
import { EXPLORATION_ATTACHMENT_LIMITS, formatBytes } from "../domain/attachments";
import type { MissionMarathon } from "../domain/marathon";
import type { AgentRole, Exploration, ExplorationMessage, ExplorationMockup, Mission, MissionAttachment, MissionSpec, MissionTrack, Project, TokenUsage } from "../domain/types";
import type { GitHubPort } from "../github/port";
import type { AnalysisRunner } from "../github/runner";
import type { PlanDesk } from "../plan-tasks";
import { type ControlStore, RevisionConflictError } from "../store/store";
import { addUsage, EMPTY_USAGE, type PriceTable, usageOfCall } from "../usage";
import { ExplorationError, MAX_EXPLORATION_MESSAGE } from "./shared";

export interface ExplorationDeskOptions {
  /** The missions' model calls on the owner's Claude plan. */
  plan: PlanDesk;
  store: ControlStore;
  agents: AgentRuntime;
  github: (project: Project) => GitHubPort | undefined;
  now: () => string;
  newId: () => string;
  prices: PriceTable;
  leaseMs: number;
  logger?: CouncilLogger;
  /**
   * Stores one of the exploration's mockups as a file the mission carries
   * (its HTML source, which the developer opens like any attachment).
   * Without it (no Blob store), a mission carries no mockup.
   */
  publishMockup?: (mockup: ExplorationMockup, ownerId: string) => Promise<MissionAttachment>;
  /** Removes files published for a mission that was then not created. */
  discardAttachments?: (urls: readonly string[]) => Promise<void>;
  /**
   * Kairen's runner for deep analyses (kairen-analysis.yml). Without it the
   * Explorer proposes none, and none can be launched.
   */
  analysisRunner?: AnalysisRunner;
  /** The ordinary intake: a request, from the exploration it came out of, with the images and mockups it carries over. */
  submit: (
    project: Project,
    request: string,
    actorId: string,
    origin: { title: string; exploration: { id: string; number: number }; idea?: { id: string; launch: string }; dependsOn?: string[]; marathon?: { run: MissionMarathon; spec: MissionSpec } },
    attachments?: MissionAttachment[],
    /** Undefined: the project's default track; null: none (Guided). */
    track?: MissionTrack | null,
  ) => Promise<Mission>;
}

/**
 * The conversation as the model reads it. Each image a message carries is
 * named by an `[image: name]` marker, so an image-only question is not an
 * empty one and the images sent along (`ExplorationInput.images`) can be
 * told apart.
 */
export type ExplorationActivity = "answering" | "analysing" | "failed";

/**
 * What an exploration is doing right now, derived and never stored: the
 * Explorer writing an answer (a pending whose lease has not expired), a deep
 * analysis running, or the last question that failed to be answered.
 */
export function explorationActivity(exploration: Pick<Exploration, "pending" | "analysis" | "messages" | "failure">, now: string, leaseMs: number): ExplorationActivity | undefined {
  if (exploration.pending?.plan || (exploration.pending && Date.parse(now) - Date.parse(exploration.pending.since) < leaseMs)) return "answering";
  if (analysisRunning(exploration.analysis, now)) return "analysing";
  if (exploration.messages.at(-1)?.author === "human" && exploration.failure) return "failed";
  return undefined;
}

/** The desk's store and clock, and the reads and writes of one exploration. */
export abstract class ExplorationBase {
  /** The kinds of analysis the extensions of this build add. */
  protected readonly analysisKinds = new Map<string, AnalysisExtension>();
  /** When Kairen last asked GitHub about each running analysis's run, in ms. */
  protected readonly analysisRunChecks = new Map<string, number>();

  constructor(protected readonly options: ExplorationDeskOptions) {}

  protected get store(): ControlStore {
    return this.options.store;
  }

  protected now(): string {
    return this.options.now();
  }

  protected message(author: ExplorationMessage["author"], content: string, extra: Partial<ExplorationMessage> = {}): ExplorationMessage {
    return { id: this.options.newId(), author, content, at: this.now(), ...extra };
  }

  /** The human's message: text, images, or both. The images were verified against the Blob store by the caller. */
  protected question(text: string, attachments: readonly MissionAttachment[]): ExplorationMessage {
    const question = text.trim();
    if (!question && attachments.length === 0) throw new ExplorationError("Ask a question");
    if (question.length > MAX_EXPLORATION_MESSAGE) throw new ExplorationError(`Keep a message under ${MAX_EXPLORATION_MESSAGE.toLocaleString("en")} characters`);
    const limits = EXPLORATION_ATTACHMENT_LIMITS;
    if (attachments.length > limits.maxFiles) throw new ExplorationError(`Attach at most ${limits.maxFiles} images`);
    if (attachments.some((attachment) => !limits.contentTypes.includes(attachment.contentType) || attachment.size > limits.maxBytes)) {
      throw new ExplorationError(`Attach PNG, JPEG, GIF or WebP images up to ${formatBytes(limits.maxBytes)}`);
    }
    return this.message("human", question, attachments.length ? { attachments: [...attachments] } : {});
  }

  /** An answer is being written and its lease has not expired. */
  isAnswering(exploration: Pick<Exploration, "pending">): boolean {
    return Boolean(exploration.pending && ((exploration.pending.plan && this.options.plan.active) || Date.parse(this.now()) - Date.parse(exploration.pending.since) < this.options.leaseMs));
  }

  activity(exploration: Pick<Exploration, "pending" | "analysis" | "messages" | "failure">): ExplorationActivity | undefined {
    return explorationActivity(exploration, this.now(), this.options.leaseMs);
  }

  /** The last message is the human's and nobody is answering it. */
  awaitsAnswer(exploration: Exploration): boolean {
    return exploration.status === "open" && exploration.messages.at(-1)?.author === "human" && !this.isAnswering(exploration);
  }

  async get(project: Project, number: number): Promise<Exploration> {
    const exploration = Number.isInteger(number) ? await this.store.getExplorationByNumber(project.id, number) : undefined;
    if (!exploration) throw new ExplorationError("Exploration not found");
    return exploration;
  }

  /** One mockup of the conversation, by id, to serve on its own URL. */
  async mockup(project: Project, number: number, mockupId: string): Promise<ExplorationMockup> {
    const exploration = await this.get(project, number);
    const mockup = exploration.messages.flatMap((message) => message.mockups ?? []).find((item) => item.id === mockupId);
    if (!mockup) throw new ExplorationError("Mockup not found");
    return mockup;
  }

  /** Re-reads the exploration and applies `mutate` until the write wins; `mutate` returns undefined to leave it as it is. */
  protected async mutate(project: Project, number: number, mutate: (current: Exploration) => Exploration | undefined): Promise<Exploration> {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const current = await this.get(project, number);
      const next = mutate(current);
      if (!next) return current;
      try {
        return await this.store.updateExploration({ ...next, updatedAt: this.now() });
      } catch (error) {
        if (!(error instanceof RevisionConflictError)) throw error;
      }
    }
    throw new ExplorationError("The exploration keeps changing; try again");
  }

  protected async record(project: Project, exploration: Pick<Exploration, "number">, message: string, mission?: Pick<Mission, "id" | "number">, actor: AgentRole = "explorer"): Promise<void> {
    await this.store.appendActivity({
      id: this.options.newId(),
      projectId: project.id,
      missionId: mission?.id,
      missionNumber: mission?.number,
      explorationNumber: exploration.number,
      actor,
      message,
      tone: "info",
      at: this.now(),
    });
  }

  /** What the owner asked for on their Claude plan could not be written: said on the exploration, since they are no longer waiting for it. */
  async notice(project: Project, number: number, notice: string | undefined): Promise<void> {
    await this.mutate(project, number, (current) => (current.notice === notice ? undefined : { ...current, notice }));
  }

  protected async call<T>(
    resolution: ResolvedAgent,
    project: Project,
    github: GitHubPort | undefined,
    onUsage: AgentCallContext["onUsage"],
    work: (provider: AgentProvider, context: AgentCallContext) => Promise<T>,
  ): Promise<T> {
    return work(resolution.provider, { project, assignment: resolution.assignment, model: resolution.model, github, onUsage });
  }

  protected usageMeter(): { onUsage: NonNullable<AgentCallContext["onUsage"]>; usage: () => TokenUsage | undefined } {
    let total: TokenUsage | undefined;
    return {
      onUsage: (call) => {
        total = addUsage(total ?? EMPTY_USAGE, usageOfCall(call, this.options.prices));
      },
      usage: () => total,
    };
  }
}

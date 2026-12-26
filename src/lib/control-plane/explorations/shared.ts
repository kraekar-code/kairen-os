import type { ExplorationInput, MissionDigest } from "../agents/contracts";
import { MAX_ATTACHMENTS } from "../domain/attachments";
import type { AnalysisProposal, Exploration, ExplorationMessage, ExplorationMockup, Mission, MissionAttachment, MissionMode } from "../domain/types";

/** What the parts of an exploration share. */

export class ExplorationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExplorationError";
  }
}

export const MAX_EXPLORATION_MESSAGE = 8000;

/** The owner's direction as the Explorer's input: nothing when it is blank, so the prompt stays what it was. */
export function directionInput(direction: string | undefined): { direction?: string } {
  const trimmed = direction?.trim();
  return trimmed ? { direction: trimmed } : {};
}

export interface MissionDraftInput {
  title: string;
  request: string;
  acceptanceCriteria: string[];
  impactedAreas: string[];
  outOfScope: string[];
  /**
   * The ids of the exploration's mockups the mission carries, as the human
   * ticked them (none when empty); when absent, the most recent one.
   */
  mockups?: string[];
  /** The Explorer's advice on the mission's mode, kept with the draft. */
  recommendedMode?: MissionMode;
  modeRationale?: string;
  /** The mode the human picked when confirming; absent: the project's default. */
  mode?: MissionMode;
}

export const NEXT_ACTIONS = ["Draft ready", "Analysis proposed", "Saved as idea", "Your turn"] as const;

/** What an open exploration expects next. */
export type ExplorationNextAction = (typeof NEXT_ACTIONS)[number];

/**
 * What is expected next on an exploration, in addition to its activity;
 * derived from its fields and never stored. A closed exploration (archived or
 * turned into a mission) only ever shows 'Saved as idea', when an Idea points
 * to it; the other statuses need it open. For an open one, when several apply,
 * the most specific wins, in this order:
 *
 * 1. 'Draft ready': the Explorer's mission draft is waiting for review.
 * 2. 'Analysis proposed': the latest proposal of a deep analysis has no outcome yet.
 * 3. 'Saved as idea': an Idea points to the exploration (`keptAsIdea`).
 * 4. 'Your turn': the last message is the Explorer's, so the next move is the human's.
 *
 * (A draft and a proposal both sit under an Explorer message, so 'Your turn'
 * comes last: it is the general case the others refine.)
 */
export function explorationNextAction(
  exploration: { status: Exploration["status"]; messages: ReadonlyArray<{ author: ExplorationMessage["author"]; proposal?: { outcome?: AnalysisProposal["outcome"] } }>; draft?: unknown; hasDraft?: boolean; keptAsIdea?: boolean },
): ExplorationNextAction | undefined {
  // A closed (archived or converted) exploration expects nothing from anyone, but the Idea that points to it stays worth showing.
  if (exploration.status !== "open") return exploration.keptAsIdea ? "Saved as idea" : undefined;
  if (exploration.draft || exploration.hasDraft) return "Draft ready";
  const proposed = [...exploration.messages].reverse().find((message) => message.proposal);
  if (proposed && !proposed.proposal?.outcome) return "Analysis proposed";
  if (exploration.keptAsIdea) return "Saved as idea";
  if (exploration.messages.at(-1)?.author === "explorer") return "Your turn";
  return undefined;
}

export function conversationForModel(messages: readonly ExplorationMessage[]): ExplorationInput["messages"] {
  return messages.map(({ author, content, attachments, mockups }) => {
    // The mockups the Explorer drew come along, so the next one can build on them and the draft can describe them.
    const drawn = mockups?.length ? { mockups } : {};
    if (!attachments?.length) return { author, content, ...drawn };
    const markers = attachments.map((attachment) => `[image: ${attachment.name}]`).join("\n");
    return { author, content: content ? `${content}\n\n${markers}` : markers, ...drawn };
  });
}

/**
 * The images a mission carries over from its exploration: the most recent
 * first (last question first, each question's images in the order attached),
 * each file once, at most `max` of them.
 */
export function explorationImages(exploration: Pick<Exploration, "messages">, max = MAX_ATTACHMENTS): MissionAttachment[] {
  const images: MissionAttachment[] = [];
  const seen = new Set<string>();
  for (const message of [...exploration.messages].reverse()) {
    for (const attachment of message.attachments ?? []) {
      if (images.length >= max) return images;
      if (seen.has(attachment.url)) continue;
      seen.add(attachment.url);
      images.push(attachment);
    }
  }
  return images;
}

/** The exploration's mockups, the most recent first (the last one drawn is usually the design the conversation arrived at). */
export function explorationMockups(exploration: Pick<Exploration, "messages">, max = Number.POSITIVE_INFINITY): ExplorationMockup[] {
  const mockups: ExplorationMockup[] = [];
  for (const message of [...exploration.messages].reverse()) {
    for (const mockup of [...(message.mockups ?? [])].reverse()) {
      if (mockups.length >= max) return mockups;
      mockups.push(mockup);
    }
  }
  return mockups;
}

export function digests(missions: readonly Mission[]): MissionDigest[] {
  return missions
    .filter((mission) => mission.status !== "cancelled")
    .slice(-60)
    .map((mission) => ({ id: mission.id, number: mission.number, title: mission.title, status: mission.status, summary: mission.spec?.summary, impactedAreas: mission.spec?.impactedAreas ?? [] }));
}

export function fallbackTitle(exploration: Pick<Exploration, "messages">): string {
  const first = exploration.messages.find((message) => message.author === "human" && message.content.trim())?.content ?? "";
  const line = first.trim().split(/\n/)[0].replace(/\s+/g, " ");
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line || "Exploration";
}

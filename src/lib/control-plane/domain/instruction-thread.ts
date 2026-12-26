import { attachmentKind, formatBytes, MAX_ATTACHMENT_BYTES, MISSION_ATTACHMENT_LIMITS, type AttachmentLimits } from "./attachments";
import type { Decision, DecisionKind, InstructionThreadEntry, Mission, MissionAttachment } from "./types";

/**
 * The mission page's "Provide instruction" panel: while a mission is blocked on
 * a correction_limit or agent_failure decision, the owner sends Claude Code one
 * targeted instruction, with one file if it needs one, without opening a
 * diagnosis. The instruction becomes this round's owner feedback (as a
 * diagnosis's another_round does) and the decision is answered with "retry",
 * so the developer starts a new run from the pull request's head.
 *
 * Each instruction is also kept in `Mission.instructionThread`, the panel's own
 * comments thread: it outlives the block (a retry, a diagnosis-based unblock,
 * another instruction) and never mixes with the general comments.
 */

/** The decisions the panel answers; never clarification, split, cost_limit or knowledge_update. */
export const INSTRUCTION_DECISION_KINDS: readonly DecisionKind[] = ["correction_limit", "agent_failure"];

/** Instructions a mission keeps; the oldest drop off past it. */
export const INSTRUCTION_THREAD_CAP = 30;

/** Longest instruction accepted, in characters. */
export const INSTRUCTION_MAX_CHARS = 4000;

/** One file, image or PDF, up to 25 MB: a mission attachment's types and size. */
export const INSTRUCTION_ATTACHMENT_LIMITS: AttachmentLimits = {
  ...MISSION_ATTACHMENT_LIMITS,
  maxFiles: 1,
  maxBytes: MAX_ATTACHMENT_BYTES,
  contentTypes: MISSION_ATTACHMENT_LIMITS.contentTypes.filter((type) => type !== "text/html"),
  accept: ".png,.jpg,.jpeg,.gif,.webp,.pdf",
  kinds: "Images (PNG, JPEG, GIF, WebP) or PDF",
};

/** Whether the panel's form shows for this decision: the open decision the mission is blocked on, of a kind that takes an instruction. */
export function canProvideInstruction(mission: Pick<Mission, "status" | "blocker">, decision: Pick<Decision, "id" | "kind" | "status">): boolean {
  return mission.status === "blocked" && mission.blocker?.decisionId === decision.id && decision.status === "open" && INSTRUCTION_DECISION_KINDS.includes(decision.kind);
}

/** The thread with `entry` added at the end, bounded by INSTRUCTION_THREAD_CAP. */
export function appendInstruction(thread: readonly InstructionThreadEntry[] | undefined, entry: InstructionThreadEntry): InstructionThreadEntry[] {
  return [...(thread ?? []), entry].slice(-INSTRUCTION_THREAD_CAP);
}

/** The feedback line the developer receives: the instruction, and the file to use when there is one. */
export function instructionFeedback(text: string, attachment?: MissionAttachment): string {
  const instruction = `Instruction from the owner: ${text.trim()}`;
  if (!attachment) return instruction;
  return `${instruction}\n\nAttached file: [${attachment.name}](${attachment.url}) (${attachmentKind(attachment)}, ${formatBytes(attachment.size)}) — also listed in the task's attached files.`;
}

/** One comment of the panel's thread: the owner's instruction, or what Claude Code's next run reported. */
export interface InstructionThreadItem {
  id: string;
  author: "owner" | "developer";
  at: string;
  text: string;
  attachment?: MissionAttachment;
}

/**
 * The thread as the panel shows it, oldest first: the owner's instructions,
 * and the summaries of Claude Code's runs reported since the first one (its
 * answers to them). Empty while no instruction was sent.
 */
export function instructionThreadItems(mission: Pick<Mission, "instructionThread" | "developerUsage">): InstructionThreadItem[] {
  const thread = mission.instructionThread ?? [];
  if (thread.length === 0) return [];
  const since = Date.parse(thread[0].at);
  const owner = thread.map((entry): InstructionThreadItem => ({ id: entry.id, author: "owner", at: entry.at, text: entry.text, ...(entry.attachment ? { attachment: entry.attachment } : {}) }));
  const developer = (mission.developerUsage?.reports ?? [])
    .filter((report) => report.summary && Date.parse(report.at) > since)
    .map((report): InstructionThreadItem => ({ id: `run-${report.commentId}`, author: "developer", at: report.at, text: report.summary! }));
  return [...owner, ...developer].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

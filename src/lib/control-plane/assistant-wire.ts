import type { AssistantEvent, AssistantMockup, AssistantProposal } from "./assistant";

/**
 * What the Assistant route and the chat page share: the stream's frames and
 * the limits of a proposal card's fields. Type imports only, so the browser
 * bundle takes none of the server side.
 */

export const PROPOSAL_LIMITS = { question: 1000, title: 200 } as const;

/** What an attention card says when its item was handled before the click, and what propose_answer_decision answers on a decision no longer open. */
export const ALREADY_HANDLED = "Already handled";

/** What POST /api/assistant accepts; the browser sends a window within these. */
export const ASSISTANT_MAX_MESSAGES = 40;
export const ASSISTANT_MAX_MESSAGE_CHARS = 8000;
/** The cap of a message in an idea session, raised so a long pitch, dictated included, fits in one. */
export const IDEA_SESSION_MAX_MESSAGE_CHARS = 20_000;

/** The item of the page the owner is viewing when a message is sent. */
export type AssistantPageItem = { kind: "mission"; number: number } | { kind: "exploration"; number: number } | { kind: "idea"; id: string };

const PAGE_ITEM_ID_CHARS = 200;

/** A request's `pageItem` when it is well formed, otherwise undefined: an invalid one is ignored, not refused. */
export function parsePageItem(value: unknown): AssistantPageItem | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { kind, number, id } = value as { kind?: unknown; number?: unknown; id?: unknown };
  if (kind === "mission" || kind === "exploration") {
    return typeof number === "number" && Number.isInteger(number) && number > 0 ? { kind, number } : undefined;
  }
  if (kind === "idea") {
    const trimmed = typeof id === "string" ? id.trim() : "";
    return trimmed && trimmed.length <= PAGE_ITEM_ID_CHARS ? { kind, id: trimmed } : undefined;
  }
  return undefined;
}

/** Where a mockup version Veqi drew is served, framed by the thread and openable on its own. */
export function mockupVersionHref(id: string): string {
  return `/mockups/${encodeURIComponent(id)}`;
}

/** What the browser reads from the stream. */
export type AssistantFrame =
  | { type: "text"; text: string }
  | { type: "proposal"; proposal: AssistantProposal }
  | { type: "drawing"; screen: string }
  | { type: "drawn"; screen: string; mockup?: AssistantMockup }
  | { type: "failure"; message: string }
  | { type: "done" };

export function toAssistantFrame(event: AssistantEvent): AssistantFrame {
  return event.type === "done" ? { type: "done" } : event;
}

/** One frame in the `text/event-stream` wire format. */
export function toAssistantSse(frame: AssistantFrame): string {
  return `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`;
}

/** The frames in `buffer`, and what is left of an unfinished one. */
export function parseAssistantSse(buffer: string): { frames: AssistantFrame[]; rest: string } {
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  const frames: AssistantFrame[] = [];
  for (const part of parts) {
    const data = part
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      const frame = JSON.parse(data) as AssistantFrame;
      if (frame && typeof frame.type === "string") frames.push(frame);
    } catch {
      // A frame that is not JSON is not ours; the stream going on is more useful than failing on it.
    }
  }
  return { frames, rest };
}

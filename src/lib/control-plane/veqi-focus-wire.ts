import type { AssistantMockup, AssistantProposal } from "./assistant";
import { parseAssistantSse } from "./assistant-wire";
import type { VeqiDocumentExtract } from "@/veqi/core/types";

/**
 * Veqi Focus on the wire, shared by the server and the browser: the frames
 * of an answer's `text/event-stream`, the conversations as the list shows
 * them, and what Veqi is doing as a short line ("Reading src/app/page.tsx").
 * The frames are the project chat's (assistant-wire.ts), plus `step`, and a
 * `proposal` that names the project it acts on.
 */

export type FocusFrame =
  | { type: "text"; text: string }
  /** A card; `project` is the project it acts on (absent for Veqi's own instructions card). */
  | { type: "proposal"; proposal: AssistantProposal; project?: string }
  | { type: "drawing"; screen: string }
  | { type: "drawn"; screen: string; mockup?: AssistantMockup }
  /** A tool is about to run: what Veqi is doing, as a line the thread shows until text comes. */
  | { type: "step"; label: string }
  | { type: "failure"; message: string }
  | { type: "done" };

export function toFocusSse(frame: FocusFrame): string {
  return `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`;
}

export function parseFocusSse(buffer: string): { frames: FocusFrame[]; rest: string } {
  const { frames, rest } = parseAssistantSse(buffer);
  return { frames: frames as unknown as FocusFrame[], rest };
}

/** The prefix of a Focus conversation's id: its conversations are Veqi conversations like any other. */
export const FOCUS_CONVERSATION_PREFIX = "focus:";
/** The surface Focus turns are recorded under. */
export const FOCUS_SURFACE = "kairen-focus";
export const FOCUS_MAX_MESSAGE_CHARS = 20_000;
/** Projects one conversation may bring in at once. */
export const FOCUS_MAX_PROJECTS = 8;
/** Messages a conversation shows when it opens. */
export const FOCUS_HISTORY = 200;

export function isFocusConversationId(id: string): boolean {
  return id.startsWith(FOCUS_CONVERSATION_PREFIX) && /^focus:[A-Za-z0-9-]{8,64}$/.test(id);
}

/** A conversation as the Focus sidebar lists it. */
export interface FocusConversationSummary {
  id: string;
  title: string;
  /** The last answer's first words, or what the turn failed with. */
  preview?: string;
  updatedAt: string;
  createdAt: string;
  pinned: boolean;
  projects: string[];
  /** A turn is still running (its deadline not passed). */
  answering: boolean;
  /** The last answer came after the user last read the conversation. */
  unread: boolean;
  /** The last answer holds a card waiting for the user's decision. */
  awaiting: boolean;
  failed: boolean;
}

/** What came of a card the owner acted on. */
export interface FocusHandled {
  message: string;
  href?: string;
}

/** A stored message as the thread shows it. */
export interface FocusMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  proposals: Array<{ proposal: AssistantProposal; project?: string; /** The card's key, to say it was acted on. */ key?: string; handled?: FocusHandled }>;
  mockups?: AssistantMockup[];
  /** The files the owner attached, shown inline in the thread. */
  attachments?: FocusAttachment[];
}

/** A file attached in Focus: uploaded to Vercel Blob, then checked against the store before the conversation keeps it. */
export interface FocusAttachment {
  url: string;
  name: string;
  contentType: string;
  size: number;
  /** A PDF, Word, Excel or PowerPoint file's content, extracted when it was attached: shown under its card. */
  extract?: VeqiDocumentExtract;
}

/**
 * A message of an incognito conversation, as the browser sends it back with
 * each turn: the server keeps none, so the browser holds the thread (and the
 * files attached, already checked) for as long as the session runs.
 */
export interface FocusHistoryEntry {
  role: "user" | "assistant";
  content: string;
  attachments?: FocusAttachment[];
}

/** Messages of an incognito thread a turn takes; the engine reads its usual window of them. */
export const FOCUS_INCOGNITO_HISTORY = 200;

function text(value: unknown, max = 80): string {
  const raw = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
  return raw.length > max ? `${raw.slice(0, max - 1)}…` : raw;
}

/** What Veqi is doing while a tool runs, said in a few words; the tool's own name when Kairen has no better line. */
export function stepLabel(tool: string, args: Record<string, unknown>): string {
  const project = text(args.project, 40);
  const on = project ? ` in ${project}` : "";
  switch (tool) {
    case "veqi_web_search":
      return text(args.query) ? `Searching the web for “${text(args.query)}”` : "Searching the web";
    case "read_repository_file":
      return text(args.path, 120) ? `Reading ${text(args.path, 120)}${on}` : `Reading a file${on}`;
    case "list_repository_files":
      return text(args.directory, 120) ? `Browsing ${text(args.directory, 120)}${on}` : `Browsing the code${on}`;
    case "list_recent_commits":
      return `Reading the latest commits${on}`;
    case "list_projects":
      return "Looking at your projects";
    case "get_project_state":
      return project ? `Checking where ${project} stands` : "Checking the project";
    case "get_brief_and_knowledge":
      return `Reading the brief${on}`;
    case "list_missions":
      return `Reading the missions${on}`;
    case "get_mission":
      return args.number !== undefined ? `Reading Mission #${text(args.number, 10)}${on}` : `Reading a mission${on}`;
    case "list_open_decisions":
    case "list_attention":
      return `Checking what waits for you${on}`;
    case "get_costs":
      return `Reading the costs${on}`;
    case "list_releases":
      return `Reading the releases${on}`;
    case "draw_mockup":
      return text(args.screen) ? `Drawing ${text(args.screen)}` : "Drawing a screen";
    case "prepare_mission":
      return `Preparing a mission${on}`;
    case "veqi_remember":
      return "Remembering this";
    case "veqi_get_instructions":
    case "veqi_propose_instructions":
      return "Reviewing my instructions";
    default:
      return `Using ${tool.replace(/_/g, " ")}${on}`;
  }
}

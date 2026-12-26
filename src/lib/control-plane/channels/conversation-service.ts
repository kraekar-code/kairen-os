import { NO_VEQI_ACCOUNT, projectThreadId, type VeqiAssistant } from "@/veqi/kairen/assistant-adapter";
import type { AssistantEvent, AssistantProposal } from "../assistant";
import { ASSISTANT_MAX_MESSAGE_CHARS } from "../assistant-wire";
import type { Project, VeqiChannel } from "../domain/types";
import type { ControlService } from "../service";
import { errorMessage } from "@/lib/error-message";

/**
 * Veqi's conversation with the owner about a project on a messaging channel
 * (Mission #360). Every channel goes through Veqi (`VeqiAssistant`), on the
 * project's one thread: what the owner said on WhatsApp is in the thread the
 * web chat answers from, and the reverse. Veqi keeps the thread.
 */

export interface ChannelConversationDeps {
  service: Pick<ControlService, "listProjects">;
  /** `conversation` lets a channel continue a conversation it picked; `markRead` marks the answers it delivers read. */
  chat: Pick<VeqiAssistant, "ask"> & Partial<Pick<VeqiAssistant, "conversation" | "markRead">>;
  now?: () => string;
}

/** What a channel gets back: Veqi's reply as plain text, and the project and conversation it was about. */
export interface ChannelReply {
  text: string;
  project?: Pick<Project, "id" | "slug" | "name">;
  /** The owner's conversation the message went to, when Veqi was asked. */
  conversationId?: string;
  /** True when Veqi could not answer (the reply then says so). */
  failed?: boolean;
  /** The cards the channel shows with their own buttons (`converse`'s `buttons`), left out of `text`. */
  proposals?: AssistantProposal[];
}

/** Said when the owner has no project to talk about. */
export const NO_PROJECT_REPLY = "You have no active project in Kairen yet: create one there, then message me about it.";

/** Said when a message names no project and none was discussed before. */
export function whichProjectReply(projects: readonly Pick<Project, "name">[]): string {
  return `Which project is this about? Name one of: ${projects.map((project) => project.name).join(", ")}.`;
}

/** Said when the assistant fails. */
export const FAILURE_REPLY = "Sorry, I could not answer just now. Please try again in a moment.";

/** A card the web shows with buttons, as a line a text channel can show. */
export function proposalLine(proposal: AssistantProposal): string {
  switch (proposal.kind) {
    case "exploration":
      return `Proposed exploration: "${proposal.question}". Open Kairen to start it.`;
    case "mission":
      return `Proposed mission: "${proposal.title}". Open Kairen to create it.`;
    case "attention":
      return `Waiting for you: ${proposal.card.title}. Open Kairen to act on it.`;
    case "write":
      return `Proposed: ${proposal.card.title}. Open Kairen to confirm it.`;
    case "instructions":
      return "Proposed: new instructions for Veqi. Open Kairen to accept them.";
  }
}

function normalized(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");
}

/** The project whose name or slug the message names, the longest name winning; undefined when it names none. */
export function projectNamedIn<P extends Pick<Project, "slug" | "name">>(projects: readonly P[], text: string): P | undefined {
  const message = normalized(text);
  const named = projects
    .flatMap((project) => [project.name, project.slug].filter((label) => label.trim().length >= 2).map((label) => ({ project, label: normalized(label.trim()) })))
    .filter(({ label }) => new RegExp(`(^|[^\\p{L}\\p{N}])${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}])`, "u").test(message))
    .sort((a, b) => b.label.length - a.label.length);
  return named[0]?.project;
}

/**
 * The project a message is about: one whose name or slug it names (the
 * longest name wins), else the one discussed last, else the owner's only
 * project. Archived projects are left out. Undefined when it cannot tell.
 */
export function projectForMessage<P extends Pick<Project, "id" | "slug" | "name" | "status">>(projects: readonly P[], text: string, lastProjectId?: string): P | undefined {
  const active = projects.filter((project) => project.status !== "archived");
  const named = projectNamedIn(active, text);
  if (named) return named;
  const last = active.find((project) => project.id === lastProjectId);
  if (last) return last;
  return active.length === 1 ? active[0] : undefined;
}

export class ChannelConversationService {
  constructor(private readonly deps: ChannelConversationDeps) {}

  /**
   * Answers the owner's message on a channel: picks the project
   * (`projectForMessage`) and has Veqi answer it on the project's thread.
   * Cards become lines of text. `context` (what happened on the channel since
   * Veqi's last answer, such as the owner cutting it off on a call) is read
   * with this message only: the thread keeps the owner's words. A card
   * `buttons` accepts (Telegram's attention cards) is returned in
   * `proposals` instead, for the channel to show with its buttons.
   */
  async converse(input: { ownerId: string; channel: Exclude<VeqiChannel, "web">; text: string; lastProjectId?: string; conversationId?: string; signal?: AbortSignal; context?: string; buttons?: (proposal: AssistantProposal) => boolean }): Promise<ChannelReply> {
    const { ownerId, channel, text } = input;
    const projects = (await this.deps.service.listProjects(ownerId)).filter((project) => project.status !== "archived");
    if (projects.length === 0) return { text: NO_PROJECT_REPLY };

    // The conversation picked on the channel goes on, unless the message names a project it is not about.
    const named = projectNamedIn(projects, text);
    const picked = input.conversationId && this.deps.chat.conversation ? await this.deps.chat.conversation(ownerId, input.conversationId) : undefined;
    const pickedProjects = picked ? projects.filter((project) => picked.projects.includes(project.slug)) : [];
    const focus = picked?.kind === "focus" && (named ? pickedProjects.includes(named) : true) ? picked : undefined;
    const project = focus ? (named ?? pickedProjects[0]) : projectForMessage(projects, text, picked?.kind === "project" ? pickedProjects[0]?.id : input.lastProjectId);
    if (!project && !focus) return { text: whichProjectReply(projects) };
    const subject = project ? { id: project.id, slug: project.slug, name: project.name } : undefined;
    const conversationId = focus?.id ?? projectThreadId(project?.slug ?? "");

    let answer = "";
    const lines: string[] = [];
    const proposals: AssistantProposal[] = [];
    let failure: string | undefined;
    const events: AsyncGenerator<AssistantEvent> = this.deps.chat.ask({
      ownerId,
      slug: project?.slug ?? "",
      message: text.slice(0, ASSISTANT_MAX_MESSAGE_CHARS),
      surface: channel,
      // A Focus conversation runs as in Focus, on the projects it holds that are still the owner's.
      ...(focus ? { conversationId: focus.id, projects: pickedProjects.map((candidate) => candidate.slug) } : {}),
      ...(input.context?.trim() ? { note: input.context.trim() } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    try {
      for await (const event of events) {
        if (event.type === "text") answer += event.text;
        else if (event.type === "proposal" && input.buttons?.(event.proposal)) proposals.push(event.proposal);
        else if (event.type === "proposal") lines.push(proposalLine(event.proposal));
        else if (event.type === "failure") failure = event.message;
      }
    } catch (error) {
      failure = errorMessage(error);
    }
    // An owner Veqi does not know yet is told how to fix it.
    const about = { ...(subject ? { project: subject } : {}), conversationId };
    if (failure === NO_VEQI_ACCOUNT) return { text: failure, ...about, failed: true };
    const reply = [answer.trim(), ...lines].filter(Boolean).join("\n\n");
    if (failure !== undefined || (!reply && proposals.length === 0)) return { text: FAILURE_REPLY, ...about, failed: true };
    // The channel delivers the answer to the owner: it is read, on every surface.
    await this.deps.chat.markRead?.(ownerId, conversationId, (this.deps.now ?? (() => new Date().toISOString()))()).catch(() => undefined);
    return { text: reply, ...about, ...(proposals.length ? { proposals } : {}) };
  }
}

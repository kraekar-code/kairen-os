import type { CouncilLogger } from "@/lib/council/logger";
import { parseEffort, type VeqiEffort } from "@/veqi/core/types";
import type { ThreadMessage, VeqiAssistant, VeqiQuestion } from "@/veqi/kairen/assistant-adapter";
import { ASSISTANT_MAX_MESSAGE_CHARS, ASSISTANT_MAX_MESSAGES, IDEA_SESSION_MAX_MESSAGE_CHARS, parsePageItem, toAssistantFrame, toAssistantSse, type AssistantPageItem } from "./assistant-wire";
import { FOCUS_MAX_PROJECTS } from "./veqi-focus-wire";
import { appendIdeaSessionMessage, getIdeaSession } from "./idea-sessions";
import { NotFoundError, type ControlService } from "./service";
import type { ControlStore } from "./store/store";
import { errorMessage } from "@/lib/error-message";

/**
 * The HTTP side of Veqi in Kairen (`/api/assistant`), apart from
 * authentication so the Node test runner can reach it.
 *
 * `POST` with `{ project: "<slug>", message, pageItem? }`: the owner's
 * message on the project's thread, which Veqi keeps and every surface shares
 * (web, WhatsApp, calls), with the item of the page it was sent from (ignored
 * when malformed). An idea session, tied to no project, sends
 * `{ ideaSession: "<id>", message }` instead: its thread is the session's,
 * kept by Kairen; the message may run to `IDEA_SESSION_MAX_MESSAGE_CHARS`, is
 * saved to the session before Veqi answers, and Veqi's answer once it is
 * done. The answer is a `text/event-stream`: `text` frames as the model
 * writes, `proposal` frames for cards, `drawing` / `drawn` around a drawn
 * screen, then one `failure` or one `done`.
 *
 * `GET ?project=<slug>`: the project's thread as it opens, `{ messages }`.
 *
 * The project or the session is checked before any byte is written: a
 * missing one or one of another owner is a plain 404. The owner's
 * disconnection (`request.signal`) stops the model and ends the stream.
 */

export { ASSISTANT_MAX_MESSAGE_CHARS, ASSISTANT_MAX_MESSAGES, IDEA_SESSION_MAX_MESSAGE_CHARS };

type Message = { role: "user" | "assistant"; content: string };

function tooLong(max: number): string {
  return `A message is too long (${max} characters at most)`;
}

function parseBody(body: unknown): { slug: string; message: string; pageItem?: AssistantPageItem; effort?: VeqiEffort; projects?: string[] } | { ideaSession: string; message: string } | string {
  if (!body || typeof body !== "object") return "Expected { project, message }";
  const { project, message, pageItem, ideaSession, effort, projects } = body as { project?: unknown; message?: unknown; pageItem?: unknown; ideaSession?: unknown; effort?: unknown; projects?: unknown };
  if (typeof message !== "string" || !message.trim()) return "Expected a message";
  if (ideaSession !== undefined) {
    const id = typeof ideaSession === "string" ? ideaSession.trim() : "";
    if (!id) return "Expected an idea session";
    if (message.length > IDEA_SESSION_MAX_MESSAGE_CHARS) return tooLong(IDEA_SESSION_MAX_MESSAGE_CHARS);
    return { ideaSession: id, message };
  }
  const slug = typeof project === "string" ? project.trim() : "";
  if (!slug) return "Expected a project";
  if (message.length > ASSISTANT_MAX_MESSAGE_CHARS) return tooLong(ASSISTANT_MAX_MESSAGE_CHARS);
  // A malformed page item is dropped: the message is answered without page context.
  const item = parsePageItem(pageItem);
  // A question asked out loud names its effort; a typed one, or an unknown level, has none.
  const level = parseEffort(effort);
  // The projects picked in the dock's selector (as in Veqi Focus): a list, none to many, each once.
  let picked: string[] | undefined;
  if (projects !== undefined) {
    if (!Array.isArray(projects) || projects.some((entry) => typeof entry !== "string")) return "Expected projects as a list of slugs";
    picked = [...new Set((projects as string[]).map((entry) => entry.trim()).filter(Boolean))];
    if (picked.length > FOCUS_MAX_PROJECTS) return `At most ${FOCUS_MAX_PROJECTS} projects in one conversation`;
  }
  return { slug, message, ...(item ? { pageItem: item } : {}), ...(level ? { effort: level } : {}), ...(picked ? { projects: picked } : {}) };
}

/** The session's last `ASSISTANT_MAX_MESSAGES` messages before the new one, opening on one of the owner's. */
function ideaWindow(messages: ReadonlyArray<{ author: "human" | "ren"; content: string }>): Message[] {
  const window: Message[] = messages.slice(-ASSISTANT_MAX_MESSAGES).map((message) => ({ role: message.author === "human" ? "user" : "assistant", content: message.content }));
  while (window.length > 0 && window[0].role !== "user") window.shift();
  return window;
}

export interface AssistantHttpDeps {
  service: Pick<ControlService, "project"> & Partial<Pick<ControlService, "listProjects">>;
  chat: Pick<VeqiAssistant, "ask" | "projectThread">;
  /** Holds the idea sessions. */
  store?: ControlStore;
  logger?: CouncilLogger;
}

/** `GET /api/assistant?project=<slug>`: the project's thread, `{ messages }`; a project the owner does not have is a 404. */
export async function assistantThreadResponse(deps: Pick<AssistantHttpDeps, "service" | "chat">, ownerId: string, request: Request): Promise<Response> {
  const slug = new URL(request.url).searchParams.get("project")?.trim() ?? "";
  if (!slug) return Response.json({ error: "Expected a project" }, { status: 400 });
  try {
    await deps.service.project(ownerId, slug);
  } catch (error) {
    if (error instanceof NotFoundError) return Response.json({ error: error.message }, { status: 404 });
    throw error;
  }
  const messages: ThreadMessage[] = await deps.chat.projectThread(ownerId, slug);
  return Response.json({ messages }, { headers: { "cache-control": "no-store" } });
}

export async function assistantResponse(deps: AssistantHttpDeps, ownerId: string, request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Expected a JSON body" }, { status: 400 });
  }
  const parsed = parseBody(body);
  if (typeof parsed === "string") return Response.json({ error: parsed }, { status: 400 });

  let question: VeqiQuestion;
  // Called with Veqi's whole answer once it is done; an idea session saves it.
  let onAnswered: ((text: string) => Promise<unknown>) | undefined;
  try {
    if ("ideaSession" in parsed) {
      const { store } = deps;
      if (!store) throw new NotFoundError("Idea session not found");
      const session = await getIdeaSession(store, ownerId, parsed.ideaSession);
      await appendIdeaSessionMessage(store, ownerId, session.id, { author: "human", content: parsed.message });
      question = { ownerId, ideaSessionId: session.id, message: parsed.message, history: ideaWindow(session.messages), signal: request.signal };
      onAnswered = (text) => appendIdeaSessionMessage(store, ownerId, session.id, { author: "ren", content: text });
    } else {
      await deps.service.project(ownerId, parsed.slug);
      if (parsed.projects?.length) {
        const owned = new Set(((await deps.service.listProjects?.(ownerId)) ?? []).map((project) => project.slug));
        const unknown = parsed.projects.filter((slug) => !owned.has(slug));
        if (unknown.length) return Response.json({ error: `Unknown project: ${unknown.join(", ")}` }, { status: 400 });
      }
      question = {
        ownerId,
        slug: parsed.slug,
        message: parsed.message,
        surface: "kairen-web",
        ...(parsed.pageItem ? { pageItem: parsed.pageItem } : {}),
        ...(parsed.effort ? { effort: parsed.effort } : {}),
        ...(parsed.projects ? { projects: parsed.projects } : {}),
        signal: request.signal,
      };
    }
  } catch (error) {
    if (error instanceof NotFoundError) return Response.json({ error: error.message }, { status: 404 });
    throw error;
  }
  const subject = "ideaSession" in parsed ? { ideaSession: parsed.ideaSession } : { slug: parsed.slug };

  const events = deps.chat.ask(question);
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let answer = "";
      try {
        for await (const event of events) {
          if (request.signal.aborted) break;
          if (event.type === "text") answer += event.text;
          if (event.type === "done" && onAnswered && answer.trim()) await onAnswered(answer);
          controller.enqueue(encoder.encode(toAssistantSse(toAssistantFrame(event))));
        }
      } catch (error) {
        // A disconnected reader is the normal way a stream ends; anything else is told to the browser.
        if (!request.signal.aborted) {
          const message = errorMessage(error);
          deps.logger?.log("warn", "http.assistant_failed", { ...subject, message });
          try {
            controller.enqueue(encoder.encode(toAssistantSse({ type: "failure", message: "The answer was interrupted." })));
          } catch {
            // The reader is gone.
          }
        }
      } finally {
        await events.return(undefined);
        try {
          controller.close();
        } catch {
          // Already cancelled.
        }
      }
    },
    cancel() {
      void events.return(undefined);
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
      // Tells a buffering proxy to pass frames through as they are written.
      "x-accel-buffering": "no",
    },
  });
}

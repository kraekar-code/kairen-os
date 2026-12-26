import type { CouncilLogger } from "@/lib/council/logger";
import type { FocusQuestion, VeqiFocus } from "@/veqi/kairen/focus";
import { parseEffort } from "@/veqi/core/types";
import { VeqiValidationError } from "@/veqi/core/types";
import type { ConversationPatch } from "@/veqi/core/conversations";
import { AttachmentError, FOCUS_ATTACHMENT_LIMITS, isAttachmentPathname, isBlobUrl, parseAttachmentReferences, type AttachmentReference } from "./domain/attachments";
import type { ControlService } from "./service";
import { FOCUS_INCOGNITO_HISTORY, FOCUS_MAX_MESSAGE_CHARS, FOCUS_MAX_PROJECTS, isFocusConversationId, toFocusSse, type FocusAttachment, type FocusFrame, type FocusHistoryEntry } from "./veqi-focus-wire";
import { errorMessage } from "@/lib/error-message";

/**
 * The HTTP side of Veqi Focus (`/api/veqi/focus/*`), apart from
 * authentication so the Node test runner reaches it.
 *
 * - `GET conversations`: `{ conversations }`, the owner's, pinned first.
 * - `GET conversations/:id`: `{ conversation, messages }`; 404 when not theirs.
 * - `PATCH conversations/:id` with `{ title?, pinned?, read?, projects?, handled? }`
 *   (`handled`: a card the owner acted on, `{ key, message, href? }`).
 * - `POST conversations/:id` with `{ attachment: { url, name }, projects? }`:
 *   a file uploaded to Vercel Blob, checked, then kept on the conversation.
 * - `POST chat` with `{ conversation, message, effort, projects, incognito?, history? }`:
 *   Veqi's answer as a `text/event-stream` of Focus frames, then one
 *   `failure` or one `done`. An incognito turn (`incognito: true`) is kept
 *   nowhere: the browser sends the thread so far in `history`.
 * - `POST incognito` with `{ attachment }`: a file checked, kept nowhere;
 *   `DELETE incognito` with `{ urls }`: the session's files deleted when it ends.
 *
 * An answer is not tied to the browser that asked: the owner may switch
 * conversations or leave, the turn goes on (`schedule` keeps the function
 * alive until it ends) and Veqi keeps the answer, which the conversation
 * shows when it is opened again. Projects are checked to be the owner's
 * before anything runs.
 */

export interface FocusHttpDeps {
  focus: Pick<VeqiFocus, "list" | "get" | "update" | "delete" | "ask">;
  service: Pick<ControlService, "listProjects">;
  logger?: CouncilLogger;
  /** Keeps the turn running after the response ends (Next's `after`); absent, the turn simply runs on. */
  schedule?: (task: Promise<unknown>) => void;
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

async function readJson(request: Request): Promise<Record<string, unknown> | undefined> {
  try {
    const body = (await request.json()) as unknown;
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** The projects named, each once, all the owner's; a string when they are not. */
async function ownedProjects(deps: Pick<FocusHttpDeps, "service">, ownerId: string, value: unknown): Promise<string[] | string> {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((slug) => typeof slug !== "string")) return "Expected projects as a list of slugs";
  const wanted = [...new Set((value as string[]).map((slug) => slug.trim()).filter(Boolean))];
  if (wanted.length > FOCUS_MAX_PROJECTS) return `At most ${FOCUS_MAX_PROJECTS} projects in one conversation`;
  if (wanted.length === 0) return [];
  const owned = new Set((await deps.service.listProjects(ownerId)).map((project) => project.slug));
  const unknown = wanted.filter((slug) => !owned.has(slug));
  return unknown.length ? `Unknown project: ${unknown.join(", ")}` : wanted;
}

export async function focusListResponse(deps: Pick<FocusHttpDeps, "focus">): Promise<Response> {
  return json({ conversations: await deps.focus.list() });
}

export async function focusConversationResponse(deps: Pick<FocusHttpDeps, "focus">, id: string): Promise<Response> {
  const found = await deps.focus.get(id);
  return found ? json(found) : json({ error: "Conversation not found" }, 404);
}

export async function focusDeleteResponse(deps: Pick<FocusHttpDeps, "focus">, id: string): Promise<Response> {
  return (await deps.focus.delete(id)) ? json({ deleted: true }) : json({ error: "Conversation not found" }, 404);
}

export async function focusUpdateResponse(deps: Pick<FocusHttpDeps, "focus" | "service">, ownerId: string, id: string, request: Request, now: () => string = () => new Date().toISOString()): Promise<Response> {
  const body = await readJson(request);
  if (!body) return json({ error: "Expected a JSON object" }, 400);
  const patch: ConversationPatch = {};
  if (body.title !== undefined) {
    if (typeof body.title !== "string") return json({ error: "Expected a title" }, 400);
    patch.title = body.title;
  }
  if (body.pinned !== undefined) {
    if (typeof body.pinned !== "boolean") return json({ error: "Expected pinned as true or false" }, 400);
    patch.pinned = body.pinned;
  }
  if (body.read === true) patch.readAt = now();
  if (body.handled !== undefined) {
    const handled = body.handled as { key?: unknown; message?: unknown; href?: unknown } | null;
    if (!handled || typeof handled.key !== "string" || typeof handled.message !== "string" || (handled.href !== undefined && typeof handled.href !== "string")) return json({ error: "Expected handled as { key, message, href? }" }, 400);
    patch.handled = { key: handled.key, message: handled.message, ...(typeof handled.href === "string" ? { href: handled.href } : {}) };
  }
  if (body.projects !== undefined) {
    const projects = await ownedProjects(deps, ownerId, body.projects);
    if (typeof projects === "string") return json({ error: projects }, 400);
    patch.workspaces = projects;
  }
  try {
    const updated = await deps.focus.update(id, patch);
    return updated ? json({ conversation: updated }) : json({ error: "Conversation not found" }, 404);
  } catch (error) {
    if (error instanceof VeqiValidationError) return json({ error: error.message }, 400);
    throw error;
  }
}

export interface FocusAttachDeps {
  focus: Pick<VeqiFocus, "attach">;
  service: Pick<ControlService, "listProjects">;
  /** Checks the uploaded file against the store (`verifyAttachments` with FOCUS_ATTACHMENT_LIMITS): its type and size win over the browser's. */
  verify: (references: AttachmentReference[]) => Promise<FocusAttachment[]>;
}

/** `POST conversations/:id` with `{ attachment: { url, name }, projects? }`: 201 `{ conversation, message }`, the file kept on a message of its own. */
export async function focusAttachResponse(deps: FocusAttachDeps, ownerId: string, id: string, request: Request): Promise<Response> {
  if (!isFocusConversationId(id)) return json({ error: "Conversation not found" }, 404);
  const body = await readJson(request);
  const attachment = body?.attachment as { url?: unknown; name?: unknown } | undefined;
  if (!attachment || typeof attachment.url !== "string" || typeof attachment.name !== "string") return json({ error: "Expected attachment as { url, name }" }, 400);
  const projects = await ownedProjects(deps, ownerId, body?.projects);
  if (typeof projects === "string") return json({ error: projects }, 400);
  let verified: FocusAttachment[];
  try {
    verified = await deps.verify(parseAttachmentReferences(JSON.stringify([attachment]), FOCUS_ATTACHMENT_LIMITS));
  } catch (error) {
    if (error instanceof AttachmentError) return json({ error: error.message }, 400);
    throw error;
  }
  try {
    const result = await deps.focus.attach({ conversationId: id, attachment: verified[0], projects });
    return json(result, 201);
  } catch (error) {
    if (error instanceof VeqiValidationError) return json({ error: error.message }, 400);
    throw error;
  }
}

/** An incognito thread's characters a message may hold (an answer runs longer than a question). */
const INCOGNITO_ENTRY_CHARS = 200_000;

/** A file of an incognito thread: one checked when it was attached, of a type Focus reads. */
function incognitoAttachment(value: unknown): FocusAttachment | undefined {
  const entry = value as Partial<FocusAttachment> | null;
  if (!entry || typeof entry.url !== "string" || typeof entry.name !== "string" || typeof entry.contentType !== "string" || typeof entry.size !== "number") return undefined;
  if (!isBlobUrl(entry.url) || !FOCUS_ATTACHMENT_LIMITS.contentTypes.includes(entry.contentType)) return undefined;
  return { url: entry.url, name: entry.name.slice(0, 200), contentType: entry.contentType, size: entry.size };
}

/** The incognito thread the browser holds; a string saying what is wrong when it cannot be read. */
export function parseIncognitoHistory(value: unknown): FocusHistoryEntry[] | string {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > FOCUS_INCOGNITO_HISTORY) return `Expected history as a list of at most ${FOCUS_INCOGNITO_HISTORY} messages`;
  const entries: FocusHistoryEntry[] = [];
  for (const raw of value as unknown[]) {
    const entry = raw as { role?: unknown; content?: unknown; attachments?: unknown } | null;
    if (!entry || (entry.role !== "user" && entry.role !== "assistant") || typeof entry.content !== "string" || entry.content.length > INCOGNITO_ENTRY_CHARS) return "Expected each history message as { role, content, attachments? }";
    if (entry.attachments !== undefined && (!Array.isArray(entry.attachments) || entry.attachments.length > FOCUS_ATTACHMENT_LIMITS.maxFiles)) return "Expected a message's attachments as a list";
    const attachments = ((entry.attachments as unknown[] | undefined) ?? []).map(incognitoAttachment);
    if (attachments.some((attachment) => !attachment)) return "An attachment is not a file uploaded to Kairen";
    entries.push({ role: entry.role, content: entry.content, ...(attachments.length ? { attachments: attachments as FocusAttachment[] } : {}) });
  }
  return entries;
}

/**
 * `POST incognito` with `{ attachment: { url, name } }`: the file checked
 * against the store like any Focus attachment, then handed back, kept on no
 * conversation: the browser holds it for the session (200 `{ attachment }`).
 * A document comes back with its extract, for the thread to show; Veqi
 * converts it again with each turn, never trusting the browser's copy.
 */
export async function focusIncognitoAttachResponse(
  deps: Pick<FocusAttachDeps, "verify"> & { extract?: (attachment: FocusAttachment) => Promise<FocusAttachment["extract"]> },
  request: Request,
): Promise<Response> {
  const body = await readJson(request);
  const attachment = body?.attachment as { url?: unknown; name?: unknown } | undefined;
  if (!attachment || typeof attachment.url !== "string" || typeof attachment.name !== "string") return json({ error: "Expected attachment as { url, name }" }, 400);
  try {
    const [verified] = await deps.verify(parseAttachmentReferences(JSON.stringify([attachment]), FOCUS_ATTACHMENT_LIMITS));
    const extract = deps.extract ? await deps.extract(verified).catch(() => undefined) : undefined;
    return json({ attachment: extract ? { ...verified, extract } : verified });
  } catch (error) {
    if (error instanceof AttachmentError) return json({ error: error.message }, 400);
    throw error;
  }
}

/** Files of an incognito session the browser may ask to delete at once. */
export const INCOGNITO_DISCARD_LIMIT = 100;

/**
 * `DELETE incognito` with `{ urls }`: the files attached during an incognito
 * session, deleted from the store when it ends. Only attachments uploaded to
 * Kairen's store are touched; anything else is ignored (200 `{ discarded }`).
 */
export async function focusIncognitoDiscardResponse(deps: { remove: (urls: string[]) => Promise<void>; folder?: string }, request: Request): Promise<Response> {
  const body = await readJson(request);
  if (!body || !Array.isArray(body.urls) || body.urls.length > INCOGNITO_DISCARD_LIMIT) return json({ error: `Expected urls as a list of at most ${INCOGNITO_DISCARD_LIMIT} files` }, 400);
  const urls = [...new Set((body.urls as unknown[]).filter((url): url is string => typeof url === "string" && isBlobUrl(url) && isAttachmentPathname(new URL(url).pathname.slice(1), deps.folder)))];
  if (urls.length) await deps.remove(urls);
  return json({ discarded: urls.length });
}

export async function focusChatResponse(deps: FocusHttpDeps, ownerId: string, request: Request): Promise<Response> {
  const body = await readJson(request);
  if (!body) return json({ error: "Expected a JSON object" }, 400);
  const id = typeof body.conversation === "string" ? body.conversation.trim() : "";
  if (!isFocusConversationId(id)) return json({ error: "Expected a conversation id" }, 400);
  const message = typeof body.message === "string" ? body.message : "";
  if (!message.trim()) return json({ error: "Expected a message" }, 400);
  if (message.length > FOCUS_MAX_MESSAGE_CHARS) return json({ error: `A message is too long (${FOCUS_MAX_MESSAGE_CHARS} characters at most)` }, 400);
  const effort = body.effort === undefined ? "balanced" : parseEffort(body.effort);
  if (!effort) return json({ error: "Expected an effort: simple, balanced or complex" }, 400);
  const projects = await ownedProjects(deps, ownerId, body.projects);
  if (typeof projects === "string") return json({ error: projects }, 400);

  const incognito = body.incognito === true;
  const history = incognito ? parseIncognitoHistory(body.history) : [];
  if (typeof history === "string") return json({ error: history }, 400);

  // An incognito answer is kept nowhere, so it ends when the owner leaves: nobody could read it afterwards.
  const question: FocusQuestion = { conversationId: id, message, effort, projects, ...(incognito ? { incognito, history, signal: request.signal } : {}) };
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let open = true;
  const stream = new ReadableStream<Uint8Array>({
    start(started) {
      controller = started;
    },
    // The owner left: the answer goes on without them, and Veqi keeps it.
    cancel() {
      open = false;
    },
  });
  const write = (frame: FocusFrame) => {
    if (!open || !controller) return;
    try {
      controller.enqueue(encoder.encode(toFocusSse(frame)));
    } catch {
      open = false;
    }
  };
  const turn = (async () => {
    try {
      for await (const frame of deps.focus.ask(question)) write(frame);
    } catch (error) {
      deps.logger?.log("warn", "http.veqi_focus_failed", { conversation: id, message: errorMessage(error) });
      write({ type: "failure", message: "The answer was interrupted." });
    } finally {
      if (open && controller) {
        try {
          controller.close();
        } catch {
          // The reader is gone.
        }
      }
    }
  })();
  deps.schedule?.(turn);
  return new Response(stream, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}

import { randomUUID } from "node:crypto";
import type { IdeaSession, IdeaSessionMessage, IdeaSessionStatus } from "./domain/types";
import { applyBriefProposal, editBriefSection, EMPTY_BRIEF, parseBriefEdit, validateBriefStack, type ProjectBrief } from "./project-brief";
import { NotFoundError } from "./service";
import type { ControlStore } from "./store/store";

/**
 * The idea sessions of the "New idea with Veqi" conversation: tied to no
 * project, so the owner is the only scope. Another owner's session reads as
 * missing (`NotFoundError`, a 404 at the API), never as forbidden.
 */

export const DEFAULT_IDEA_SESSION_TITLE = "New idea";

interface Options {
  now?: () => Date;
  newId?: () => string;
}

export async function createIdeaSession(store: ControlStore, ownerId: string, input: { title?: string } = {}, options: Options = {}): Promise<IdeaSession> {
  const at = (options.now?.() ?? new Date()).toISOString();
  const session: IdeaSession = {
    id: (options.newId ?? randomUUID)(),
    ownerId,
    title: input.title?.trim() || DEFAULT_IDEA_SESSION_TITLE,
    messages: [],
    status: "en_cours",
    createdAt: at,
    updatedAt: at,
  };
  await store.createIdeaSession(session);
  return session;
}

/** Throws `NotFoundError` when it does not exist or belongs to another owner. */
export async function getIdeaSession(store: ControlStore, ownerId: string, id: string): Promise<IdeaSession> {
  const session = await store.getIdeaSession(ownerId, id);
  if (!session) throw new NotFoundError("Idea session not found");
  return session;
}

/** The owner's sessions, most recently updated first. */
export function listIdeaSessions(store: ControlStore, ownerId: string): Promise<IdeaSession[]> {
  return store.listIdeaSessions(ownerId);
}

export async function appendIdeaSessionMessage(
  store: ControlStore,
  ownerId: string,
  id: string,
  input: Pick<IdeaSessionMessage, "author" | "content">,
  options: Options = {},
): Promise<IdeaSessionMessage> {
  const message: IdeaSessionMessage = { id: (options.newId ?? randomUUID)(), author: input.author, content: input.content, createdAt: (options.now?.() ?? new Date()).toISOString() };
  if (!(await store.appendIdeaSessionMessage(ownerId, id, message))) throw new NotFoundError("Idea session not found");
  return message;
}

export async function updateIdeaSession(
  store: ControlStore,
  ownerId: string,
  id: string,
  changes: { title?: string; status?: IdeaSessionStatus },
  options: Pick<Options, "now"> = {},
): Promise<void> {
  const title = changes.title?.trim() || undefined;
  if (!(await store.updateIdeaSession(ownerId, id, { title, status: changes.status }, (options.now?.() ?? new Date()).toISOString()))) {
    throw new NotFoundError("Idea session not found");
  }
}

/** The owner's hand edit of a brief section (`raw`: a paragraph, or one entry per line); throws `BriefValidationError` on a refused value. */
export async function editIdeaSessionBrief(store: ControlStore, ownerId: string, id: string, section: unknown, raw: string, options: Pick<Options, "now"> = {}): Promise<ProjectBrief> {
  const update = parseBriefEdit(section, raw);
  const session = await getIdeaSession(store, ownerId, id);
  const at = (options.now?.() ?? new Date()).toISOString();
  const brief = editBriefSection(session.brief ?? EMPTY_BRIEF, update, at);
  if (!(await store.saveIdeaSessionBrief(ownerId, id, brief, at))) throw new NotFoundError("Idea session not found");
  return brief;
}

/** Applies one of Veqi's pending brief proposals; throws `NotFoundError` when it is gone (already applied or replaced). */
export async function applyIdeaSessionBriefProposal(store: ControlStore, ownerId: string, id: string, proposalId: string, options: Pick<Options, "now"> = {}): Promise<ProjectBrief> {
  const session = await getIdeaSession(store, ownerId, id);
  const at = (options.now?.() ?? new Date()).toISOString();
  const brief = applyBriefProposal(session.brief ?? EMPTY_BRIEF, proposalId, at);
  if (!brief) throw new NotFoundError("This proposal is no longer pending");
  if (!(await store.saveIdeaSessionBrief(ownerId, id, brief, at))) throw new NotFoundError("Idea session not found");
  return brief;
}

/** 'Validate stack': the owner validates the stack Veqi proposed; throws `NotFoundError` when none is proposed. */
export async function validateIdeaSessionStack(store: ControlStore, ownerId: string, id: string, options: Pick<Options, "now"> = {}): Promise<ProjectBrief> {
  const session = await getIdeaSession(store, ownerId, id);
  const at = (options.now?.() ?? new Date()).toISOString();
  const brief = validateBriefStack(session.brief ?? EMPTY_BRIEF, at);
  if (!brief) throw new NotFoundError("Veqi has not proposed a stack yet");
  if (brief !== session.brief && !(await store.saveIdeaSessionBrief(ownerId, id, brief, at))) throw new NotFoundError("Idea session not found");
  return brief;
}

/** The full-screen conversation page, a new session without `?session=`. */
export const NEW_IDEA_WITH_VEQI_HREF = "/ideas/new-with-veqi";

/** The page that resumes the session. */
export function ideaSessionHref(id: string): string {
  return `${NEW_IDEA_WITH_VEQI_HREF}?session=${encodeURIComponent(id)}`;
}

/** The longest title a new session takes from the owner's opening message. */
export const IDEA_SESSION_TITLE_CHARS = 80;

/** A session's title from the owner's opening message: its first line, cut at `IDEA_SESSION_TITLE_CHARS`. */
export function ideaSessionTitle(message: string): string {
  const line = message.trim().split("\n")[0]?.trim() ?? "";
  if (!line) return DEFAULT_IDEA_SESSION_TITLE;
  return line.length > IDEA_SESSION_TITLE_CHARS ? `${line.slice(0, IDEA_SESSION_TITLE_CHARS - 1).trimEnd()}…` : line;
}

/** A row of "Ideas in progress". */
export interface IdeaSessionSummary {
  id: string;
  title: string;
  messageCount: number;
  updatedAt: string;
}

/**
 * What /ideas/new-with-veqi shows: the owner's sessions still `en_cours`, most
 * recently active first, and the one to resume when `id` is given (throws
 * `NotFoundError` when it is missing or another owner's). No project needed.
 */
export async function ideaSessionPage(store: ControlStore, ownerId: string, id?: string): Promise<{ sessions: IdeaSessionSummary[]; session?: IdeaSession }> {
  const [sessions, session] = await Promise.all([listIdeaSessions(store, ownerId), id ? getIdeaSession(store, ownerId, id) : undefined]);
  return {
    sessions: sessions
      .filter((candidate) => candidate.status === "en_cours")
      .map((candidate) => ({ id: candidate.id, title: candidate.title, messageCount: candidate.messages.length, updatedAt: candidate.updatedAt })),
    ...(session ? { session } : {}),
  };
}

/** A launched session on the dashboard's "New idea with Veqi" card: the project's thread, with Veqi's latest message. */
export interface LaunchedSessionRow {
  id: string;
  title: string;
  href: string;
  /** Veqi's latest message in the thread, as plain text; absent before Veqi posted any. */
  latestVeqi?: { text: string; createdAt: string };
}

/** The longest excerpt of Veqi's latest message a row shows. */
export const LATEST_VEQI_CHARS = 160;

/** A Markdown message as one plain line: links as their text, emphasis and code marks dropped, cut at `LATEST_VEQI_CHARS`. */
export function veqiExcerpt(markdown: string): string {
  const text = markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#+|>)\s*/gm, "")
    .replace(/[*`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > LATEST_VEQI_CHARS ? `${text.slice(0, LATEST_VEQI_CHARS - 1).trimEnd()}…` : text;
}

/** The owner's launched sessions, most recently active first, each with Veqi's latest message. */
export function launchedSessionRows(sessions: readonly IdeaSession[]): LaunchedSessionRow[] {
  return sessions
    .filter((session) => session.status === "lancée")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((session) => {
      const latest = session.messages.filter((message) => message.author === "ren").at(-1);
      return { id: session.id, title: session.title, href: ideaSessionHref(session.id), ...(latest ? { latestVeqi: { text: veqiExcerpt(latest.content), createdAt: latest.createdAt } } : {}) };
    });
}

export async function deleteIdeaSession(store: ControlStore, ownerId: string, id: string): Promise<void> {
  if (!(await store.deleteIdeaSession(ownerId, id))) throw new NotFoundError("Idea session not found");
}

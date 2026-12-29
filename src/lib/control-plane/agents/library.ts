import { AGENT_ARTICLE_KINDS, type AgentArticle, type AgentArticleKind, type AgentRole, type OwnerTeam, type SeatArticle, type TeamAssignment } from "../domain/types";
import { ROLE_INFO, TEAM_ROLES } from "./catalog";

/**
 * The owner's library: the skills (ways of working) and knowledge articles
 * (facts to rely on) they write for their agents. One article may serve
 * several roles. It is stored once, on the owner's team, and the stores hand
 * each seat its own articles when they read a project's team, so every prompt
 * that takes the seat's instructions takes them too (`seat-instructions.ts`).
 */

export const ARTICLE_TITLE_MAX_CHARS = 80;
export const ARTICLE_MAX_CHARS = 8_000;
/** What one agent's skills and knowledge may total: they are sent with each of its calls, and the Developer's go in a GitHub comment. */
export const SEAT_LIBRARY_MAX_CHARS = 20_000;
export const LIBRARY_MAX_ARTICLES = 60;

/** Merge follows rules, Veqi has instructions of its own (/veqi), and the Architect's brief belongs to its extension. */
const WITHOUT_LIBRARY: readonly AgentRole[] = ["merge", "assistant", "architect"];

/** Whether skills and knowledge given to this role ever reach a model. */
export function roleTakesArticles(role: AgentRole): boolean {
  return !WITHOUT_LIBRARY.includes(role);
}

/** The roles an article may be given to, in the team's order. */
export function articleRoles(): AgentRole[] {
  return TEAM_ROLES.filter(roleTakesArticles);
}

/** One role's articles of a kind, in the order they were added. */
export function articlesFor(library: readonly AgentArticle[] | undefined, role: AgentRole, kind?: AgentArticleKind): AgentArticle[] {
  return (library ?? []).filter((article) => article.roles.includes(role) && (!kind || article.kind === kind));
}

function articleChars(articles: readonly Pick<AgentArticle, "title" | "content">[]): number {
  return articles.reduce((total, article) => total + article.title.length + article.content.length, 0);
}

/** How many characters a role's skills and knowledge add to each of its calls. */
export function libraryChars(library: readonly AgentArticle[] | undefined, role: AgentRole): number {
  return articleChars(articlesFor(library, role));
}

/** The team as a project reads it: each seat with the articles the owner gave its role. */
export function teamWithLibrary(owner: Pick<OwnerTeam, "team" | "library"> | undefined): TeamAssignment[] {
  if (!owner) return [];
  if (!owner.library?.length) return owner.team;
  return owner.team.map((seat) => {
    const articles: SeatArticle[] = roleTakesArticles(seat.role) ? articlesFor(owner.library, seat.role).map(({ id, kind, title, content, updatedAt }) => ({ id, kind, title, content, updatedAt })) : [];
    return articles.length ? { ...seat, articles } : seat;
  });
}

export class LibraryError extends Error {
  constructor(
    message: string,
    readonly field: "title" | "content" | "roles",
  ) {
    super(message);
  }
}

export interface ArticleInput {
  id?: string;
  kind: string;
  title: string;
  content: string;
  roles: readonly string[];
}

/** The library with one article added, or replaced when `input.id` names one; throws a `LibraryError` saying what to fix. */
export function withArticle(library: readonly AgentArticle[], input: ArticleInput, stamp: { id: string; now: string }): AgentArticle[] {
  const kind = AGENT_ARTICLE_KINDS.find((candidate) => candidate === input.kind);
  if (!kind) throw new LibraryError("Choose a skill or a knowledge article", "title");
  // One line: the title becomes a heading of the prompt.
  const title = input.title.replace(/\s+/g, " ").trim();
  const content = input.content.trim();
  if (!title) throw new LibraryError("Give it a title", "title");
  if (title.length > ARTICLE_TITLE_MAX_CHARS) throw new LibraryError(`The title must be at most ${ARTICLE_TITLE_MAX_CHARS} characters`, "title");
  if (!content) throw new LibraryError("Write what the agent must know or do", "content");
  if (content.length > ARTICLE_MAX_CHARS) throw new LibraryError(`At most ${ARTICLE_MAX_CHARS.toLocaleString("en")} characters: this one has ${content.length.toLocaleString("en")}`, "content");
  const roles = articleRoles().filter((role) => input.roles.includes(role));
  if (roles.length === 0) throw new LibraryError("Choose at least one agent", "roles");
  const existing = library.find((article) => article.id === input.id);
  if (input.id && !existing) throw new LibraryError("It was deleted meanwhile: copy your text, then add it again", "title");
  if (!existing && library.length >= LIBRARY_MAX_ARTICLES) throw new LibraryError(`The library holds at most ${LIBRARY_MAX_ARTICLES} skills and articles: delete one first`, "title");
  // The date is the text's version, which runs record: giving the article to another agent leaves it.
  const unchanged = existing?.title === title && existing.content === content;
  const article: AgentArticle = { id: existing?.id ?? stamp.id, kind, title, content, roles, updatedAt: unchanged ? existing.updatedAt : stamp.now };
  const next = existing ? library.map((candidate) => (candidate.id === article.id ? article : candidate)) : [...library, article];
  for (const role of roles) assertFits(next, role);
  return next;
}

/** The library with an article given to one more role, or taken from it. An article left with no role stays, for later. */
export function withArticleRole(library: readonly AgentArticle[], id: string, role: AgentRole, given: boolean): AgentArticle[] {
  if (!roleTakesArticles(role)) throw new LibraryError(`${ROLE_INFO[role].firstName} takes no skill or article`, "roles");
  if (!library.some((article) => article.id === id)) throw new LibraryError("It was deleted meanwhile", "roles");
  const next = library.map((article) => {
    if (article.id !== id) return article;
    const roles = article.roles.filter((candidate) => candidate !== role);
    return { ...article, roles: given ? articleRoles().filter((candidate) => candidate === role || roles.includes(candidate)) : roles };
  });
  if (given) assertFits(next, role);
  return next;
}

function assertFits(library: readonly AgentArticle[], role: AgentRole): void {
  const total = libraryChars(library, role);
  if (total <= SEAT_LIBRARY_MAX_CHARS) return;
  throw new LibraryError(
    `${ROLE_INFO[role].firstName} would carry ${total.toLocaleString("en")} characters of skills and knowledge, for ${SEAT_LIBRARY_MAX_CHARS.toLocaleString("en")} at most: shorten or take one away`,
    "content",
  );
}

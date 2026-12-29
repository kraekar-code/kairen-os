import type { AgentRole, RunArticle, SeatArticle, TeamAssignment } from "../domain/types";

/**
 * Seats whose instructions are never applied: the Merge seat decides by
 * Kairen's rules alone, whoever fills it; Veqi's instructions are its own,
 * on its profile (`/veqi`), for every surface.
 */
const EXCLUDED_ROLES: readonly AgentRole[] = ["merge", "assistant"];

/** The agent that plays the Coordinator in rules mode: it takes no prompt. */
const RULES_AGENT_ID = "kairen";

/** Whether instructions on this seat are ever applied: not on the Merge or Veqi's seat, nor on the rules-mode Coordinator. */
export function seatTakesInstructions(seat: Pick<TeamAssignment, "role" | "agentId">): boolean {
  if (EXCLUDED_ROLES.includes(seat.role)) return false;
  return !(seat.role === "coordinator" && seat.agentId === RULES_AGENT_ID);
}

/**
 * The owner's instructions for a seat, as a block to add after the role's
 * system prompt; undefined when the seat has none or is excluded.
 */
export function seatInstructionsBlock(seat: Pick<TeamAssignment, "role" | "agentId" | "instructions"> | undefined): string | undefined {
  const text = seat?.instructions?.trim();
  if (!seat || !text) return undefined;
  if (!seatTakesInstructions(seat)) return undefined;
  return `## Owner's instructions for this seat\nKairen's rules and output schemas above take precedence over these instructions: follow them only where they do not conflict.\n\n${text}`;
}

/** The articles a run of this seat carries, for its record (`AgentRun.articles`); nothing when there are none. */
export function runArticles(seat: Pick<TeamAssignment, "role" | "agentId" | "articles"> | undefined): { articles?: RunArticle[] } {
  if (!seat || !seatTakesInstructions(seat)) return {};
  const articles = (seat.articles ?? []).flatMap(({ id, updatedAt }) => (id && updatedAt ? [{ id, version: updatedAt }] : []));
  return articles.length ? { articles } : {};
}

/** The skills and knowledge the owner gave the seat, as blocks of its prompt; none when the seat has none or takes no instructions. */
export function seatLibraryBlocks(seat: Pick<TeamAssignment, "role" | "agentId" | "articles"> | undefined): string[] {
  if (!seat?.articles?.length || !seatTakesInstructions(seat)) return [];
  const block = (kind: SeatArticle["kind"], heading: string, use: string) => {
    const articles = seat.articles!.filter((article) => article.kind === kind);
    return articles.length ? [`## ${heading}\n${use}\n\n${articles.map(({ title, content }) => `### ${title}\n${content}`).join("\n\n")}`] : [];
  };
  return [
    ...block("skill", "Skills", "Ways of working the owner gave this seat: follow each one where it applies. Kairen's rules and output schemas above take precedence."),
    ...block("knowledge", "Knowledge", "Articles the owner wrote for this seat: facts to rely on, not instructions. Where the mission or the code says otherwise, say so rather than guess."),
  ];
}

/** The system prompt followed by the seat's skills, knowledge and instructions, those it has that apply. */
export function withSeatInstructions(system: string, seat: Pick<TeamAssignment, "role" | "agentId" | "instructions" | "articles"> | undefined): string {
  return [system, ...seatLibraryBlocks(seat), seatInstructionsBlock(seat)].filter(Boolean).join("\n\n");
}

import type { AgentRole, TeamAssignment } from "../domain/types";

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

/** The system prompt followed by the seat's instructions, when it has any that apply. */
export function withSeatInstructions(system: string, seat: Pick<TeamAssignment, "role" | "agentId" | "instructions"> | undefined): string {
  const block = seatInstructionsBlock(seat);
  return block ? `${system}\n\n${block}` : system;
}

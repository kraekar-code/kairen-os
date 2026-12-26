import type { TeamAssignment } from "../domain/types";
import { defaultModelFor, type AvailableAgent } from "./catalog";

/**
 * One seat's model as one line: "Claude · Sonnet 5 · effort medium",
 * "Claude Code · claude-sonnet-5", "Kairen rules". It names the seat's own
 * agent and nothing else, so two agents never share a line.
 *
 * - A registry agent shows its model (the agent's first when the seat names
 *   none, or one no longer registered, as it runs), without repeating the
 *   agent's name, and the effort only when the model takes one and the seat
 *   sets it.
 * - A coding agent (Claude Code, Codex) shows the model ID as stored and
 *   never an effort, even a stale one.
 * - An agent without a model shows its name alone.
 */
export function seatModelLabel(seat: Pick<TeamAssignment, "agentId" | "model" | "effort"> & Partial<Pick<TeamAssignment, "role">>, agents: readonly AvailableAgent[]): string {
  const agent = agents.find((candidate) => candidate.id === seat.agentId);
  if (!agent) return seat.agentId;
  const parts = [agent.label];
  if (agent.modelChoice === "hint") {
    parts.push(seat.model?.trim() || "default model");
  } else if (agent.modelChoice === "registry") {
    const model = agent.models.find((option) => option.id === seat.model) ?? (seat.role ? defaultModelFor(agent, seat.role) : agent.models[0]);
    if (model) {
      parts.push(withoutPrefix(model.label, agent.label));
      if (model.effort && seat.effort) parts.push(`effort ${seat.effort}`);
    } else {
      parts.push(seat.model?.trim() || "default model");
    }
  }
  return parts.join(" · ");
}

/** "Sonnet 5" from "Claude Sonnet 5" under the Claude agent: the line already names it. */
function withoutPrefix(label: string, prefix: string): string {
  const rest = label.startsWith(`${prefix} `) ? label.slice(prefix.length + 1).trim() : "";
  return rest || label;
}

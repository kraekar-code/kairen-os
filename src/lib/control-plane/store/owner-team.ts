import { AGENT_ROLES, type Project, type TeamAssignment } from "../domain/types";

/**
 * The owner's first team, from the teams their projects kept before there
 * was one per owner: for each role, the seat (agent, model and effort) most
 * of them had, the most recently updated project's on a tie. Empty when no
 * project has a seat.
 */
export function inferOwnerTeam(projects: readonly Pick<Project, "team" | "updatedAt">[]): TeamAssignment[] {
  const newestFirst = [...projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const team: TeamAssignment[] = [];
  for (const role of AGENT_ROLES) {
    // Map iteration is insertion order: the first seat counted is the newest project's.
    const counts = new Map<string, { seat: TeamAssignment; count: number }>();
    for (const project of newestFirst) {
      const seat = (project.team ?? []).find((assignment) => assignment.role === role);
      if (!seat) continue;
      const key = JSON.stringify([seat.agentId, seat.model ?? null, seat.effort ?? null]);
      const entry = counts.get(key) ?? { seat, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    }
    let best: { seat: TeamAssignment; count: number } | undefined;
    for (const entry of counts.values()) if (!best || entry.count > best.count) best = entry;
    if (best) team.push({ role, agentId: best.seat.agentId, ...(best.seat.model ? { model: best.seat.model } : {}), ...(best.seat.effort ? { effort: best.seat.effort } : {}) });
  }
  return team;
}
